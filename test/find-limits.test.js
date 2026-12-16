// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp } from "./helpers/app-harness.js";

function openFind(app) {
  const { document, KeyboardEvent, Event } = app.dom.window;
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  const input = document.getElementById("find-input");
  const type = value => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };
  return { document, type, count: () => document.getElementById("find-count").textContent };
}

test("regex searches wait for a pause in typing while literal searches stay immediate", async () => {
  const app = await bootApp({ storage: { scratchpad_notes: [
    { id: "n", title: "N", content: "alpha beta alpha", updatedAt: 1, isTitleLocked: true }
  ] } });
  const find = openFind(app);
  find.type("alpha");
  assert.equal(find.count(), "1 of 2");
  find.document.getElementById("find-regex-toggle").click();
  find.type("al");
  find.type("alpha|be");
  assert.equal(find.count(), "1 of 2", "no regex run on each keystroke");
  await app.settle(200);
  assert.equal(find.count(), "1 of 3", "one run after the pause, with the final pattern");
  // Enter acts on the pattern as typed, without waiting for the pause.
  find.type("beta");
  find.document.getElementById("find-input").dispatchEvent(
    new app.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.equal(find.count(), "1 of 1");
  find.type("(a+)+$");
  find.document.getElementById("find-input").dispatchEvent(
    new app.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await app.settle(200);
  assert.equal(find.count(), "0 of 0", "closing Find cancels the pending search");
});

test("Find Results draws a bounded number of rows and counts show when a search was cut short", async () => {
  const app = await bootApp({ instance: 2, storage: { scratchpad_notes: [
    { id: "many", title: "Many", content: "alpha ".repeat(600), updatedAt: 2, isTitleLocked: true },
    { id: "huge", title: "Huge", content: "x ".repeat(10_005), updatedAt: 1, isTitleLocked: true }
  ] } });
  const find = openFind(app);
  find.type("alpha");
  find.document.getElementById("find-results-toggle").click();
  assert.equal(find.document.getElementById("find-results-summary").textContent, "600 matches, showing the first 500");
  const rows = find.document.querySelectorAll(".find-result-button");
  assert.equal(rows.length, 500);
  assert.match(rows[0].getAttribute("aria-label"), /^Match 1 of 600,/);
  find.type("x");
  assert.equal(find.count(), "0 of 0");
  find.document.getElementById("find-all-notes-toggle").click();
  assert.equal(find.document.getElementById("find-results-summary").textContent,
    "10000+ matches in 1 note, showing the first 500");
  find.document.querySelector('.note-item[data-id="huge"]').click();
  find.type("x");
  assert.equal(find.count(), "1 of 10000+");
});
