// SPDX-License-Identifier: GPL-3.0-or-later

use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass};
use objc2_foundation::{
    NSData, NSError, NSFileCoordinator, NSFileCoordinatorWritingOptions, NSFileManager,
    NSFilePresenter, NSOperationQueue, NSSearchPathDirectory, NSSearchPathDomainMask, NSString,
    NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions, NSURL,
};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::Mutex;

use crate::workspace::{SQLITE_SIDECAR_SUFFIXES, WORKSPACE_EXTENSIONS};

// App Sandbox grants only the file the user chose, so its folder cannot hold a
// staging file. Foundation creates this unique directory on the destination's
// volume, where a rename stays atomic. The caller removes it when finished.
pub(crate) fn item_replacement_directory(destination: &Path) -> Result<PathBuf, String> {
    const UNAVAILABLE: &str = "Could not prepare a temporary export location";
    let parent = destination.parent().ok_or("Export path has no parent")?;
    let parent = parent.to_str().ok_or(UNAVAILABLE)?;
    autoreleasepool(|_| {
        let parent = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(parent), true);
        let directory = NSFileManager::defaultManager()
            .URLForDirectory_inDomain_appropriateForURL_create_error(
                NSSearchPathDirectory::ItemReplacementDirectory,
                NSSearchPathDomainMask::UserDomainMask,
                Some(&parent),
                true,
            )
            .map_err(|error| format!("{UNAVAILABLE}: {}", error.localizedDescription()))?;
        directory
            .path()
            .map(|path| PathBuf::from(path.to_string()))
            .ok_or_else(|| UNAVAILABLE.to_string())
    })
}

struct PresentedItem {
    database: Retained<NSURL>,
    sidecar: Retained<NSURL>,
    queue: Retained<NSOperationQueue>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "ScratchpadSqliteSidecarPresenter"]
    #[ivars = PresentedItem]
    struct SidecarPresenter;

    unsafe impl NSObjectProtocol for SidecarPresenter {}

    unsafe impl NSFilePresenter for SidecarPresenter {
        #[unsafe(method_id(primaryPresentedItemURL))]
        fn primary_presented_item_url(&self) -> Option<Retained<NSURL>> {
            Some(self.ivars().database.clone())
        }

        #[unsafe(method_id(presentedItemURL))]
        fn presented_item_url(&self) -> Option<Retained<NSURL>> {
            Some(self.ivars().sidecar.clone())
        }

        #[unsafe(method_id(presentedItemOperationQueue))]
        fn presented_item_operation_queue(&self) -> Retained<NSOperationQueue> {
            self.ivars().queue.clone()
        }
    }
);

static PRESENTED_DATABASES: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

// App Sandbox also denies SQLite's journal and WAL files beside a chosen
// workspace. A presenter for each one, plus one coordinated write, extends the
// grant to that sidecar for the rest of the process, so SQLite's own file calls
// need no further coordination. This relies on NSIsRelatedItemType in
// Info.appstore.plist. A grant cannot be narrowed later, so presenters stay
// registered, and each database registers only once.
pub(crate) fn allow_sqlite_sidecars(database: &Path) -> Result<(), String> {
    const UNAVAILABLE: &str = "Could not prepare workspace access";
    let supported = database
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            WORKSPACE_EXTENSIONS
                .iter()
                .any(|supported| extension.eq_ignore_ascii_case(supported))
        });
    if !supported {
        // The sandbox would refuse the sidecars with no useful explanation.
        return Err(format!(
            "Workspaces in the App Store version must end in .{}",
            WORKSPACE_EXTENSIONS.join(", .")
        ));
    }
    let path = database.to_str().ok_or(UNAVAILABLE)?;
    let mut presented = PRESENTED_DATABASES
        .lock()
        .map_err(|error| error.to_string())?;
    let presented = presented.get_or_insert_with(HashSet::new);
    if presented.contains(database) {
        return Ok(());
    }
    autoreleasepool(|_| {
        let database_url = NSURL::fileURLWithPath(&NSString::from_str(path));
        let mut registered: Vec<Retained<SidecarPresenter>> = Vec::new();
        for suffix in SQLITE_SIDECAR_SUFFIXES {
            let sidecar = NSString::from_str(&format!("{path}{suffix}"));
            let presenter = SidecarPresenter::alloc().set_ivars(PresentedItem {
                database: database_url.clone(),
                sidecar: NSURL::fileURLWithPath(&sidecar),
                queue: NSOperationQueue::new(),
            });
            // SAFETY: NSObject's init takes no arguments and the ivars are set.
            let presenter: Retained<SidecarPresenter> =
                unsafe { msg_send![super(presenter), init] };
            let protocol = ProtocolObject::<dyn NSFilePresenter>::from_ref(&*presenter);
            let accessor = RcBlock::new(|_: NonNull<NSURL>| {});
            let mut error: Option<Retained<NSError>> = None;
            NSFileCoordinator::addFilePresenter(protocol);
            NSFileCoordinator::initWithFilePresenter(NSFileCoordinator::alloc(), Some(protocol))
                .coordinateWritingItemAtURL_options_error_byAccessor(
                    &presenter.ivars().sidecar,
                    NSFileCoordinatorWritingOptions::empty(),
                    Some(&mut error),
                    &accessor,
                );
            registered.push(presenter);
            if error.is_some() {
                // Unregister this attempt's presenters so a retry starts clean
                // instead of stacking duplicate registrations and queues.
                for presenter in &registered {
                    let protocol = ProtocolObject::<dyn NSFilePresenter>::from_ref(&**presenter);
                    NSFileCoordinator::removeFilePresenter(protocol);
                }
                return Err(UNAVAILABLE.to_string());
            }
        }
        // File coordination keeps using registered presenters for the rest of
        // the process, so keep them alive only once every sidecar succeeded.
        for presenter in registered {
            std::mem::forget(presenter);
        }
        Ok(())
    })?;
    presented.insert(database.to_path_buf());
    Ok(())
}

fn create_workspace_bookmark(workspace: &Path) -> Result<Vec<u8>, String> {
    const UNAVAILABLE: &str = "Could not remember access to this workspace";
    let path = workspace.to_str().ok_or(UNAVAILABLE)?;
    autoreleasepool(|_| {
        NSURL::fileURLWithPath(&NSString::from_str(path))
            .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                NSURLBookmarkCreationOptions::WithSecurityScope,
                None,
                None,
            )
            .map(|bookmark| bookmark.to_vec())
            .map_err(|_| UNAVAILABLE.to_string())
    })
}

fn encode_bookmark(data: &[u8]) -> String {
    data.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn decode_bookmark(text: &str) -> Option<Vec<u8>> {
    (0..text.len())
        .step_by(2)
        .map(|start| u8::from_str_radix(text.get(start..start + 2)?, 16).ok())
        .collect()
}

pub(crate) fn workspace_bookmark_text(workspace: &Path) -> Result<String, String> {
    create_workspace_bookmark(workspace).map(|data| encode_bookmark(&data))
}

fn resolve_bookmark(text: &str) -> Option<(Retained<NSURL>, bool)> {
    let data = decode_bookmark(text)?;
    let mut stale = Bool::NO;
    // SAFETY: `stale` outlives the call, and resolving only reads the data.
    let url = unsafe {
        NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
            &NSData::with_bytes(&data),
            NSURLBookmarkResolutionOptions::WithSecurityScope
                | NSURLBookmarkResolutionOptions::WithoutUI,
            None,
            &mut stale,
        )
    }
    .ok()?;
    Some((url, stale.as_bool()))
}

pub(crate) struct WorkspaceBookmarkAccess {
    url: Retained<NSURL>,
    path: PathBuf,
}

impl WorkspaceBookmarkAccess {
    pub(crate) fn open(bookmark: &str) -> Result<Self, String> {
        const UNAVAILABLE: &str = "Scratchpad no longer has saved access to this workspace.";
        autoreleasepool(|_| {
            let (url, stale) = resolve_bookmark(bookmark).ok_or(UNAVAILABLE)?;
            if stale {
                return Err("The saved access to this workspace is out of date.".into());
            }
            let path = PathBuf::from(url.path().ok_or(UNAVAILABLE)?.to_string());
            // SAFETY: This URL just resolved with security scope. Drop ends the
            // access once when the pending or current native grant is released.
            if !unsafe { url.startAccessingSecurityScopedResource() } {
                return Err(UNAVAILABLE.into());
            }
            Ok(Self { url, path })
        })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for WorkspaceBookmarkAccess {
    fn drop(&mut self) {
        // SAFETY: Every instance owns one successful start on this URL.
        unsafe { self.url.stopAccessingSecurityScopedResource() };
    }
}

// A path alone cannot regain sandbox access after a relaunch. The bookmark
// lives beside the preferences, so the shared preferences format is unchanged.
// It is the only way back to the workspace, so it is replaced atomically.
pub(crate) fn save_workspace_bookmark(
    bookmark: &Path,
    workspace: Option<&Path>,
) -> Result<(), String> {
    let text = workspace.map(workspace_bookmark_text).transpose()?;
    write_workspace_bookmark(bookmark, text.as_deref())
}

pub(crate) fn write_workspace_bookmark(bookmark: &Path, text: Option<&str>) -> Result<(), String> {
    match text {
        Some(text) => crate::file_export::export(bookmark, text),
        None => match fs::remove_file(bookmark) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
            _ => Ok(()),
        },
    }
}

// Returns the workspace's current path with access restored for the rest of
// the process, or None so the caller falls back to its saved path. Access is
// never released, matching the sidecar presenters that depend on it.
pub(crate) fn restore_workspace_bookmark(bookmark: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(bookmark).ok()?;
    let (path, stale) = autoreleasepool(|_| {
        let (url, stale) = resolve_bookmark(&text)?;
        // SAFETY: the URL was just resolved and is not used by another thread.
        if !unsafe { url.startAccessingSecurityScopedResource() } {
            return None;
        }
        Some((PathBuf::from(url.path()?.to_string()), stale))
    })?;
    if stale {
        // Access is already restored, and a failed refresh keeps the previous
        // bookmark, so the next launch can try again.
        let _ = save_workspace_bookmark(bookmark, Some(&path));
    }
    Some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Run by the test below in a child process with a one-block file size limit.
    #[test]
    #[ignore = "helper for failed_bookmark_refresh_keeps_the_previous_bookmark"]
    fn restore_bookmark_with_a_file_size_limit() {
        let bookmark = std::env::var_os("SCRATCHPAD_TEST_BOOKMARK").unwrap();
        assert!(restore_workspace_bookmark(Path::new(&bookmark)).is_some());
    }

    #[test]
    fn replacement_directories_are_created_on_the_destination_volume() {
        let directory = crate::test_support::TestDirectory::new("replacement-directory");
        let destination = directory.join("export.txt");
        let staging = item_replacement_directory(&destination).unwrap();
        assert!(staging.is_dir());
        assert_ne!(staging, *directory);
        fs::remove_dir_all(staging).unwrap();
    }

    #[test]
    fn failed_bookmark_refresh_keeps_the_previous_bookmark() {
        let directory = crate::test_support::TestDirectory::new("bookmark-refresh");
        let bookmark = directory.join("workspace.bookmark");
        let workspace = directory.join("workspace.db");
        fs::write(&workspace, "workspace").unwrap();
        let workspace = fs::canonicalize(workspace).unwrap();
        save_workspace_bookmark(&bookmark, Some(&workspace)).unwrap();
        let moved = workspace.with_file_name("moved.db");
        fs::rename(&workspace, &moved).unwrap();
        let saved = fs::read(&bookmark).unwrap();
        assert!(saved.len() > 512);

        // Ignoring SIGXFSZ turns the limit into an ordinary failed write.
        let status = std::process::Command::new("/bin/sh")
            .args([
                "-c",
                "trap '' XFSZ; ulimit -f 1; exec \"$0\" --ignored --exact \
                 appstore_files::tests::restore_bookmark_with_a_file_size_limit",
            ])
            .arg(std::env::current_exe().unwrap())
            .env("SCRATCHPAD_TEST_BOOKMARK", &bookmark)
            .status()
            .unwrap();
        assert!(status.success());

        assert_eq!(fs::read(&bookmark).unwrap(), saved);
        assert_eq!(restore_workspace_bookmark(&bookmark), Some(moved));
    }

    #[test]
    fn workspace_bookmarks_follow_a_moved_file_and_are_removed_with_the_workspace() {
        let directory = crate::test_support::TestDirectory::new("bookmark");
        let bookmark = directory.join("workspace.bookmark");
        let workspace = directory.join("workspace.db");
        fs::write(&workspace, "workspace").unwrap();
        let workspace = fs::canonicalize(workspace).unwrap();

        assert_eq!(restore_workspace_bookmark(&bookmark), None);
        save_workspace_bookmark(&bookmark, Some(&workspace)).unwrap();
        assert_eq!(
            restore_workspace_bookmark(&bookmark).as_ref(),
            Some(&workspace)
        );

        let moved = workspace.with_file_name("moved.db");
        fs::rename(&workspace, &moved).unwrap();
        assert_eq!(restore_workspace_bookmark(&bookmark).as_ref(), Some(&moved));

        fs::write(&bookmark, "not a bookmark").unwrap();
        assert_eq!(restore_workspace_bookmark(&bookmark), None);

        save_workspace_bookmark(&bookmark, None).unwrap();
        assert!(!bookmark.exists());
        save_workspace_bookmark(&bookmark, None).unwrap();
    }
}
