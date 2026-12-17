// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { createTrashUi } from "../src/trash-ui.js";

const html = await readFile(new URL("../src/index.html", import.meta.url), "utf8");
test("trash confirmation captures its collection and entries and supports keyboard cancellation", async () => {
  const dom = new JSDOM(html, { pretendToBeVisual: true });
  globalThis.document = dom.window.document; globalThis.window = dom.window;
  const state = { collectionId: "one", entries: [{ id: "first", note: { title: "First" }, deletedAt: 1 }] };
  const calls = [];
  const ui = createTrashUi({ state: () => state, restore: async () => {}, empty: async (...args) => { calls.push(args); } });
  const button = document.getElementById("trash-btn");
  const key = (target, key, extra = {}) => target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
  button.focus();
  key(button, "F10", { shiftKey: true });
  assert.equal(document.getElementById("trash-context-menu").style.display, "flex");
  document.getElementById("trash-menu-empty").click();
  assert.equal(document.activeElement.id, "cancel-empty-trash-btn");
  state.entries.push({ id: "later", note: { title: "Later" }, deletedAt: 2 });
  ui.refresh();
  assert.match(document.getElementById("trash-status").textContent, /1 deleted note/);
  document.getElementById("confirm-empty-trash-btn").click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, [[["first"], "one"]], "newly deleted notes are outside the confirmed selection");
  const close = document.getElementById("close-trash-btn");
  close.focus(); key(close, "Tab", { shiftKey: true });
  assert.equal(document.activeElement.dataset.trashId, "first", "Shift+Tab wraps to the last restore button");
  key(document.activeElement, "Escape");
  assert.equal(document.getElementById("trash-modal-backdrop").getAttribute("aria-hidden"), "true");
  assert.equal(document.activeElement.id, "trash-btn");
  ui.close(); dom.window.close();
});

for (const action of ["restore", "empty"]) {
  test(`Trash stays open during ${action} and enables retry after a failure`, async () => {
    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const { document, MouseEvent, KeyboardEvent } = dom.window;
    globalThis.document = document;
    globalThis.window = dom.window;
    const entry = { id: "first", note: { title: "First" }, deletedAt: 1 };
    const state = { collectionId: "one", entries: [entry] };
    let rejectAction;
    const pending = new Promise((resolve, reject) => { rejectAction = reject; });
    let calls = 0;
    const run = async () => {
      calls += 1;
      if (calls === 1) await pending;
      state.entries = [];
    };
    createTrashUi({ state: () => state, restore: run, empty: run });
    const element = id => document.getElementById(id);
    const trash = element("trash-btn");
    const backdrop = element("trash-modal-backdrop");
    const close = element("close-trash-btn");
    const empty = element("trash-menu-empty");
    const button = () => action === "restore"
      ? document.querySelector("[data-trash-id]")
      : element("confirm-empty-trash-btn");
    const key = key => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true
    }));
    if (action === "restore") {
      trash.click();
    } else {
      trash.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      empty.click();
    }
    try {
      button().click();
      assert.equal(calls, 1);
      assert.equal(button().disabled, true);
      assert.equal(empty.disabled, true);
      close.click();
      assert.equal(backdrop.getAttribute("aria-hidden"), "false", "Close cannot dismiss a pending operation");
      assert.equal(document.activeElement.id, "trash-modal");
      assert.equal(key("Tab"), false, "Tab cannot leave the busy dialog");
      backdrop.click();
      assert.equal(backdrop.getAttribute("aria-hidden"), "false", "Backdrop cannot dismiss a pending operation");
      key("Escape");
      assert.equal(backdrop.getAttribute("aria-hidden"), "false", "Escape cannot dismiss a pending operation");

      rejectAction(new Error("Disk full"));
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.match(element("trash-status").textContent, /Could not complete trash action: Disk full/);
      assert.equal(empty.disabled, false);
      assert.equal(close.disabled, false);
      assert.equal(button().disabled, false);
      button().click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(calls, 2);
      assert.equal(empty.disabled, true, "Empty Trash remains unavailable after emptying the list");
      assert.equal(element("trash-status").textContent, "Trash is empty.");
      key("Escape");
      assert.equal(backdrop.getAttribute("aria-hidden"), "true");
      assert.equal(document.activeElement, trash);
    } finally {
      dom.window.close();
    }
  });
}
