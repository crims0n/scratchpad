// SPDX-License-Identifier: GPL-3.0-or-later
use crate::file_export::{sync_directory, write_new_verified};
use std::fs;
use std::path::{Path, PathBuf};

const JOURNAL: &str = "pending-local-restore.json";

fn private_directory(directory: &Path) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))
            .map_err(|error| error.to_string())?;
    }
    if let Some(parent) = directory.parent() {
        sync_directory(parent)?;
    }
    Ok(())
}

// Checks only the envelope. Each record is skipped while parsing, so a large
// backup is never held a second time as a JSON tree.
#[derive(serde::Deserialize)]
struct BackupEnvelope {
    #[serde(rename = "schemaVersion")]
    schema_version: u64,
    kind: String,
    #[serde(rename = "collection")]
    _collection: CollectionShape,
}

#[derive(serde::Deserialize)]
struct CollectionShape {
    #[serde(rename = "notes")]
    _notes: Vec<serde::de::IgnoredAny>,
    #[serde(rename = "folders")]
    _folders: Vec<serde::de::IgnoredAny>,
    #[serde(rename = "trash")]
    _trash: Vec<serde::de::IgnoredAny>,
}

fn validate_backup(content: &str) -> Result<(), String> {
    const UNSUPPORTED: &str = "Not a supported collection backup";
    let backup: BackupEnvelope = serde_json::from_str(content).map_err(|error| {
        // Valid JSON of the wrong shape is a different file, not damage.
        if error.is_data() {
            UNSUPPORTED.to_string()
        } else {
            error.to_string()
        }
    })?;
    if backup.schema_version != 1 || backup.kind != "scratchpad-collection-backup" {
        return Err(UNSUPPORTED.into());
    }
    Ok(())
}

pub fn ensure_export_destination(
    path: &Path,
    directory: &Path,
    workspaces: &crate::workspace::Workspaces,
) -> Result<(), String> {
    workspaces.ensure_export_destination(path)?;
    let source = directory.join(JOURNAL);
    // Resolve the checkpoint through its parent so aliases still match before
    // the checkpoint file exists.
    let destination = crate::workspace::canonical_path(path)?;
    if path == source
        || crate::workspace::canonical_path(&source).is_ok_and(|source| source == destination)
    {
        return Err(
            "Choose an export file, not the open workspace or an active restore checkpoint".into(),
        );
    }
    Ok(())
}

// Never truncate an existing backup: stage, sync, verify, then replace it.
pub fn export(
    path: &Path,
    content: &str,
    directory: &Path,
    workspaces: &crate::workspace::Workspaces,
) -> Result<(), String> {
    ensure_export_destination(path, directory, workspaces)?;
    validate_backup(content)?;
    crate::file_export::export(path, content)
}

pub fn preserve(directory: &Path, content: &str) -> Result<String, String> {
    validate_backup(content)?;
    private_directory(directory)?;
    let path = directory.join(format!("collection-{}.json", uuid::Uuid::new_v4()));
    write_new_verified(&path, content)?;
    sync_directory(directory)?;
    Ok(path.to_string_lossy().into_owned())
}

fn validate_values(values: &serde_json::Value) -> Result<(), String> {
    let keys = ["scratchpad_notes", "scratchpad_folders", "scratchpad_trash"];
    let object = values.as_object().ok_or("Invalid restore checkpoint")?;
    if object.len() != keys.len()
        || keys.iter().any(|key| {
            object
                .get(*key)
                .is_none_or(|value| !value.is_null() && !value.is_string())
        })
    {
        return Err("Invalid restore checkpoint".into());
    }
    Ok(())
}

fn publish_checkpoint_with(
    directory: &Path,
    content: &str,
    stage: impl FnOnce(&Path, &str) -> Result<(), String>,
) -> Result<(), String> {
    let temporary = directory.join(format!(".local-restore-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        stage(&temporary, content)?;
        // An atomic hard link publishes the verified bytes without replacing an
        // existing checkpoint, even if another creator wins after begin's check.
        // The temporary file is on the same filesystem and is never recovery input.
        fs::hard_link(&temporary, directory.join(JOURNAL))
            .map_err(|error| format!("Could not publish restore checkpoint: {error}"))?;
        let _ = fs::remove_file(&temporary);
        // If this fails, retain the already valid checkpoint for safe recovery.
        sync_directory(directory)
    })();
    let _ = fs::remove_file(&temporary);
    result
}

pub fn begin(directory: &Path, values: serde_json::Value, content: &str) -> Result<String, String> {
    validate_values(&values)?;
    if directory.join(JOURNAL).exists() {
        return Err("An interrupted local restore must be recovered first".into());
    }
    let safety_path = preserve(directory, content)?;
    let journal =
        serde_json::json!({ "schemaVersion": 1, "values": values, "safetyPath": safety_path })
            .to_string();
    publish_checkpoint_with(directory, &journal, write_new_verified)?;
    Ok(safety_path)
}

pub fn read(directory: &Path) -> Result<Option<serde_json::Value>, String> {
    let content = match fs::read_to_string(directory.join(JOURNAL)) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let journal: serde_json::Value =
        serde_json::from_str(&content).map_err(|error| error.to_string())?;
    if journal["schemaVersion"] != 1 {
        return Err("Unsupported restore checkpoint".into());
    }
    validate_values(&journal["values"])?;
    Ok(Some(journal["values"].clone()))
}

pub fn complete(directory: &Path) -> Result<(), String> {
    fs::remove_file(directory.join(JOURNAL)).map_err(|error| error.to_string())?;
    sync_directory(directory)
}

pub fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .map(|path| path.join("collection-backups"))
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn directory() -> PathBuf {
        std::env::temp_dir().join(format!("scratchpad-backup-test-{}", uuid::Uuid::new_v4()))
    }
    fn content() -> String {
        serde_json::json!({"schemaVersion":1,"kind":"scratchpad-collection-backup",
        "collection":{"notes":[],"folders":[],"trash":[]}})
        .to_string()
    }
    fn values() -> serde_json::Value {
        serde_json::json!({"scratchpad_notes":"[]","scratchpad_folders":null,"scratchpad_trash":"[]"})
    }

    #[test]
    fn backups_are_checked_by_their_envelope() {
        assert!(validate_backup(&content()).is_ok());
        let with_records =
            serde_json::json!({"schemaVersion":1,"kind":"scratchpad-collection-backup",
            "exportedAt":"2026-12-16","collection":{"notes":[{"id":"a","content":"x"}],
            "folders":[{"id":"f"}],"trash":[],"order":{}}})
            .to_string();
        assert!(validate_backup(&with_records).is_ok());
        for unsupported in [
            r#"{"schemaVersion":2,"kind":"scratchpad-collection-backup","collection":{"notes":[],"folders":[],"trash":[]}}"#,
            r#"{"schemaVersion":"1","kind":"scratchpad-collection-backup","collection":{"notes":[],"folders":[],"trash":[]}}"#,
            r#"{"schemaVersion":1.5,"kind":"scratchpad-collection-backup","collection":{"notes":[],"folders":[],"trash":[]}}"#,
            r#"{"schemaVersion":1,"kind":"other","collection":{"notes":[],"folders":[],"trash":[]}}"#,
            r#"{"schemaVersion":1,"kind":"scratchpad-collection-backup","collection":{"notes":{},"folders":[],"trash":[]}}"#,
            r#"{"schemaVersion":1,"kind":"scratchpad-collection-backup","collection":{"notes":[],"folders":[]}}"#,
            r#"{"schemaVersion":1,"kind":"scratchpad-collection-backup","collection":[]}"#,
            r#"{"schemaVersion":1,"kind":"scratchpad-collection-backup"}"#,
            "[]",
            "null",
        ] {
            assert_eq!(
                validate_backup(unsupported).unwrap_err(),
                "Not a supported collection backup",
                "{unsupported}"
            );
        }
        let truncated = &content()[..20];
        assert_ne!(
            validate_backup(truncated).unwrap_err(),
            "Not a supported collection backup"
        );
    }

    #[test]
    fn checkpoint_survives_restart_and_cannot_be_overwritten() {
        let dir = directory();
        assert!(read(&dir).unwrap().is_none());
        let safety = begin(&dir, values(), &content()).unwrap();
        assert_eq!(fs::read_to_string(&safety).unwrap(), content());
        assert_eq!(read(&dir).unwrap(), Some(values()));
        assert!(begin(&dir, values(), &content()).is_err());
        complete(&dir).unwrap();
        assert!(read(&dir).unwrap().is_none());
        assert!(Path::new(&safety).exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn incomplete_checkpoint_staging_never_publishes_or_blocks_retry() {
        for partial in ["{ partial", ""] {
            let dir = directory();
            fs::create_dir_all(&dir).unwrap();
            let result = publish_checkpoint_with(&dir, "unused", |path, _| {
                fs::write(path, partial).unwrap();
                Err("simulated disk-full, sync, or verification failure".into())
            });
            assert!(result.is_err());
            assert!(!dir.join(JOURNAL).exists());
            assert!(read(&dir).unwrap().is_none());
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
            // Once storage is available, retry succeeds without manual cleanup.
            begin(&dir, values(), &content()).unwrap();
            assert_eq!(read(&dir).unwrap(), Some(values()));
            complete(&dir).unwrap();
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn abandoned_temporary_checkpoint_is_not_recovery_input() {
        let dir = directory();
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(".local-restore-abandoned.tmp"), "{ partial").unwrap();
        assert!(read(&dir).unwrap().is_none());
        begin(&dir, values(), &content()).unwrap();
        assert_eq!(read(&dir).unwrap(), Some(values()));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn checkpoint_publication_never_overwrites_a_racing_checkpoint() {
        let dir = directory();
        fs::create_dir_all(&dir).unwrap();
        let original = serde_json::json!({ "schemaVersion": 1, "values": values() }).to_string();
        let replacement = serde_json::json!({ "schemaVersion": 1, "values": {
            "scratchpad_notes": "replacement", "scratchpad_folders": null, "scratchpad_trash": null } }).to_string();
        let result = publish_checkpoint_with(&dir, &replacement, |path, content| {
            write_new_verified(path, content)?;
            fs::write(dir.join(JOURNAL), &original).unwrap();
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(dir.join(JOURNAL)).unwrap(), original);
        assert_eq!(read(&dir).unwrap(), Some(values()));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn bad_checkpoint_and_failed_exports_do_not_replace_existing_data() {
        let dir = directory();
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(JOURNAL), "{ truncated").unwrap();
        assert!(read(&dir).is_err());
        assert!(begin(&dir, values(), &content()).is_err());
        let target = dir.join("backup.json");
        fs::write(&target, "existing").unwrap();
        let workspaces = crate::workspace::Workspaces::default();
        assert!(export(&target, "{}", &dir, &workspaces).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "existing");
        export(&target, &content(), &dir, &workspaces).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), content());
        assert!(export(
            &dir.join("missing/backup.json"),
            &content(),
            &dir,
            &workspaces
        )
        .is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn safety_copies_preserve_collections_larger_than_the_webview_quota() {
        let dir = directory();
        let content = serde_json::json!({ "schemaVersion": 1, "kind": "scratchpad-collection-backup",
            "createdAt": "2026-10-01T00:00:00Z", "collection": { "notes": [{ "id": "large",
                "title": "Large", "content": "x".repeat(6_000_000), "updatedAt": 1,
                "isPinned": false, "isTitleLocked": true, "folderId": null }], "folders": [], "trash": [] } }).to_string();
        let path = preserve(&dir, &content).unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), content);
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn export_cannot_overwrite_a_missing_restore_checkpoint_through_an_alias() {
        let dir = directory();
        fs::create_dir_all(&dir).unwrap();
        let alias = dir.with_extension("alias");
        std::os::unix::fs::symlink(&dir, &alias).unwrap();
        let workspaces = crate::workspace::Workspaces::default();
        assert!(!dir.join(JOURNAL).exists());
        assert!(ensure_export_destination(&alias.join(JOURNAL), &dir, &workspaces).is_err());
        assert!(ensure_export_destination(&dir.join(JOURNAL), &alias, &workspaces).is_err());
        assert!(ensure_export_destination(&alias.join("backup.json"), &dir, &workspaces).is_ok());
        fs::remove_file(alias).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn export_cannot_overwrite_the_open_workspace_or_restore_checkpoint() {
        let dir = directory();
        fs::create_dir_all(&dir).unwrap();
        let workspace = dir.join("workspace.db");
        crate::test_support::write_legacy_workspace(&workspace);
        let original = fs::read(&workspace).unwrap();
        fs::write(dir.join(JOURNAL), "original checkpoint").unwrap();
        let workspaces = crate::workspace::Workspaces::default();
        workspaces.authorize(&workspace, false).unwrap();
        assert!(ensure_export_destination(&workspace, &dir, &workspaces).is_err());
        assert!(ensure_export_destination(&dir.join("./workspace.db"), &dir, &workspaces).is_err());
        assert!(ensure_export_destination(&dir.join(JOURNAL), &dir, &workspaces).is_err());
        assert!(ensure_export_destination(&dir.join("backup.json"), &dir, &workspaces).is_ok());
        assert_eq!(fs::read(workspace).unwrap(), original);
        assert_eq!(
            fs::read_to_string(dir.join(JOURNAL)).unwrap(),
            "original checkpoint"
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn safety_copies_and_journals_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = directory();
        let safety = begin(&dir, values(), &content()).unwrap();
        for path in [Path::new(&safety), &dir.join(JOURNAL)] {
            assert_eq!(
                fs::metadata(path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert_eq!(
            fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
            0o700
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
