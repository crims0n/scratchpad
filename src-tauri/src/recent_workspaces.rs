// SPDX-License-Identifier: GPL-3.0-or-later

use crate::{
    pick_existing_workspace, preferences_path, read_preferences, write_preferences, Workspaces,
    WORKSPACE_PREFERENCE_WRITE,
};
use std::path::{Path, PathBuf};

const MAX_RECENT: usize = 5;

#[derive(serde::Serialize, serde::Deserialize)]
pub(crate) struct RecentWorkspace {
    pub(crate) path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) bookmark: Option<String>,
}

impl RecentWorkspace {
    pub(crate) fn new(path: &Path) -> Result<Self, String> {
        let path_string = path
            .to_str()
            .ok_or("The workspace path could not be represented as text")?;
        #[cfg(all(feature = "appstore", target_os = "macos"))]
        let bookmark = Some(crate::appstore_files::workspace_bookmark_text(path)?);
        #[cfg(not(all(feature = "appstore", target_os = "macos")))]
        let bookmark = None;
        Ok(Self {
            path: path_string.to_owned(),
            bookmark,
        })
    }

    fn authorize(&self, workspaces: &Workspaces) -> Result<PathBuf, String> {
        #[cfg(all(feature = "appstore", target_os = "macos"))]
        {
            let bookmark = self
                .bookmark
                .as_deref()
                .ok_or("Scratchpad has no saved access to this workspace.")?;
            workspaces.authorize_bookmark(bookmark)
        }
        #[cfg(not(all(feature = "appstore", target_os = "macos")))]
        workspaces.authorize(Path::new(&self.path), false)
    }
}

pub(crate) fn record(
    entries: &mut Vec<RecentWorkspace>,
    selected: RecentWorkspace,
    previous_path: Option<&str>,
) {
    entries
        .retain(|entry| entry.path != selected.path && Some(entry.path.as_str()) != previous_path);
    entries.insert(0, selected);
    entries.truncate(MAX_RECENT);
}

fn entries(preferences: &Path) -> Result<Vec<RecentWorkspace>, String> {
    let mut recent = read_preferences(preferences)?
        .and_then(|settings| settings.recent_workspaces)
        .unwrap_or_default();
    recent.truncate(MAX_RECENT);
    Ok(recent)
}

fn remove_entries(preferences: &Path, previous_path: Option<&str>) -> Result<(), String> {
    let _guard = WORKSPACE_PREFERENCE_WRITE
        .lock()
        .map_err(|error| error.to_string())?;
    let Some(mut settings) = read_preferences(preferences)? else {
        return Ok(());
    };
    let recent = settings.recent_workspaces.get_or_insert_with(Vec::new);
    recent.retain(|entry| previous_path.is_some_and(|path| path != entry.path));
    write_preferences(preferences, &settings)
}

#[tauri::command]
pub(crate) fn list_recent_workspaces(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    // Bookmark data is only used by the native access pipeline.
    Ok(entries(&preferences_path(&app)?)?
        .into_iter()
        .map(|entry| entry.path)
        .collect())
}

#[tauri::command]
pub(crate) fn clear_recent_workspaces(app: tauri::AppHandle) -> Result<(), String> {
    remove_entries(&preferences_path(&app)?, None)
}

#[tauri::command]
pub(crate) fn select_recent_workspace(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    workspaces: tauri::State<'_, Workspaces>,
    recent_path: String,
) -> Result<Option<String>, String> {
    const LOCATE: &str = "Locate…";
    const REMOVE: &str = "Remove from Recent";
    let preferences = preferences_path(&app)?;
    let Some(entry) = entries(&preferences)?
        .into_iter()
        .find(|entry| entry.path == recent_path)
    else {
        return Err("This workspace is no longer in Recent Workspaces.".into());
    };
    let error = match entry.authorize(&workspaces) {
        Ok(path) => return Ok(Some(path.to_string_lossy().into_owned())),
        Err(error) => error,
    };

    let choice = rfd::MessageDialog::new()
        .set_parent(&window)
        .set_title("Recent workspace unavailable")
        .set_description(format!("{}\n\n{error}\n\nLocate an existing workspace or remove this entry from Recent Workspaces.", entry.path))
        .set_buttons(rfd::MessageButtons::YesNoCancelCustom(LOCATE.into(), REMOVE.into(), "Cancel".into()))
        .show();
    let action = match choice {
        rfd::MessageDialogResult::Custom(ref button) => button.as_str(),
        rfd::MessageDialogResult::Yes => LOCATE,
        rfd::MessageDialogResult::No => REMOVE,
        _ => return Ok(None),
    };
    if action == LOCATE {
        return pick_existing_workspace(&window)
            .map(|path| {
                workspaces
                    .authorize(&path, false)
                    .map(|path| path.to_string_lossy().into_owned())
            })
            .transpose();
    }
    if action == REMOVE {
        remove_entries(&preferences, Some(&recent_path))?;
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{write_legacy_workspace, TestDirectory};
    use crate::{persist_workspace_preference, remember_workspace};
    use std::fs;

    fn open_from_picker(preferences: &Path, workspaces: &Workspaces, path: &Path) -> PathBuf {
        let path = workspaces.authorize(path, false).unwrap();
        let warning =
            remember_workspace(Ok(preferences.to_path_buf()), workspaces, Some(&path), None)
                .unwrap();
        assert_eq!(warning, None);
        path
    }

    fn paths(preferences: &Path) -> Vec<PathBuf> {
        entries(preferences)
            .unwrap()
            .into_iter()
            .map(|entry| PathBuf::from(entry.path))
            .collect()
    }

    #[test]
    fn history_persists_canonical_paths_deduplicates_and_keeps_five_in_mru_order() {
        let directory = TestDirectory::new("recent-workspaces-mru");
        let preferences = directory.join("preferences.json");
        let workspaces = Workspaces::default();
        let opened: Vec<_> = (0..6)
            .map(|index| {
                let path = directory.join(format!("{index}.db"));
                write_legacy_workspace(&path);
                open_from_picker(&preferences, &workspaces, &path)
            })
            .collect();
        assert_eq!(
            paths(&preferences),
            opened[1..].iter().rev().cloned().collect::<Vec<_>>()
        );

        #[cfg(unix)]
        let alias = {
            let alias = directory.join("alias.db");
            std::os::unix::fs::symlink(&opened[2], &alias).unwrap();
            alias
        };
        #[cfg(not(unix))]
        let alias = opened[2].clone();
        open_from_picker(&preferences, &workspaces, &alias);
        let expected: Vec<_> = [2, 5, 4, 3, 1]
            .into_iter()
            .map(|index| opened[index].clone())
            .collect();
        assert_eq!(paths(&preferences), expected);

        // Reopen from disk with fresh session grants. Listing never grants any file.
        let workspaces = Workspaces::default();
        let saved = entries(&preferences).unwrap();
        assert!(workspaces.open(&saved[0].path).is_err());
        let reopened = saved[0].authorize(&workspaces).unwrap();
        assert_eq!(reopened, opened[2]);
        assert!(workspaces.open(&saved[0].path).is_ok());
        assert!(workspaces.open(&saved[1].path).is_err());
    }

    #[test]
    fn selected_recent_only_grants_existing_valid_files_and_revokes_access_on_commit_or_cancel() {
        let directory = TestDirectory::new("recent-workspaces-grants");
        let preferences = directory.join("preferences.json");
        let workspaces = Workspaces::default();
        let one = directory.join("one.db");
        let two = directory.join("two.db");
        write_legacy_workspace(&one);
        write_legacy_workspace(&two);
        let one = open_from_picker(&preferences, &workspaces, &one);
        let two = open_from_picker(&preferences, &workspaces, &two);
        let saved = &entries(&preferences).unwrap()[1];

        assert!(workspaces.open(&saved.path).is_err());
        assert_eq!(saved.authorize(&workspaces).unwrap(), one);
        assert!(workspaces.open(two.to_str().unwrap()).is_ok());
        workspaces.discard_pending().unwrap();
        assert!(workspaces.open(&saved.path).is_err());
        assert_eq!(
            workspaces.current_decision().unwrap().flatten().as_ref(),
            Some(&two)
        );
        let pending = saved.authorize(&workspaces).unwrap();
        workspaces.set_current(Some(&pending)).unwrap();
        assert!(workspaces.open(two.to_str().unwrap()).is_err());
        workspaces.authorize(&two, false).unwrap();
        workspaces.set_current(Some(&two)).unwrap();

        fs::remove_file(&one).unwrap();
        assert!(saved.authorize(&workspaces).is_err());
        assert!(!one.exists());
        rusqlite::Connection::open(&one)
            .unwrap()
            .execute("CREATE TABLE inventory (name TEXT)", [])
            .unwrap();
        let before = fs::read(&one).unwrap();
        assert!(saved.authorize(&workspaces).is_err());
        assert_eq!(fs::read(&one).unwrap(), before);
        assert!(workspaces.open(two.to_str().unwrap()).is_ok());

        remove_entries(&preferences, Some(&saved.path)).unwrap();
        assert_eq!(paths(&preferences), std::slice::from_ref(&two));
        let replacement = directory.join("replacement.db");
        write_legacy_workspace(&replacement);
        let replacement = workspaces.authorize(&replacement, false).unwrap();
        assert_eq!(
            remember_workspace(
                Ok(preferences.clone()),
                &workspaces,
                Some(&replacement),
                two.to_str()
            )
            .unwrap(),
            None
        );
        assert_eq!(paths(&preferences), [replacement]);
        assert!(workspaces.open(two.to_str().unwrap()).is_err());
    }

    #[test]
    fn clearing_history_preserves_current_workspace_and_stays_empty_on_restart() {
        let directory = TestDirectory::new("recent-workspaces-clear");
        let preferences = directory.join("preferences.json");
        let workspaces = Workspaces::default();
        let path = directory.join("current.db");
        write_legacy_workspace(&path);
        let path = workspaces.authorize(&path, false).unwrap();
        workspaces.set_current(Some(&path)).unwrap();
        fs::write(&preferences, r#"{"lastWorkspace":null}"#).unwrap();
        assert!(read_preferences(&preferences)
            .unwrap()
            .unwrap()
            .recent_workspaces
            .is_none());
        persist_workspace_preference(&preferences, Some(&path), None, true).unwrap();
        assert_eq!(paths(&preferences), std::slice::from_ref(&path));
        #[cfg(all(feature = "appstore", target_os = "macos"))]
        let current_bookmark =
            fs::read(preferences.with_file_name(crate::WORKSPACE_BOOKMARK_FILE_NAME)).unwrap();

        remove_entries(&preferences, None).unwrap();
        let saved = read_preferences(&preferences).unwrap().unwrap();
        assert_eq!(saved.last_workspace.as_deref(), path.to_str());
        assert!(saved.recent_workspaces.unwrap().is_empty());
        assert!(workspaces.open(path.to_str().unwrap()).is_ok());
        persist_workspace_preference(&preferences, Some(&path), None, true).unwrap();
        assert!(paths(&preferences).is_empty());
        #[cfg(all(feature = "appstore", target_os = "macos"))]
        {
            assert!(!fs::read_to_string(&preferences)
                .unwrap()
                .contains("bookmark"));
            assert_eq!(
                fs::read(preferences.with_file_name(crate::WORKSPACE_BOOKMARK_FILE_NAME)).unwrap(),
                current_bookmark
            );
        }
    }

    #[cfg(all(feature = "appstore", target_os = "macos"))]
    #[test]
    fn unreadable_bookmark_requires_a_new_picker_grant_even_when_path_exists() {
        let directory = TestDirectory::new("recent-workspaces-bookmark");
        let path = directory.join("recent.db");
        write_legacy_workspace(&path);
        let path = dunce::canonicalize(path).unwrap();
        let workspaces = Workspaces::default();
        for bookmark in [None, Some("unreadable bookmark".into())] {
            let entry = RecentWorkspace {
                path: path.to_string_lossy().into_owned(),
                bookmark,
            };
            assert!(entry
                .authorize(&workspaces)
                .unwrap_err()
                .contains("saved access"));
            assert!(workspaces.open(&entry.path).is_err());
        }
    }
}
