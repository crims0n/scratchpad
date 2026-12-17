// SPDX-License-Identifier: GPL-3.0-or-later

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;

// Directory fsync is best-effort durability. FAT32/exFAT, SMB, and many FUSE
// mounts refuse it, and by then the rename has already published the file, so
// reporting failure would tell the user a successful export did not happen.
pub(crate) fn sync_directory(_directory: &Path) -> Result<(), String> {
    #[cfg(unix)]
    tolerate_unsupported_sync(fs::File::open(_directory).and_then(|file| file.sync_all()))?;
    Ok(())
}

#[cfg_attr(not(unix), allow(dead_code))]
fn tolerate_unsupported_sync(result: std::io::Result<()>) -> Result<(), String> {
    use std::io::ErrorKind;
    // macOS ENOTSUP (45) is distinct from EOPNOTSUPP and has no ErrorKind.
    const MACOS_ENOTSUP: i32 = 45;
    match result {
        Err(error)
            if matches!(
                error.kind(),
                ErrorKind::InvalidInput | ErrorKind::Unsupported | ErrorKind::ReadOnlyFilesystem
            ) || (cfg!(target_os = "macos") && error.raw_os_error() == Some(MACOS_ENOTSUP)) =>
        {
            Ok(())
        }
        result => result.map_err(|error| error.to_string()),
    }
}

// Reads the written file back in fixed-size chunks, so verifying a large
// export never holds a second full copy of it.
fn file_matches(path: &Path, expected: &[u8]) -> std::io::Result<bool> {
    let mut file = fs::File::open(path)?;
    let mut buffer = vec![0; 64 * 1024];
    let mut remaining = expected;
    loop {
        let read = match file.read(&mut buffer) {
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if read == 0 {
            return Ok(remaining.is_empty());
        }
        match remaining.split_at_checked(read) {
            Some((chunk, rest)) if chunk == &buffer[..read] => remaining = rest,
            _ => return Ok(false),
        }
    }
}

pub(crate) fn write_new_verified(path: &Path, content: &str) -> Result<(), String> {
    write_new_verified_with_permissions(path, content, 0o600, None)
}

fn write_new_verified_with_permissions(
    path: &Path,
    content: &str,
    _creation_mode: u32,
    _existing_mode: Option<u32>,
) -> Result<(), String> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(_creation_mode);
    }
    let mut file = options.open(path).map_err(|error| error.to_string())?;
    file.write_all(content.as_bytes())
        .map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())?;
    if !file_matches(path, content.as_bytes()).map_err(|error| error.to_string())? {
        return Err("Export verification failed".into());
    }
    // Verify while staging is readable, before restoring a write-only mode.
    #[cfg(unix)]
    if let Some(mode) = _existing_mode {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(mode))
            .map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
    }
    drop(file);
    Ok(())
}

// Stage on the same filesystem. Until the verified file is renamed, failures
// leave the existing destination unchanged. Never fall back to truncating it.
pub(crate) fn export(path: &Path, content: &str) -> Result<(), String> {
    export_with(path, content, write_new_verified)
}

// Note exports follow the normal umask for new files. Preserve permission bits
// of an existing regular file; a symlink is replaced, never followed here.
pub(crate) fn export_note(path: &Path, content: &str) -> Result<(), String> {
    #[cfg(unix)]
    let existing_mode = {
        use std::os::unix::fs::PermissionsExt;
        match fs::symlink_metadata(path) {
            Ok(metadata) if metadata.is_file() => Some(metadata.permissions().mode() & 0o777),
            Ok(_) => None,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.to_string()),
        }
    };
    #[cfg(not(unix))]
    let existing_mode = None;
    export_with(path, content, |temporary, content| {
        write_new_verified_with_permissions(
            temporary,
            content,
            if existing_mode.is_some() {
                0o600
            } else {
                0o666
            },
            existing_mode,
        )
    })
}

// App Sandbox denies both a staging file beside the destination and opening
// its folder to sync it, so this flavor stages in a Foundation-provided
// directory on the same volume. Replacing the destination stays atomic.
#[cfg(all(feature = "appstore", target_os = "macos"))]
fn export_with(
    path: &Path,
    content: &str,
    stage: impl FnOnce(&Path, &str) -> Result<(), String>,
) -> Result<(), String> {
    let directory = crate::appstore_files::item_replacement_directory(path)?;
    let temporary = directory.join(format!(".scratchpad-export-{}.tmp", uuid::Uuid::new_v4()));
    let result = stage(&temporary, content)
        .and_then(|()| fs::rename(&temporary, path).map_err(|error| error.to_string()));
    let _ = fs::remove_dir_all(&directory);
    result
}

#[cfg(not(all(feature = "appstore", target_os = "macos")))]
fn export_with(
    path: &Path,
    content: &str,
    stage: impl FnOnce(&Path, &str) -> Result<(), String>,
) -> Result<(), String> {
    let parent = path.parent().ok_or("Export path has no parent")?;
    let temporary = parent.join(format!(".scratchpad-export-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        stage(&temporary, content)?;
        fs::rename(&temporary, path).map_err(|error| error.to_string())?;
        sync_directory(parent)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(all(feature = "appstore", target_os = "macos"))]
    use std::path::PathBuf;

    #[test]
    fn verification_compares_the_whole_file_across_chunk_boundaries() {
        let directory = crate::test_support::TestDirectory::new("verify-chunks");
        let path = directory.join("export.txt");
        let content: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        fs::write(&path, &content).unwrap();
        assert!(file_matches(&path, &content).unwrap());
        assert!(!file_matches(&path, &content[..content.len() - 1]).unwrap());
        let mut longer = content.clone();
        longer.push(0);
        assert!(!file_matches(&path, &longer).unwrap());
        let mut changed = content.clone();
        changed[64 * 1024] ^= 1;
        assert!(!file_matches(&path, &changed).unwrap());
        fs::write(&path, "").unwrap();
        assert!(file_matches(&path, b"").unwrap());
        assert!(!file_matches(&path, b"x").unwrap());
    }

    #[test]
    fn directory_sync_ignores_filesystems_that_cannot_sync_directories() {
        use std::io::{Error, ErrorKind};
        for kind in [
            ErrorKind::InvalidInput,
            ErrorKind::Unsupported,
            ErrorKind::ReadOnlyFilesystem,
        ] {
            assert_eq!(tolerate_unsupported_sync(Err(Error::from(kind))), Ok(()));
        }
        #[cfg(target_os = "macos")]
        assert_eq!(
            tolerate_unsupported_sync(Err(Error::from_raw_os_error(45))),
            Ok(())
        );
        assert!(tolerate_unsupported_sync(Err(Error::from(ErrorKind::PermissionDenied))).is_err());
        assert!(tolerate_unsupported_sync(Err(Error::other("I/O error"))).is_err());
        assert_eq!(tolerate_unsupported_sync(Ok(())), Ok(()));
    }

    #[cfg(unix)]
    #[test]
    fn note_exports_respect_umask_and_existing_modes_while_private_exports_stay_private() {
        use std::os::unix::fs::PermissionsExt;
        let directory =
            std::env::temp_dir().join(format!("scratchpad-modes-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let reference = directory.join("ordinary-file");
        fs::write(&reference, "reference").unwrap();
        let normal_mode = fs::metadata(&reference).unwrap().permissions().mode() & 0o777;
        for extension in ["html", "md"] {
            let target = directory.join(format!("note.{extension}"));
            export_note(&target, "note").unwrap();
            assert_eq!(
                fs::metadata(&target).unwrap().permissions().mode() & 0o777,
                normal_mode
            );
            for mode in [0o640, 0o400, 0o200] {
                fs::set_permissions(&target, fs::Permissions::from_mode(mode)).unwrap();
                export_note(&target, "updated note").unwrap();
                assert_eq!(
                    fs::metadata(&target).unwrap().permissions().mode() & 0o777,
                    mode
                );
            }
        }
        export(&reference, "private recovery or backup").unwrap();
        assert_eq!(
            fs::metadata(&reference).unwrap().permissions().mode() & 0o777,
            0o600
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn note_export_replaces_a_symlink_and_keeps_its_original_target_unchanged() {
        use std::os::unix::fs::symlink;
        let directory =
            std::env::temp_dir().join(format!("scratchpad-symlink-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let target = directory.join("original.md");
        let link = directory.join("export.md");
        fs::write(&target, "original target").unwrap();
        symlink(&target, &link).unwrap();
        export_note(&link, "exported note").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().is_file());
        assert_eq!(fs::read_to_string(link).unwrap(), "exported note");
        assert_eq!(fs::read_to_string(target).unwrap(), "original target");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn staging_failures_preserve_existing_exports_and_remove_partial_files() {
        let directory =
            std::env::temp_dir().join(format!("scratchpad-export-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        for extension in ["html", "md", "json"] {
            let target = directory.join(format!("note.{extension}"));
            fs::write(&target, "existing destination").unwrap();
            for failure in ["write", "sync", "verification"] {
                assert!(export_with(&target, "new content", |temporary, _| {
                    fs::write(temporary, "partial content").unwrap();
                    Err(format!("simulated {failure} failure"))
                })
                .is_err());
                assert_eq!(fs::read_to_string(&target).unwrap(), "existing destination");
                assert!(!fs::read_dir(&directory).unwrap().any(|entry| entry
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .ends_with(".tmp")));
            }
            export(&target, "Résumé 日本語\nnew content").unwrap();
            assert_eq!(
                fs::read_to_string(&target).unwrap(),
                "Résumé 日本語\nnew content"
            );
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(all(feature = "appstore", target_os = "macos"))]
    #[test]
    fn app_store_exports_stage_away_from_the_destination_folder_and_clean_up() {
        use std::os::unix::fs::MetadataExt;
        let directory = std::env::temp_dir().join(format!(
            "scratchpad-appstore-export-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir(&directory).unwrap();
        let target = directory.join("note.md");
        let device = fs::metadata(&directory).unwrap().dev();
        let staged = std::cell::RefCell::new(PathBuf::new());
        let stage = |temporary: &Path, content: &str| {
            *staged.borrow_mut() = temporary.to_path_buf();
            write_new_verified(temporary, content)?;
            assert_ne!(temporary.parent(), Some(directory.as_path()));
            assert_eq!(fs::metadata(temporary).unwrap().dev(), device);
            assert!(!fs::read_dir(&directory).unwrap().any(|entry| {
                let name = entry.unwrap().file_name();
                name.to_string_lossy().ends_with(".tmp")
            }));
            Ok(())
        };

        export_with(&target, "first", stage).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "first");
        assert!(!staged.borrow().parent().unwrap().exists());

        export_with(&target, "second", stage).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "second");

        let failed = export_with(&target, "third", |temporary, _| {
            *staged.borrow_mut() = temporary.to_path_buf();
            fs::write(temporary, "partial").unwrap();
            Err("stage failed".into())
        });
        assert_eq!(failed, Err("stage failed".into()));
        assert_eq!(fs::read_to_string(&target).unwrap(), "second");
        assert!(!staged.borrow().parent().unwrap().exists());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn failed_publication_preserves_destination_and_removes_staging_file() {
        let directory =
            std::env::temp_dir().join(format!("scratchpad-export-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let target = directory.join("destination");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("sentinel"), "existing data").unwrap();
        assert!(export(&target, "new content").is_err());
        assert_eq!(
            fs::read_to_string(target.join("sentinel")).unwrap(),
            "existing data"
        );
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
        fs::remove_dir_all(directory).unwrap();
    }
}
