// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement } from "./helpers/app-harness.js";

const note = { id: "saved", title: "Saved note", content: "Keep this note", updatedAt: 1, isTitleLocked: true };
let instance = 17800;

async function boot(t, options) {
  const app = await bootApp({ instance: ++instance, ...options });
  t.after(() => {
    app.dom.window.dispatchEvent(new app.dom.window.Event("pagehide"));
    app.dom.window.close();
  });
  return app;
}

function failStorage(t, window, method, keys, errorName) {
  const prototype = window.Storage.prototype;
  const original = prototype[method];
  return t.mock.method(prototype, method, function (key, ...args) {
    if (keys.includes(key)) throw new window.DOMException("Storage unavailable", errorName);
    return original.call(this, key, ...args);
  });
}

test("startup still applies the theme and layout and loads notes when preference writes fail", async t => {
  const app = await boot(t, {
    storage: { scratchpad_notes: [note], scratchpad_active_theme: "default-light", scratchpad_layout_mode: "split" },
    beforeBoot: window => failStorage(t, window, "setItem",
      ["scratchpad_active_theme", "color-scheme", "scratchpad_layout_mode"], "QuotaExceededError")
  });
  const { document } = app.dom.window;
  assert.deepEqual(app.sidebarTitles(), [note.title]);
  assert.ok(document.documentElement.classList.contains("theme-light"));
  assert.ok(document.getElementById("app").classList.contains("mode-split"));
});

test("unreadable legacy and display preferences still allow the remembered native workspace to load", async t => {
  const legacyPath = "/fixture/legacy.sqlite";
  const workspacePath = "/fixture/native.sqlite";
  let failedRead;
  const app = await boot(t, {
    storage: { scratchpad_notes: [note], scratchpad_active_db: legacyPath,
      scratchpad_editor_zoom: "1.4", scratchpad_active_theme: "default-light" },
    handlers: { load_workspace_preference: () => workspacePath,
      load_db_notes: () => [{ ...note, title: "Workspace note" }] },
    beforeBoot: window => {
      failedRead = failStorage(t, window, "getItem",
        ["scratchpad_active_db", "scratchpad_editor_zoom", "scratchpad_active_theme"], "SecurityError");
    }
  });
  assert.deepEqual(app.invocations.find(call => call.command === "load_workspace_preference").args,
    { legacyStorageUnavailable: true });
  assert.deepEqual(app.sidebarTitles(), ["Workspace note"]);
  assert.ok(app.dom.window.document.documentElement.classList.contains("theme-dark"));
  failedRead.mock.restore();
  assert.equal(app.storage.getItem("scratchpad_active_db"), legacyPath);
  assert.equal(app.storage.getItem("scratchpad_active_theme"), "default-light");
});

test("an unreadable theme library keeps the stored selection and rejects imports that would overwrite it", async t => {
  const original = [{ id: "custom-saved", name: "Saved", background: "#101010", foreground: "#efefef" }];
  let failedRead;
  const app = await boot(t, {
    storage: { scratchpad_notes: [note], scratchpad_custom_themes: original, scratchpad_active_theme: original[0].id },
    handlers: { import_file_native: () => ({ title: "new.json",
      content: JSON.stringify({ name: "New theme", background: "#111111", foreground: "#fefefe" }) }) },
    beforeBoot: window => {
      failedRead = failStorage(t, window, "getItem", ["scratchpad_custom_themes"], "SecurityError");
    }
  });
  assert.ok(app.dom.window.document.documentElement.classList.contains("theme-dark"));
  assert.equal(app.storage.getItem("scratchpad_active_theme"), original[0].id);
  app.click("theme-import-btn");
  await app.settle();
  const alert = app.invocations.find(call => call.command === "show_alert_dialog");
  assert.match(alert?.args.message, /Could not read saved themes/);
  failedRead.mock.restore();
  assert.deepEqual(app.read("scratchpad_custom_themes"), original);
});

for (const mode of ["local", "workspace"]) {
  test(`New Note saves and renders in ${mode} mode when collapsed-folder persistence fails`, async t => {
    const workspacePath = "/fixture/notes.sqlite";
    const handlers = mode === "workspace"
      ? { load_workspace_preference: () => workspacePath, load_db_notes: () => [note] } : {};
    const app = await boot(t, {
      storage: { scratchpad_notes: [note], scratchpad_collapsed_folders: ["__unfiled__"] }, handlers,
      beforeBoot: window => {
        failStorage(t, window, "setItem", ["scratchpad_collapsed_folders"], "QuotaExceededError");
        if (mode === "workspace") {
          failStorage(t, window, "removeItem", ["scratchpad_active_db"], "SecurityError");
        }
      }
    });
    app.click("new-note-btn");
    await app.settle();
    assert.ok(app.sidebarTitles().includes("Untitled Scratchpad"));
    const saved = mode === "workspace"
      ? app.invocations.find(call => call.command === "save_workspace_db")?.args.notes
      : app.read("scratchpad_notes");
    assert.equal(saved?.length, 2);
    assert.equal(saved.find(candidate => candidate.id !== note.id).title, "Untitled Scratchpad");
    assert.deepEqual(app.read("scratchpad_collapsed_folders"), ["__unfiled__"]);
  });
}

test("local structural saves keep their failure status until a successful retry", async t => {
  let failedWrite;
  const app = await boot(t, {
    storage: { scratchpad_notes: [note] },
    handlers: { save_file_native: () => { throw "Cancelled"; } },
    beforeBoot: window => {
      failedWrite = failStorage(t, window, "setItem", ["scratchpad_notes"], "QuotaExceededError");
    }
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { document } = app.dom.window;
  const status = document.getElementById("save-status");
  app.click("new-note-btn");
  assert.match(status.textContent, /Local save failed/);
  assert.ok(app.sidebarTitles().includes("Untitled Scratchpad"));
  assert.deepEqual(app.read("scratchpad_notes"), [note]);

  t.mock.timers.tick(2000);
  assert.equal(status.textContent, "Save failed");
  assert.ok(status.classList.contains("unsaved"));
  app.click("new-note-btn");
  assert.equal(status.textContent, "Save failed");
  assert.deepEqual(app.read("scratchpad_notes"), [note]);

  app.click("export-btn");
  assert.equal(app.invocations.at(-1).command, "save_file_native");
  assert.equal(status.textContent, "Save failed");
  await new Promise(setImmediate);
  assert.equal(status.textContent, "Save failed");

  getAppElement("editor", document).applyEdit({ value: "Still unsaved", selectionStart: 13, selectionEnd: 13 });
  assert.equal(status.textContent, "Save failed");
  t.mock.timers.tick(400);
  assert.equal(status.textContent, "Save failed");
  assert.deepEqual(app.read("scratchpad_notes"), [note]);

  failedWrite.mock.restore();
  document.querySelector(`.note-item[data-id="${note.id}"] .note-item-pin`).click();
  assert.equal(status.textContent, "Note pinned to top");
  t.mock.timers.tick(2000);
  assert.equal(status.textContent, "Saved");
  assert.equal(status.classList.contains("unsaved"), false);
  const saved = app.read("scratchpad_notes");
  assert.equal(saved.length, 3);
  assert.equal(saved[0].id, note.id);
  assert.equal(saved[0].isPinned, true);
  assert.ok(saved.some(candidate => candidate.content === "Still unsaved"));
});

test("failed local MCP edits keep their failure status across canceled exports until retry succeeds", async t => {
  let failedWrite;
  const app = await boot(t, {
    storage: { scratchpad_notes: [note] },
    handlers: {
      start_mcp_server: () => ({ command: "/scratchpad", args: ["--mcp-stdio"] }),
      save_file_native: () => { throw "Cancelled"; }
    },
    beforeBoot: window => {
      failedWrite = failStorage(t, window, "setItem", ["scratchpad_notes"], "QuotaExceededError");
    }
  });
  const { document } = app.dom.window;
  const status = document.getElementById("save-status");
  const snapshot = () => app.invocations.findLast(call => call.command === "update_mcp_snapshot").args;
  let ticket = 0;
  const send = async args => {
    const id = String(++ticket);
    await app.emit("mcp-write-request", { ticket: id, operation: "append_to_note", arguments: args });
    return app.invocations.findLast(call => call.command === "complete_mcp_write" && call.args.ticket === id).args.result;
  };
  app.click("agent-access-toggle-btn");
  await app.settle();
  app.click("mcp-permission-append_to_note");
  await app.settle();

  const args = {
    collectionId: snapshot().collectionId,
    requestId: "append-retry",
    noteId: note.id,
    expectedRevision: snapshot().noteRevisions[note.id],
    content: "\nAppended"
  };
  assert.equal((await send(args)).ok, false);
  assert.equal(status.textContent, "Save failed");

  app.click("export-btn");
  await app.settle();
  assert.equal(status.textContent, "Save failed");

  failedWrite.mock.restore();
  assert.equal((await send(args)).ok, true);
  assert.equal(status.textContent, "Saved");
  assert.equal(status.classList.contains("unsaved"), false);
  assert.equal(app.read("scratchpad_notes")[0].content, `${note.content}\nAppended`);
});

test("a failed local collection retry leaves an MCP creation staged until it can be saved", async t => {
  let failedWrite;
  const app = await boot(t, {
    storage: { scratchpad_notes: [note] },
    handlers: { start_mcp_server: () => ({ command: "/scratchpad", args: ["--mcp-stdio"] }) },
    beforeBoot: window => {
      failedWrite = failStorage(t, window, "setItem", ["scratchpad_folders"], "QuotaExceededError");
    }
  });
  app.click("new-note-btn");
  app.click("agent-access-toggle-btn");
  await app.settle();
  app.click("mcp-permission-create_note");
  await app.settle();

  const { collectionId } = app.invocations.findLast(call => call.command === "update_mcp_snapshot").args;
  const args = { collectionId, requestId: "create-after-failure", title: "Agent note", folderId: null };
  const send = async ticket => {
    await app.emit("mcp-write-request", { ticket, operation: "create_note", arguments: args });
    return app.invocations.findLast(call => call.command === "complete_mcp_write" && call.args.ticket === ticket).args.result;
  };

  assert.equal((await send("first")).ok, false);
  assert.ok(!app.sidebarTitles().includes(args.title));
  assert.ok(!app.read("scratchpad_notes").some(candidate => candidate.title === args.title));

  failedWrite.mock.restore();
  const saved = await send("retry");
  assert.equal(saved.ok, true);
  assert.equal((await send("repeat")).note.id, saved.note.id);
  assert.equal(app.read("scratchpad_notes").filter(candidate => candidate.title === args.title).length, 1);
});

test("emptying local trash after a quota failure persists pending notes and restores Saved status", async t => {
  let failedWrite;
  const trashed = {
    id: "trash-1",
    deletedAt: 1,
    folderName: null,
    note: { id: "old", title: "Old", content: "Large deleted note", updatedAt: 1, isTitleLocked: true }
  };
  const app = await boot(t, {
    storage: { scratchpad_notes: [note], scratchpad_trash: [trashed] },
    beforeBoot: window => {
      failedWrite = failStorage(t, window, "setItem", ["scratchpad_notes"], "QuotaExceededError");
    }
  });
  const { document } = app.dom.window;
  const status = document.getElementById("save-status");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  app.click("new-note-btn");
  assert.match(status.textContent, /Local save failed/);
  t.mock.timers.tick(2000);
  assert.equal(status.textContent, "Save failed");

  failedWrite.mock.restore();
  document.getElementById("trash-btn").dispatchEvent(new app.dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  app.click("trash-menu-empty");
  app.click("confirm-empty-trash-btn");
  await new Promise(setImmediate);

  assert.equal(status.textContent, "Saved");
  assert.equal(status.classList.contains("unsaved"), false);
  assert.deepEqual(app.read("scratchpad_trash"), []);
  assert.equal(app.read("scratchpad_notes").length, 2);
});

test("the recovery button exports a native copy when the legacy recovery key cannot be read", async t => {
  const app = await boot(t, {
    storage: { scratchpad_notes: [note] }, recoveryCopies: ["native recovery copy"],
    beforeBoot: window => failStorage(t, window, "getItem", ["scratchpad_local_recovery"], "SecurityError")
  });
  app.click("local-recovery-export-btn");
  await app.settle();
  const saved = app.invocations.find(call => call.command === "save_recovery_file_native");
  assert.ok(saved);
  const exported = JSON.parse(saved.args.content);
  assert.deepEqual(exported.preservedCopies, ["native recovery copy"]);
  assert.deepEqual(exported.unreadableKeys, ["scratchpad_local_recovery"]);
  assert.deepEqual(app.read("scratchpad_notes"), [note]);
});
