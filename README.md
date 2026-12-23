# Scratchpad

[![CI](https://github.com/crims0n/scratchpad/actions/workflows/ci.yml/badge.svg)](https://github.com/crims0n/scratchpad/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/crims0n/scratchpad?include_prereleases)](https://github.com/crims0n/scratchpad/releases)
[![License: GPL v3 or later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg)](LICENSE)

Scratchpad is a lightweight, open-source, local-first desktop editor for notes, snippets, and Markdown. It runs on macOS, Windows, and Linux with no account, cloud service, or telemetry.

[Visit the Scratchpad website](https://crims0n.github.io/scratchpad/) for an OS-aware download and SHA-256 checksums.

Use the download panel to choose your operating system and processor type: x64 for 64-bit Intel/AMD, ARM64 for 64-bit ARM, or Universal for Apple Silicon/Intel Macs. If the browser cannot identify a supported processor, choose it explicitly. Only packages in the displayed published release are offered; see [download selection](docs/download-selection.md) for details.

**On this page:**
[Install](#install) · [First steps](#first-steps) · [Features](#features) · [Storage and privacy](#storage-and-privacy) · [Agent access (MCP)](#agent-access-mcp) ·
[Delete and recover notes](#delete-and-recover-notes) · [Keyboard shortcuts](#keyboard-shortcuts) · [Markdown editing](#markdown-editing) · [Themes](#themes) ·
[Development](#development) · [Releases](#releases) · [Architecture](#architecture) · [Contributing and security](#contributing-and-security) · [License](#license)

<p align="center">
  <img src="images/preview.jpg" alt="Scratchpad application preview" width="900">
</p>

## Install

Download the latest published release from the [Scratchpad website](https://crims0n.github.io/scratchpad/) or [GitHub Releases](https://github.com/crims0n/scratchpad/releases). Stable releases are the default once available; draft candidates are never advertised:

- **macOS:** open the `.dmg` and drag the app to Applications.
- **Windows:** run the `.msi` or `.exe` installer.
- **Linux:** install the `.deb`, or make the `.AppImage` executable and run it.

macOS packages from v0.8.2 are signed with a Developer ID certificate and notarized by Apple. Windows packages from v0.8.2 are Authenticode-signed and timestamped, though SmartScreen may still warn about new downloads. Only install artifacts downloaded from this repository. Linux packages are GPG-signed; see [Verifying Linux downloads](docs/verify-linux-downloads.md). Back up important collections before upgrading.

See [release notes](RELEASE_NOTES.md) for highlights and limitations. Existing beta users should follow [Upgrading from beta to 1.0](docs/transition-to-1.0.md), including the renamed macOS app and Windows installer transition.

## First steps

1. Create a note with **Cmd/Ctrl+N** and start typing. Changes save automatically after a short pause; check the status bar for **Saved** or **Save failed**.
2. Press **Cmd/Ctrl+K** to find a note by title, folder, or format. Press **Enter** to open it or **Cmd/Ctrl+Enter** to open it beside your current note.
3. Use **Edit**, **Split**, and **Preview** for one note's source and rendered Markdown. With two notes open, **Compare** highlights their source differences.
4. Keep using **Local notes**, or choose **Scratchpad menu → Open or create workspace…** for a separate collection in a portable SQLite file. Use **Recent Workspaces** to return to a workspace you opened before.
5. Choose **Back Up Collection…** to protect the current collection, including trash. Copy important backups outside the app data directory. Use **Help & reference** in the menu, **Cmd/Ctrl+/**, or **F1** for the guide and reference.

The [documentation index](docs/README.md) links the user, contributor, architecture, and release guides.

## Features

- Optional local MCP agent access with five read tools, eight individually enabled write tools, and a live listening indicator
- Optional update checks with in-app release notes, one release track, and automatic checks off by default

- Multiple scratchpads with automatic saving, titles derived from the first line, and quick creation by double-clicking empty sidebar space
- Edit, synchronized edit/preview, and full Markdown preview layouts
- Optional format-aware editor coloring for Markdown, JSON, XML, YAML, CSV, and Splunk SPL, plus language-aware fenced-code highlighting in previews
- Optional, theme-aware source line numbers in either editor pane
- Collapsible Markdown, JSON, XML, and YAML sections in either editor pane, with Find revealing hidden matches
- Markdown-aware continuation for lists, task lists, blockquotes, code fences, and tables
- Pair completion, selection wrapping, and smart URL or spreadsheet paste
- Right-click Markdown starter templates for tables, task lists, code blocks, and links
- Two-note side-by-side editing with drag-to-split and live source comparison
- Keyboard-first Quick Switcher for opening notes in the active pane or side by side
- Top-level pinned notes, collapsible sidebar folders with drag-and-drop organization, note duplication, search, configurable note previews, manual ordering, and distraction-free Focus Mode
- Find and replace with case-sensitive, exact-match, and regular-expression modes, live highlighting, and results across one or every scratchpad
- Sidebar format badges for detected TXT, MD, JSON, XML, YAML, CSV, and SPL content, refreshed after edits
- Native text-file import (UTF-8, up to 32 MB per file) and Markdown/standalone HTML export
- Formatted, note-only printing and saving to PDF through the system print dialog (Cmd/Ctrl+P)
- Copy as Markdown or sanitized rendered HTML
- Optional portable workspace files that reopen automatically, with up to five recent workspaces in the menu
- Collection export to separate Markdown files that preserve the folder layout
- Recoverable note deletion with persistent trash, Restore actions, and user-confirmed Empty Trash
- Built-in and importable color themes with contrast-aware sidebar and active-note tones
- Persistent editor zoom, line spacing, and word wrap, with counts for the active note and selection
- A sectioned Scratchpad menu, About panel, keyboard shortcut reference, and Markdown cheatsheet

## Storage and privacy

By default, notes, folders, and trash stay in the desktop webview's local storage. Scratchpad also supports optional portable workspace files for a durable collection of notes, folders, trash, pinned state, and sidebar order. Workspace files use SQLite internally and may have a `.db`, `.sqlite`, or `.sqlite3` extension; SQLite keeps its `-journal`, `-wal`, and `-shm` files beside the workspace while it is open. Notes without a folder remain at the top level of the sidebar; deleting a folder from the sidebar returns its notes there rather than deleting them. Agent folder deletion requires an empty folder.

Right-click a sidebar note and choose **Duplicate Note** to open a **(Copy)** directly below it, with the same text, folder assignment, and pin status.

Local notes and workspace notes are two separate collections, each with its own trash. While a workspace is connected, changes are written to that workspace and the local collection is left exactly as it was, so disconnecting returns the notes and trash you had before. An uninitialized workspace can receive a one-time copy of readable notes and folders; unreadable local data and local trash are not copied. At startup, if no readable local notes are available, it receives a fresh welcome note instead. Local folders are copied only when the local collection is not in recovery mode. Opening one from the menu without available notes leaves it empty. A workspace with existing notes, folders, or trash opens its own collection, and an initialized empty workspace stays empty.

A **collection** is your notes, folders, and trash; a **workspace file** is a portable storage location for a collection. The menu section is labeled **Collection** for local notes, or **Workspace** for a workspace file. Both modes use the same status label: **Current — Local notes** or **Current — filename**. Hover over actions for descriptions and their storage scope; the same information is available to screen readers. Choose **Open or create workspace…** to switch to a workspace file, or **Return to local notes** to switch back. These actions do not merge collections. Backup and restore remain available in both modes. **Clear Local Collection…** is hidden while a workspace is open and always targets local storage, never a workspace file.

**Recent Workspaces** lists up to five files in the order you last opened them. Hover over a filename to see its full path. Scratchpad saves pending edits and checks the selected workspace before switching. If a file is unavailable or the App Store build needs renewed access, choose **Locate…** to pick an existing workspace or **Remove from Recent** to drop the entry. **Clear recent workspaces** clears the menu history and keeps the current workspace open.

Pending changes are flushed before switching collections, closing the desktop window, or quitting on macOS. Both editor panes and collection mutations are locked during the operation; cancellation or failure restores editing. A pending valid folder name is committed first; an invalid name cancels the operation with instructions to correct it or press Escape. Save failure cancels the switch/close/quit and reports the error, then a native prompt offers **Keep Editing** or **Discard Changes** so a save that keeps failing (for example, a disconnected drive or read-only file) cannot trap you. Edits are discarded only if you choose **Discard Changes**. If a workspace cannot be opened at start-up, Scratchpad reports it and falls back to your local notes, leaving the workspace file untouched.

If macOS Quit receives no reply from the editor for 30 seconds, a native prompt offers **Keep Open**, **Quit Without Saving**, or **Cancel**. Unsaved edits are discarded only if you explicitly choose **Quit Without Saving**; a timeout alone does not discard them. This protection does not cover force-quitting, power loss, or another process overwriting the same files. Use one editor instance per collection/workspace, keep backups, and resolve **Save failed** before leaving the app.

Workspace access is limited to files chosen through the native workspace dialog or restored from native preferences. A missing remembered workspace is not recreated automatically. When upgrading from an older version that stored its workspace choice in browser storage, Scratchpad asks once before reopening that file; declining returns to local notes, and you can open the workspace later from the menu.

On macOS and Linux, newly created workspace files are readable and writable only by their owner (`0600`); SQLite creates new journal/WAL files with the database's permissions. Existing workspace permissions are preserved, including intentional sharing. Native preferences are saved through a verified, synced replacement file with owner-only permissions, then renamed into place. Windows files inherit their folder's normal access controls. These permissions do not encrypt notes or securely erase deleted content. If a workspace symlink's target is missing, select the intended target file directly.

Disconnecting revokes native access to the workspace; connecting another revokes the previous workspace once the switch completes. Exports cannot overwrite any workspace opened during the current app session, including one you have disconnected. An invalid or missing legacy workspace choice is reported once and cleared after native preferences are saved; reconnect it from the menu when available. Missing workspaces already recorded in native preferences remain remembered for a later launch, so a temporarily disconnected drive can reconnect.

Scratchpad has no analytics, advertising, accounts, or sync service. Markdown is parsed on-device, preview HTML is sanitized, and remote images are blocked so merely previewing a note does not contact an image host. Links in the preview open in your default browser rather than inside the app; following one is an explicit network action and may contact that destination.

Open **Scratchpad menu → About Scratchpad**, then choose **Check for Updates…** to check for a newer release. Scratchpad follows one release track: the website and current desktop clients prefer the latest published stable release, with the latest beta as a fallback until the first stable release exists. Stable installations are never offered a prerelease or a version downgrade. About shows the installed version, last check time, and any available update; its menu item indicates when an update is available. Choose **Read release notes** to review the changes inside the app before deciding; **Download Update** opens that version’s GitHub release page in your browser. **Later** closes the panel, and **Skip This Version** suppresses background notices for that version. Manual checks still reveal skipped releases. Scratchpad never installs updates automatically.

The 1.0 transition keeps the existing application identifier so local data and preferences can stay in place. Existing beta clients will also discover the stable release after publication. See [Upgrading from beta to 1.0](docs/transition-to-1.0.md) for the candidate upgrade procedure, platform-specific installer steps, and remaining verification.

**Automatically check for updates**, in About, is off by default. Manual checks and enabled automatic checks request the public release manifest at `https://crims0n.github.io/scratchpad/release.json`. GitHub receives normal connection information such as your IP address, but no notes, workspace data, account identifiers, or telemetry. Automatic checks run after a short launch delay and at most once every 24 hours, including failed attempts; background failures do not interrupt editing. The preference, last attempt time, and skipped version are saved locally. Turning the preference off cancels future checks; a request already sent may finish.

The optional [MCP agent access](docs/mcp.md) uses a stdio mode built into the
desktop executable and is off by default. While enabled, it can read the collection open
in Scratchpad, including edits that have not been saved yet. Individually enabled
write functions can create notes and folders, append text, rename notes and
folders, move notes between folders, move notes to recoverable trash, and delete
empty folders. Agents can list trash metadata; restoring and permanently
emptying trash are available only in the UI. Existing-item edits require revision
checks and support safe retries. A connected agent
may send returned note contents to its model provider.

### Collection backup and restore

In the desktop app, choose **Back Up Collection…** from the menu to save the currently open local-only or workspace collection. Pending edits are saved first; a failed save or backup is reported without claiming success. The JSON file is staged, synced, and verified before replacing any existing backup file.

Choose **Restore Collection…**, select a backup, and review the destination and counts before confirming **Replace collection**. Restore replaces all active notes, folders, and trash in the current collection; it does not merge or affect other collections. Invalid, truncated, and unsupported backups are rejected before replacement. Editing, collection switching, MCP writes, and app closing are blocked while the dialog is open. Close any other Scratchpad instances using the same collection before backing up or restoring; the dialog does not lock other processes.

The version 1 format uses `kind: "scratchpad-collection-backup"`, `schemaVersion: 1`, an ISO `createdAt`, and a `collection` containing ordered `notes`, ordered `folders`, and `trash`. It preserves IDs, titles, bodies, timestamps, title locks, pins, folder assignments, empty folders, and deleted-note metadata. Preferences, themes, collapsed sections, workspace paths, MCP tokens/permissions, and earlier recovery archives are **not** included. A backup can be restored into either a local-only or workspace collection, including an empty or trash-only collection. Restoring a workspace keeps the same workspace file and connection.

Empty collections remain empty after reopening. With no note selected, the title and editor are read-only and a prompt explains how to create or select a note; creating/selecting one enables editing. No placeholder note is inserted automatically.

Before replacement, Scratchpad saves and verifies an independent, restorable safety backup in the app data directory's `collection-backups` folder and shows its path. Keep that file until you have checked your restored data; you can restore it through the same action to undo a replacement. Workspace replacement uses one SQLite transaction. Local replacement uses a durable native checkpoint: a failed or interrupted write rolls back to the prior local values, including on the next launch. If recovery cannot complete, local data remains read-only; **Retry reading** retries checkpoint recovery. Do not delete app data while recovery is pending. The safety copies are retained and have no automatic expiry.

**Restore Collection…** reads backup files up to **128 MB**.

Backups and safety copies are unencrypted and contain active **and trashed** note content; store them privately and copy important backups somewhere outside the app data directory. Clearing app data also deletes local notes and automatic safety copies. Use collection backups to restore collection metadata and trash along with note contents.

### Collection Markdown export

In the desktop app, choose **Export Collection as Markdown…** under **Collection** or **Workspace**. Scratchpad saves pending edits first, then asks you to pick a destination. It creates a fresh timestamped subfolder with one verified UTF-8 `.md` file per active note. Top-level notes sit at the export root and filed notes stay in their folders, including pinned notes. Empty folders are preserved and trash is excluded.

Folder and file names are adjusted for portability. Duplicate names get numbered suffixes such as `Note (2).md`. Existing exports and other files in the destination stay in place. Exported files contain unencrypted note content, so keep them private.

### Importing text files

**Import text file** creates a note from any UTF-8 text file, such as Markdown, source code, configuration, or plain text, up to **32 MB**. **Import Theme…** uses the same limit. Files that are not valid UTF-8 text are refused with an *Unsupported File Format* message; a missing file, denied access, a folder, or a file over the limit is reported with its own reason. To bring in a larger file, split it into several notes first.

### HTML export

Choose **Scratchpad menu → Note → Export HTML file** to save the selected note as a standalone `.html` document. In Dual-Note Split View, it exports the active editor pane. The export includes your latest edits, Markdown formatting, the current preview colours, and code highlighting when enabled; it does not change your note or collection. Styles are embedded, with system font fallbacks, so the file opens offline without Scratchpad or external assets. Search highlights and app controls are excluded.

HTML export uses the same sanitization as Preview: scripts and unsafe links are removed, internet/local-file images are blocked, and supported embedded raster images are retained. Safe external links remain clickable and go online only when opened. The HTML file contains readable, unencrypted note content; store and share it accordingly. HTML exports are for reading/sharing, not collection backups or a round-trip import format. In Preview and exported HTML, wider Markdown tables can scroll horizontally to keep compact dates and IDs on one line.

Native HTML, Markdown, recovery, and collection-backup exports stage and verify a new file in the destination folder before replacing the destination. The folder must be writable. Overwriting replaces the file itself, including a symlink, rather than changing its target or other hard links; extended attributes, ownership, and ACLs are not copied. On Unix, new HTML/Markdown files follow the normal umask and overwrites retain an existing regular file’s permission bits. Recovery and backup files remain owner-only (0600).

### Printing or saving a note as PDF

Choose **Scratchpad menu → Note → Print / Save as PDF…**, or press **Cmd+P** on macOS / **Ctrl+P** on Windows and Linux. The desktop app opens a separate, note-only preview and its system print dialog, using a fresh snapshot of the selected note, including current edits; in Dual-Note Split View it uses the active pane. Only formatted note content is printed, not the sidebar, editor controls, other notes, search highlights, or preview toolbar. Printing uses a light, paper-friendly palette regardless of the app theme, with wrapped code blocks, table headers, and page-break guidance. The same Preview/HTML sanitization and image restrictions apply.

Use the system dialog for printers, paper, margins, page ranges, and any available print-to-PDF destination. Cancel leaves your notes unchanged. The desktop preview stays open so an asynchronous print operation retains its document; use **Print…** to retry, then **Close** when finished, before preparing another note. Closing the main editor saves pending edits and exits the app, including any print preview; a failed save cancels closing. Its snapshot is kept only in memory and released when that window closes, with no temporary note file. Browser-only use prints an offscreen note document and removes it after the dialog closes. Scratchpad does not report printing as a successful save and cannot tell whether paper was actually printed. Printing/sharing can expose note content to your chosen printer or destination. A dedicated PDF export remains separate from this feature.

### Clearing the local collection

In the desktop app, while **Local notes** is active, choose **Clear Local Collection…**. Review the note, folder, and trash counts, then type the exact word **DELETE** to enable **Clear local collection**. Cancel or Escape leaves the collection unchanged; confirmation is discarded when the dialog closes. Return to local notes first if a workspace is connected. Recover unreadable local data or an interrupted collection change before clearing.

Clearing removes only the local notes, folders, and trash; it does not move notes to trash, reset preferences/themes, modify workspace files, or delete existing backup/recovery copies. Pending edits are saved and a verified, restorable safety backup is retained **before** clearing. A save or safety-backup failure stops the operation. Clearing uses the same durable checkpoint and rollback/startup recovery as local restore. Empty collections stay empty across restart; create or select a note before editing.

The result shows the safety backup path. Use **Restore Collection…** to restore it into local notes if needed. Safety copies are unencrypted, include trashed content, and have no automatic expiry. This action is **not secure erasure** and is not a full app-data reset. Close other instances using the local collection first; it does not lock other processes. Copy important backups outside the app data directory.

## Agent access (MCP)

Open **Scratchpad menu → Agent access** and turn access **On**. Choose **MCP Configuration** to copy the executable path, `--mcp-stdio` argument, or generic JSON example into a client that supports local stdio MCP servers. Configuration stays available while access is off. Scratchpad must remain open; the accent-colored **MCP listening** indicator appears beside the save status while access is enabled.

Each time access starts, all five read permissions are on and all eight write permissions are off. Use the **Read** and **Write** checkboxes to choose individual functions or select all in a section. Changes apply to connected clients immediately and reset when access is restarted.

| Permission group | Functions |
| --- | --- |
| Read | List folders, list notes, search notes, read note content, list trash metadata |
| Write | Create note, create folder, append to note, rename note, move note, rename folder, delete note to trash, delete empty folder |

Writes to existing items check the current revision before changing anything. Request IDs make retries safe after a timeout or failed save. Agents cannot replace an entire note, read trashed note bodies, restore notes, or empty trash. Access applies to all connected local clients and to the collection currently open in Scratchpad, including unsaved edits.

See the [MCP reference](docs/mcp.md) for client setup, tool arguments, limits, retry behavior, and the privacy boundary.

## Delete and recover notes

Use a note's sidebar delete button or right-click it and choose **Delete Note** to move it to trash. Click the **trash icon at the bottom right** to see deleted notes and choose **Restore**. Restoring preserves the note's content, title, and pin state, returning it to its original folder or the top level if that folder no longer exists.

Right-click the trash icon and choose **Empty Trash…**, then confirm to permanently remove the listed recovery copies. Keyboard users can focus the icon and press `Shift+F10` to open its menu. Trash survives restarts and has no automatic expiry. Only the user can restore notes or empty trash; MCP agents can list its metadata. See [storage and recovery details](docs/mcp.md#deleting-and-recovering-notes) for save-failure behavior.

If saved local notes or folder metadata cannot be read, a **Local data recovery** banner keeps that collection read-only. Startup, autosave, MCP writes, switching collections, and closing the app do not replace the unreadable values. Readable notes can still be viewed and copied, and healthy workspace files remain usable.

Choose **Export preserved data…** to save a recovery JSON bundle containing the current unreadable raw strings, including malformed JSON, and all preserved recovery files. Each preserved file is included as its original JSON string; previous copies are not nested inside new snapshots. This is for manual recovery, not a collection backup or a file the Markdown importer can restore. The bundle can include active and trashed note content; keep it private. **Retry reading** reloads the original local values without changing them.

In the desktop app, **Replace unreadable data…** requires confirmation and first saves and verifies an independent recovery file in the app data directory's `local-recovery` folder, outside the webview's localStorage quota. Only then does it replace unreadable notes or folder metadata with empty values. Readable data and trash are retained. A failed archive write prevents replacement; if a later replacement write fails, the original file remains available. Earlier localStorage recovery copies are preserved in that file before being removed from localStorage. Export for safekeeping before proceeding: deleting the app data directory also deletes these recovery files. The banner keeps all finalized copies available to export after replacement and future launches. Browser-only sessions can export but cannot automatically replace unreadable data. Missing folder metadata may need manual reconstruction; this action does not repair damaged JSON automatically.

## Keyboard shortcuts

The app displays `Cmd` on macOS and `Ctrl` on Windows or Linux.

| Shortcut | Action |
| --- | --- |
| `Cmd/Ctrl + N` | Create a scratchpad |
| `Cmd/Ctrl + Z` | Undo in the active editor |
| `Cmd + Shift + Z` (macOS) / `Ctrl + Y` (Windows/Linux) | Redo in the active editor |
| `Ctrl + Shift + Z` (Linux) | Alternative Redo shortcut |
| `Cmd/Ctrl + B` | Toggle the sidebar |
| `Cmd/Ctrl + K` | Open Quick Switcher, including in Focus Mode |
| `Cmd/Ctrl + \` | Toggle two-note side-by-side editing |
| `Alt + ↑` / `Alt + ↓` | Move a list branch, or the active sidebar note outside a list |
| `Cmd/Ctrl + F` | Open or close Find |
| `Cmd/Ctrl + H` | Open Find and Replace |
| `Alt + C` | Toggle case-sensitive matching while Find is open |
| `Alt + W` | Toggle exact whole-word matching while Find is open |
| `Alt + R` | Toggle regular-expression mode while Find is open |
| `Enter` / `Shift + Enter` | Select the next or previous match |
| `Enter` | Continue a list or blockquote, close a new code fence, or extend a table |
| `Tab` / `Shift + Tab` | Nest or outdent a list, navigate table cells, or insert plain indentation |
| `Home` | Move to list-item content first, then the beginning of the line |
| `Cmd/Ctrl + +` / `Cmd/Ctrl + -` | Zoom the editor in or out |
| `Cmd/Ctrl + 0` | Reset editor zoom to 100% |
| `Cmd/Ctrl + Shift + F` | Toggle Focus Mode |
| `Cmd/Ctrl + /` or `F1` | Open or close Help and Reference |
| `Tab` / `Shift + Tab` | Switch topics while Help is open |
| `Escape` | Close the active modal or Find bar, or leave Focus Mode |

In Quick Switcher, search the current collection by title, folder, or format badge. Use `↑` and `↓` to select, `Enter` to open in the active pane, or `Cmd/Ctrl + Enter` to open side-by-side. `Escape` returns focus to where you were.

## Markdown editing

Scratchpad provides Markdown assistance in both editor panes. Structured formats such as JSON and SPL preserve literal punctuation instead of applying Markdown shortcuts:

- `Enter` preserves the marker and spacing of bullet lists, advances ordered-list numbering, and creates unchecked task items. An empty item outdents or exits its list.
- `Tab` at the start of a list item nests the complete item and its children; `Shift+Tab` outdents them. Elsewhere, Tab inserts indentation. Fenced code always receives literal indentation.
- Blockquotes continue at the same depth. Starting a fenced code block closes the fence and leaves the cursor between the markers.
- Parentheses, brackets, braces, quotes, and inline backticks pair automatically. Typing an existing closing character advances past it, and Backspace removes an empty pair. Selecting text before typing `*`, `_`, <code>`</code>, or `~` wraps the selection.
- Finishing a table header creates its separator and first row. `Enter` in the final cell or `Tab` past it adds a row; `Enter` or Backspace on an empty generated row exits the table.
- Pasting a URL over selected text makes a Markdown link. Pasting a rectangular tab-separated spreadsheet range makes a Markdown table; ragged or uniformly indented tab-separated text stays literal.
- Right-click in either editor and choose **Insert** for a starter table, task list, fenced code block, inline link, or reference-style link. The first useful placeholder is selected so typing replaces it immediately.

Format detection favors ordinary text when YAML or CSV evidence is ambiguous. YAML needs typed values, nested structure, or an explicit document marker; CSV needs consistent records plus compact column headers, quoted cells, or numeric values. A Markdown heading followed only by flat mappings stays Markdown, even when that text is also valid YAML; nested structures, scalar blocks, or an explicit YAML document marker take precedence over heading-like comments. Plain string mappings or prose with commas may therefore stay TXT.

SPL is recognized from how a search starts: a leading generating command such as `| tstats` or `| makeresults`, or a search that begins with `index=`, `sourcetype=`, `source=`, `host=`, or `eventtype=` followed by a piped command or a second `field=value` term. Other notes need at least two piped SPL commands and no Markdown structure. Prose that mentions a command, Markdown tables, and Markdown notes with SPL in inline code or fences keep their usual format; label a fence <code>```spl</code> to highlight it in Preview.

Syntax highlighting is enabled by default. Open **Scratchpad menu → Appearance → Syntax highlighting** to toggle coloring in both editor panes and language-aware Preview highlighting. Editor colors follow the detected format, shown in the sidebar and in the status bar beside the cursor position for the active pane (with **highlighting off** noted when coloring is disabled): Markdown syntax, JSON keys and values, XML tags and attributes, YAML keys and values, repeating CSV column colors, and SPL commands, fields, functions, macros, and comments. TXT stays plain; incomplete or unrecognized documents stay plain until a format is detected. Preview code highlighting requires a supported language after the opening fence, such as <code>```javascript</code>; unknown and unlabeled fences remain plain code.

Source line numbers are off by default. Open **Scratchpad menu → Appearance → Line numbers** to show a subtle, theme-aware gutter in both editor panes; the preference is remembered between launches.

**Word wrap** is on by default. Toggle it under **Scratchpad menu → Appearance** to switch both editors between wrapped lines and horizontal scrolling. Scratchpad remembers the setting across launches. The status bar counts words, characters, and source lines in the active note and shows word and character counts for the active text selection.

Collapse sections with the gutter chevrons: Markdown headings and fenced code, JSON objects and arrays, XML elements, and YAML nested mappings, sequences, and scalar blocks. Click the hidden-line placeholder to expand a section. CSV and TXT stay unfolded. Folding is available for notes up to 200,000 characters and 20,000 lines. Larger notes remain fully editable, and growing past either limit expands existing folds. Folding works independently of syntax colors and line numbers; each pane remembers folds for each note and collection until the app closes. Find searches the complete source and expands selected hidden matches. Entering Compare expands both notes. Saving, exporting, and copying the complete document include hidden text, and folding does not add text undo steps. Fold controls refresh after a brief pause in typing, and changed or invalid boundaries expand automatically.

With the editor focused, use **Cmd+Alt+[ / Cmd+Alt+]** on macOS or **Ctrl+Shift+[ / Ctrl+Shift+]** elsewhere to collapse or expand the current section. **Ctrl+Alt+[ / Ctrl+Alt+]** collapses or expands all sections. Hidden-line placeholders also support keyboard activation.

Open two notes side by side, then choose **Compare** in the toolbar to highlight source differences without changing either note. Removed text is marked on the left, added text on the right, and related words receive contiguous substring detail. The toolbar reports the total number of changed lines across both notes. Comparison refreshes after a brief pause in typing, showing **Updating comparison…** while pending, and turns off when split view closes.

## Themes

Scratchpad includes Default Dark and Light, Dracula, Catppuccin Mocha, Nord, Tokyo Night, Monokai Pro, One Dark Pro, Solarized Dark and Light, Amber CRT, Green CRT, Pastel Daydream, Macintosh System 6, Mac OS 9 Platinum, Windows Classic, and GitHub Dark.

A custom JSON theme requires `background` and `foreground`. Other colors receive defaults when omitted:

```json
{
  "name": "Amber CRT",
  "background": "#120f08",
  "foreground": "#f6c453",
  "sidebar": "#1b160b",
  "accent": "#ffb000",
  "border": "#4a3814",
  "selection": "#5c4315"
}
```

Simple TOML/key-value theme files using the same names are also accepted. Themes can use hex and supported fixed named colors, plus literal RGB/RGBA, HSL/HSLA, HWB, Lab/LCH, Oklab/OkLCh, and `color(…)` values. CSS variables, system colors, calculations, relative colors, conditional/mixing functions, and inherited values are not applied; invalid optional colors receive defaults. Imports trim all colors and use the first supported value when a color has alternative keys such as `background` and `editor.background`. A missing, blank, or non-string imported theme name uses the file name.

Previously saved themes keep their original data. If a saved theme has unsupported background or foreground colors, the picker marks it as needing updating and offers **Export original** so you can edit and reimport it. An unavailable active theme falls back to Default Dark. Importing or deleting another theme preserves these originals; reimporting a corrected theme with the same name replaces that theme explicitly.

Opaque hex, RGB, HSL, named, and `color(srgb …)` values are measured against the theme's own surfaces so secondary text remains readable; translucent or wider-gamut values are preserved without being flattened into guessed colors.

## Development

### Prerequisites

- Node.js 20 or newer
- Rust 1.98.0 (also declared in `rust-toolchain.toml`)
- The dependencies in the [Tauri prerequisites guide](https://tauri.app/start/prerequisites/)
- GnuPG (`gpg` and `gpgv`) for the release-verification tests in `npm run check`. The isolated key-import regression also needs `gpgconf` and `gpg-preset-passphrase`; it generates and removes its own disposable test key. It skips locally when those import tools are unavailable; CI requires them. The POSIX combined-signing regression also needs `sha256sum` (GNU coreutils on macOS), skips locally if its tools are missing, and requires them in CI. Production signing credentials are never used by the tests.

### Run locally

```bash
git clone https://github.com/crims0n/scratchpad.git
cd scratchpad
npm ci
npm run dev
```

The frontend is served directly from `src/`; there is no framework-specific development server. `npm run dev` runs `tauri dev --no-dev-server`: without that flag the Tauri CLI serves `src/` from its own `http://localhost:1430` server, which the app's navigation guard blocks, leaving a blank window. Pass extra CLI options after `--`, for example `npm run dev -- --release`.

`npm run dev` and plain local builds use **Scratchpad Development**, with a separate application identifier (`io.github.crims0n.scratchpad.dev`), executable name, local storage, native settings, and MCP discovery files. Release packaging explicitly applies `src-tauri/tauri.release.conf.json` to retain the published installation identity. Use copied workspace files for development: separate app profiles do not coordinate writes to a workspace file you deliberately open in both apps.

### Validate changes

```bash
npm run check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

### Build locally

```bash
npm run tauri -- build
```

Development bundles and installers are written beneath `src-tauri/target/release/bundle/`. They use the development profile even with release compiler optimizations; the production identity is selected by the release workflow's explicit configuration override.

## Releases

The **CI** workflow validates every push to `main` and every pull request. Development uses `main` and short-lived PR branches. The manually triggered **Stable Release** workflow builds signed macOS, Windows, and Linux packages from `main` and attaches them to a draft, non-prerelease `vX.Y.Z`. There is one release stream; beta packaging has been retired. The internal published identifier and old-client manifest alias are retained for compatibility.

Before triggering a release, update the version in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, both lockfiles, and the About panel in `src/index.html`. Update `RELEASE_NOTES.md`, the README, MCP reference, welcome note, and in-app Help for the final feature set. The workflow requires a stable version of 1.0.0 or later. A main-only preparation job with push permission refuses existing tags or releases, including drafts, and creates the candidate once; failed GitHub queries stop preparation. Platform builds have read-only repository permission and save verified files plus independent signing records. A separate write-authorized job validates those records, uploads to the prepared release ID, and downloads the final assets by ID. Read-only verification checks that snapshot against the signing records and previews website-manifest recognition. A final dependency-free job checks that the live draft still matches the verified snapshot. No job with repository write permission installs npm dependencies. Review and install the draft packages before publishing. The website's download manifest is generated from published GitHub releases; do not point it at unbuilt packages.

Follow the [release checklist](docs/release-checklist.md) to build a draft, check signing on all three platforms, and record installed-package acceptance results before publishing. The [ARM64 stable pipeline](docs/arm64-stable-release.md) documents the expanded candidate matrix and the acceptance still required before ARM64 publication. Publishing is a separate manual step after candidate review; the workflow never publishes automatically.

Linux artifacts are signed during the release using secrets in the protected `release-signing` environment. The release fails if signing or verification fails. The draft includes `SHA256SUMS` and `SHA256SUMS.asc`; see [Linux release signing](docs/release-signing.md) for key setup, rotation, and revocation. Windows executables and both installers are Authenticode-signed and timestamped with Azure Artifact Signing, and the release fails if any signature does not verify; see [Windows release signing](docs/windows-release-signing.md). The macOS app and DMG are signed with a Developer ID certificate, notarized, and stapled, and the release fails if signing, notarization, or Gatekeeper verification fails; see [macOS release signing](docs/macos-release-signing.md).

## Architecture

See [Architecture and data flow](docs/architecture.md) for runtime, persistence, MCP, quit-handling, and release-pipeline diagrams, plus the source map and security boundaries.

| Area | Implementation |
| --- | --- |
| Desktop runtime | Tauri v2 and Rust |
| Frontend | Vanilla HTML, CSS, and JavaScript |
| Editor | Offline-bundled CodeMirror 6 behind a note-editor adapter; selection, undo, wrapping, and gutters in both panes |
| Markdown | Bundled Marked parser with an allowlist sanitizer |
| Syntax highlighting | Bundled Highlight.js for JSON/XML/YAML editors and labeled preview fences; local Markdown and CSV tokenizers and SPL grammar |
| Note comparison | Bundled jsdiff with line and word-level source comparison |
| External links | `tauri-plugin-opener`, scoped to `http`, `https`, and `mailto` |
| Local persistence | Desktop webview local storage |
| Workspace persistence | Bundled SQLite through `rusqlite` |
| Agent integration | Toggleable stdio MCP access in the desktop binary through the official Rust MCP SDK |
| Native preferences | JSON in the platform app configuration directory |
| Themes | CSS custom properties with JSON and TOML/key-value import |

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development workflow. Please report suspected vulnerabilities privately using the process in [SECURITY.md](SECURITY.md).

## License

Scratchpad is free software licensed under [GPL-3.0-or-later](LICENSE), with an [additional permission](APP_STORE_EXCEPTION.md) for distribution through app stores. The bundled CodeMirror editor and Marked parser are provided under the MIT License; Highlight.js and jsdiff are provided under the BSD 3-Clause License. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
