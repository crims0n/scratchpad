// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement } from "./helpers/app-harness.js";

const initialNotes = [
  { id: "a", title: "Note A", content: "Original A", updatedAt: 2, isTitleLocked: true },
  { id: "b", title: "Note B", content: "Original B", updatedAt: 1, isTitleLocked: true }
];

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function bootWorkspace(t, { instance, beforeNoteSave, beforeFullSave }) {
  let savedNotes = structuredClone(initialNotes);
  const writes = [];
  const app = await bootApp({ instance, handlers: {
    load_workspace_preference: () => "/tmp/workspace-save-recovery.db",
    load_db_notes: () => structuredClone(savedNotes),
    save_note_db: async ({ note }) => {
      writes.push(`note ${note.id}`);
      await beforeNoteSave?.(note);
      savedNotes = savedNotes.map(saved => saved.id === note.id ? structuredClone(note) : saved);
    },
    save_workspace_db: async ({ notes }) => {
      writes.push("workspace");
      await beforeFullSave?.();
      savedNotes = structuredClone(notes);
    }
  } });
  t.after(() => app.dom.window.close());
  const { document, Event } = app.dom.window;
  return {
    app,
    writes,
    status: document.getElementById("save-status"),
    contents: () => Object.fromEntries(savedNotes.map(note => [note.id, note.content])),
    select: id => document.querySelector(`.note-item[data-id="${id}"]`).click(),
    edit: text => {
      const editor = getAppElement("editor", document);
      editor.value = text;
      editor.dispatchEvent(new Event("input"));
    }
  };
}

test("saving Note B retries a failed Note A write before reporting the workspace saved", async t => {
  let fullWriteFails = true;
  const { app, writes, status, contents, select } = await bootWorkspace(t, {
    instance: 1,
    beforeNoteSave: note => { if (note.id === "a") throw new Error("Note A write failed"); },
    beforeFullSave: () => { if (fullWriteFails) throw new Error("Workspace still unavailable"); }
  });

  await app.type("Edited A");
  assert.equal(status.textContent, "Save failed");
  assert.equal(contents().a, "Original A");

  select("b");
  await app.type("Edited B");
  assert.deepEqual(writes, ["note a", "workspace"]);
  assert.equal(status.textContent, "Save failed");
  assert.deepEqual(contents(), { a: "Original A", b: "Original B" });

  fullWriteFails = false;
  await app.type("Edited B again");
  assert.deepEqual(writes, ["note a", "workspace", "workspace"]);
  assert.deepEqual(contents(), { a: "Edited A", b: "Edited B again" });
  assert.equal(status.textContent, "Saved (workspace-save-recovery.db)");

  await app.type("Normal incremental save");
  assert.deepEqual(writes, ["note a", "workspace", "workspace", "note b"]);
});

test("an edit made during a full workspace write stays dirty until its own write finishes", { timeout: 5000 }, async t => {
  const fullStarted = deferred(), finishFull = deferred();
  const noteStarted = deferred(), finishNote = deferred();
  t.after(() => { finishFull.resolve(); finishNote.resolve(); });
  const { app, status, contents, select, edit } = await bootWorkspace(t, {
    instance: 2,
    beforeFullSave: () => { fullStarted.resolve(); return finishFull.promise; },
    beforeNoteSave: () => { noteStarted.resolve(); return finishNote.promise; }
  });

  edit("Included in the full save");
  app.click("new-note-btn");
  await fullStarted.promise;
  select("a");
  edit("Typed during the full save");
  finishFull.resolve();

  await noteStarted.promise;
  assert.equal(contents().a, "Included in the full save");
  assert.equal(status.textContent, "Saving...");
  assert.equal(status.classList.contains("unsaved"), true);
  finishNote.resolve();
  await app.settle();
  assert.equal(contents().a, "Typed during the full save");
  assert.equal(status.textContent, "Saved (workspace-save-recovery.db)");
});

test("a newer collection change stays dirty when an older workspace snapshot succeeds", { timeout: 5000 }, async t => {
  const firstStarted = deferred(), finishFirst = deferred();
  const secondStarted = deferred(), finishSecond = deferred();
  t.after(() => { finishFirst.resolve(); finishSecond.resolve(); });
  let fullWrites = 0;
  const { app, writes, status, contents, select } = await bootWorkspace(t, {
    instance: 3,
    beforeFullSave: async () => {
      fullWrites += 1;
      if (fullWrites === 1) {
        firstStarted.resolve();
        await finishFirst.promise;
      } else if (fullWrites === 2) {
        secondStarted.resolve();
        await finishSecond.promise;
        throw new Error("Second collection write failed");
      }
    }
  });

  app.click("new-note-btn");
  await firstStarted.promise;
  app.click("new-note-btn");
  finishFirst.resolve();
  await secondStarted.promise;
  assert.equal(Object.keys(contents()).length, 3);
  assert.equal(status.textContent, "Saving...");
  finishSecond.resolve();
  await app.settle();
  assert.equal(status.textContent, "Save failed");

  select("b");
  await app.type("Retry the collection with this edit");
  assert.deepEqual(writes, ["workspace", "workspace", "workspace"]);
  assert.equal(Object.keys(contents()).length, 4);
  assert.equal(contents().b, "Retry the collection with this edit");
  assert.equal(status.textContent, "Saved (workspace-save-recovery.db)");
});
