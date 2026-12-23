// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement, waitForAppCondition } from "./helpers/app-harness.js";

test("editor edits clamp a backward selection to the resulting document", async () => {
  await bootApp({ instance: "edit-selection-bounds" });
  const editor = getAppElement("editor");
  editor.loadDocument("previous text");
  editor.setSelectionRange(0, 4, "backward");

  editor.applyEdit({ value: "a\r\nb", selectionStart: -1, selectionEnd: 20 });

  assert.equal(editor.value, "a\nb");
  assert.deepEqual([editor.selectionStart, editor.selectionEnd, editor.selectionDirection], [0, 3, "backward"]);
});

test("external append fallback resets history for mismatched source or note identity", async () => {
  await bootApp({ instance: "append-fallback" });
  const editor = getAppElement("editor");
  editor.loadDocument("first", { foldKey: "one" });
  editor.applyEdit({ value: "first edited", selectionStart: 0, selectionEnd: 0 });
  editor.updateFromAppend("first edited appended", { foldKey: "two" });
  assert.equal(editor.value, "first edited appended");
  assert.equal(editor.undo(), false, "equal prefixes do not carry history between notes");
  editor.applyEdit({ value: "another edit", selectionStart: 0, selectionEnd: 0 });
  editor.updateFromAppend("authoritative content", { foldKey: "two" });
  assert.equal(editor.value, "authoritative content");
  assert.equal(editor.undo(), false, "mismatched source takes the full-load fallback");
});

test("editor transactions preserve history through presentation changes and keep panes independent", async () => {
  const app = await bootApp({ storage: { scratchpad_notes: [
    { id: "one", title: "One", content: "alpha", updatedAt: 2, isTitleLocked: true },
    { id: "two", title: "Two", content: "beta", updatedAt: 1, isTitleLocked: true }
  ] } });
  app.click("split-note-btn");
  const primary = getAppElement("editor"), secondary = getAppElement("secondary-editor");
  assert.equal(document.querySelectorAll("textarea").length, 0);
  assert.equal(primary.contentDOM.getAttribute("aria-label"), "Scratchpad content");
  assert.equal(secondary.contentDOM.getAttribute("aria-multiline"), "true");
  let inputCount = 0;
  primary.addEventListener("input", () => inputCount += 1);
  primary.applyEdit({ value: "# <img onerror=alert(1)>😀", selectionStart: 2, selectionEnd: 7 });
  secondary.applyEdit({ value: "beta edited", selectionStart: 11, selectionEnd: 11 });
  await app.settle(30);
  assert.equal(inputCount, 1);
  assert.equal(primary.contentDOM.querySelector("img"), null, "source markup stays text");
  assert.ok(primary.contentDOM.querySelector(".syntax-heading"));
  primary.setSelectionRange(2, 7, "backward");
  app.click("syntax-highlighting-toggle");
  app.click("line-numbers-toggle");
  app.click("compare-notes-btn");
  assert.deepEqual([primary.selectionStart, primary.selectionEnd, primary.selectionDirection], [2, 7, "backward"]);
  assert.equal(primary.undo(), true);
  assert.equal(primary.value, "alpha");
  assert.equal(secondary.value, "beta edited");
  assert.equal(primary.redo(), true);
  assert.equal(primary.value, "# <img onerror=alert(1)>😀");
  primary.readOnly = true;
  assert.equal(primary.contentDOM.getAttribute("aria-readonly"), "true");
  primary.applyEdit({ value: "blocked", selectionStart: 0, selectionEnd: 0 });
  assert.equal(primary.undo(), false);
  assert.equal(primary.value, "# <img onerror=alert(1)>😀");
  primary.focus();
  assert.equal(document.activeElement, primary.contentDOM, "read-only notes remain focusable for copying");
  primary.readOnly = false;
  assert.equal(primary.undo(), true, "locking does not erase existing history");
  await app.settle(600);
  assert.equal(app.read("scratchpad_notes").find(note => note.id === "two").content, "beta edited");
});

test("switching notes and collections resets text undo even when IDs and source text match", async () => {
  const app = await bootApp({ instance: 2, storage: { scratchpad_notes: [
    { id: "shared", title: "Shared", content: "same", updatedAt: 2, isTitleLocked: true },
    { id: "other", title: "Other", content: "same edited", updatedAt: 1, isTitleLocked: true }
  ] }, handlers: {
    select_db_file: () => "/tmp/editor-history.sqlite",
    load_db_notes: () => [{ id: "shared", title: "Workspace", content: "same edited", updatedAt: 1 }]
  } });
  const editor = getAppElement("editor");
  editor.applyEdit({ value: "same edited", selectionStart: 11, selectionEnd: 11 });
  document.querySelector('.note-item[data-id="other"]').click();
  assert.equal(editor.value, "same edited");
  assert.equal(editor.undo(), false);
  document.querySelector('.note-item[data-id="shared"]').click();
  editor.applyEdit({ value: "same twice edited", selectionStart: 16, selectionEnd: 16 });
  app.click("db-connect-btn");
  await app.settle(100);
  assert.equal(editor.value, "same edited");
  assert.equal(editor.undo(), false);
  app.click("db-disconnect-btn");
  await app.settle(100);
  assert.equal(editor.value, "same twice edited");
  assert.equal(editor.undo(), false);
});

test("context Cut and Paste use undoable transactions and cannot cross a note switch", async () => {
  const app = await bootApp({ instance: 3, storage: { scratchpad_notes: [
    { id: "one", title: "One", content: "same text", updatedAt: 2, isTitleLocked: true },
    { id: "two", title: "Two", content: "same text", updatedAt: 1, isTitleLocked: true }
  ] } });
  const editor = getAppElement("editor");
  let copied, completePaste;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: async value => { copied = value; }, readText: async () => "pasted"
  } });
  const openMenu = () => editor.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  editor.setSelectionRange(0, 4);
  openMenu(); app.click("ctx-cut"); await app.settle();
  assert.equal(copied, "same");
  assert.equal(editor.value, " text");
  assert.equal(editor.undo(), true);
  assert.equal(editor.value, "same text");
  editor.setSelectionRange(0, 4);
  openMenu(); app.click("ctx-paste"); await app.settle();
  assert.equal(editor.value, "pasted text");
  assert.equal(editor.undo(), true);
  assert.equal(editor.value, "same text");
  editor.setSelectionRange(0, 4);
  navigator.clipboard.readText = () => new Promise(resolve => { completePaste = resolve; });
  openMenu(); app.click("ctx-paste");
  document.querySelector('.note-item[data-id="two"]').click();
  completePaste("wrong note"); await app.settle();
  assert.equal(editor.value, "same text");
  assert.equal(editor.undo(), false);
  openMenu(); app.click("ctx-select-all");
  assert.deepEqual([editor.selectionStart, editor.selectionEnd], [0, 9]);
  assert.equal(document.activeElement, editor.contentDOM);
});

test("the status bar counts source lines and the active selection", async () => {
  const app = await bootApp({ instance: 40, storage: { scratchpad_notes: [
    { id: "s", title: "S", content: "one two\nthree four five\nsix", updatedAt: 1, isTitleLocked: true }
  ] } });
  const { document, Event } = app.dom.window;
  const editor = getAppElement("editor");
  editor.setSelectionRange(14, 14);
  editor.dispatchEvent(new Event("keyup"));
  assert.equal(document.getElementById("cursor-position").textContent, "Ln 2, Col 7");
  assert.equal(document.getElementById("word-char-count").textContent, "6 words • 27 characters • 3 lines");
  editor.setSelectionRange(8, 23, "backward");
  editor.dispatchEvent(new Event("select"));
  assert.equal(document.getElementById("cursor-position").textContent, "Ln 2, Col 1");
  assert.equal(document.getElementById("selection-count").textContent, "3 words • 15 characters selected");
  editor.applyEdit({ value: "only\ntwo words", selectionStart: 14, selectionEnd: 14 });
  editor.dispatchEvent(new Event("keyup"));
  assert.equal(document.getElementById("word-char-count").textContent, "3 words • 14 characters • 2 lines");
  assert.equal(document.getElementById("cursor-position").textContent, "Ln 2, Col 10");
  assert.equal(document.getElementById("selection-count").hidden, true);
});

test("incremental word totals follow disjoint edits, whitespace boundaries, and undo", async () => {
  const app = await bootApp({ instance: 41, storage: { scratchpad_notes: [
    { id: "s", title: "S", content: "one two\nthree\u00a0four\n", updatedAt: 1, isTitleLocked: true }
  ] } });
  const editor = getAppElement("editor");
  const stats = document.getElementById("word-char-count");
  assert.equal(stats.textContent, "4 words • 19 characters • 3 lines");
  editor.view.dispatch({ changes: [{ from: 3, to: 4 }, { from: 7, to: 8, insert: "\n\n" }, { from: 13, to: 14 }] });
  assert.equal(editor.value, "onetwo\n\nthreefour\n");
  assert.equal(stats.textContent, "2 words • 18 characters • 4 lines");
  editor.view.dispatch({ changes: [{ from: 0, insert: "\tx " }, { from: 11, insert: "\u2028" }] });
  assert.equal(stats.textContent, "4 words • 22 characters • 4 lines");
  assert.ok(editor.undo());
  assert.ok(editor.undo() || editor.value === "one two\nthree\u00a0four\n");
  assert.equal(stats.textContent, "4 words • 19 characters • 3 lines");
  editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length } });
  assert.equal(stats.textContent, "0 words • 0 characters • 1 line");
  await waitForAppCondition(() => app.read("scratchpad_notes")[0].content === "");
  app.dom.window.dispatchEvent(new app.dom.window.Event("pagehide"));
  app.dom.window.close();
});
