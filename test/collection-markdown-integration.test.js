// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement, waitForAppCondition } from "./helpers/app-harness.js";

const note = (id, content, options = {}) => ({
  id, title: id, content, updatedAt: 100, isTitleLocked: true, folderId: null, ...options
});
const local = note("Local", "Local note stays separate");
const storage = { scratchpad_notes: [local], scratchpad_folders: [], scratchpad_trash: [] };
const button = "collection-export-markdown-btn";
const status = () => document.getElementById("collection-backup-status").textContent;

function editPrimary(app, content) {
  const editor = getAppElement("editor");
  editor.value = content;
  editor.dispatchEvent(new app.dom.window.Event("input"));
}

test("collection Markdown export flushes the active workspace and sends only notes and folders", async () => {
  const folder = { id: "folder", name: "Re\u0301sume\u0301" };
  const pinned = note("Pinned", "Original", { title: "Cafe\u0301", folderId: folder.id, isPinned: true });
  const unfiled = note("Unfiled", "\uFEFFLine 1\r\nLine 2\nWithout final newline");
  const trash = [{ id: "deleted", note: note("Trash", "Deleted"), deletedAt: 200, folderName: null }];
  const path = "/tmp/active-workspace.db";
  const edited = "# Latest edit 🐈\n\nRaw content";
  let saved;
  let finish;
  let payload;
  const app = await bootApp({ storage, handlers: {
    load_workspace_preference: () => path,
    load_db_notes: () => [pinned, unfiled],
    load_db_folders: () => [folder],
    load_db_trash: () => trash,
    workspace_collection_initialized: () => true,
    save_workspace_db: args => { saved = args; },
    export_collection_markdown: args => {
      payload = args;
      return new Promise(resolve => { finish = resolve; });
    }
  } });
  try {
    saved = undefined;
    assert.equal(document.getElementById("collection-menu-heading").textContent, "Workspace");
    editPrimary(app, edited);
    app.click(button);
    await waitForAppCondition(() => finish);
    assert.equal(saved.dbPath, path);
    assert.equal(saved.notes[0].content, edited);
    assert.deepEqual(payload.notes, [
      { title: "Café", content: edited, folderId: "folder" },
      { title: "Unfiled", content: unfiled.content, folderId: null }
    ]);
    assert.deepEqual(payload.folders, [{ id: "folder", name: "Résumé" }]);
    assert.equal(Object.hasOwn(payload, "trash"), false);
    assert.match(payload.timestamp, /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ$/);
    assert.ok(getAppElement("editor").readOnly);
    assert.equal(document.getElementById("collection-backup-privacy").hidden, true);
    app.click(button);
    assert.equal(app.invocations.filter(call => call.command === "export_collection_markdown").length, 1);
    finish("/tmp/Scratchpad Markdown export");
    await waitForAppCondition(() => status().startsWith("Exported"));
    assert.match(status(), /Exported and verified 2 notes.*\n\/tmp\/Scratchpad Markdown export/);
    app.click("collection-restore-cancel");
    await waitForAppCondition(() => !getAppElement("editor").readOnly);
    assert.deepEqual(app.read("scratchpad_notes"), [local]);
    assert.deepEqual(app.sidebarTitles(), [pinned.title, unfiled.title]);
    assert.equal(getAppElement("editor").value, edited);
  } finally {
    app.dom.window.close();
  }
});

test("a failed save aborts before the folder picker opens", async () => {
  const app = await bootApp({ instance: 2, storage, handlers: {
    load_workspace_preference: () => "/tmp/save-error.db",
    workspace_collection_initialized: () => true,
    load_db_notes: () => [note("Workspace", "Old content")],
    save_workspace_db: () => { throw new Error("could not write workspace"); }
  } });
  try {
    editPrimary(app, "Unstored changes");
    app.click(button);
    await waitForAppCondition(() => status().startsWith("Markdown export failed"));
    assert.match(status(), /Pending edits could not be saved/);
    assert.equal(app.invocations.some(call => call.command === "export_collection_markdown"), false);
    app.click("collection-restore-cancel");
    await waitForAppCondition(() => !getAppElement("editor").readOnly);
    assert.equal(getAppElement("editor").value, "Unstored changes");
  } finally {
    app.dom.window.close();
  }
});

test("folder-picker cancellation is quiet and native write failure is reported", async () => {
  let failure = null;
  const app = await bootApp({ instance: 3, storage, handlers: {
    export_collection_markdown: args => {
      assert.deepEqual(args.notes, [{ title: "Local", content: local.content, folderId: null }]);
      if (failure) throw failure;
      return null;
    }
  } });
  const modal = document.getElementById("collection-backup-backdrop");
  try {
    const before = app.dumpStorage();
    app.click(button);
    await waitForAppCondition(() => app.invocations.some(call => call.command === "export_collection_markdown") && modal.style.display === "none");
    assert.deepEqual(app.dumpStorage(), before);
    failure = "Could not create or verify Local.md: disk full";
    app.click(button);
    await waitForAppCondition(() => status().startsWith("Markdown export failed"));
    assert.equal(status(), `Markdown export failed: ${failure}`);
    assert.deepEqual(app.dumpStorage(), before);
  } finally {
    app.dom.window.close();
  }
});
