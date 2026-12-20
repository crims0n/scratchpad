# Scratchpad v1.1.2

## What's changed

- Scratchpad checks an existing SQLite file before opening it as a workspace, protecting unrelated databases from changes. Exports also protect workspace sidecar files and recovery checkpoints from being overwritten.
- Failed local saves stay visible until saving succeeds. Autosave preserves active folder edits and sidebar drags, and creating or deleting a note preserves undo history, selection, and scroll in panes that keep showing the same note.
- Copy and export use the active pane. Regex Replace keeps the surrounding text context, and Trash stays open while restore or empty operations run.
- Sidebar search and Find do less work as you type. Markdown previews handle links, compact tables, and emphasis more reliably.
- MCP clients receive pending replies when they close their input and can fall back from discovery to legacy initialization. Turning off agent access stops new writes while a save is pending. MCP edits also keep split-pane titles and Compare up to date.
- macOS quit prompts are more reliable. Release verification removes macOS signing credentials before running launch checks and rejects failures when inspecting entitlements.

## Upgrading

Back up local notes and workspace collections, resolve any pending save or recovery message, and quit Scratchpad and its MCP clients before installing. Choose the package for your operating system and processor and use the same installer format. If you use an AppImage, replace the existing file and update any launcher or MCP command that points to a changed path.

If you use MCP, open Scratchpad after installation and turn **Agent access** on before reconnecting your client. Keep the `--mcp-stdio` argument and use the executable from the updated installation. Update any separate copy that your client launches. See the [MCP configuration guide](https://github.com/crims0n/scratchpad/blob/main/docs/mcp.md) for platform-specific paths.

For direct upgrades from Beta, follow the [Beta-to-stable upgrade guide](https://github.com/crims0n/scratchpad/blob/main/docs/transition-to-1.0.md).
