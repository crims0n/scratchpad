// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp } from "./helpers/app-harness.js";

const notes = [
  { id: "first", title: "First", content: "One", updatedAt: 1, isTitleLocked: true },
  { id: "second", title: "Second", content: "Two", updatedAt: 2, isTitleLocked: true }
];

test("modal dialogs suppress editor shortcuts and keep their own keyboard controls", async () => {
  const app = await bootApp({ storage: { scratchpad_notes: notes } });
  const { document, KeyboardEvent } = app.dom.window;
  const el = id => document.getElementById(id);
  const press = (key, modifiers = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const findBar = el("find-bar");
  const zoom = document.documentElement.style.getPropertyValue("--editor-font-size");

  el("actions-btn").focus();
  app.click("about-menu-btn");
  const about = el("about-modal");
  assert.equal(document.activeElement.id, "close-about-btn");
  assert.equal(press("n", { metaKey: true }), true);
  assert.equal(press("f", { ctrlKey: true }), true);
  assert.equal(press("\\", { metaKey: true }), true);
  assert.equal(press("+", { metaKey: true }), true);
  assert.equal(press("F1"), true);
  assert.ok(about.contains(document.activeElement));
  assert.equal(el("help-modal-backdrop").getAttribute("aria-hidden"), "true");
  assert.deepEqual(app.read("scratchpad_notes"), notes, "New Note does not run behind About");
  assert.notEqual(findBar.style.display, "flex");
  assert.equal(el("panes-container").classList.contains("dual-split-mode"), false);
  assert.equal(document.documentElement.style.getPropertyValue("--editor-font-size"), zoom);
  assert.equal(press("Tab", { shiftKey: true }), true, "About still traps Tab");
  assert.notEqual(document.activeElement.id, "close-about-btn");
  assert.ok(about.contains(document.activeElement));
  assert.equal(press("Escape"), true);
  assert.equal(el("about-modal-backdrop").getAttribute("aria-hidden"), "true");
  assert.equal(document.activeElement.id, "actions-btn");

  assert.equal(press("f", { ctrlKey: true }), true);
  assert.equal(findBar.style.display, "flex");
  app.click("help-btn");
  assert.equal(press("r", { altKey: true }), true);
  assert.equal(el("find-regex-toggle").getAttribute("aria-pressed"), "false");
  assert.equal(press("Tab"), true, "Help still cycles its tabs");
  assert.equal(document.activeElement.id, "tab-shortcuts-btn");
  assert.equal(press("F1"), true, "the Help shortcut can still close Help");
  assert.equal(el("help-modal-backdrop").getAttribute("aria-hidden"), "true");
  assert.equal(findBar.style.display, "flex");
});
