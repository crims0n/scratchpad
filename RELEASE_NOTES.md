# Scratchpad v1.1.1

## What's changed

- The Scratchpad editor and its local MCP bridge now authenticate each other before relaying messages.
- Workspace saves retain unsaved changes after a partial write, and recreating a deleted workspace requests a fresh filesystem grant. Quitting after repeated save failures offers an explicit discard choice.
- Scratchpad preserves unreadable trash data for recovery and prevents both split panes from editing the same note at once.
- Moving ordered list items keeps the cursor on the moved item. Markdown fences stay within their blockquotes, and large or unusual SPL and Markdown input takes less work to process.
- Importing a text file or theme is limited to 32 MB, and restoring a collection backup to 128 MB. Import errors such as a missing file or denied access now say so instead of reporting an unsupported format, and exports to USB or network drives no longer report a failure after the file was saved.
- Workspace files may now use the `.sqlite3` extension, alongside `.db` and `.sqlite`. Backup exports use less memory.
- Linux release builds now remove signing credentials before inspecting package contents without launching the AppImage.

## Upgrading

Back up local notes and workspace collections, resolve any pending save or recovery message, and quit Scratchpad and its MCP clients before installing. Choose the package for your operating system and processor and use the same installer format. If you use an AppImage, replace the existing file and update any launcher or MCP command that points to a changed path.

After installation, open Scratchpad and turn **Agent access** back on before reconnecting your MCP client. The updated app creates its credential automatically. Keep the existing `--mcp-stdio` argument and use the executable from the updated installation. Update any separate copy that your client launches. See the [MCP configuration guide](https://github.com/crims0n/scratchpad/blob/main/docs/mcp.md) for platform-specific paths.

For direct upgrades from Beta, follow the [Beta-to-stable upgrade guide](https://github.com/crims0n/scratchpad/blob/main/docs/transition-to-1.0.md).
