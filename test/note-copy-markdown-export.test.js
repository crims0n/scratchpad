// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { marked } from "marked";
import { bootApp, getAppElement } from "./helpers/app-harness.js";
import { noteExportFilename } from "../src/note-export.js";

const notes = [
  { id: "primary", title: "Primary", content: "# First", updatedAt: 1, isTitleLocked: true },
  { id: "secondary", title: "日本語", content: "# Second", updatedAt: 2, isTitleLocked: true }
];

const exportsFor = app => app.invocations.filter(call => call.command === "save_file_native");

test("copy and Markdown export use the selected pane's immediate edits", async () => {
  const clipboard = [];
  const app = await bootApp({
    storage: { scratchpad_notes: notes },
    globals: { marked },
    beforeBoot: window => {
      Object.defineProperty(window.navigator, "clipboard", {
        value: { writeText: async text => { clipboard.push(text); } }
      });
    }
  });
  const { document, Event } = app.dom.window;
  const edit = (id, value) => {
    const editor = getAppElement(id);
    editor.focus();
    editor.value = value;
    editor.dispatchEvent(new Event("input"));
  };
  const copy = id => {
    app.click("actions-btn");
    app.click(id);
    return clipboard.at(-1);
  };

  app.click("mode-split");
  document.getElementById("markdown-preview").innerHTML =
    '<p><mark class="find-preview-match">Stale</mark></p>';
  edit("editor", "# Primary edit");
  const primaryHtml = copy("copy-html");
  assert.match(primaryHtml, /<h1>Primary edit<\/h1>/);
  assert.doesNotMatch(primaryHtml, /Stale|find-preview-match/);

  app.click("split-note-btn");
  const content = "# Secondary edit\n\n**Fresh**";
  edit("secondary-editor", content);
  assert.equal(copy("copy-markdown"), content);
  const secondaryHtml = copy("copy-html");
  assert.match(secondaryHtml, /<h1>Secondary edit<\/h1>/);
  assert.match(secondaryHtml, /<strong>Fresh<\/strong>/);
  assert.doesNotMatch(secondaryHtml, /Primary edit|find-preview-match/);
  app.click("export-btn");
  assert.deepEqual(exportsFor(app).at(-1).args, { content, defaultName: "日本語.md" });
  assert.deepEqual(app.read("scratchpad_notes"), notes, "copy and export do not flush pending edits");

  document.getElementById("note-title").focus();
  assert.equal(copy("copy-markdown"), "# Primary edit");
  await app.settle(450);
});

test("Markdown export preserves save status through success, failure and cancellation", async t => {
  let resolvePicker;
  let rejectPicker;
  const app = await bootApp({
    instance: 2,
    storage: { scratchpad_notes: [{ ...notes[0], title: "CON" }] },
    globals: { marked },
    handlers: { save_file_native: () => new Promise((resolve, reject) => {
      resolvePicker = resolve;
      rejectPicker = reject;
    }) }
  });
  const { document, Event } = app.dom.window;
  const status = document.getElementById("save-status");
  const exportButton = document.getElementById("export-btn");
  const finish = () => new Promise(setImmediate);
  t.mock.timers.enable({ apis: ["setTimeout"] });

  exportButton.click();
  exportButton.click();
  assert.equal(exportButton.disabled, true);
  assert.equal(exportsFor(app).length, 1, "only one picker opens at a time");
  assert.equal(exportsFor(app)[0].args.defaultName, "note-con.md");
  assert.equal(status.textContent, "Saved");
  resolvePicker("/tmp/note-con.md");
  await finish();
  assert.match(status.textContent, /Markdown file saved successfully/);
  t.mock.timers.tick(2000);
  assert.equal(status.textContent, "Saved");

  exportButton.click();
  rejectPicker("disk full");
  await finish();
  assert.match(status.textContent, /Markdown export failed: disk full/);
  t.mock.timers.tick(2000);
  assert.equal(status.textContent, "Saved");

  const editor = getAppElement("editor");
  editor.value = "An unsaved edit";
  editor.dispatchEvent(new Event("input"));
  exportButton.click();
  assert.equal(status.textContent, "Saving...");
  rejectPicker("Cancelled");
  await finish();
  assert.equal(exportButton.disabled, false);
  assert.equal(status.textContent, "Saving...");
  assert.ok(status.classList.contains("unsaved"));
  t.mock.timers.tick(400);
  assert.equal(status.textContent, "Saved");
  assert.equal(app.read("scratchpad_notes")[0].content, "An unsaved edit");
});

test("Markdown filenames preserve Unicode and handle empty, reserved and overlong stems", () => {
  assert.equal(noteExportFilename("日本語", "md"), "日本語.md");
  assert.equal(noteExportFilename("...", "md"), "note.md");
  assert.equal(noteExportFilename("com¹", "md"), "note-com¹.md");
  assert.equal(noteExportFilename("LPT2", "md"), "note-LPT2.md");
  assert.equal(noteExportFilename("𝒜".repeat(80), "md"), `${"𝒜".repeat(60)}.md`);
});
