// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const html = await readFile(new URL("../src/index.html", import.meta.url), "utf8");
const document = new JSDOM(html).window.document;

test("interactive controls have an accessible name", () => {
  const unnamed = [...document.querySelectorAll("button, input, select, textarea")]
    .filter((element) => {
      const visibleText = element.textContent.trim();
      const hasLabel = [...(element.labels || [])].some(label => label.textContent.trim());
      return !visibleText && !hasLabel &&
        !element.getAttribute("aria-label")?.trim() &&
        !element.getAttribute("title")?.trim();
    })
    .map((element) => element.id || element.outerHTML);

  assert.deepEqual(unnamed, []);
});

test("Help, theme, About, MCP, Quick Switcher, trash, backup, and clear-local overlays expose modal dialog semantics", () => {
  const dialogs = [...document.querySelectorAll("[role='dialog']")];

  assert.equal(dialogs.length, 8);
  dialogs.forEach((dialog) => {
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    assert.ok(dialog.getAttribute("aria-label") || dialog.getAttribute("aria-labelledby"));
  });
});

test("help and reference documents current Markdown editing behavior", () => {
  const shortcuts = document.getElementById("pane-shortcuts").textContent;
  const guide = document.getElementById("pane-guide").textContent;
  const markdown = document.getElementById("pane-markdown").textContent;
  const mcp = document.getElementById("pane-mcp").textContent;

  assert.match(shortcuts, /F1/);
  assert.match(shortcuts, /Open Quick Switcher/);
  assert.match(guide, /A collection is your notes, folders, and trash/);
  assert.match(guide, /Print \/ Save as PDF….*system print dialog.*paper-friendly light palette.*PDF destination/);
  assert.match(shortcuts, /Print \/ Save as PDF…/);
  assert.match(guide, /Appearance → Word wrap/);
  assert.match(guide, /Duplicate Note.*directly below/);
  assert.match(guide, /Open or create workspace….*Return to local notes.*does not merge collections/);
  assert.match(guide, /Clear Local Collection.*exact word DELETE.*verified safety backup/);
  assert.match(guide, /Deleting a folder from the sidebar returns its notes to the top level/);
  assert.match(shortcuts, /Compare.*removed source text on the left and added source text on the right/);
  assert.match(shortcuts, /Jump to List Content \/ Line Start/);
  assert.match(shortcuts, /Continue List, Quote, Fence, or Table/);
  assert.match(shortcuts, /Pasting a URL over selected text makes a link/);
  assert.match(markdown, /A language label enables Preview highlighting/);
  assert.match(markdown, /Scratchpad menu → Appearance/);
  assert.match(markdown, /Right-click in the editor/);
  assert.match(markdown, /empty generated row to exit the table/);
  assert.match(markdown, /Blockquotes/);
  assert.doesNotMatch(markdown, /Callouts|\[!NOTE\]/);
  assert.match(mcp, /list_folders/);
  assert.match(mcp, /list_notes/);
  assert.match(mcp, /search_notes/);
  assert.match(mcp, /get_note/);
  assert.match(mcp, /create_note/);
  assert.match(mcp, /create_folder/);
  assert.match(mcp, /append_to_note/);
  assert.match(mcp, /rename_note/);
  assert.match(mcp, /move_note/);
  assert.match(mcp, /rename_folder/);
  assert.match(mcp, /Only you can restore notes or empty trash/);
  assert.match(mcp, /Unicode characters, not bytes/);
});
