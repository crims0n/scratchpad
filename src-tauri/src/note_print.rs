// SPDX-License-Identifier: GPL-3.0-or-later

use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub(crate) const PRINT_WINDOW: &str = "note-print";

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintNote {
    title: String,
    content: String,
    syntax_highlighting: bool,
}

struct Snapshot {
    note: PrintNote,
    generation: u64,
    // True from the moment a window is requested until build() returns, when
    // no window with the print label may exist yet.
    opening: bool,
}

#[derive(Default)]
struct Slot {
    snapshot: Option<Snapshot>,
    generation: u64,
    // The snapshot whose window build() returned. Tauri unregisters a window
    // before its Destroyed handlers run, so a new snapshot can start in that
    // gap; the old window's event must not then clear the new one.
    live_window: Option<u64>,
}

// A single immutable snapshot, kept only in memory until the print window is
// destroyed. No note, workspace, backup, or temporary file is written.
#[derive(Default)]
pub struct PrintState(Mutex<Slot>);

#[derive(Debug, PartialEq)]
enum BeginError {
    AlreadyOpen,
}

impl PrintState {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Slot>, String> {
        self.0.lock().map_err(|error| error.to_string())
    }

    // Claims the slot for a new window. A finished snapshot whose window no
    // longer exists is stale (its Destroyed event was missed) and is replaced
    // instead of blocking printing for the rest of the session.
    fn begin(
        &self,
        note: PrintNote,
        window_exists: bool,
    ) -> Result<Result<u64, BeginError>, String> {
        let mut slot = self.lock()?;
        if let Some(existing) = &slot.snapshot {
            if existing.opening || window_exists {
                return Ok(Err(BeginError::AlreadyOpen));
            }
        }
        slot.generation += 1;
        let generation = slot.generation;
        slot.snapshot = Some(Snapshot {
            note,
            generation,
            opening: true,
        });
        Ok(Ok(generation))
    }

    // Only the attempt that made a snapshot may settle it, and a window that
    // was already destroyed is never brought back.
    fn finish(&self, generation: u64, built: bool) -> Result<(), String> {
        let mut slot = self.lock()?;
        if slot.snapshot.as_ref().map(|s| s.generation) == Some(generation) {
            if built {
                if let Some(snapshot) = slot.snapshot.as_mut() {
                    snapshot.opening = false;
                }
                slot.live_window = Some(generation);
            } else {
                slot.snapshot = None;
            }
        }
        Ok(())
    }

    // Clears the destroyed window's snapshot, or one still opening (its window
    // can close before build() returns), but never a newer snapshot.
    fn window_destroyed(&self) {
        // A poisoned lock still holds data that must not outlive the window.
        let mut slot = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let live = slot.live_window.take();
        let current = slot.snapshot.as_ref().map(|s| s.generation);
        if live.is_none() || current == live {
            slot.snapshot = None;
        }
    }

    fn note(&self) -> Result<Option<PrintNote>, String> {
        Ok(self.lock()?.snapshot.as_ref().map(|s| s.note.clone()))
    }
}

pub(crate) fn print_window_destroyed<R: tauri::Runtime>(app: &AppHandle<R>) {
    app.state::<PrintState>().window_destroyed();
}

fn require_window(actual: &str, expected: &str) -> Result<(), String> {
    if actual == expected {
        Ok(())
    } else {
        Err("This print command is not available in this window".into())
    }
}

fn is_print_navigation_allowed(url: &tauri::Url) -> bool {
    crate::is_local_app_origin(url) && url.path() == "/note-print.html"
}

#[tauri::command]
pub async fn open_note_print(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    content: String,
    syntax_highlighting: bool,
) -> Result<(), String> {
    require_window(window.label(), "main")?;
    let note = PrintNote {
        title,
        content,
        syntax_highlighting,
    };
    let existing = app.get_webview_window(PRINT_WINDOW);
    let state = app.state::<PrintState>();
    let generation = match state.begin(note, existing.is_some())? {
        Ok(generation) => generation,
        Err(BeginError::AlreadyOpen) => {
            if let Some(existing) = existing {
                let _ = existing.set_focus();
            }
            return Err("Close the existing print window before preparing another note".into());
        }
    };
    let print_window = WebviewWindowBuilder::new(
        &app,
        PRINT_WINDOW,
        WebviewUrl::App("note-print.html".into()),
    )
    .title("Print Note — Scratchpad")
    .inner_size(800.0, 700.0)
    // The preview is not a browser: note links must never navigate it away
    // from the packaged page or grant an external origin native commands.
    .on_navigation(is_print_navigation_allowed)
    .build();
    // The window's Destroyed event clears the snapshot in lib.rs's app-wide
    // handler, which covers a window closed before build() even returns.
    state.finish(generation, print_window.is_ok())?;
    print_window.map(|_| ()).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_print_note<R: tauri::Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
) -> Result<PrintNote, String> {
    require_window(window.label(), PRINT_WINDOW)?;
    app.state::<PrintState>()
        .note()?
        .ok_or_else(|| "No note has been prepared for printing".into())
}

#[tauri::command]
pub fn print_note_native(window: WebviewWindow) -> Result<(), String> {
    require_window(window.label(), PRINT_WINDOW)?;
    // The locked Wry version uses AppKit on macOS, WebKit PrintOperation on
    // Linux, and window.print() in WebView2 on Windows. This is the note-only
    // top-level webview, not the editor or an embedded frame.
    window.print().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn close_note_print<R: tauri::Runtime>(window: WebviewWindow<R>) -> Result<(), String> {
    require_window(window.label(), PRINT_WINDOW)?;
    window.close().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn print_commands_are_restricted_to_their_own_windows() {
        assert!(require_window("main", "main").is_ok());
        assert!(require_window(PRINT_WINDOW, PRINT_WINDOW).is_ok());
        assert!(require_window("main", PRINT_WINDOW).is_err());
        assert!(require_window(PRINT_WINDOW, "main").is_err());
        assert!(require_window("external", PRINT_WINDOW).is_err());
    }

    #[test]
    fn print_preview_navigation_stays_on_its_packaged_page() {
        for url in [
            "tauri://localhost/note-print.html",
            "http://tauri.localhost/note-print.html",
            "https://tauri.localhost/note-print.html#heading",
        ] {
            assert!(is_print_navigation_allowed(&url.parse().unwrap()));
        }
        for url in [
            "https://example.com/note-print.html",
            "https://tauri.localhost.example.com/note-print.html",
            "http://localhost/note-print.html",
            "file:///note-print.html",
            "tauri://localhost/index.html",
            "https://tauri.localhost/",
            "tauri://user@localhost/note-print.html",
            "https://user:secret@tauri.localhost/note-print.html",
            "http://tauri.localhost:1234/note-print.html",
        ] {
            assert!(!is_print_navigation_allowed(&url.parse().unwrap()), "{url}");
        }
    }

    fn note(title: &str) -> PrintNote {
        PrintNote {
            title: title.into(),
            content: String::new(),
            syntax_highlighting: true,
        }
    }

    fn title(state: &PrintState) -> Option<String> {
        state.note().unwrap().map(|note| note.title)
    }

    #[test]
    fn an_open_or_opening_print_window_blocks_another_note() {
        let state = PrintState::default();
        let first = state.begin(note("first"), false).unwrap().unwrap();
        // Still building: no window exists yet, but the slot is not stale.
        assert_eq!(
            state.begin(note("second"), false).unwrap(),
            Err(BeginError::AlreadyOpen)
        );
        state.finish(first, true).unwrap();
        assert_eq!(
            state.begin(note("second"), true).unwrap(),
            Err(BeginError::AlreadyOpen)
        );
        assert_eq!(title(&state).as_deref(), Some("first"));
        state.window_destroyed();
        assert!(state.begin(note("second"), false).unwrap().is_ok());
        assert_eq!(title(&state).as_deref(), Some("second"));
    }

    #[test]
    fn a_snapshot_whose_window_is_gone_does_not_block_printing() {
        let state = PrintState::default();
        let first = state.begin(note("first"), false).unwrap().unwrap();
        state.finish(first, true).unwrap();
        // The Destroyed event was missed: no window, but a settled snapshot.
        assert!(state.begin(note("second"), false).unwrap().is_ok());
        assert_eq!(title(&state).as_deref(), Some("second"));
    }

    #[test]
    fn a_print_started_while_the_old_window_unregisters_survives_its_destroy_event() {
        let state = PrintState::default();
        let first = state.begin(note("first"), false).unwrap().unwrap();
        state.finish(first, true).unwrap();
        // Tauri has unregistered the old window but not yet run its handlers.
        let second = state.begin(note("second"), false).unwrap().unwrap();
        state.window_destroyed();
        assert_eq!(title(&state).as_deref(), Some("second"));
        state.finish(second, true).unwrap();
        state.window_destroyed();
        assert_eq!(title(&state), None);
    }

    #[test]
    fn a_window_destroyed_before_build_returns_stays_cleared() {
        let state = PrintState::default();
        let first = state.begin(note("first"), false).unwrap().unwrap();
        state.window_destroyed();
        state.finish(first, true).unwrap();
        assert_eq!(title(&state), None);
        assert!(state.begin(note("second"), false).unwrap().is_ok());
    }

    #[test]
    fn a_late_result_from_an_earlier_window_leaves_the_current_one_alone() {
        let state = PrintState::default();
        let first = state.begin(note("first"), false).unwrap().unwrap();
        state.window_destroyed();
        let second = state.begin(note("second"), false).unwrap().unwrap();
        state.finish(first, false).unwrap();
        assert_eq!(title(&state).as_deref(), Some("second"));
        // The second attempt is still opening, so a third must wait.
        assert_eq!(
            state.begin(note("third"), false).unwrap(),
            Err(BeginError::AlreadyOpen)
        );
        state.finish(second, false).unwrap();
        assert_eq!(title(&state), None);
    }

    #[test]
    fn print_snapshot_retains_markdown_as_data_and_serializes_the_highlighting_preference() {
        let note = PrintNote {
            title: "Résumé <notes>".into(),
            content: "# Note\n\n<script>untrusted</script>".into(),
            syntax_highlighting: false,
        };
        let value = serde_json::to_value(note).unwrap();
        assert_eq!(value["title"], "Résumé <notes>");
        assert_eq!(value["content"], "# Note\n\n<script>untrusted</script>");
        assert_eq!(value["syntaxHighlighting"], false);
    }
}
