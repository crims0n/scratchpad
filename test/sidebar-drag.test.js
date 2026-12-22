// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement } from "./helpers/app-harness.js";

const notes = [
  { id: "a", title: "Alpha", content: "Alpha", updatedAt: 3, isTitleLocked: true },
  { id: "b", title: "Beta", content: "Beta", updatedAt: 2, isTitleLocked: true },
  { id: "c", title: "Gamma", content: "Gamma", updatedAt: 1, isTitleLocked: true, folderId: "work" }
];
const folders = [{ id: "work", name: "Work" }, { id: "personal", name: "Personal" }];

async function bootSidebar(instance) {
  const app = await bootApp({ instance, storage: { scratchpad_notes: notes, scratchpad_folders: folders } });
  const { window } = app.dom;
  const { document, MouseEvent } = window;
  const pointer = (type, target, x, y) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
    Object.defineProperty(event, "pointerId", { value: 1 });
    target.dispatchEvent(event);
  };
  const item = id => document.querySelector(`.note-item[data-id="${id}"]`);
  const folderHeader = id => document.querySelector(`.note-folder-header[data-section-id="${id}"]`);
  return { app, window, document, pointer, item, folderHeader };
}

test("dragging a note marks one drop target at a time and drops into a folder", async () => {
  const { app, window, document, pointer, item, folderHeader } = await bootSidebar(1);
  let under = null;
  let hitTests = 0;
  document.elementFromPoint = () => { hitTests += 1; return under; };
  const marked = () => [...document.querySelectorAll(".drag-over-top, .drag-over-bottom, .drag-over-folder")];

  pointer("pointerdown", item("a"), 10, 10);
  under = item("b");
  pointer("pointermove", window, 10, 40);
  assert.deepEqual(marked(), [item("b")]);
  under = folderHeader("work");
  pointer("pointermove", window, 10, 80);
  assert.deepEqual(marked(), [folderHeader("work")], "the previous target is cleared when the target changes");
  assert.equal(hitTests, 2, "one hit test per move");
  pointer("pointerup", window, 10, 80);
  assert.deepEqual(marked(), []);
  assert.equal(app.read("scratchpad_notes").find(note => note.id === "a").folderId, "work");
  assert.equal(getAppElement("editor").value, "Alpha");
});

test("autosave updates storage during inline folder creation and rename", async () => {
  const { app, window, document, folderHeader } = await bootSidebar(2);
  const sidebar = document.getElementById("note-list");
  const title = document.getElementById("note-title");
  function editTitle(value) {
    title.value = value;
    title.dispatchEvent(new window.Event("input", { bubbles: true }));
  }

  editTitle("Updated Alpha");
  app.click("new-folder-btn");
  const creating = sidebar.querySelector(".note-folder-input");
  await Promise.resolve();
  creating.value = "Projects";
  creating.setSelectionRange(1, 4);
  await app.settle(450);
  assert.equal(app.read("scratchpad_notes")[0].title, "Updated Alpha");
  assert.equal(sidebar.querySelector(".note-folder-input"), creating);
  assert.equal(document.activeElement, creating);
  assert.equal(creating.value, "Projects");
  assert.equal(creating.selectionStart, 1);
  assert.equal(creating.selectionEnd, 4);
  creating.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.ok(app.read("scratchpad_folders").some(folder => folder.name === "Projects"));

  editTitle("Another title");
  folderHeader("work").dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true }));
  app.click("ctx-folder-rename");
  const renaming = sidebar.querySelector(".note-folder-input");
  renaming.value = "Uncommitted";
  await app.settle(450);
  assert.equal(app.read("scratchpad_notes")[0].title, "Another title");
  assert.equal(sidebar.querySelector(".note-folder-input"), renaming);
  assert.equal(renaming.value, "Uncommitted");
  renaming.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(folderHeader("work").querySelector(".note-folder-name").textContent, "Work");
  assert.ok(app.sidebarTitles().includes("Another title"));
});

test("autosave and search keep note drag targets intact until drop", async () => {
  const { app, window, document, pointer, item, folderHeader } = await bootSidebar(3);
  const editor = getAppElement("editor");
  editor.value = "Changed content";
  editor.dispatchEvent(new window.Event("input"));
  const source = item("a");
  const target = folderHeader("work");
  document.elementFromPoint = () => target;
  pointer("pointerdown", source, 0, 0);
  pointer("pointermove", window, 0, 30);
  const search = document.getElementById("search-input");
  search.value = "Changed";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  await app.settle(450);
  assert.equal(app.read("scratchpad_notes")[0].content, "Changed content");
  assert.equal(item("a"), source);
  assert.equal(folderHeader("work"), target);
  assert.ok(target.classList.contains("drag-over-folder"));
  pointer("pointerup", window, 0, 30);
  assert.equal(app.read("scratchpad_notes").find(note => note.id === "a").folderId, "work");
  assert.equal(item("b"), null, "the pending search applies after the drop");
  assert.equal(document.querySelector(".drag-avatar"), null);
});

test("window blur cancels a note drag and the next click opens the note", async () => {
  const { app, window, document, pointer, item } = await bootSidebar(4);
  const source = item("b");
  document.elementFromPoint = () => item("a");
  pointer("pointerdown", source, 0, 0);
  pointer("pointermove", window, 0, 20);
  assert.ok(document.querySelector(".drag-over-bottom"));
  pointer("pointermove", window, 50, 30);
  const overlay = document.getElementById("split-drop-overlay");
  assert.equal(overlay.style.display, "flex");
  window.dispatchEvent(new window.Event("blur"));
  assert.equal(overlay.style.display, "none");
  assert.equal(document.querySelector(".drag-avatar, .dragging, .drag-over-bottom"), null);
  pointer("pointerup", window, 50, 30);
  assert.equal(app.read("scratchpad_notes")[0].id, "a");
  source.click();
  assert.equal(getAppElement("editor").value, "Beta");
});

test("window blur cancels a folder drag and applies an autosave's deferred refresh", async () => {
  const { app, window, document, pointer, folderHeader } = await bootSidebar(5);
  const title = document.getElementById("note-title");
  title.value = "Updated Alpha";
  title.dispatchEvent(new window.Event("input", { bubbles: true }));
  const source = folderHeader("work");
  const target = folderHeader("personal");
  document.elementFromPoint = () => target;
  pointer("pointerdown", source, 0, 0);
  pointer("pointermove", window, 0, 30);
  await app.settle(450);
  assert.equal(app.read("scratchpad_notes")[0].title, "Updated Alpha");
  assert.equal(folderHeader("work"), source);
  assert.ok(target.classList.contains("drag-over-folder"));
  window.dispatchEvent(new window.Event("blur"));
  assert.equal(document.querySelector(".drag-avatar, .dragging, .drag-over-folder"), null);
  assert.ok(app.sidebarTitles().includes("Updated Alpha"));
  assert.equal(folderHeader("work").dataset.justDragged, undefined);
  pointer("pointerup", window, 0, 30);
  assert.deepEqual(app.read("scratchpad_folders"), folders);
  folderHeader("work").querySelector("button").click();
  assert.equal(folderHeader("work").querySelector("button").getAttribute("aria-expanded"), "false");
});

test("a pending refresh waits for the click after a stationary pointer release", async () => {
  const { app, window, pointer, item } = await bootSidebar(6);
  const editor = getAppElement("editor");
  editor.value = "Changed content";
  editor.dispatchEvent(new window.Event("input"));
  const target = item("b");
  pointer("pointerdown", target, 0, 0);
  await app.settle(450);
  pointer("pointerup", window, 0, 0);
  assert.equal(item("b"), target);
  target.click();
  assert.equal(editor.value, "Beta");
  await app.settle();
  assert.ok(item("b").classList.contains("active"));
});

test("dropping on a note in another folder saves its destination and order", async () => {
  const { app, window, document, pointer, item } = await bootSidebar(7);
  document.elementFromPoint = () => item("c");
  pointer("pointerdown", item("a"), 0, 0);
  pointer("pointermove", window, 0, 30);
  assert.ok(item("c").classList.contains("drag-over-bottom"));
  pointer("pointerup", window, 0, 30);

  assert.deepEqual(app.read("scratchpad_notes").map(({ id }) => id), ["b", "c", "a"]);
  assert.equal(app.read("scratchpad_notes").at(-1).folderId, "work");
  assert.deepEqual([...item("c").parentElement.children].map(({ dataset }) => dataset.id), ["c", "a"]);
});

test("dropping a folder updates its order in either direction", async () => {
  const { app, window, document, pointer, folderHeader } = await bootSidebar(8);
  for (const [target, order] of [["work", ["personal", "work"]], ["work", ["work", "personal"]]]) {
    document.elementFromPoint = () => folderHeader(target);
    pointer("pointerdown", folderHeader("personal"), 0, 0);
    pointer("pointermove", window, 0, 30);
    assert.ok(folderHeader(target).classList.contains("drag-over-folder"));
    pointer("pointerup", window, 0, 30);
    assert.deepEqual(app.read("scratchpad_folders").map(({ id }) => id), order);
    assert.deepEqual([...document.querySelectorAll(".note-folder-header")].map(({ dataset }) => dataset.sectionId), order);
  }
});
