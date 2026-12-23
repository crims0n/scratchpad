// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { getEditorFoldAtLine } from "../src/editor-folding.js";
import { bootApp, getAppElement, waitForAppCondition } from "./helpers/app-harness.js";

const content = `# Heading\n\n${"wide source line ".repeat(30).trim()}\n\n## Subheading\n\nbody\n`;
const notes = [
  { id: "one", title: "First", content, updatedAt: 2, isTitleLocked: true },
  { id: "two", title: "Second", content, updatedAt: 1, isTitleLocked: true }
];
const wraps = editor => editor.contentDOM.classList.contains("cm-lineWrapping");

test("word wrap reconfigures both live editor sessions and is restored at launch", async () => {
  const app = await bootApp({ storage: { scratchpad_notes: notes } });
  let stored;
  try {
    const primary = getAppElement("editor"), secondary = getAppElement("secondary-editor");
    const toggle = getAppElement("word-wrap-toggle");
    app.click("split-note-btn");
    assert.equal(toggle.getAttribute("aria-pressed"), "true");
    assert.ok(wraps(primary) && wraps(secondary));
    primary.applyEdit({ value: content.replace("body", "edited body"), selectionStart: 0, selectionEnd: 0 });
    await waitForAppCondition(() => getEditorFoldAtLine(primary.view.state, 5));
    assert.ok(primary.toggleFold(5));
    const folds = primary.foldedRanges;
    primary.setSelectionRange(2, 10, "backward");
    secondary.setSelectionRange(3, 12);
    const state = [primary, secondary].map(editor => ({ doc: editor.view.state.doc, selection: editor.view.state.selection }));
    toggle.click();
    assert.equal(toggle.getAttribute("aria-pressed"), "false");
    assert.ok(!wraps(primary) && !wraps(secondary));
    for (const [index, editor] of [primary, secondary].entries()) {
      assert.equal(editor.view.state.doc, state[index].doc);
      assert.equal(editor.view.state.selection, state[index].selection);
    }
    assert.deepEqual(primary.foldedRanges, folds);
    await waitForAppCondition(() => app.read("scratchpad_notes")[0].content.endsWith("edited body\n"));
    assert.equal(primary.undo(), true);
    assert.equal(primary.value, content);
    assert.ok(!wraps(primary));
    document.querySelector('.note-item[data-id="two"]').click();
    assert.ok(!wraps(primary), "loading a different note retains the setting");
    await waitForAppCondition(() => app.read("scratchpad_notes")[0].content === content);
    app.dom.window.dispatchEvent(new app.dom.window.Event("pagehide"));
    stored = app.dumpStorage();
    assert.equal(stored.scratchpad_editor_word_wrap, "false");
  } finally { app.dom.window.close(); }

  const relaunched = await bootApp({ instance: 2, storage: stored });
  try {
    assert.ok(!wraps(getAppElement("editor")) && !wraps(getAppElement("secondary-editor")));
    assert.equal(getAppElement("word-wrap-toggle").textContent, "Off");
    relaunched.click("word-wrap-toggle");
    assert.ok(wraps(getAppElement("editor")) && wraps(getAppElement("secondary-editor")));
    assert.equal(relaunched.storage.getItem("scratchpad_editor_word_wrap"), "true");
  } finally { relaunched.dom.window.close(); }
});
