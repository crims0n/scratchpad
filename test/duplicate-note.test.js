// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement, waitForAppCondition } from "./helpers/app-harness.js";

const folder = { id: "work", name: "Work" };
const note = (id, title, options = {}) => ({
  id, title, content: `Original ${id}`, updatedAt: 1, isTitleLocked: true, folderId: folder.id, ...options
});
const pinned = note("pinned", "Pinned", { isPinned: true });
const notes = [pinned, note("source", "Draft"), note("unfiled", "Other", { folderId: null }), note("next", "Next")];
const storage = { scratchpad_notes: notes, scratchpad_folders: [folder] };

function openMenu(id) {
  document.querySelector(`.note-item[data-id="${id}"]`).dispatchEvent(
    new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })
  );
  return document.getElementById("ctx-duplicate-note");
}

test("Duplicate Note copies pending edits from the secondary pane into the same folder and order", async () => {
  const app = await bootApp({ storage });
  try {
    app.click("split-note-btn");
    const primary = getAppElement("editor"), secondary = getAppElement("secondary-editor");
    const content = "# Latest draft\n\nText 📝\n";
    secondary.applyEdit({ value: content, selectionStart: 2, selectionEnd: 7 });
    const duplicate = openMenu("source");
    assert.equal(duplicate.style.display, "flex");
    assert.equal(duplicate.disabled, false);
    duplicate.click();
    const saved = app.read("scratchpad_notes");
    const copy = saved[2];
    assert.deepEqual(saved.map(item => item.title), ["Pinned", "Draft", "Draft (Copy)", "Other", "Next"]);
    assert.deepEqual(app.sidebarTitles(), ["Pinned", "Draft", "Draft (Copy)", "Next", "Other"]);
    assert.equal(copy.content, content);
    assert.equal(copy.folderId, folder.id);
    assert.equal(copy.isTitleLocked, true);
    assert.equal(copy.isPinned, false);
    assert.equal(saved[1].content, content);
    assert.notEqual(copy.id, saved[1].id);
    assert.equal(document.querySelector(".note-item.active").dataset.id, copy.id);
    assert.equal(primary.value, content);
    assert.equal(document.activeElement, primary.contentDOM);
    assert.equal(secondary.undo(), true, "the original keeps its own undo history");
    assert.equal(secondary.value, notes[1].content);
    assert.equal(primary.value, content);
    await waitForAppCondition(() => app.read("scratchpad_notes")[1].content === notes[1].content);
  } finally {
    app.dom.window.dispatchEvent(new app.dom.window.Event("pagehide"));
    app.dom.window.close();
  }
});

test("a pinned duplicate saves beside the original and the action is disabled during a collection transition", async () => {
  let unlock;
  const app = await bootApp({ instance: 2, storage, handlers: {
    load_workspace_preference: () => "/tmp/duplicate-test.db",
    workspace_collection_initialized: () => true,
    load_db_notes: () => notes,
    load_db_folders: () => [folder],
    export_collection_markdown: () => new Promise(resolve => { unlock = resolve; })
  } });
  try {
    const duplicate = openMenu("pinned");
    app.click("collection-export-markdown-btn");
    await waitForAppCondition(() => unlock);
    assert.equal(duplicate.disabled, true);
    duplicate.click();
    assert.deepEqual(app.sidebarTitles(), ["Pinned", "Draft", "Next", "Other"]);
    unlock(null);
    await waitForAppCondition(() => !duplicate.disabled);
    openMenu("pinned").click();
    const savedNotes = () => app.invocations.findLast(call => call.command === "save_workspace_db")?.args.notes;
    await waitForAppCondition(() => savedNotes()?.length === notes.length + 1);
    assert.deepEqual(savedNotes().slice(0, 2).map(({ title, folderId, isPinned, content }) => ({ title, folderId, isPinned, content })), [
      { title: "Pinned", folderId: folder.id, isPinned: true, content: pinned.content },
      { title: "Pinned (Copy)", folderId: folder.id, isPinned: true, content: pinned.content }
    ]);
    assert.deepEqual(app.read("scratchpad_notes"), notes);
  } finally {
    unlock?.(null);
    app.dom.window.close();
  }
});
