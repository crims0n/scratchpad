// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { marked } from "marked";
import { bootApp, getAppElement } from "./helpers/app-harness.js";

const notes = [
  { id: "plan", title: "Launch plan", content: "# Launch", folderId: "work", isPinned: true, updatedAt: 1 },
  { id: "data", title: "Inventory", content: '{"stock": 2}', folderId: "work", updatedAt: 3 },
  { id: "title", title: "Work notes", content: "Private sample text", updatedAt: 2 }
];
const folders = [{ id: "work", name: "Work" }];
const trash = [{ id: "gone", note: { ...notes[0], id: "deleted", title: "Deleted plan" }, deletedAt: 4 }];
let instance = 0;

async function boot(t, options = {}) {
  const app = await bootApp({
    instance: ++instance,
    storage: { scratchpad_notes: notes, scratchpad_folders: folders, scratchpad_trash: trash, ...options.storage },
    handlers: options.handlers,
    beforeBoot: window => { window.marked = marked; }
  });
  const { document, KeyboardEvent, Event } = app.dom.window;
  t.after(() => {
    app.dom.window.dispatchEvent(new Event("pagehide"));
    app.dom.window.close();
  });
  const el = id => document.getElementById(id);
  const input = el("quick-switcher-input");
  const press = (key, modifiers = {}, target = document.activeElement) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const type = (text, field = input) => {
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const resultTitles = () => [...el("quick-switcher-results").querySelectorAll(".quick-switcher-title")]
    .map(element => element.textContent);
  const selected = () => el(input.getAttribute("aria-activedescendant"));
  const isOpen = () => el("quick-switcher-backdrop").getAttribute("aria-hidden") === "false";
  return {
    ...app, document, el, input, press, type, resultTitles, selected, isOpen,
    primary: getAppElement("editor", document), secondary: getAppElement("secondary-editor", document)
  };
}

test("Quick Switcher searches current notes by title, folder, and format independently of sidebar search", async t => {
  const { el, document, input, primary, press, type, resultTitles, selected, isOpen, sidebarTitles, settle } = await boot(t);
  type("Inventory", el("search-input"));
  await settle(200);
  primary.focus();
  assert.equal(press("k", { metaKey: true }), true);
  assert.equal(isOpen(), true);
  assert.equal(document.activeElement, input);
  assert.equal(input.getAttribute("aria-expanded"), "true");
  assert.deepEqual(resultTitles(), ["Launch plan", "Inventory", "Work notes"]);
  assert.match(selected().textContent, /Launch planWorkPinnedMD/);

  type("wOrK");
  assert.deepEqual(resultTitles(), ["Work notes", "Launch plan", "Inventory"], "titles beat folder matches");
  assert.match(selected().textContent, /Top levelTXT/);
  type("WoRk  JsOn");
  assert.deepEqual(resultTitles(), ["Inventory"]);
  type("plan");
  assert.deepEqual(resultTitles(), ["Launch plan"], "trash is excluded");
  type("Private sample text");
  assert.deepEqual(resultTitles(), [], "content is excluded");
  assert.match(el("quick-switcher-status").textContent, /No matching scratchpads/);
  assert.equal(input.hasAttribute("aria-activedescendant"), false);
  assert.equal(press("Enter"), true);
  assert.equal(isOpen(), true);
  assert.equal(el("search-input").value, "Inventory");
  assert.deepEqual(sidebarTitles(), ["Inventory"]);
});

test("arrows wrap, Escape keeps Focus Mode and restores the editor selection, and Enter opens the selected note", async t => {
  const { click, document, el, input, primary, press, selected, isOpen } = await boot(t);
  click("focus-btn");
  primary.focus();
  primary.setSelectionRange(2, 5);
  assert.equal(press("k", { ctrlKey: true }), true);
  assert.equal(press("ArrowUp"), true);
  assert.match(selected().textContent, /Work notes/);
  assert.equal(selected().getAttribute("aria-selected"), "true");
  assert.equal(press("ArrowDown"), true);
  assert.match(selected().textContent, /Launch plan/);
  assert.equal(document.activeElement, input);

  assert.equal(press("Escape", { isComposing: true }), false);
  assert.equal(isOpen(), true);
  assert.equal(press("Escape"), true);
  assert.equal(isOpen(), false);
  assert.equal(el("focus-btn").getAttribute("aria-pressed"), "true");
  assert.equal(document.activeElement, primary.contentDOM);
  assert.deepEqual([primary.selectionStart, primary.selectionEnd], [2, 5]);

  press("k", { ctrlKey: true });
  press("ArrowDown");
  press("Enter");
  assert.equal(isOpen(), false);
  assert.equal(el("note-title").value, "Inventory");
  assert.equal(primary.value, notes[1].content);
  assert.equal(document.activeElement, primary.contentDOM);
});

test("modified Enter opens the secondary pane and regular Enter follows the active pane", async t => {
  const { click, document, el, primary, secondary, press, type, isOpen } = await boot(t);
  click("mode-preview");
  press("k", { ctrlKey: true });
  press("Enter", { ctrlKey: true });
  assert.equal(isOpen(), true);
  assert.equal(el("split-note-btn").getAttribute("aria-pressed"), "false");
  assert.match(el("quick-switcher-status").textContent, /different scratchpad/);

  type("Inventory");
  press("Enter", { ctrlKey: true });
  assert.equal(isOpen(), false);
  assert.equal(el("split-note-btn").getAttribute("aria-pressed"), "true");
  assert.equal(el("mode-edit").getAttribute("aria-pressed"), "true");
  assert.equal(primary.value, notes[0].content);
  assert.equal(secondary.value, notes[1].content);
  assert.equal(document.activeElement, secondary.contentDOM);

  press("k", { metaKey: true });
  type("Work notes");
  press("Enter");
  assert.equal(primary.value, notes[0].content);
  assert.equal(secondary.value, notes[2].content);
  assert.equal(document.activeElement, secondary.contentDOM);

  press("k", { metaKey: true });
  type("Launch plan");
  press("Enter");
  assert.equal(primary.value, notes[0].content);
  assert.equal(secondary.value, notes[2].content);
  assert.equal(document.activeElement, primary.contentDOM);
});

test("menu launch traps focus and leaves other modals and editor shortcuts alone", async t => {
  const { click, document, el, input, primary, press, isOpen, read, emit } = await boot(t);
  click("help-btn");
  assert.equal(press("k", { ctrlKey: true }), true);
  assert.equal(isOpen(), false);
  assert.equal(el("help-modal-backdrop").getAttribute("aria-hidden"), "false");
  press("Escape");

  click("actions-btn");
  click("quick-switcher-menu-btn");
  assert.equal(isOpen(), true);
  assert.equal(el("actions-btn").getAttribute("aria-expanded"), "false");
  assert.equal(el("app").inert, true);
  assert.equal(press("Tab"), true);
  assert.equal(document.activeElement.id, "close-quick-switcher-btn");
  assert.equal(press("Tab", { shiftKey: true }), true);
  assert.equal(document.activeElement, input);
  assert.equal(press("n", { ctrlKey: true }), true);
  assert.equal(press("f", { ctrlKey: true }, primary.contentDOM), true);
  assert.equal(press("p", { ctrlKey: true }), true);
  assert.equal(press("F1"), true);
  await emit("scratchpad-open-about");
  assert.equal(el("about-modal-backdrop").getAttribute("aria-hidden"), "true");
  assert.equal(el("help-modal-backdrop").getAttribute("aria-hidden"), "true");
  assert.notEqual(el("find-bar").style.display, "flex");
  assert.equal(read("scratchpad_notes").length, 3);

  press("Escape");
  assert.equal(el("app").inert, false);
  assert.equal(document.activeElement, el("actions-btn"));
});

test("an empty collection has no selection and cannot open a pane", async t => {
  const { el, input, press, resultTitles, isOpen } = await boot(t, { storage: { scratchpad_notes: [] } });
  press("k", { ctrlKey: true });
  assert.equal(isOpen(), true);
  assert.deepEqual(resultTitles(), []);
  assert.match(el("quick-switcher-status").textContent, /No scratchpads in this collection/);
  press("ArrowDown");
  press("Enter", { ctrlKey: true });
  assert.equal(input.hasAttribute("aria-activedescendant"), false);
  assert.equal(isOpen(), true);
  assert.equal(el("split-note-btn").getAttribute("aria-pressed"), "false");
});

test("read-only recovery allows navigation without writing any data", async t => {
  const rawFolders = "[{ broken";
  const { document, el, primary, press, type, storage } = await boot(t, {
    storage: { scratchpad_folders: rawFolders }
  });
  assert.equal(el("local-recovery-banner").hidden, false);
  assert.equal(primary.readOnly, true);
  const saved = storage.getItem("scratchpad_notes");
  press("k", { ctrlKey: true });
  type("Inventory");
  press("Enter");
  assert.equal(primary.value, notes[1].content);
  assert.equal(document.activeElement, primary.contentDOM);
  assert.equal(primary.readOnly, true);
  assert.equal(storage.getItem("scratchpad_notes"), saved);
  assert.equal(storage.getItem("scratchpad_folders"), rawFolders);
});

test("a live MCP rename updates the open switcher and preserves the highlighted note", async t => {
  const app = await boot(t, {
    handlers: { start_mcp_server: () => ({ command: "/scratchpad", args: ["--mcp-stdio"] }) }
  });
  app.click("agent-access-toggle-btn");
  await app.settle();
  app.click("mcp-permission-rename_note");
  await app.settle();
  const { collectionId, noteRevisions } = app.invocations.findLast(call => call.command === "update_mcp_snapshot").args;
  app.primary.focus();
  app.press("k", { ctrlKey: true });
  app.press("ArrowDown");
  assert.match(app.selected().textContent, /Inventory/);
  await app.emit("mcp-write-request", {
    ticket: "rename-in-switcher", operation: "rename_note",
    arguments: { collectionId, requestId: "rename-in-switcher", noteId: "data", expectedRevision: noteRevisions.data, title: "Stock" }
  });
  assert.equal(app.invocations.findLast(call => call.command === "complete_mcp_write").args.result.ok, true);
  assert.match(app.selected().textContent, /Stock/);
  assert.equal(app.document.activeElement, app.input);
  app.press("Enter");
  assert.equal(app.el("note-title").value, "Stock");
});
