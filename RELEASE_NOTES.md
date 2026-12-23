# Scratchpad v1.2.0

## What's changed

- **Quick Switcher** opens with Cmd/Ctrl+K, including in Focus Mode. Search by title, folder, or format, then press Enter to open the note or Cmd/Ctrl+Enter to open it side by side.
- **Recent Workspaces** gives you quick access to your last five workspace files. If a file moves or becomes unavailable, locate it again or remove it from the list.
- **Export Collection as Markdown…** saves your active notes as individual UTF-8 Markdown files in a new folder, preserving your folder layout. Use **Back Up Collection…** to make a restorable copy that includes trash.
- **Duplicate Note** creates an editable copy from the sidebar. Turn **Word wrap** on or off under Appearance. The status bar counts words, characters, and source lines in the active note, plus words and characters in the selected text.
- Compact Markdown table values have more room in Preview and HTML export. **Print / Save as PDF…** opens the system print dialog for the active note.
- Sidebar updates and editor folding do less work while you type. MCP reads and searches use less shared locking, and new connections have separate capacity from active sessions. MCP appends now enforce the 100,000 UTF-8 byte limit on the resulting note.

## Upgrading

Back up local notes and workspace collections, resolve any pending save or recovery message, and quit Scratchpad and its MCP clients before installing. Choose the package for your operating system and processor and use the same installer format. If you use an AppImage, replace the existing file and update any launcher or MCP command that points to a changed path.

If you use MCP, open Scratchpad after installation and turn **Agent access** on before reconnecting your client. Keep the `--mcp-stdio` argument and use the executable from the updated installation. Update any separate copy that your client launches. See the [MCP configuration guide](https://github.com/crims0n/scratchpad/blob/main/docs/mcp.md) for platform-specific paths.

For direct upgrades from Beta, follow the [Beta-to-stable upgrade guide](https://github.com/crims0n/scratchpad/blob/main/docs/transition-to-1.0.md).
