// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, settle } from "./helpers/app-harness.js";

test("disabling agent access stops the listener during a save and invalidates queued writes", async () => {
  let releaseSave;
  const saveGate = new Promise(resolve => { releaseSave = resolve; });
  const saves = [];
  const app = await bootApp({
    handlers: {
      load_workspace_preference: () => "/tmp/mcp-pending.db",
      load_db_notes: () => [{ id: "original", title: "Original", content: "", updatedAt: 1 }],
      start_mcp_server: () => ({ command: "/scratchpad", args: ["--mcp-stdio"] }),
      save_workspace_db: async ({ notes }) => {
        saves.push(notes.map(note => note.title));
        if (saves.length === 1) await saveGate;
      }
    }
  });

  app.click("agent-access-toggle-btn");
  await settle();
  app.click("mcp-permission-create_note");
  await settle();
  const collectionId = app.invocations.findLast(i => i.command === "update_mcp_snapshot").args.collectionId;
  const send = (ticket, title, requestId = ticket) => app.emit("mcp-write-request", {
    ticket, operation: "create_note", arguments: { collectionId, requestId, title }
  });
  const outcome = ticket => app.invocations.findLast(i =>
    i.command === "complete_mcp_write" && i.args.ticket === ticket).args.result;

  const saving = send("saving", "In progress");
  const queued = send("queued", "Still queued");
  try {
    await settle();
    assert.equal(saves.length, 1);

    app.click("agent-access-toggle-btn");
    await settle();
    assert.ok(app.invocations.some(i => i.command === "stop_mcp_server"));
    assert.equal(document.getElementById("mcp-status").hidden, true);

    app.click("agent-access-toggle-btn");
    await settle();
    app.click("mcp-permission-create_note");
    await settle();
    assert.equal(document.getElementById("mcp-permissions-summary").textContent, "5 read · 1 write functions enabled");
  } finally {
    releaseSave();
    await Promise.all([saving, queued]);
  }

  assert.equal(outcome("saving").ok, true);
  assert.equal(outcome("queued").ok, false);
  assert.equal(saves.length, 1);
  assert.ok(app.sidebarTitles().includes("In progress"));
  assert.ok(!app.sidebarTitles().includes("Still queued"));

  await send("retry-saving", "In progress", "saving");
  assert.equal(outcome("retry-saving").ok, true);
  assert.equal(saves.length, 1);

  await send("retry", "Still queued", "queued");
  assert.equal(outcome("retry").ok, true);
  assert.equal(saves.length, 2);
});
