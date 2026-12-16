// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { getNotePreview } from "../src/note-preview.js";

test("uses the first content line when a custom title is different", () => {
  const preview = getNotePreview({
    title: "Project notes",
    content: "First useful detail\nAnother detail",
    isTitleLocked: true
  });

  assert.equal(preview, "First useful detail\nAnother detail");
});

test("skips the line used to generate an automatic title", () => {
  const preview = getNotePreview({
    title: "A generated title",
    content: "# A generated title\n\nThe first distinct line of content",
    isTitleLocked: false
  });

  assert.equal(preview, "The first distinct line of content");
});

test("recognizes an automatic title truncated from a long first line", () => {
  const preview = getNotePreview({
    title: "This automatic title is truncat",
    content: "This automatic title is truncated from a longer heading\nUseful details",
    isTitleLocked: false
  });

  assert.equal(preview, "Useful details");
});

test("does not repeat a title-only scratchpad", () => {
  const preview = getNotePreview({
    title: "Only a title",
    content: "# Only a title",
    isTitleLocked: false
  });

  assert.equal(preview, "No additional content...");
});

test("labels a blank scratchpad", () => {
  assert.equal(getNotePreview({ title: "Untitled", content: "" }), "Empty scratchpad...");
});

test("returns the requested number of distinct context lines", () => {
  const preview = getNotePreview({
    title: "Generated title",
    content: "# Generated title\nFirst detail\n\n- Second detail\nThird detail",
    isTitleLocked: false
  }, 2);

  assert.equal(preview, "First detail\nSecond detail");
});

test("limits preview context to ten lines", () => {
  const content = Array.from({ length: 12 }, (_, index) => `Line ${index + 1}`).join("\n");
  assert.equal(getNotePreview({ title: "Different", content, isTitleLocked: true }, 99).split("\n").length, 10);
});

test("non-Markdown previews preserve literal characters and skip automatic titles", () => {
  for (const [format, content] of [
    ["TXT", 'file_name\nLiteral < and > characters'],
    ["JSON", '{"order_id":"*value*"}'], ["XML", '<order_id>*value*</order_id>'],
    ["YAML", 'name: note_name\nvalue: "*literal*"'], ["CSV", 'name,value\nnote_name,`literal`']
  ]) {
    assert.equal(getNotePreview({ title: "Custom", content, isTitleLocked: true }, 2, format), content);
    const [firstLine] = content.split("\n");
    assert.equal(getNotePreview({ title: firstLine.slice(0, 10), content, isTitleLocked: false }, 2, format),
      content.split("\n").slice(1).join("\n") || "No additional content...");
  }
});

test("an automatic title that cleans to nothing never hides the first line", () => {
  for (const title of ["", "#", "**"]) {
    assert.equal(getNotePreview({ title, content: "First line\nSecond line", isTitleLocked: false }),
      "First line\nSecond line", JSON.stringify(title));
  }
});
