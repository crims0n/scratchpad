// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement, settle } from "./helpers/app-harness.js";

async function bootMcpEditor(t, instance, ...operations) {
  const app = await bootApp({ instance, storage: {
    scratchpad_notes: [
      { id: "primary", title: "Primary", content: "Shared line\n", updatedAt: 3, isTitleLocked: true },
      { id: "secondary", title: "Secondary", content: "Shared line\n", updatedAt: 2, isTitleLocked: true },
      { id: "spare", title: "Spare note", content: "Spare text", updatedAt: 1, isTitleLocked: true }
    ],
    scratchpad_folders: [{ id: "work", name: "Work" }, { id: "empty", name: "Empty folder" }]
  }, handlers: { start_mcp_server: () => ({ command: "/scratchpad", args: ["--mcp-stdio"] }) } });
  t.after(() => app.dom.window.close());

  app.click("agent-access-toggle-btn");
  await settle();
  for (const operation of operations) {
    app.click(`mcp-permission-${operation}`);
    await settle();
  }
  let ticket = 0;
  const write = async (operation, target, fields = {}) => {
    const snapshot = app.invocations.findLast(({ command }) => command === "update_mcp_snapshot").args;
    const id = String(++ticket);
    const isFolder = operation === "delete_folder";
    const args = {
      collectionId: snapshot.collectionId, requestId: id,
      ...(isFolder ? { folderId: target, expectedRevision: snapshot.folderRevisions[target] }
        : { noteId: target, expectedRevision: snapshot.noteRevisions[target] }),
      ...fields
    };
    await app.emit("mcp-write-request", { ticket: id, operation, arguments: args });
    const result = app.invocations.findLast(i => i.command === "complete_mcp_write" && i.args.ticket === id).args.result;
    assert.equal(result.ok, true, result.error);
  };
  return { app, write };
}

test("an MCP rename updates the second pane title without disturbing its editor", async (t) => {
  const { app, write } = await bootMcpEditor(t, 1, "rename_note");
  app.click("split-note-btn");
  const editor = getAppElement("secondary-editor");
  editor.focus();
  editor.setSelectionRange(1, 5);

  await write("rename_note", "secondary", { title: "Agent title" });

  assert.equal(document.getElementById("secondary-note-title").value, "Agent title");
  assert.equal(document.getElementById("note-title").value, "Primary");
  assert.equal(document.activeElement, editor.contentDOM);
  assert.equal(editor.selectionStart, 1);
  assert.equal(editor.selectionEnd, 5);
  assert.equal(editor.value, "Shared line\n");
});

test("MCP appends to either pane refresh the open comparison", async (t) => {
  const { app, write } = await bootMcpEditor(t, 2, "append_to_note");
  app.click("split-note-btn");
  app.click("compare-notes-btn");
  const count = document.getElementById("compare-notes-count");
  assert.equal(count.textContent, "No differences");

  await write("append_to_note", "secondary", { content: "Agent line\n" });
  assert.equal(count.textContent, "Updating comparison…");
  await settle(220);
  assert.equal(count.textContent, "1 changed line");
  assert.ok(document.querySelector("#secondary-editor .diff-line-added"));

  await write("append_to_note", "primary", { content: "Agent line\n" });
  assert.equal(count.textContent, "Updating comparison…");
  await settle(220);
  assert.equal(count.textContent, "No differences");
  assert.equal(document.querySelector("#secondary-editor .diff-line-added"), null);
});

test("MCP deletes defer sidebar redraws until inline folder edits finish", async (t) => {
  const { app, write } = await bootMcpEditor(t, 3, "delete_note", "delete_folder");
  document.querySelector('.note-folder-header[data-section-id="work"]').dispatchEvent(
    new app.dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })
  );
  app.click("ctx-folder-rename");
  const input = document.querySelector(".note-folder-input");
  await settle();
  input.value = "Renamed work";
  input.setSelectionRange(2, 7);

  for (const [operation, target] of [["delete_note", "spare"], ["delete_folder", "empty"]]) {
    await write(operation, target);
    assert.equal(document.querySelector(".note-folder-input"), input, operation);
    assert.equal(document.activeElement, input);
    assert.equal(input.value, "Renamed work");
    assert.equal(input.selectionStart, 2);
    assert.equal(input.selectionEnd, 7);
  }
  assert.ok(document.querySelector('.note-item[data-id="spare"]'));
  assert.ok(document.querySelector('.note-folder-header[data-section-id="empty"]'));

  input.dispatchEvent(new app.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.equal(document.querySelector(".note-folder-input"), null);
  assert.equal(document.querySelector('.note-item[data-id="spare"]'), null);
  assert.equal(document.querySelector('.note-folder-header[data-section-id="empty"]'), null);
  assert.equal(document.querySelector('.note-folder-header[data-section-id="work"] .note-folder-name').textContent, "Renamed work");
});
