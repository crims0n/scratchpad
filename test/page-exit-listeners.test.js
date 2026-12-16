// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, settle } from "./helpers/app-harness.js";

test("page exit releases native listeners and the highlight observer, even ones registered late", async () => {
  const released = [];
  let finishResizeRegistration;
  // CodeMirror has observers of its own; count only the one watching the
  // editor and preview wrappers for Find highlight redraws.
  class FakeResizeObserver {
    targets = [];
    observe(target) { this.targets.push(target.id); }
    disconnect() {
      if (this.targets.includes("preview-wrapper")) released.push("resize-observer");
    }
  }
  const app = await bootApp({
    globals: { ResizeObserver: FakeResizeObserver },
    handlers: {
      load_workspace_preference: () => "/tmp/page-exit.db",
      load_db_notes: () => [{ id: "n", title: "N", content: "", updatedAt: 1 }],
      start_mcp_server: () => ({ command: "/scratchpad", args: ["--mcp-stdio"] })
    },
    windowApi: { getCurrentWindow: () => ({
      onCloseRequested: async () => () => released.push("close"),
      // The resize registration is still pending when the page goes away.
      onResized: () => new Promise(resolve => { finishResizeRegistration = resolve; })
    }) }
  });
  app.click("agent-access-toggle-btn");
  await settle();
  app.click("mcp-permission-create_note");
  await settle();
  const { document, Event } = app.dom.window;

  app.dom.window.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(released.sort(), ["close", "resize-observer"]);
  await app.emit("scratchpad-open-about");
  assert.notEqual(document.getElementById("about-modal-backdrop").style.display, "flex", "About listener released");
  assert.equal(app.emit("mcp-write-request", { ticket: "late", operation: "create_note", arguments: {} }), undefined,
    "MCP write listener released");
  finishResizeRegistration(() => released.push("resize"));
  await settle();
  assert.ok(released.includes("resize"), "a listener registered after page exit is released at once");
});

test("sidebar search waits for a pause in typing, and clearing it applies at once", async () => {
  const app = await bootApp({ instance: 2, storage: { scratchpad_notes: [
    { id: "a", title: "Apple", content: "fruit", updatedAt: 2, isTitleLocked: true },
    { id: "b", title: "Banana", content: "fruit", updatedAt: 1, isTitleLocked: true }
  ] } });
  const { document, Event } = app.dom.window;
  const search = document.getElementById("search-input");
  const visible = () => [...document.querySelectorAll(".note-item")].map(item => item.dataset.id);
  const type = value => { search.value = value; search.dispatchEvent(new Event("input", { bubbles: true })); };
  type("b");
  type("ban");
  assert.deepEqual(visible(), ["a", "b"], "no scan per keystroke");
  await settle(200);
  assert.deepEqual(visible(), ["b"]);
  type("");
  assert.deepEqual(visible(), ["a", "b"]);
});
