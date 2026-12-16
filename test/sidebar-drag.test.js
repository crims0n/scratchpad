// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement } from "./helpers/app-harness.js";

const notes = [
  { id: "a", title: "Alpha", content: "Alpha", updatedAt: 3, isTitleLocked: true },
  { id: "b", title: "Beta", content: "Beta", updatedAt: 2, isTitleLocked: true },
  { id: "c", title: "Gamma", content: "Gamma", updatedAt: 1, isTitleLocked: true, folderId: "work" }
];

test("dragging a note marks one drop target at a time and drops into a folder", async () => {
  const app = await bootApp({ storage: { scratchpad_notes: notes, scratchpad_folders: [{ id: "work", name: "Work" }] } });
  const { document, MouseEvent } = app.dom.window;
  const pointer = (type, target, x, y) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
    Object.defineProperty(event, "pointerId", { value: 1 });
    target.dispatchEvent(event);
  };
  let under = null;
  let hitTests = 0;
  document.elementFromPoint = () => { hitTests += 1; return under; };
  const item = id => document.querySelector(`.note-item[data-id="${id}"]`);
  const folderHeader = () => document.querySelector('.note-folder-header[data-section-id="work"]');
  const marked = () => [...document.querySelectorAll(".drag-over-top, .drag-over-bottom, .drag-over-folder")];

  pointer("pointerdown", item("a"), 10, 10);
  under = item("b");
  pointer("pointermove", app.dom.window, 10, 40);
  assert.deepEqual(marked(), [item("b")]);
  under = folderHeader();
  pointer("pointermove", app.dom.window, 10, 80);
  assert.deepEqual(marked(), [folderHeader()], "the previous target is cleared when the target changes");
  assert.equal(hitTests, 2, "one hit test per move");
  pointer("pointerup", app.dom.window, 10, 80);
  assert.deepEqual(marked(), []);
  assert.equal(app.read("scratchpad_notes").find(note => note.id === "a").folderId, "work");
  assert.equal(getAppElement("editor").value, "Alpha");
});
