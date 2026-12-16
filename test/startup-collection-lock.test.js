// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement } from "./helpers/app-harness.js";

const workspacePath = "/tmp/scratchpad-startup-lock.db";
const localNotes = [{ id: "local", title: "Local note", content: "Local contents", updatedAt: 1 }];
const workspaceNotes = [{ id: "workspace", title: "Workspace note", content: "Workspace contents", updatedAt: 1 }];

function deferred() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}

test("launch blocks local and workspace changes until the initial workspace has loaded", async t => {
  const preference = deferred();
  const workspaceRead = deferred();
  const workspaceReadStarted = deferred();
  const workspaceWrites = [];
  const app = await bootApp({ storage: { scratchpad_notes: localNotes }, handlers: {
    load_workspace_preference: () => preference.promise,
    load_db_notes: () => {
      workspaceReadStarted.resolve();
      return workspaceRead.promise;
    },
    save_workspace_db: args => workspaceWrites.push(structuredClone(args))
  } });
  t.after(async () => {
    preference.resolve(workspacePath);
    workspaceRead.resolve(workspaceNotes);
    await app.settle();
    app.dom.window.close();
  });

  const { document, KeyboardEvent } = app.dom.window;
  assert.ok(app.invocations.some(call => call.command === "load_workspace_preference"));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "n", ctrlKey: true, bubbles: true, cancelable: true }));
  const localWhileWaiting = app.read("scratchpad_notes");

  preference.resolve(workspacePath);
  await workspaceReadStarted.promise;
  app.click("new-note-btn");
  await app.settle();
  assert.deepEqual(workspaceWrites, [], "a workspace save must wait until the selected workspace is loaded");
  assert.deepEqual(localWhileWaiting, localNotes, "a shortcut must not write to the provisional local collection");
  assert.equal(document.getElementById("app").inert, true);
  assert.equal(getAppElement("editor", document).readOnly, true);

  workspaceRead.resolve(workspaceNotes);
  await app.settle();
  assert.equal(document.getElementById("app").inert, false);
  assert.equal(getAppElement("editor", document).readOnly, false);
  assert.deepEqual(app.sidebarTitles(), ["Workspace note"]);
  app.click("new-note-btn");
  await app.settle();
  assert.equal(workspaceWrites.length, 1);
  assert.equal(workspaceWrites[0].dbPath, workspacePath);
  assert.deepEqual(workspaceWrites[0].notes.map(note => note.title).sort(), ["Untitled Scratchpad", "Workspace note"]);
  assert.deepEqual(app.read("scratchpad_notes"), localNotes);
});

for (const action of ["close", "quit"]) {
  test(`native ${action} can proceed without saving a provisional collection`, async t => {
    const workspaceRead = deferred();
    const quitReply = deferred();
    const quitStarted = deferred();
    let closeHandler, destroyed = false;
    const app = await bootApp({ instance: action, storage: { scratchpad_notes: localNotes }, handlers: {
      load_workspace_preference: () => workspacePath,
      load_db_notes: () => workspaceRead.promise,
      complete_native_quit: () => { quitStarted.resolve(); return quitReply.promise; }
    }, windowApi: { getCurrentWindow: () => ({
      onCloseRequested: async handler => { closeHandler = handler; },
      destroy: async () => { destroyed = true; }
    }) } });
    t.after(async () => {
      workspaceRead.resolve(workspaceNotes);
      quitReply.resolve(false);
      await app.settle();
      app.dom.window.close();
    });

    assert.ok(app.invocations.some(call => call.command === "load_db_notes"));
    if (action === "close") {
      await closeHandler({ preventDefault() {} });
      assert.equal(destroyed, true);
    } else {
      const quitting = app.emit("scratchpad-native-quit", "quit-during-startup");
      await quitStarted.promise;
      assert.deepEqual(app.invocations.filter(call => call.command === "complete_native_quit").map(call => call.args), [
        { requestId: "quit-during-startup", saved: true }
      ]);
      assert.equal(destroyed, false);
      workspaceRead.resolve(workspaceNotes);
      await app.settle();
      assert.equal(app.dom.window.document.getElementById("app").inert, true, "a pending quit keeps the editor locked");
      quitReply.resolve(false);
      await quitting;
      await app.settle();
      assert.equal(app.dom.window.document.getElementById("app").inert, false);
      assert.deepEqual(app.sidebarTitles(), ["Workspace note"]);
    }
    assert.equal(app.invocations.some(call => call.command === "save_workspace_db"), false);
    assert.deepEqual(app.read("scratchpad_notes"), localNotes);
  });
}
