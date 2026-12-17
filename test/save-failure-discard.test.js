// SPDX-License-Identifier: GPL-3.0-or-later

// A save that keeps failing must not trap the user: after a failed flush,
// close, quit and collection switching offer an explicit discard choice. Only
// that choice discards edits, and a successful save never asks.

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement, settle } from "./helpers/app-harness.js";

let instance = 15200;
const notes = [{ id: "note", title: "Note", content: "original", updatedAt: 1, isTitleLocked: true }];

async function boot({ discard, fail = true, quitAccepted = true }) {
  let closeHandler, destroyed = 0;
  const app = await bootApp({ instance: instance++, handlers: {
    load_workspace_preference: () => "/tmp/save-failure-discard.db",
    start_mcp_server: () => ({ command: "/scratchpad", args: ["--mcp-stdio"] }),
    load_db_notes: () => notes,
    save_workspace_db: () => { if (fail) throw new Error("read-only file system"); },
    complete_native_quit: () => quitAccepted,
    confirm_discard_unsaved: () => discard
  }, windowApi: { getCurrentWindow: () => ({
    onCloseRequested: async handler => { closeHandler = handler; },
    destroy: async () => { destroyed += 1; }
  }) } });
  getAppElement("editor").applyEdit({ value: "unsaved edit", selectionStart: 0, selectionEnd: 0 });
  return { app, close: () => closeHandler({ preventDefault() {} }), destroyed: () => destroyed };
}

const prompts = app => app.invocations.filter(call => call.command === "confirm_discard_unsaved").map(call => call.args);
const commands = app => app.invocations.map(call => call.command);

test("a failed close keeps the window and edits unless discarding is chosen", async () => {
  const kept = await boot({ discard: false });
  await kept.close();
  assert.equal(kept.destroyed(), 0);
  assert.deepEqual(prompts(kept.app), [{ action: "close" }]);
  assert.match(document.getElementById("save-status").textContent, /close cancelled/);
  assert.equal(getAppElement("editor").value, "unsaved edit");
  assert.equal(getAppElement("editor").readOnly, false);
  kept.app.dom.window.close();

  const discarded = await boot({ discard: true });
  await discarded.close();
  assert.equal(discarded.destroyed(), 1);
  discarded.app.dom.window.close();
});

test("a successful save closes without asking to discard", async () => {
  const saved = await boot({ discard: true, fail: false });
  await saved.close();
  assert.equal(saved.destroyed(), 1);
  assert.deepEqual(prompts(saved.app), []);
  saved.app.dom.window.close();
});

test("a failed native quit is declined before discarding is offered", async () => {
  const kept = await boot({ discard: false });
  await kept.app.emit("scratchpad-native-quit", "kept");
  assert.equal(kept.destroyed(), 0);
  assert.equal(getAppElement("editor").value, "unsaved edit");
  kept.app.dom.window.close();

  const discarded = await boot({ discard: true });
  await discarded.app.emit("scratchpad-native-quit", "discarded");
  const order = commands(discarded.app);
  assert.ok(order.indexOf("complete_native_quit") < order.indexOf("confirm_discard_unsaved"),
    "the quit reply must be sent before the choice so the watchdog cannot prompt over it");
  assert.deepEqual(discarded.app.invocations.find(call => call.command === "complete_native_quit").args,
    { requestId: "discarded", saved: false });
  assert.deepEqual(prompts(discarded.app), [{ action: "quit" }]);
  assert.equal(discarded.destroyed(), 1);
  discarded.app.dom.window.close();
});

test("a quit decline the native watchdog already claimed does not stack a discard alert", async () => {
  // The watchdog's timeout alert is up and offers Quit Without Saving itself.
  const { app, destroyed } = await boot({ discard: true, quitAccepted: false });
  await app.emit("scratchpad-native-quit", "claimed");
  assert.deepEqual(app.invocations.find(call => call.command === "complete_native_quit").args,
    { requestId: "claimed", saved: false });
  assert.deepEqual(prompts(app), []);
  assert.equal(destroyed(), 0);
  assert.equal(document.getElementById("app").inert, false);
  assert.equal(getAppElement("editor").readOnly, false);
  assert.equal(getAppElement("editor").value, "unsaved edit");
  app.dom.window.close();
});

test("collection writes stay locked while the quit discard choice is pending", async () => {
  let choose;
  const { app, destroyed } = await boot({ discard: new Promise(resolve => { choose = resolve; }) });
  app.click("agent-access-toggle-btn");
  await settle();
  app.click("mcp-permission-create_note");
  await settle();
  const collectionId = app.invocations.findLast(call => call.command === "update_mcp_snapshot").args.collectionId;
  const quitting = app.emit("scratchpad-native-quit", "pending-choice");
  while (!prompts(app).length) await settle(5);

  // Declining the quit makes the native side emit its cancellation; it must
  // not release the lock while the developer is still choosing.
  await app.emit("scratchpad-native-quit-cancelled", "pending-choice");
  await app.emit("mcp-write-request", { ticket: "during-choice", operation: "create_note",
    arguments: { collectionId, requestId: "during-choice", title: "Must not be added" } });
  const write = app.invocations.findLast(call => call.command === "complete_mcp_write" && call.args.ticket === "during-choice");
  assert.equal(write.args.result.ok, false);
  assert.equal(document.getElementById("app").inert, true);
  assert.equal(getAppElement("editor").readOnly, true);
  assert.ok(!app.sidebarTitles().includes("Must not be added"));

  choose(false);
  await quitting;
  assert.equal(destroyed(), 0);
  assert.equal(document.getElementById("app").inert, false);
  assert.equal(getAppElement("editor").readOnly, false);
  assert.equal(getAppElement("editor").value, "unsaved edit");
  app.dom.window.close();
});

test("returning to local notes after a failed workspace save requires a discard choice", async () => {
  const kept = await boot({ discard: false });
  kept.app.click("db-disconnect-btn");
  await kept.app.settle();
  assert.deepEqual(prompts(kept.app), [{ action: "return-local" }]);
  assert.equal(document.getElementById("workspace-menu-value").textContent, "save-failure-discard.db");
  assert.equal(getAppElement("editor").value, "unsaved edit");
  kept.app.dom.window.close();

  const discarded = await boot({ discard: true });
  discarded.app.click("db-disconnect-btn");
  await discarded.app.settle();
  assert.equal(document.getElementById("workspace-menu-value").textContent, "Local notes");
  assert.doesNotMatch(document.getElementById("save-status").textContent, /Save failed/,
    "the workspace failure must not be reported against local notes");
  discarded.app.dom.window.close();
});
