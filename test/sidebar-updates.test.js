// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement, settle, waitForAppCondition } from "./helpers/app-harness.js";

const notes = [
  { id: "a", title: "Alpha", content: "First note", updatedAt: 3, isTitleLocked: true },
  { id: "b", title: "Beta", content: "Second note", updatedAt: 2, isTitleLocked: true, folderId: "work" },
  { id: "c", title: "Gamma", content: "Third note", updatedAt: 1, isTitleLocked: true, isPinned: true }
];
const storage = { scratchpad_notes: notes, scratchpad_folders: [{ id: "work", name: "Work" }] };

const row = (id) => document.querySelector(`.note-item[data-id="${id}"]`);

test("note selection updates the previous and next rows in place", async () => {
  await bootApp({ storage });
  const original = notes.map(({ id }) => row(id));
  const folder = document.querySelector(".note-folder-header");
  row("a").click();
  row("b").focus();
  row("b").dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
  assert.equal(getAppElement("editor").value, "Second note");
  assert.equal(document.activeElement, original[1]);
  assert.equal(row("a").classList.contains("active"), false);
  assert.equal(row("a").hasAttribute("aria-current"), false);
  assert.equal(row("b").classList.contains("active"), true);
  assert.equal(row("b").getAttribute("aria-current"), "true");
  assert.deepEqual(notes.map(({ id }) => row(id)), original);
  assert.equal(document.querySelector(".note-folder-header"), folder);
});

test("primary and secondary autosaves update row content without replacing controls", async () => {
  const app = await bootApp({ instance: 2, storage });
  row("a").click();
  app.click("split-note-btn");
  const select = document.getElementById("secondary-note-select");
  select.value = "b";
  select.dispatchEvent(new window.Event("change", { bubbles: true }));
  const original = notes.map(({ id }) => row(id));
  const untouchedTitle = row("c").querySelector(".note-item-title").firstChild;
  const pin = row("a").querySelector(".note-item-pin");

  const title = document.getElementById("note-title");
  title.value = "<Updated & literal>";
  title.dispatchEvent(new window.Event("input", { bubbles: true }));
  const secondary = getAppElement("secondary-editor");
  secondary.value = "{\"changed\": true}";
  secondary.dispatchEvent(new window.Event("input", { bubbles: true }));
  pin.focus();

  await waitForAppCondition(() => row("a")?.querySelector(".note-item-title")?.textContent === title.value &&
    row("b")?.querySelector(".note-format-badge")?.textContent === "JSON");
  assert.equal(row("a").querySelector(".note-item-title").children.length, 0);
  assert.equal(pin.getAttribute("aria-label"), "Pin <Updated & literal>");
  assert.equal(row("a").getAttribute("aria-label"), "Open <Updated & literal>, detected format TXT");
  assert.match(row("b").querySelector(".note-item-snippet").textContent, /changed/);
  assert.equal(document.activeElement, pin);
  assert.deepEqual(notes.map(({ id }) => row(id)), original);
  assert.equal(row("c").querySelector(".note-item-title").firstChild, untouchedTitle);
  assert.equal(app.read("scratchpad_notes").find(({ id }) => id === "b").content, secondary.value);
});

test("autosave refreshes search membership and folder counts when a note stops matching", async () => {
  await bootApp({ instance: 3, storage });
  row("b").click();
  const search = document.getElementById("search-input");
  search.value = "Second";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  await waitForAppCondition(() => !row("a") && !row("c"));
  assert.equal(document.querySelector(".note-folder-count").textContent, "1");

  const editor = getAppElement("editor");
  editor.value = "No matching text";
  editor.dispatchEvent(new window.Event("input", { bubbles: true }));
  await waitForAppCondition(() => !row("b"));
  assert.equal(document.querySelector(".note-folder-header"), null);
  assert.equal(editor.value, "No matching text");

  editor.value = "Second again";
  editor.dispatchEvent(new window.Event("input", { bubbles: true }));
  await waitForAppCondition(() => row("b")?.getAttribute("aria-current") === "true");
  assert.equal(document.querySelector(".note-folder-count").textContent, "1");
});

test("MCP rename updates a row in place while MCP move rebuilds sections and folder counts", async () => {
  const app = await bootApp({
    instance: 4, storage,
    handlers: { start_mcp_server: () => ({ command: "/scratchpad", args: ["--mcp-stdio"] }) }
  });
  const snapshot = () => app.invocations.findLast(({ command }) => command === "update_mcp_snapshot").args;
  const send = async (operation, requestId, expectedRevision, extra) => {
    await app.emit("mcp-write-request", {
      ticket: requestId, operation,
      arguments: { collectionId: snapshot().collectionId, requestId, noteId: "a", expectedRevision, ...extra }
    });
    return app.invocations.findLast(({ command, args }) => command === "complete_mcp_write" && args.ticket === requestId).args.result;
  };
  assert.equal(row("a").querySelector(".note-item-delete").title, "Delete scratchpad");
  const originalRow = row("a");

  app.click("agent-access-toggle-btn");
  await settle();
  app.click("mcp-permission-rename_note");
  await settle();
  app.click("mcp-permission-move_note");
  await settle();

  const renamed = await send("rename_note", "rename", snapshot().noteRevisions.a, { title: "Alpha renamed" });
  assert.equal(renamed.ok, true, renamed.error);
  assert.equal(row("a"), originalRow);
  assert.equal(row("a").querySelector(".note-item-title").textContent, "Alpha renamed");

  const movedIn = await send("move_note", "move-in", renamed.revision, { folderId: "work" });
  assert.equal(movedIn.ok, true, movedIn.error);
  assert.equal(row("a").closest(".note-folder-section")?.dataset.sectionId, "work");
  assert.equal(document.querySelector('.note-folder-section[data-section-id="work"] .note-folder-count').textContent, "2");
  assert.equal(document.querySelector(".top-level-notes-divider"), null);

  const movedOut = await send("move_note", "move-out", movedIn.revision, { folderId: null });
  assert.equal(movedOut.ok, true, movedOut.error);
  assert.equal(row("a").closest(".note-folder-section"), null);
  assert.equal(document.querySelector('.note-folder-section[data-section-id="work"] .note-folder-count').textContent, "1");
  assert.notEqual(document.querySelector(".top-level-notes-divider"), null);
});
