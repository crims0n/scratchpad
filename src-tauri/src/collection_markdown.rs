// SPDX-License-Identifier: GPL-3.0-or-later

use crate::file_export::{create_verified, sync_directory};
use crate::Folder;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MarkdownNote {
    title: String,
    content: String,
    folder_id: Option<String>,
}

fn safe_stem(label: &str, fallback: &str) -> String {
    // Leave ample space for a collision suffix and extension on filesystems
    // with byte-based as well as character-based component limits.
    const MAX_STEM_BYTES: usize = 120;
    let trim = [' ', '.', '-'];
    let mut stem = String::new();
    for character in label.trim_matches(trim).chars() {
        let safe = if character.is_control() || "<>:\"/\\|?*".contains(character) {
            '-'
        } else {
            character
        };
        if stem.len() + safe.len_utf8() > MAX_STEM_BYTES {
            break;
        }
        stem.push(safe);
    }
    let stem = stem.trim_matches(trim);
    if stem.is_empty() {
        return fallback.to_string();
    }

    // Win32 also reserves these names when followed by an extension.
    let device = stem.split('.').next().unwrap_or(stem).trim_end_matches(' ');
    let device = device.to_ascii_uppercase();
    let numbered_device = device
        .strip_prefix("COM")
        .or_else(|| device.strip_prefix("LPT"))
        .is_some_and(|number| {
            matches!(
                number,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    if numbered_device
        || matches!(
            device.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
    {
        return format!("{fallback}-{stem}");
    }
    stem.to_string()
}

struct ExportDirectory {
    path: PathBuf,
    used_names: HashSet<String>,
    next_suffix: HashMap<(String, &'static str), usize>,
}

impl ExportDirectory {
    fn new(path: PathBuf) -> Self {
        Self {
            path,
            used_names: HashSet::new(),
            next_suffix: HashMap::new(),
        }
    }

    fn create_entry(
        &mut self,
        stem: &str,
        extension: &'static str,
        create: impl Fn(&Path) -> io::Result<()>,
    ) -> Result<PathBuf, String> {
        // Plan a shared case-insensitive namespace for files and folders even
        // on case-sensitive volumes. The filesystem has the final say on
        // aliases its own Unicode and filename rules treat as equivalent.
        let sequence = self
            .next_suffix
            .entry((stem.to_uppercase(), extension))
            .or_insert(1);
        loop {
            let suffix = *sequence;
            *sequence += 1;
            let name = if suffix == 1 {
                format!("{stem}{extension}")
            } else {
                format!("{stem} ({suffix}){extension}")
            };
            if !self.used_names.insert(name.to_uppercase()) {
                continue;
            }
            let path = self.path.join(name);
            match create(&path) {
                Ok(()) => return Ok(path),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(format!(
                        "Could not create or verify {}: {error}",
                        path.display()
                    ))
                }
            }
        }
    }

    fn sync(&self) -> Result<(), String> {
        sync_directory(&self.path)
            .map_err(|error| format!("Could not sync {}: {error}", self.path.display()))
    }
}

#[tauri::command]
pub(crate) async fn export_collection_markdown(
    window: tauri::WebviewWindow,
    timestamp: String,
    notes: Vec<MarkdownNote>,
    folders: Vec<Folder>,
) -> Result<Option<String>, String> {
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Choose a folder for the Markdown export")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let destination = folder.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        export(&destination, &timestamp, &notes, &folders)
            .map(|path| Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|error| format!("Markdown export did not finish: {error}"))?
}

fn export(
    destination: &Path,
    timestamp: &str,
    notes: &[MarkdownNote],
    folders: &[Folder],
) -> Result<PathBuf, String> {
    const PATTERN: &[u8] = b"####-##-##T##-##-##Z";
    if timestamp.len() != PATTERN.len()
        || !timestamp.bytes().zip(PATTERN).all(|(actual, expected)| {
            if *expected == b'#' {
                actual.is_ascii_digit()
            } else {
                actual == *expected
            }
        })
    {
        return Err("Invalid collection export timestamp".into());
    }

    // NSOpenPanel grants the selected folder and its descendants on macOS.
    // Every directory and file below is created exclusively inside that grant.
    // Existing exports, workspace databases, sidecars, and checkpoints can
    // never become targets of a replacement, regardless of the supplied titles.
    let prefix = format!("Scratchpad Markdown {timestamp} ");
    let mut builder = tempfile::Builder::new();
    builder.prefix(&prefix);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let directory = builder.tempdir_in(destination).map_err(|error| {
        format!(
            "Could not create an export folder in {}: {error}",
            destination.display()
        )
    })?;
    let mut root = ExportDirectory::new(directory.path().to_path_buf());

    let result = (|| {
        let mut subdirectories = HashMap::new();
        for folder in folders {
            let stem = safe_stem(&folder.name, "Folder");
            let path = root.create_entry(&stem, "", |path| fs::create_dir(path))?;
            subdirectories.insert(folder.id.as_str(), ExportDirectory::new(path));
        }

        for note in notes {
            let target = note
                .folder_id
                .as_deref()
                .and_then(|id| subdirectories.get_mut(id))
                .unwrap_or(&mut root);
            let stem = safe_stem(&note.title, "Note");
            target.create_entry(&stem, ".md", |path| create_verified(path, &note.content))?;
        }

        for folder in subdirectories.values() {
            folder.sync()?;
        }
        root.sync()?;
        sync_directory(destination)
            .map_err(|error| format!("Could not sync {}: {error}", destination.display()))
    })();

    match result {
        Ok(()) => Ok(directory.keep()),
        Err(error) => match directory.close() {
            Ok(()) => Err(error),
            Err(cleanup) => Err(format!(
                "{error}\nCould not remove the incomplete export: {cleanup}"
            )),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TestDirectory;

    const TIMESTAMP: &str = "2026-12-22T20-30-40Z";

    fn note(title: &str, content: &str, folder_id: Option<&str>) -> MarkdownNote {
        MarkdownNote {
            title: title.into(),
            content: content.into(),
            folder_id: folder_id.map(str::to_owned),
        }
    }

    fn folder(id: &str, name: &str) -> Folder {
        Folder {
            id: id.into(),
            name: name.into(),
        }
    }

    #[test]
    fn export_preserves_bytes_folder_membership_and_existing_files() {
        let destination = TestDirectory::new("collection-markdown");
        let protected = [
            "notes.sqlite",
            "notes.sqlite-journal",
            "notes.sqlite-wal",
            "notes.sqlite-shm",
            "pending-local-restore.json",
            "Daily.md",
        ];
        for name in protected {
            fs::write(destination.join(name), name).unwrap();
        }
        let raw = "# Résumé 🐈\r\n日本語\n\0\nNo final newline";
        let notes = [
            note("Daily", raw, None),
            note("Note", "first", Some("a")),
            note("Note", "second", Some("a")),
            note("note", "third", Some("a")),
            note("Note", "other folder", Some("b")),
            note("../../notes.sqlite-wal", "workspace name", None),
            note("pending-local-restore.json", "checkpoint name", None),
            note("Orphan", "unfiled", Some("missing")),
        ];
        let folders = [
            folder("a", "Daily.md"),
            folder("b", "daily.md"),
            folder("empty", "Empty"),
        ];
        let first = export(&destination, TIMESTAMP, &notes, &folders).unwrap();
        let second = export(&destination, TIMESTAMP, &notes, &folders).unwrap();
        assert_ne!(first, second);
        for root in [first, second] {
            assert!(root
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with(&format!("Scratchpad Markdown {TIMESTAMP} ")));
            for (relative, content) in [
                ("Daily (2).md", raw),
                ("Daily.md/Note.md", "first"),
                ("Daily.md/Note (2).md", "second"),
                ("Daily.md/note (3).md", "third"),
                ("daily.md (2)/Note.md", "other folder"),
                ("notes.sqlite-wal.md", "workspace name"),
                ("pending-local-restore.json.md", "checkpoint name"),
                ("Orphan.md", "unfiled"),
            ] {
                assert_eq!(
                    fs::read(root.join(relative)).unwrap(),
                    content.as_bytes(),
                    "{relative}"
                );
            }
            assert_eq!(fs::read_dir(root.join("Empty")).unwrap().count(), 0);
        }
        for name in protected {
            assert_eq!(fs::read_to_string(destination.join(name)).unwrap(), name);
        }
    }

    #[test]
    fn names_are_portable_and_bounded_on_utf8_boundaries() {
        for reserved in [
            "CON",
            "nUl .text",
            "aux",
            "PRN.TXT",
            "COM¹",
            "LPT9.x",
            "CONIN$",
            "CONOUT$",
        ] {
            assert_eq!(safe_stem(reserved, "Note"), format!("Note-{reserved}"));
        }
        for unusable in ["", ".", "..", "../..", "/\\\0\n\u{0085}"] {
            assert_eq!(safe_stem(unusable, "Folder"), "Folder");
        }
        assert_eq!(safe_stem("..\\a/b:c\t<>\"|?*d. ", "Note"), "a-b-c-------d");
        assert_eq!(
            safe_stem(&format!("abc{}", "𐐀".repeat(100)), "Note"),
            format!("abc{}", "𐐀".repeat(29))
        );
        let destination = TestDirectory::new("collection-markdown-timestamp");
        assert!(export(&destination, "2026/12-22T20-30-40Z", &[], &[]).is_err());
        assert_eq!(fs::read_dir(&*destination).unwrap().count(), 0);
    }

    #[test]
    fn exclusive_creation_retains_entries_the_filesystem_reports_as_taken() {
        let destination = TestDirectory::new("collection-markdown-collision");
        fs::write(destination.join("Note.md"), "existing").unwrap();
        let mut directory = ExportDirectory::new(destination.to_path_buf());
        let path = directory
            .create_entry("Note", ".md", |path| create_verified(path, "new"))
            .unwrap();
        assert_eq!(path, destination.join("Note (2).md"));
        assert_eq!(fs::read_to_string(path).unwrap(), "new");
        assert_eq!(
            fs::read_to_string(destination.join("Note.md")).unwrap(),
            "existing"
        );
    }

    #[cfg(unix)]
    #[test]
    #[ignore = "helper for a_partial_export_reports_the_failed_file_and_cleans_up"]
    fn export_with_file_size_limit() {
        let destination = std::env::var_os("SCRATCHPAD_TEST_MARKDOWN_DESTINATION").unwrap();
        let notes = [
            note("First", "small", None),
            note("Second", &"large".repeat(5000), None),
        ];
        let error = export(Path::new(&destination), TIMESTAMP, &notes, &[]).unwrap_err();
        assert!(error.contains("Second.md"), "{error}");
        assert!(
            error.contains(&io::Error::from_raw_os_error(27).to_string()),
            "{error}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_partial_export_reports_the_failed_file_and_cleans_up() {
        let destination = TestDirectory::new("collection-markdown-partial");
        let output = std::process::Command::new("/bin/sh")
            .args(["-c", "trap '' XFSZ; ulimit -f 1; exec \"$0\" --ignored --exact collection_markdown::tests::export_with_file_size_limit"])
            .arg(std::env::current_exe().unwrap())
            .env("SCRATCHPAD_TEST_MARKDOWN_DESTINATION", &*destination)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(fs::read_dir(&*destination).unwrap().count(), 0);
    }
}
