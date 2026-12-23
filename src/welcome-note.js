// SPDX-License-Identifier: GPL-3.0-or-later

export const WELCOME_NOTE_TITLE = "Welcome to Scratchpad!";

export const WELCOME_NOTE_CONTENT = `# Welcome to Scratchpad!

Scratchpad is a local-first place for notes, snippets, and Markdown. No account is needed. Changes save automatically after a short pause; check the status bar for **Saved** or **Save failed**.

## Start writing
- Create a scratchpad with \`Cmd/Ctrl+N\`, or by double-clicking the empty space below the sidebar list, and find your notes from the sidebar.
- Switch between **Edit**, **Split**, and **Preview** for this note's source and rendered Markdown. **Split** shows two views of the same note.
- Click gutter arrows to collapse Markdown, JSON, XML, or YAML sections. Click a hidden-line placeholder to expand it; Find reveals hidden matches. Folding is available for notes up to 200,000 characters and 20,000 lines.
- Open a second, separate note beside this one with \`Cmd/Ctrl+\\\`.
- With two notes open, choose **Compare** in the toolbar to highlight removed text on the left and added text on the right as you edit.
- Enter Focus Mode with \`Cmd/Ctrl+Shift+F\` when you want fewer distractions.

## Markdown that helps as you type
- Press \`Enter\` to continue bullets, numbered lists, task lists, and blockquotes. An empty item exits or outdents the block.
- Press \`Tab\` at the start of a list item to nest it, \`Shift+Tab\` to outdent it, or \`Alt+Up\` / \`Alt+Down\` to move the item with its children.
- Type a fenced code marker and press \`Enter\` to close the fence automatically. Add a language such as \`javascript\` to highlight its Preview.
- Parentheses, brackets, braces, quotes, and inline backticks pair automatically. Select text before typing \`*\`, \`_\`, \`~\`, or a backtick to wrap it.
- Finish a Markdown table header with \`Enter\`, then use \`Tab\` and \`Shift+Tab\` to move between cells. Enter in the final cell adds a row; Enter or Backspace on an empty row exits the table.
- Right-click in the editor and choose **Insert** for starter tables, task lists, code blocks, and links.
- Paste a URL over selected text to make a link, or paste a rectangular spreadsheet range to make a table. Tab-indented text stays literal.

## Find and organize
- Open **Quick Switcher** with \`Cmd/Ctrl+K\` and search by title, folder, or format. Use the arrow keys to select a note, then press \`Enter\` to open it or \`Cmd/Ctrl+Enter\` to open it side by side.
- Search scratchpad titles and content from the sidebar. Each note shows a detected TXT, MD, JSON, XML, YAML, CSV, or SPL badge; uncertain content falls back to TXT. Format detection guides coloring and editing assistance; it is not a file validator.
- Use the folder button in the sidebar to group related scratchpads. Folders collapse to keep the sidebar compact; notes without a folder remain at the top level.
- Drag a note onto a folder to move it, or right-click a folder for note and folder actions.
- Right-click a note and choose **Duplicate Note** to open a copy with the same text, folder, and pin status.
- Pin important scratchpads to keep them at the very top of the sidebar without placing them inside a folder. Unpinning returns a scratchpad to its folder.
- Use \`Cmd/Ctrl+F\` to find text or \`Cmd/Ctrl+H\` to find and replace. Find Results can search one scratchpad or all of them.

## Collections and workspace files
- A **collection** is your notes, folders, and trash. **Local notes** keeps one collection in this app; a **workspace file** holds a separate, portable collection.
- The menu section shows the active storage location: **Collection** for local notes, or **Workspace** for a workspace file. In the desktop app, choose **Open or create workspace…** to switch to a workspace, or **Return to local notes** to switch back. Switching does not merge collections. A new workspace can copy notes and folders from a healthy collection; local trash stays local. In local recovery mode, neither local notes nor folders are copied. At startup, an uninitialized workspace with no readable local notes gets a fresh welcome note instead. A deliberately emptied workspace stays empty. **Clear Local Collection…** is shown only in local mode.
- **Back Up Collection…** and **Restore Collection…** act on the collection shown in the menu, whether local or in a workspace file. Restore replaces, rather than merges, notes, folders, and trash after confirmation, and retains a verified safety backup. Preferences, themes, and MCP configuration are not included. Copy important backups outside the app data directory.
- Use **Recent Workspaces** to reopen one of the last five workspace files. If one has moved, choose **Locate…** to find it.
- Choose **Export Collection as Markdown…** to save the current collection’s active notes as separate Markdown files in a new folder, keeping your folder layout.

## Keep your work safe
- If **Save failed** appears, keep Scratchpad open and preserve your text before retrying. Switching, closing, or quitting is canceled when the outgoing save fails; a prompt then lets you keep editing or explicitly discard the unsaved changes. Both panes stop accepting edits while an operation finishes.
- Finish any folder rename before leaving. An invalid name cancels Close, Quit, or a collection switch; correct the name or press **Escape** to cancel the rename, then try again.
- If **Local data recovery** appears, use **Export preserved data…** before replacing anything. This raw recovery export is for manual repair, not a normal collection backup. **Retry reading** retries without discarding the source; do not delete app data while recovery is pending.
- Notes, workspace files, trash, backups, and recovery copies are unencrypted. Use one Scratchpad editor instance per collection or workspace; separate editor instances do not coordinate edits. Autosave cannot protect against force-quitting or power loss.

## Delete and recover
- Right-click a note and choose **Delete Note** to move it to trash.
- Click the **trash icon at the bottom right**, then **Restore**, to recover a note. It returns to its original folder or the top level if that folder was removed.
- Right-click the trash icon and choose **Empty Trash…** to permanently remove deleted notes after confirmation. Trash survives restarts, has no automatic expiry, and is separate for local notes and each workspace.
- To clear all local notes, folders, and trash, return to **Local notes**, then choose **Clear Local Collection…** in the desktop app. Type **DELETE** to enable confirmation. A verified safety backup is retained before clearing; preferences, themes, workspaces, and existing backups stay untouched. This is not secure erasure.

## Connect an agent (optional)
- Open **Scratchpad menu → Agent access** and turn it **On**. The **MCP listening** status shows when access is enabled.
- Open **MCP Configuration** to copy the command and argument into a client that supports local stdio MCP servers. Configuration is available even while access is off; keep Scratchpad open when connecting.
- All five read functions start enabled; all eight write functions start disabled. Choose individual **Read** and **Write** permissions or select all in a section. Choices reset when access restarts.
- With permission, agents can create notes and folders, append text, rename and move notes, rename folders, move notes to trash, and delete empty folders. Agents can list trash metadata; only you can restore notes or empty trash.
- Agents see the open collection, including unsaved edits, and may send returned content to their model provider. Turn access off when finished.

## Make it yours
- Choose a built-in theme from the bottom of the sidebar, or import your own.
- Open the Scratchpad menu to adjust sidebar previews, editor zoom, line spacing, syntax highlighting, and optional line numbers. Editor colors follow detected MD, JSON, XML, YAML, CSV, and SPL formats; TXT stays plain.
- Use **Appearance → Word wrap** to switch between wrapped lines and horizontal scrolling. The status bar shows word, character, and source line counts for the active note and word and character counts for selected text.
- The Scratchpad menu also imports text files, exports Markdown or standalone HTML, copies Markdown or rendered HTML, and opens portable workspace files. **Export HTML file** saves one note with preview formatting and embedded styles for offline reading; in split view, it exports the active pane.
- Choose **Print / Save as PDF…** in the Scratchpad menu, or press **Cmd/Ctrl+P**, to open the system print dialog. It uses the active note, Markdown formatting, and a paper-friendly light palette. Choose a printer or an available PDF destination.

## Check for updates (website and GitHub editions)
- Scratchpad follows one release stream. Existing beta installations can discover published stable releases through the same update check; review the release's upgrade instructions before replacing the app.
- Open **Scratchpad menu → About Scratchpad**, then **Check for Updates…**, to look for a newer release.
- Choose **Read release notes** to see what changed before downloading. **Download Update** opens the release page in your browser; nothing is installed automatically.
- **Automatically check for updates** is off by default. When enabled, it checks shortly after launch and at most once every 24 hours. Checks contact GitHub Pages without sending notes or workspace data.
- **Later** closes the panel. **Skip This Version** hides background notices for that release; a manual check can still show it again.

## Need a reference?
Press \`Cmd/Ctrl+/\` (or \`F1\`) to open the user guide, keyboard shortcuts, Markdown cheatsheet, and MCP function reference. Use \`Tab\` and \`Shift+Tab\` to switch topics and **Escape** to close Help. This welcome note is editable; changing it does not change Help.

Happy writing.
`;
