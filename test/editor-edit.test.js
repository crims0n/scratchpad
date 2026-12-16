// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

import { applyEditorEdit, getChangedRange } from "../src/editor-edit.js";

test("editor changes use one native insertText transaction when available", () => {
  const dom = new JSDOM("<textarea>one</textarea>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const textarea = document.querySelector("textarea");
  let commands = 0;

  document.execCommand = (command, _showUi, text) => {
    assert.equal(command, "insertText");
    commands += 1;
    textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd);
    return true;
  };

  applyEditorEdit(textarea, {
    value: "one\n- ",
    selectionStart: 6,
    selectionEnd: 6
  });

  assert.equal(commands, 1);
  assert.equal(textarea.value, "one\n- ");
  assert.equal(textarea.selectionStart, 6);
});

test("editor changes dispatch one input event when native insertion is unavailable", () => {
  const dom = new JSDOM("<textarea>before</textarea>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const textarea = document.querySelector("textarea");
  let inputEvents = 0;

  document.execCommand = () => false;
  textarea.addEventListener("input", () => {
    inputEvents += 1;
  });

  applyEditorEdit(textarea, {
    value: "after",
    selectionStart: 5,
    selectionEnd: 5
  });

  assert.equal(textarea.value, "after");
  assert.equal(textarea.selectionStart, 5);
  assert.equal(inputEvents, 1);
});

test("changed ranges never split a surrogate pair", () => {
  // Same high surrogate, different low: the prefix would stop mid-character.
  assert.deepEqual(getChangedRange("a😀b", "a😃b"), { start: 1, previousEnd: 3, replacement: "😃" });
  // Different high surrogate, same low: the suffix would stop mid-character.
  assert.deepEqual(getChangedRange("😀", "🨀"), { start: 0, previousEnd: 2, replacement: "🨀" });
});
