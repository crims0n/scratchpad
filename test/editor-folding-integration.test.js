// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { getEditorFoldAtLine } from "../src/editor-folding.js";
import { jsonParser, markdownParser } from "../src/vendor/codemirror.js";
import { bootApp, getAppElement, waitForAppCondition } from "./helpers/app-harness.js";

const waitForFold = (editor, line) => waitForAppCondition(() => getEditorFoldAtLine(editor.view.state, line));

const source = '{\n  "items": [\n    "hidden needle",\n    "second"\n  ]\n}';
const notes = [
  { id: "one", title: "One", content: source, updatedAt: 2, isTitleLocked: true },
  { id: "two", title: "Two", content: source, updatedAt: 1, isTitleLocked: true }
];

test("fold controls hide source without changing saves, copying, or text undo; Find reveals nested matches", async () => {
  const app = await bootApp({ storage: { scratchpad_notes: notes } });
  const editor = getAppElement("editor");
  editor.applyEdit({ value: source.replace("second", "edited"), selectionStart: 0, selectionEnd: 0 });
  await waitForFold(editor, 1);
  const edited = editor.value;
  let inputs = 0;
  editor.addEventListener("input", () => inputs += 1);
  const gutter = document.querySelector("#editor .cm-foldGutter .cm-gutterElement [data-expanded=true]");
  assert.ok(gutter, "folding works with line numbers off");
  gutter.click();
  assert.equal(editor.foldedRanges.length, 1);
  assert.equal(editor.value, edited);
  assert.equal(inputs, 0);
  assert.ok(!editor.contentDOM.textContent.includes("hidden needle"));
  const placeholder = editor.contentDOM.querySelector(".cm-foldPlaceholder");
  assert.equal(placeholder.tagName, "BUTTON");
  assert.match(placeholder.getAttribute("aria-label"), /Expand .* hidden lines/);
  placeholder.click();
  assert.equal(editor.foldedRanges.length, 0);
  assert.ok(editor.contentDOM.textContent.includes("hidden needle"));
  editor.toggleFold(2); editor.toggleFold(1);
  let copied;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { copied = text; } } });
  editor.select();
  editor.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  app.click("ctx-copy"); await app.settle();
  assert.equal(copied, edited, "Select All copies complete folded source");
  assert.equal(editor.foldedRanges.length, 2);
  await app.settle(600);
  assert.equal(app.read("scratchpad_notes").find(note => note.id === "one").content, edited);
  editor.dispatchEvent(new window.KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
  const input = getAppElement("find-input");
  input.value = "needle";
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(editor.foldedRanges.length, 0, "selected Find match reveals every containing fold");
  assert.equal(editor.value.slice(editor.selectionStart, editor.selectionEnd), "needle");
  assert.ok(editor.contentDOM.querySelector("mark.active-match"));
  editor.toggleFold(1);
  assert.equal(editor.undo(), true);
  assert.equal(editor.value, source, "Undo skips presentation transactions");
  assert.equal(editor.redo(), true);
  assert.equal(editor.value, edited);
});

test("folds belong to the collection, note, and pane; Compare expands both panes until it ends", async () => {
  const app = await bootApp({ instance: 2, storage: { scratchpad_notes: notes }, handlers: {
    select_db_file: () => "/tmp/folding.sqlite", load_db_notes: () => notes
  } });
  const primary = getAppElement("editor"), secondary = getAppElement("secondary-editor");
  primary.toggleFold(1);
  document.querySelector('.note-item[data-id="two"]').click();
  assert.equal(primary.foldedRanges.length, 0, "equal text in another note does not inherit folds");
  await waitForFold(primary, 2);
  primary.toggleFold(2);
  document.querySelector('.note-item[data-id="one"]').click();
  assert.deepEqual(primary.foldedRanges, [{ from: 1, to: source.length - 1 }]);
  app.click("split-note-btn");
  assert.equal(secondary.foldedRanges.length, 0, "the other pane starts independently");
  await waitForFold(secondary, 2);
  secondary.toggleFold(2);
  app.click("syntax-highlighting-toggle");
  app.click("line-numbers-toggle");
  assert.equal(primary.foldedRanges.length, 1);
  assert.equal(secondary.foldedRanges.length, 1);
  app.click("compare-notes-btn");
  assert.equal(primary.foldedRanges.length, 0);
  assert.equal(secondary.foldedRanges.length, 0);
  app.click("compare-notes-btn");
  assert.deepEqual(primary.foldedRanges, [{ from: 1, to: source.length - 1 }], "ending Compare restores session folds");
  assert.equal(secondary.foldedRanges.length, 1);
  app.click("db-connect-btn"); await app.settle(100);
  assert.equal(primary.foldedRanges.length, 0, "workspace with the same note IDs has separate state");
  primary.toggleFold(2);
  app.click("db-disconnect-btn"); await app.settle(100);
  assert.deepEqual(primary.foldedRanges, [{ from: 1, to: source.length - 1 }], "returning to local restores its folds");
  app.click("db-connect-btn"); await app.settle(100);
  assert.equal(primary.foldedRanges.length, 1, "reopening the same workspace restores session folds");
  assert.equal(primary.view.state.doc.lineAt(primary.foldedRanges[0].from).number, 2);
});

test("edits map folds and refresh line counts immediately, then validate boundaries", async () => {
  await bootApp({ instance: 3, storage: { scratchpad_notes: notes } });
  const editor = getAppElement("editor");
  editor.toggleFold(2);
  const pos = editor.value.indexOf('"second"');
  editor.view.dispatch({ changes: { from: pos, insert: '"third",\n    ' } });
  assert.equal(editor.foldedRanges.length, 1);
  assert.match(editor.contentDOM.querySelector(".cm-foldPlaceholder").textContent, /4 lines/);
  await waitForFold(editor, 2);
  assert.equal(editor.foldedRanges.length, 1, "validation retains mapped folds with unchanged boundaries");
  const end = editor.value.indexOf("]");
  editor.view.dispatch({ changes: { from: end, to: end + 1 } });
  await waitForAppCondition(() => !editor.foldedRanges.length);
  assert.equal(editor.foldedRanges.length, 0);
  editor.loadDocument("# First\nbody\n# Next\nend", { format: "MD", foldKey: "md" });
  editor.setPresentation({ format: "MD" });
  await waitForFold(editor, 1);
  assert.equal(editor.toggleFold(1), true);
  editor.view.dispatch({ changes: { from: editor.value.indexOf("# Next"), to: editor.value.indexOf("# Next") + 2 } });
  await waitForFold(editor, 1);
  assert.equal(editor.foldedRanges.length, 0, "changed section boundary expands the old heading fold");
  editor.loadDocument("<root>\n<child>\ntext\n</child>\n</root>", { format: "XML" });
  await waitForFold(editor, 1);
  assert.equal(editor.toggleFold(1), true);
  const closeName = editor.value.indexOf("/child") + 1;
  editor.view.dispatch({ changes: { from: closeName, to: closeName + 5, insert: "other" } });
  await waitForAppCondition(() => !editor.foldedRanges.length);
  assert.equal(editor.foldedRanges.length, 0, "mismatched XML tags invalidate ancestors");
});

test("stale cached source is discarded, editors stay read-only, and folds do not survive a new launch", async () => {
  const app = await bootApp({ instance: 4, storage: { scratchpad_notes: notes } });
  const editor = getAppElement("editor");
  editor.toggleFold(1);
  editor.loadDocument("plain", { foldKey: "other", format: "TXT" });
  editor.loadDocument(source.replace("second", "changed"), { foldKey: JSON.stringify([null, "one"]), format: "JSON" });
  assert.equal(editor.foldedRanges.length, 0);
  editor.readOnly = true;
  await waitForFold(editor, 1);
  assert.equal(editor.toggleFold(1), true, "read-only source can still be folded");
  editor.applyEdit({ value: "blocked", selectionStart: 0, selectionEnd: 0 });
  assert.ok(editor.value.includes("changed"));
  const next = await bootApp({ instance: 5, storage: app.dumpStorage() });
  assert.equal(getAppElement("editor").foldedRanges.length, 0);
  assert.ok(!Object.keys(next.dumpStorage()).some(key => key.includes("fold")));
});

test("compare mode keeps a note's session folds and gives them back when it ends", async () => {
  await bootApp({ instance: 6, storage: { scratchpad_notes: notes } });
  const editor = getAppElement("editor");
  editor.loadDocument(source, { format: "JSON", foldKey: "kept" });
  editor.setPresentation({ format: "JSON" });
  await waitForFold(editor, 2);
  editor.toggleFold(2);
  assert.equal(editor.foldedRanges.length, 1);
  editor.setPresentation({ format: "JSON", compare: true });
  assert.equal(editor.foldedRanges.length, 0, "compare shows every line");
  // Switching notes while comparing must not erase either note's saved folds.
  editor.loadDocument("plain", { format: "TXT", foldKey: "elsewhere" });
  editor.loadDocument(source, { format: "JSON", foldKey: "kept" });
  assert.equal(editor.foldedRanges.length, 0);
  editor.setPresentation({ format: "JSON" });
  assert.equal(editor.foldedRanges.length, 1);
  assert.equal(editor.view.state.doc.lineAt(editor.foldedRanges[0].from).number, 2);
  // Unfolding before Compare must clear the saved session so ending Compare does not re-fold.
  editor.toggleFold(2);
  assert.equal(editor.foldedRanges.length, 0);
  editor.setPresentation({ format: "JSON", compare: true });
  editor.setPresentation({ format: "JSON" });
  assert.equal(editor.foldedRanges.length, 0);
});

test("leaving Compare does not restore a fold invalidated by an edit just before entry", async () => {
  await bootApp({ instance: 10, storage: { scratchpad_notes: notes } });
  const editor = getAppElement("editor");
  editor.loadDocument("# First\nbody\n# Next\nend", { format: "MD", foldKey: "compare" });
  editor.setPresentation({ format: "MD" });
  await waitForFold(editor, 1);
  assert.equal(editor.toggleFold(1), true);
  const next = editor.value.indexOf("# Next");
  editor.view.dispatch({ changes: { from: next, to: next + 2 } });
  editor.setPresentation({ format: "MD", compare: true });
  assert.equal(editor.foldedRanges.length, 0);
  await waitForFold(editor, 1);
  editor.setPresentation({ format: "MD" });
  assert.equal(editor.foldedRanges.length, 0, "the pending edit changed the saved fold's boundary");
});

test("presentation updates without a format do not re-send the folding format", async () => {
  await bootApp({ instance: 7, storage: { scratchpad_notes: notes } });
  const editor = getAppElement("editor");
  editor.loadDocument("plain", { format: "TXT" });
  editor.setPresentation({});
  const dispatch = editor.view.dispatch.bind(editor.view);
  const effectCounts = [];
  editor.view.dispatch = spec => { effectCounts.push(spec.effects?.length ?? 0); return dispatch(spec); };
  try {
    editor.setPresentation({});
    editor.setPresentation({ format: "TXT" });
  } finally {
    editor.view.dispatch = dispatch;
  }
  assert.deepEqual(effectCounts, [1, 1], "only the presentation effect");
});

test("session folds are remembered for recently left notes only", async () => {
  await bootApp({ instance: 8, storage: { scratchpad_notes: notes } });
  const editor = getAppElement("editor");
  const visit = key => {
    editor.loadDocument(source, { format: "JSON", foldKey: key });
    editor.setPresentation({ format: "JSON" });
  };
  for (let index = 0; index <= 20; index += 1) {
    visit(`note-${index}`);
    if (!editor.foldedRanges.length) {
      await waitForFold(editor, 2);
      assert.equal(editor.toggleFold(2), true);
    }
  }
  visit("elsewhere");
  visit("note-20");
  assert.equal(editor.foldedRanges.length, 1, "a recent note keeps its folds");
  visit("note-0");
  assert.equal(editor.foldedRanges.length, 0, "the oldest session was dropped");
});

test("edits coalesce fold work and replacing a document cancels a partially built index", async t => {
  const app = await bootApp({ instance: 9, storage: { scratchpad_notes: notes } });
  const editor = getAppElement("editor"), win = app.dom.window;
  const parseJson = t.mock.method(jsonParser, "startParse");
  const parseMarkdown = t.mock.method(markdownParser, "startParse");
  const pending = new Map();
  let timer = 0;
  t.mock.method(win, "setTimeout", callback => {
    pending.set(++timer, callback);
    return timer;
  });
  t.mock.method(win, "clearTimeout", id => pending.delete(id));

  let inputEvents = 0;
  editor.addEventListener("input", () => inputEvents += 1);
  assert.equal(editor.toggleFold(2), true);
  const pos = editor.value.indexOf("needle");
  for (let i = 0; i < 5; i++) {
    editor.view.dispatch({ changes: { from: pos, insert: "x" } });
  }
  assert.equal(inputEvents, 5);
  assert.equal(parseJson.mock.callCount(), 0, "even active folds do not parse during an edit");
  assert.equal(pending.size, 1, "only the latest edit is queued");
  assert.equal(getEditorFoldAtLine(editor.view.state, 1), null, "old offsets are not offered");
  assert.equal(editor.foldedRanges.length, 1, "an existing fold stays mapped while work is pending");

  const runNext = () => {
    const [id, callback] = pending.entries().next().value;
    pending.delete(id);
    callback();
  };
  let now = 0;
  const clock = t.mock.method(win.performance, "now", () => now += 5);
  runNext();
  clock.mock.restore();
  assert.equal(parseJson.mock.callCount(), 1);
  const [[staleContinuation]] = pending;
  editor.loadDocument("# New note\nText", { format: "MD" });
  editor.setPresentation({ format: "MD" });
  assert.equal(pending.has(staleContinuation), false, "setting a new state destroys the old job");
  while (pending.size) runNext();
  assert.equal(parseMarkdown.mock.callCount(), 1);
  assert.deepEqual(getEditorFoldAtLine(editor.view.state, 1), { from: 10, to: 15 });
  assert.equal(getEditorFoldAtLine(editor.view.state, 2), null);
  assert.deepEqual(editor.foldedRanges, []);
  assert.equal(inputEvents, 5, "index updates do not generate text input");

  editor.view.dispatch({ changes: { from: 15, insert: "!" } });
  assert.equal(pending.size, 1);
  editor.destroy();
  assert.equal(pending.size, 0, "destroying a pane cancels its pending work");
});
