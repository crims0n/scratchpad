// SPDX-License-Identifier: GPL-3.0-or-later

use std::fs;
use std::io::Read;
use std::path::Path;

// A single note or theme larger than this would make the editor unusable.
// Documented in README.md (Importing text files); keep them in sync.
pub(crate) const MAX_IMPORT_BYTES: u64 = 32 * 1024 * 1024;
// A collection backup holds every note, folder, and trash entry. Documented in
// README.md (Collection backup and restore).
pub(crate) const MAX_BACKUP_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Debug, PartialEq)]
pub(crate) enum ReadTextError {
    NotText,
    Other(String),
}

impl std::fmt::Display for ReadTextError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ReadTextError::NotText => formatter.write_str("The file is not valid UTF-8 text"),
            ReadTextError::Other(message) => formatter.write_str(message),
        }
    }
}

fn size_label(bytes: u64) -> String {
    format!("{} MB", bytes / (1024 * 1024))
}

// Reads a regular UTF-8 file of at most `max_bytes`. Only invalid text is
// reported as such; missing files, denied access, and other I/O errors keep
// their own message.
pub(crate) fn read_text_file(path: &Path, max_bytes: u64) -> Result<String, ReadTextError> {
    // Check file type before opening: Windows refuses File::open on a folder
    // with Access Denied, and Unix blocks opening a FIFO without a writer.
    let preflight = fs::metadata(path)
        .map_err(|error| ReadTextError::Other(format!("Could not open the file: {error}")))?;
    if !preflight.is_file() {
        return Err(ReadTextError::Other(
            "Choose a file, not a folder or device".into(),
        ));
    }
    let file = fs::File::open(path)
        .map_err(|error| ReadTextError::Other(format!("Could not open the file: {error}")))?;
    let metadata = file
        .metadata()
        .map_err(|error| ReadTextError::Other(format!("Could not read the file: {error}")))?;
    if !metadata.is_file() {
        return Err(ReadTextError::Other(
            "Choose a file, not a folder or device".into(),
        ));
    }
    let too_large = || {
        ReadTextError::Other(format!(
            "The file is larger than the {} limit",
            size_label(max_bytes)
        ))
    };
    if metadata.len() > max_bytes {
        return Err(too_large());
    }
    // Bound the read as well, in case the file grows after the size check.
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| ReadTextError::Other(format!("Could not read the file: {error}")))?;
    if bytes.len() as u64 > max_bytes {
        return Err(too_large());
    }
    String::from_utf8(bytes).map_err(|_| ReadTextError::NotText)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_text_and_separates_invalid_text_from_other_failures() {
        let directory =
            std::env::temp_dir().join(format!("scratchpad-import-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let text = directory.join("note.md");
        fs::write(&text, "Résumé 日本語").unwrap();
        assert_eq!(read_text_file(&text, 1024).unwrap(), "Résumé 日本語");

        let binary = directory.join("image.png");
        fs::write(&binary, [0x89, b'P', b'N', b'G', 0xff, 0x00]).unwrap();
        assert_eq!(read_text_file(&binary, 1024), Err(ReadTextError::NotText));

        let missing = read_text_file(&directory.join("missing.md"), 1024).unwrap_err();
        assert!(
            matches!(&missing, ReadTextError::Other(message) if message.starts_with("Could not open"))
        );

        let folder = read_text_file(&directory, 1024).unwrap_err();
        assert_eq!(
            folder,
            ReadTextError::Other("Choose a file, not a folder or device".into())
        );

        let large = directory.join("large.txt");
        fs::write(&large, "x".repeat(2 * 1024 * 1024 + 1)).unwrap();
        let error = read_text_file(&large, 2 * 1024 * 1024).unwrap_err();
        assert_eq!(error.to_string(), "The file is larger than the 2 MB limit");
        assert_eq!(
            read_text_file(&large, 3 * 1024 * 1024).unwrap().len(),
            2 * 1024 * 1024 + 1
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let fifo = directory.join("pipe.txt");
            if std::process::Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .is_ok_and(|status| status.success())
            {
                assert_eq!(
                    read_text_file(&fifo, 1024),
                    Err(ReadTextError::Other(
                        "Choose a file, not a folder or device".into()
                    ))
                );
            }
            let locked = directory.join("locked.md");
            fs::write(&locked, "secret").unwrap();
            fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
            // Root can read anything, so only check when access is really denied.
            if fs::read(&locked).is_err() {
                assert!(matches!(
                    read_text_file(&locked, 1024),
                    Err(ReadTextError::Other(_))
                ));
            }
        }
        fs::remove_dir_all(directory).unwrap();
    }
}
