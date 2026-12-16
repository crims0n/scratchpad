// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";

import {
  getTableBackspaceEdit,
  getTableEnterEdit,
  getTableTabEdit
} from "../src/editor-tables.js";

test("Enter after a header creates a separator and first data row", () => {
  assert.deepEqual(getTableEnterEdit("| A | B |", 9, 9), {
    value: "| A | B |\n| --- | --- |\n|  |  |",
    selectionStart: 26,
    selectionEnd: 26
  });
});

test("Enter at the end of a table row creates another row", () => {
  const value = "| A | B |\n| --- | --- |\n| 1 | 2 |";
  assert.deepEqual(getTableEnterEdit(value, value.length, value.length), {
    value: `${value}\n|  |  |`,
    selectionStart: value.length + 3,
    selectionEnd: value.length + 3
  });
});

test("later table rows remain part of the same table", () => {
  const value = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |";
  const cursor = value.lastIndexOf("4") + 1;
  assert.deepEqual(getTableEnterEdit(value, cursor, cursor), {
    value: `${value}\n|  |  |`,
    selectionStart: value.length + 3,
    selectionEnd: value.length + 3
  });
  assert.equal(getTableTabEdit(value, cursor, cursor).value, `${value}\n|  |  |`);
});

test("Enter or Backspace on an empty data row exits the table", () => {
  const value = "| A | B |\n| --- | --- |\n|  |  |";
  const rowStart = value.lastIndexOf("\n") + 1;
  const cursor = rowStart + 2;
  const expected = {
    value: "| A | B |\n| --- | --- |\n\n",
    selectionStart: rowStart,
    selectionEnd: rowStart
  };

  assert.deepEqual(getTableEnterEdit(value, cursor, cursor), expected);
  assert.deepEqual(getTableBackspaceEdit(value, cursor, cursor), expected);
});

test("Tab moves between table cells and skips the separator", () => {
  const value = "| A | B |\n| --- | --- |\n| 1 | 2 |";
  assert.deepEqual(getTableTabEdit(value, 2, 2), {
    value,
    selectionStart: 6,
    selectionEnd: 6
  });
  assert.deepEqual(getTableTabEdit(value, 6, 6), {
    value,
    selectionStart: 26,
    selectionEnd: 26
  });
});

test("Tab from the final table cell creates a row", () => {
  const value = "| A | B |\n| --- | --- |\n| 1 | 2 |";
  assert.deepEqual(getTableTabEdit(value, 30, 30), {
    value: `${value}\n|  |  |`,
    selectionStart: value.length + 3,
    selectionEnd: value.length + 3
  });
});

test("Tab in a compact table puts the caret in front of the next cell's text", () => {
  const value = "|a|b|\n|---|---|\n|c|d|";
  assert.deepEqual(getTableTabEdit(value, 1, 1), { value, selectionStart: 3, selectionEnd: 3 });
  const lastRow = value.lastIndexOf("\n") + 1;
  assert.deepEqual(getTableTabEdit(value, 3, 3), { value, selectionStart: lastRow + 1, selectionEnd: lastRow + 1 });
  assert.deepEqual(getTableTabEdit(value, lastRow + 1, lastRow + 1, true), { value, selectionStart: 3, selectionEnd: 3 });
});

test("an escaped pipe at the end of a row stays part of the last cell", () => {
  const value = "| A | B |\n| --- | --- |\n| 1 | 2 \\|";
  const lastRow = value.lastIndexOf("\n") + 1;
  // Tab from the first cell reaches the second cell instead of leaving the table.
  assert.deepEqual(getTableTabEdit(value, lastRow + 2, lastRow + 2), {
    value,
    selectionStart: lastRow + 6,
    selectionEnd: lastRow + 6
  });
});
