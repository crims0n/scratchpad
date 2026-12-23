// SPDX-License-Identifier: GPL-3.0-or-later

use rusqlite::{Connection, OpenFlags};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub(crate) mod schema;

fn sqlite_connection(path: &Path, flags: OpenFlags) -> Result<Connection, String> {
    #[cfg(all(feature = "appstore", target_os = "macos"))]
    crate::appstore_files::allow_sqlite_sidecars(path)?;
    Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)
        .map_err(|error| error.to_string())
}

fn validate_existing_file(path: &Path) -> Result<(), String> {
    let probe = sqlite_connection(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let snapshot = probe
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    schema::validate(&snapshot)?;
    Ok(())
}

fn open_connection(path: &Path, flags: OpenFlags) -> Result<Connection, String> {
    let existing_flags = flags & !OpenFlags::SQLITE_OPEN_CREATE;
    if flags.contains(OpenFlags::SQLITE_OPEN_CREATE) {
        if let Some(connection) = create_workspace(path, existing_flags)? {
            return Ok(connection);
        }
    }
    // A path can be replaced after authorization. Check the current file
    // before SQLite opens it for writing or recovery.
    validate_existing_file(path)?;
    let connection = sqlite_connection(path, existing_flags)?;
    schema::ensure_existing(&connection)?;
    Ok(connection)
}

#[cfg(unix)]
fn create_workspace(path: &Path, flags: OpenFlags) -> Result<Option<Connection>, String> {
    use std::os::unix::fs::OpenOptionsExt;

    // Only an exclusive create may initialize an empty file. SQLite uses the
    // database's mode for Unix journal and WAL files.
    let file = match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let result = sqlite_connection(path, flags).and_then(|connection| {
        schema::initialize(&connection)?;
        Ok(Some(connection))
    });
    if result.is_err() {
        remove_empty_created_file(path, &file);
    }
    result
}

#[cfg(not(unix))]
fn create_workspace(path: &Path, flags: OpenFlags) -> Result<Option<Connection>, String> {
    // Stage the database next to its destination and publish it without
    // replacing a file that appeared since the picker returned.
    let parent = path.parent().ok_or("Workspace has no parent directory")?;
    let staged = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    let connection = sqlite_connection(staged.path(), flags)?;
    schema::initialize(&connection)?;
    drop(connection);
    match staged.persist_noclobber(path) {
        Ok(_) => sqlite_connection(path, flags).and_then(|connection| {
            schema::ensure_existing(&connection)?;
            Ok(Some(connection))
        }),
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => Ok(None),
        Err(error) => Err(error.error.to_string()),
    }
}

#[cfg(unix)]
fn remove_empty_created_file(path: &Path, file: &std::fs::File) {
    use std::os::unix::fs::MetadataExt;
    // Keep the original inode alive while checking for best-effort cleanup.
    // Discard only an observed empty original, not a replacement or note data.
    if let (Ok(original), Ok(current)) = (file.metadata(), std::fs::symlink_metadata(path)) {
        if current.is_file()
            && current.len() == 0
            && current.dev() == original.dev()
            && current.ino() == original.ino()
        {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[derive(Default)]
struct WorkspaceGrant {
    can_create: Mutex<bool>,
    #[cfg(all(feature = "appstore", target_os = "macos"))]
    _bookmark: Option<crate::appstore_files::WorkspaceBookmarkAccess>,
}

#[derive(Default)]
struct Grants {
    current: Option<PathBuf>,
    current_decided: bool,
    paths: HashMap<PathBuf, Arc<WorkspaceGrant>>,
    // Export protection outlives a read/write grant, so a stale export dialog
    // cannot overwrite a workspace after a switch or disconnect.
    protected: HashSet<PathBuf>,
}

/// Only a native choice or native preference can grant a workspace. During a
/// switch, the current workspace and one pending native choice are available.
#[derive(Default)]
pub(crate) struct Workspaces(Mutex<Grants>);

// SQLite keeps these files beside a database while it is open.
pub(crate) const SQLITE_SIDECAR_SUFFIXES: [&str; 3] = ["-journal", "-wal", "-shm"];

// Offered by the workspace dialogs. The App Store sandbox only reaches a
// workspace's sidecars for extensions declared in Info.appstore.plist, so a
// test keeps that list in step with this one.
pub(crate) const WORKSPACE_EXTENSIONS: [&str; 3] = ["db", "sqlite", "sqlite3"];

pub(crate) fn canonical_path(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("Choose an absolute workspace file path".into());
    }
    match dunce::canonicalize(path) {
        Ok(path) if path.is_file() => Ok(path),
        Ok(_) => Err("Choose a workspace file, not a directory".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if std::fs::symlink_metadata(path).is_ok_and(|entry| entry.is_symlink()) {
                return Err(
                    "Workspace link target is missing; choose the target file directly".into(),
                );
            }
            let parent = path.parent().ok_or("Workspace has no parent directory")?;
            let name = path.file_name().ok_or("Workspace has no file name")?;
            dunce::canonicalize(parent)
                .map(|parent| parent.join(name))
                .map_err(|error| format!("Could not resolve workspace directory: {error}"))
        }
        Err(error) => Err(format!("Could not resolve workspace file: {error}")),
    }
}

impl Workspaces {
    pub(crate) fn authorize(&self, path: &Path, allow_create: bool) -> Result<PathBuf, String> {
        self.authorize_with_grant(path, allow_create, WorkspaceGrant::default())
    }

    #[cfg(all(feature = "appstore", target_os = "macos"))]
    pub(crate) fn authorize_bookmark(&self, bookmark: &str) -> Result<PathBuf, String> {
        let access = crate::appstore_files::WorkspaceBookmarkAccess::open(bookmark)?;
        let path = access.path().to_path_buf();
        self.authorize_with_grant(
            &path,
            false,
            WorkspaceGrant {
                _bookmark: Some(access),
                ..WorkspaceGrant::default()
            },
        )
    }

    fn authorize_with_grant(
        &self,
        path: &Path,
        allow_create: bool,
        mut pending: WorkspaceGrant,
    ) -> Result<PathBuf, String> {
        let path = canonical_path(path)?;
        if !allow_create && !path.is_file() {
            return Err("Workspace file is missing; open it again from the Scratchpad menu".into());
        }
        let can_create = allow_create && !path.exists();
        if !can_create {
            validate_existing_file(&path)
                .map_err(|error| format!("Could not open workspace: {error}"))?;
        }
        pending.can_create = Mutex::new(can_create);
        let mut grants = self.0.lock().map_err(|error| error.to_string())?;
        let current = grants.current.clone();
        grants
            .paths
            .retain(|path, _| Some(path) == current.as_ref());
        if can_create {
            // A fresh Save choice can reauthorize a deleted current workspace.
            grants.paths.insert(path.clone(), Arc::new(pending));
        } else {
            grants
                .paths
                .entry(path.clone())
                .or_insert_with(|| Arc::new(pending));
        }
        grants.protected.insert(path.clone());
        Ok(path)
    }

    pub(crate) fn discard_pending(&self) -> Result<(), String> {
        let mut grants = self.0.lock().map_err(|error| error.to_string())?;
        let current = grants.current.clone();
        grants
            .paths
            .retain(|path, _| Some(path) == current.as_ref());
        Ok(())
    }

    /// Commit the UI's switch before persisting its preference. In particular,
    /// disconnect must revoke access even if the preference write later fails.
    pub(crate) fn set_current(&self, path: Option<&Path>) -> Result<Option<PathBuf>, String> {
        let path = path.map(canonical_path).transpose()?;
        let mut grants = self.0.lock().map_err(|error| error.to_string())?;
        if let Some(path) = &path {
            if !grants.paths.contains_key(path) {
                return Err("This workspace was not chosen in Scratchpad".into());
            }
        }
        grants
            .paths
            .retain(|candidate, _| Some(candidate) == path.as_ref());
        grants.current = path.clone();
        grants.current_decided = true;
        Ok(path)
    }

    /// None means startup has not decided yet; Some(None) means local notes.
    /// Once a switch/disconnect occurs, stale preferences must never regrant a file.
    pub(crate) fn current_decision(&self) -> Result<Option<Option<PathBuf>>, String> {
        let grants = self.0.lock().map_err(|error| error.to_string())?;
        Ok(grants.current_decided.then(|| grants.current.clone()))
    }

    pub(crate) fn ensure_export_destination(&self, path: &Path) -> Result<(), String> {
        let destination = canonical_path(path)?;
        let grants = self.0.lock().map_err(|error| error.to_string())?;
        let is_protected = grants.protected.iter().any(|database| {
            destination == *database
                || SQLITE_SIDECAR_SUFFIXES.iter().any(|suffix| {
                    let mut sidecar = database.as_os_str().to_owned();
                    sidecar.push(suffix);
                    destination.as_os_str() == sidecar
                })
        });
        if is_protected {
            Err("Choose an export file, not a workspace opened in this session".into())
        } else {
            Ok(())
        }
    }

    pub(crate) fn open(&self, path: &str) -> Result<rusqlite::Connection, String> {
        self.open_with(path, open_connection)
    }

    fn open_with(
        &self,
        path: &str,
        open: impl FnOnce(&Path, rusqlite::OpenFlags) -> Result<rusqlite::Connection, String>,
    ) -> Result<rusqlite::Connection, String> {
        let path = canonical_path(Path::new(path))?;
        let creation = self
            .0
            .lock()
            .map_err(|error| error.to_string())?
            .paths
            .get(&path)
            .cloned()
            .ok_or(
                "This workspace was not chosen in Scratchpad. Open it from the Scratchpad menu.",
            )?;
        // Only opens of this same file serialize. Other workspace commands and
        // revocation never wait on SQLite while holding the grants mutex.
        let mut can_create = creation
            .can_create
            .lock()
            .map_err(|error| error.to_string())?;
        let mut flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE;
        if *can_create {
            flags |= rusqlite::OpenFlags::SQLITE_OPEN_CREATE;
        }
        let connection =
            open(&path, flags).map_err(|error| format!("Could not open workspace: {error}"))?;
        *can_create = false;
        Ok(connection)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::write_legacy_workspace;

    fn directory() -> crate::test_support::TestDirectory {
        crate::test_support::TestDirectory::new("grants")
    }

    #[test]
    fn the_app_store_plist_declares_every_workspace_extension_and_its_sidecars() {
        let plist = include_str!("../Info.appstore.plist");
        let mut declared = Vec::new();
        let mut in_extensions = false;
        for line in plist.lines().map(str::trim) {
            match line {
                "<key>CFBundleTypeExtensions</key>" => in_extensions = true,
                "</array>" => in_extensions = false,
                _ if in_extensions => {
                    if let Some(value) = line
                        .strip_prefix("<string>")
                        .and_then(|line| line.strip_suffix("</string>"))
                    {
                        declared.push(value.to_string());
                    }
                }
                _ => {}
            }
        }
        let mut expected: Vec<String> = WORKSPACE_EXTENSIONS
            .iter()
            .flat_map(|extension| {
                std::iter::once(extension.to_string()).chain(
                    SQLITE_SIDECAR_SUFFIXES
                        .iter()
                        .map(move |suffix| format!("{extension}{suffix}")),
                )
            })
            .collect();
        declared.sort_unstable();
        expected.sort_unstable();
        assert_eq!(declared, expected);
    }

    #[cfg(all(feature = "appstore", target_os = "macos"))]
    #[test]
    fn app_store_sidecar_access_keeps_the_workspace_format_and_journal_mode() {
        let directory = directory();
        for (name, journal_mode) in [("delete.db", "delete"), ("wal.sqlite", "wal")] {
            let path = directory.join(name);
            let plain = rusqlite::Connection::open(&path).unwrap();
            let mode: String = plain
                .query_row(&format!("PRAGMA journal_mode={journal_mode}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(mode, journal_mode);
            schema::migrate(&plain).unwrap();
            plain.pragma_update(None, "user_version", 7).unwrap();
            drop(plain);

            let workspaces = Workspaces::default();
            let path = workspaces.authorize(&path, false).unwrap();
            for title in ["first", "second"] {
                workspaces
                    .open(path.to_str().unwrap())
                    .unwrap()
                    .execute(
                        "INSERT INTO notes (id, title, content, updatedAt, isTitleLocked)
                         VALUES (?1, ?1, '', 1, 0)",
                        [title],
                    )
                    .unwrap();
            }

            let plain = rusqlite::Connection::open(&path).unwrap();
            let mode: String = plain
                .query_row("PRAGMA journal_mode", [], |row| row.get(0))
                .unwrap();
            let version: i64 = plain
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .unwrap();
            let notes: i64 = plain
                .query_row("SELECT count(*) FROM notes", [], |row| row.get(0))
                .unwrap();
            assert_eq!((mode.as_str(), version, notes), (journal_mode, 7, 2));
        }
    }

    #[cfg(unix)]
    #[test]
    fn failed_open_cleanup_keeps_written_data_and_replacement_files() {
        let directory = directory();
        let path = directory.join("created.sqlite");
        let original = std::fs::File::create(&path).unwrap();
        std::fs::write(&path, "another writer's data").unwrap();
        remove_empty_created_file(&path, &original);
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "another writer's data"
        );
        std::fs::remove_file(&path).unwrap();
        std::fs::write(&path, "").unwrap();
        remove_empty_created_file(&path, &original);
        assert!(path.is_file(), "an empty replacement is not ours to remove");
    }

    #[cfg(unix)]
    #[test]
    fn new_workspaces_and_sidecars_are_private_but_existing_workspace_modes_are_preserved() {
        use std::os::unix::fs::PermissionsExt;

        for existing in [false, true] {
            for journal_mode in ["PERSIST", "WAL"] {
                let directory = directory();
                let path = directory.join("workspace.sqlite");
                let expected_mode = if existing { 0o640 } else { 0o600 };
                if existing {
                    write_legacy_workspace(&path);
                    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(expected_mode))
                        .unwrap();
                }
                let workspaces = Workspaces::default();
                workspaces.authorize(&path, !existing).unwrap();
                let connection = workspaces.open(path.to_str().unwrap()).unwrap();
                connection
                    .execute_batch(&format!(
                        "PRAGMA journal_mode={journal_mode};
                         INSERT INTO notes (id, title, content, updatedAt, isTitleLocked)
                         VALUES ('one', 'One', 'keep this note', 1, 0);"
                    ))
                    .unwrap();
                let suffixes: &[&str] = if journal_mode == "WAL" {
                    &["", "-wal", "-shm"]
                } else {
                    &["", "-journal"]
                };
                for suffix in suffixes {
                    let file = directory.join(format!("workspace.sqlite{suffix}"));
                    assert_eq!(
                        std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                        expected_mode,
                        "unexpected permissions for {}",
                        file.display()
                    );
                }
                drop(connection);
                let reopened = workspaces.open(path.to_str().unwrap()).unwrap();
                let body: String = reopened
                    .query_row("SELECT content FROM notes", [], |row| row.get(0))
                    .unwrap();
                assert_eq!(body, "keep this note");
                drop(reopened);
                std::fs::remove_dir_all(directory).unwrap();
            }
        }
    }

    #[test]
    fn a_file_appearing_after_the_native_choice_is_not_truncated_or_restricted() {
        let directory = directory();
        let path = directory.join("appeared.sqlite");
        let workspaces = Workspaces::default();
        workspaces.authorize(&path, true).unwrap();
        let external = rusqlite::Connection::open(&path).unwrap();
        schema::migrate(&external).unwrap();
        external
            .execute(
                "INSERT INTO notes (id, title, content, updatedAt, isTitleLocked)
                 VALUES ('one', 'One', 'existing note', 1, 0)",
                [],
            )
            .unwrap();
        drop(external);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
        }
        let connection = workspaces.open(path.to_str().unwrap()).unwrap();
        let body: String = connection
            .query_row("SELECT content FROM notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(body, "existing note");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o640
            );
        }
        drop(connection);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn open_and_create_choices_reject_foreign_and_empty_files_without_writing() {
        let directory = directory();
        let workspaces = Workspaces::default();
        let current = workspaces
            .authorize(&directory.join("current.db"), true)
            .unwrap();
        drop(workspaces.open(current.to_str().unwrap()).unwrap());
        workspaces.set_current(Some(&current)).unwrap();

        for (file, sql) in [
            (
                "inventory.db",
                "CREATE TABLE inventory (name TEXT); INSERT INTO inventory VALUES ('pencil');",
            ),
            ("uninitialized.db", ""),
            (
                "unrelated-notes.db",
                "CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT); PRAGMA user_version=1;",
            ),
            ("other-app.db", "PRAGMA application_id=1234;"),
            // A foreign database that an older Scratchpad already modified
            // still has its original table beside the Scratchpad ones.
            ("mixed.db", "CREATE TABLE inventory (name TEXT);"),
        ] {
            let path = directory.join(file);
            std::fs::File::create(&path).unwrap();
            let connection = Connection::open(&path).unwrap();
            if matches!(file, "mixed.db" | "other-app.db") {
                schema::migrate(&connection).unwrap();
            }
            connection.execute_batch(sql).unwrap();
            drop(connection);
            let bytes = std::fs::read(&path).unwrap();

            for allow_create in [false, true] {
                let error = workspaces.authorize(&path, allow_create).unwrap_err();
                assert!(error.contains(schema::INVALID), "{file}: {error}");
                assert!(workspaces.open(path.to_str().unwrap()).is_err());
                assert_eq!(std::fs::read(&path).unwrap(), bytes, "{file}");
            }
        }
        assert_eq!(workspaces.current_decision().unwrap(), Some(Some(current)));
    }

    #[test]
    fn create_choice_rejects_a_foreign_file_that_appears_before_the_first_open() {
        let directory = directory();
        let workspaces = Workspaces::default();
        let path = workspaces
            .authorize(&directory.join("appeared.db"), true)
            .unwrap();
        Connection::open(&path)
            .unwrap()
            .execute_batch("CREATE TABLE inventory (name TEXT);")
            .unwrap();
        let bytes = std::fs::read(&path).unwrap();
        let error = workspaces.open(path.to_str().unwrap()).unwrap_err();
        assert!(error.contains(schema::INVALID), "{error}");
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }

    #[test]
    fn unchosen_paths_and_sqlite_special_filenames_are_rejected_without_creating_files() {
        let directory = directory();
        let path = directory.join("unchosen.sqlite");
        let workspaces = Workspaces::default();
        for path in [
            path.to_str().unwrap(),
            ":memory:",
            "file:/tmp/unchosen.sqlite?mode=rwc",
            "relative.sqlite",
        ] {
            assert!(workspaces.open(path).is_err());
        }
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 0);
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn a_new_native_choice_can_be_created_once_but_a_missing_workspace_is_never_recreated() {
        let directory = directory();
        let path = directory.join("chosen.sqlite");
        let workspaces = Workspaces::default();
        assert!(workspaces.authorize(&path, false).is_err());
        workspaces.authorize(&path, true).unwrap();
        drop(workspaces.open(path.to_str().unwrap()).unwrap());
        assert!(path.is_file());
        drop(workspaces.open(path.to_str().unwrap()).unwrap());
        let connection = Connection::open(&path).unwrap();
        let application_id: i64 = connection
            .pragma_query_value(None, "application_id", |row| row.get(0))
            .unwrap();
        assert_eq!(application_id, 0x5343_5044);
        drop(connection);
        assert!(Workspaces::default().authorize(&path, false).is_ok());
        std::fs::remove_file(&path).unwrap();
        assert!(workspaces.open(path.to_str().unwrap()).is_err());
        assert!(!path.exists());
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn a_create_choice_reauthorizes_a_missing_current_workspace() {
        let directory = directory();
        let workspaces = Workspaces::default();
        let path = workspaces
            .authorize(&directory.join("current.sqlite"), true)
            .unwrap();
        let path_str = path.to_str().unwrap();
        drop(workspaces.open(path_str).unwrap());
        workspaces.set_current(Some(&path)).unwrap();
        std::fs::remove_file(&path).unwrap();

        assert!(workspaces.authorize(&path, false).is_err());
        assert!(workspaces.open(path_str).is_err());
        assert!(!path.exists());

        assert_eq!(workspaces.authorize(&path, true).unwrap(), path);
        drop(workspaces.open(path_str).unwrap());
        assert!(path.is_file());

        std::fs::remove_file(&path).unwrap();
        assert!(workspaces.open(path_str).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn switching_and_disconnecting_revoke_old_access_but_keep_export_protection() {
        let directory = directory();
        let workspaces = Workspaces::default();
        let a = workspaces
            .authorize(&directory.join("a.sqlite"), true)
            .unwrap();
        drop(workspaces.open(a.to_str().unwrap()).unwrap());
        workspaces.set_current(Some(&a)).unwrap();
        let b = workspaces
            .authorize(&directory.join("b.sqlite"), true)
            .unwrap();
        drop(workspaces.open(b.to_str().unwrap()).unwrap());
        // The current file remains writable until the switch is committed.
        assert!(workspaces.open(a.to_str().unwrap()).is_ok());
        workspaces.set_current(Some(&b)).unwrap();
        assert!(workspaces.open(a.to_str().unwrap()).is_err());
        assert!(workspaces.open(b.to_str().unwrap()).is_ok());
        workspaces.set_current(None).unwrap();
        for path in [&a, &b] {
            assert!(workspaces.open(path.to_str().unwrap()).is_err());
            assert!(workspaces.ensure_export_destination(path).is_err());
        }
        assert!(workspaces
            .ensure_export_destination(&directory.join("notes.html"))
            .is_ok());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn export_cannot_overwrite_sqlite_sidecars_of_a_protected_workspace() {
        let directory = directory();
        let workspaces = Workspaces::default();
        let path = workspaces
            .authorize(&directory.join("notes.sqlite"), true)
            .unwrap();
        drop(workspaces.open(path.to_str().unwrap()).unwrap());
        for suffix in SQLITE_SIDECAR_SUFFIXES {
            // Sidecars are protected whether or not SQLite has created them yet.
            let sidecar = directory.join(format!("notes.sqlite{suffix}"));
            assert!(workspaces.ensure_export_destination(&sidecar).is_err());
        }
        assert!(workspaces
            .ensure_export_destination(&directory.join("notes.sqlite-backup"))
            .is_ok());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_new_native_choice_replaces_an_abandoned_pending_choice() {
        let directory = directory();
        let workspaces = Workspaces::default();
        let a = workspaces
            .authorize(&directory.join("a.sqlite"), true)
            .unwrap();
        let b = workspaces
            .authorize(&directory.join("b.sqlite"), true)
            .unwrap();
        assert!(workspaces.open(a.to_str().unwrap()).is_err());
        assert!(!a.exists());
        assert!(workspaces.open(b.to_str().unwrap()).is_ok());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn opening_a_workspace_releases_the_grants_lock_and_preserves_creation_after_failure() {
        let directory = directory();
        let workspaces = Workspaces::default();
        let path = workspaces
            .authorize(&directory.join("chosen.sqlite"), true)
            .unwrap();
        let result = workspaces.open_with(path.to_str().unwrap(), |path, flags| {
            assert!(
                workspaces.0.try_lock().is_ok(),
                "SQLite opens must not hold the global grants lock"
            );
            assert!(flags.contains(rusqlite::OpenFlags::SQLITE_OPEN_CREATE));
            // Exercise real file precreation and a real SQLite open error.
            open_connection(path, flags | rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        });
        assert!(result.is_err());
        assert!(!path.exists());
        assert!(workspaces.authorize(&path, false).is_err());
        drop(workspaces.open(path.to_str().unwrap()).unwrap());
        assert!(path.is_file());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn windows_grants_accept_normal_and_verbatim_aliases_but_return_simplified_paths() {
        let directory = directory();
        let path = directory.join("workspace.sqlite");
        write_legacy_workspace(&path);
        let verbatim = std::fs::canonicalize(&path).unwrap();
        let workspaces = Workspaces::default();
        let granted = workspaces.authorize(&verbatim, false).unwrap();
        assert_eq!(granted, dunce::canonicalize(&path).unwrap());
        assert!(!granted.to_string_lossy().starts_with(r"\\?\"));
        assert!(workspaces.open(verbatim.to_str().unwrap()).is_ok());
        assert!(workspaces.ensure_export_destination(&verbatim).is_err());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_resolved_and_cannot_redirect_a_grant_to_another_file() {
        let directory = directory();
        let chosen = directory.join("chosen.sqlite");
        let other = directory.join("other.sqlite");
        let link = directory.join("link.sqlite");
        write_legacy_workspace(&chosen);
        std::fs::write(&other, "sentinel").unwrap();
        std::os::unix::fs::symlink(&chosen, &link).unwrap();
        let workspaces = Workspaces::default();
        assert_eq!(workspaces.authorize(&link, false).unwrap(), chosen);
        assert!(workspaces.open(link.to_str().unwrap()).is_ok());
        std::fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(&other, &link).unwrap();
        assert!(workspaces.open(link.to_str().unwrap()).is_err());
        assert_eq!(std::fs::read_to_string(&other).unwrap(), "sentinel");
        std::fs::remove_file(&link).unwrap();
        let missing = directory.join("missing.sqlite");
        std::os::unix::fs::symlink(&missing, &link).unwrap();
        assert!(canonical_path(&link)
            .unwrap_err()
            .contains("link target is missing"));
        assert!(workspaces.authorize(&link, true).is_err());
        assert!(!missing.exists(), "choose the intended new file directly");
        std::fs::remove_dir_all(directory).unwrap();
    }
}
