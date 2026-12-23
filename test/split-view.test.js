// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import * as Diff from "diff";
import { marked } from "marked";
import { getAppElement, editorContent, bootApp, settle } from "./helpers/app-harness.js";

const NOTES = [
  {
    id: "note-one",
    title: "First",
    content: "First note",
    updatedAt: 2,
    isTitleLocked: true
  },
  {
    id: "note-two",
    title: "Second",
    content: "Second note",
    updatedAt: 1,
    isTitleLocked: true
  }
];

test("closing split view immediately clears its enabled notification", async () => {
  const app = await bootApp({
    storage: { scratchpad_notes: NOTES },
    handlers: { load_workspace_preference: () => null }
  });
  const { document } = app.dom.window;
  const splitButton = document.getElementById("split-note-btn");
  const closeButton = document.getElementById("close-secondary-btn");
  const saveStatus = document.getElementById("save-status");

  assert.equal(saveStatus.textContent, "Saved");

  splitButton.click();
  assert.equal(saveStatus.textContent, "Dual-Note Split View enabled");
  assert.equal(splitButton.getAttribute("aria-pressed"), "true");
  assert.equal(document.getElementById("note-title").parentElement.id, "primary-pane-header");
  assert.equal(document.getElementById("primary-pane-header").style.display, "flex");
  assert.equal(document.querySelector(".secondary-pane-header").children[0].id, "secondary-note-title");
  assert.equal(document.querySelector(".secondary-pane-header").children[1].id, "secondary-note-select");

  closeButton.click();
  assert.equal(saveStatus.textContent, "Saved");
  assert.equal(splitButton.getAttribute("aria-pressed"), "false");
  assert.equal(document.getElementById("secondary-pane-wrapper").style.display, "none");
  assert.equal(document.getElementById("note-title").parentElement.id, "topbar-left");
  assert.equal(document.getElementById("primary-pane-header").style.display, "none");
});

test("compare mode highlights live note differences and clears with split view", async () => {
  const app = await bootApp({
    instance: 2,
    storage: {
      scratchpad_syntax_highlighting: "true",
      scratchpad_editor_line_numbers: "true",
      scratchpad_notes: [
        { ...NOTES[0], content: "# Shared heading\nLeft old wording\nSame ending" },
        { ...NOTES[1], content: "# Shared heading\nRight new wording\nSame ending" }
      ]
    },
    handlers: { load_workspace_preference: () => null }
  });
  const { document } = app.dom.window;
  const splitButton = document.getElementById("split-note-btn");
  const compareButton = document.getElementById("compare-notes-btn");
  const compareCount = document.getElementById("compare-notes-count");
  const primaryBackdrop = editorContent("editor");
  const secondaryBackdrop = editorContent("secondary-editor");

  assert.equal(compareButton.hidden, true);
  splitButton.click();
  assert.equal(compareButton.hidden, false);
  assert.equal(compareButton.disabled, false);

  compareButton.click();
  assert.equal(compareButton.getAttribute("aria-pressed"), "true");
  assert.equal(compareCount.textContent, "1 changed line");
  assert.equal(
    [...primaryBackdrop.querySelectorAll(".diff-text-removed")].map((node) => node.textContent).join(" "),
    "Left old"
  );
  assert.equal(
    [...secondaryBackdrop.querySelectorAll(".diff-text-added")].map((node) => node.textContent).join(" "),
    "Right new"
  );
  assert.equal(primaryBackdrop.querySelector(".syntax-heading").textContent, "Shared heading");
  assert.equal(document.querySelectorAll("#editor .cm-gutters .editor-line-number-diff-removed").length, 1);
  assert.equal(document.querySelectorAll("#secondary-editor .cm-gutters .editor-line-number-diff-added").length, 1);

  const secondaryEditor = getAppElement("secondary-editor");
  secondaryEditor.value = getAppElement("editor").value;
  secondaryEditor.dispatchEvent(new app.dom.window.Event("input", { bubbles: true }));
  await settle(180);
  assert.equal(compareCount.textContent, "No differences");
  assert.equal(primaryBackdrop.querySelector(".diff-line-removed"), null);
  assert.equal(secondaryBackdrop.querySelector(".diff-line-added"), null);

  secondaryEditor.value = "Different again";
  secondaryEditor.dispatchEvent(new app.dom.window.Event("input", { bubbles: true }));
  await settle(180);
  assert.ok(primaryBackdrop.querySelector(".diff-line-removed"));

  document.getElementById("close-secondary-btn").click();
  assert.equal(compareButton.hidden, true);
  assert.equal(compareButton.getAttribute("aria-pressed"), "false");
  assert.equal(primaryBackdrop.querySelector(".diff-line-removed"), null);
});

test("the secondary dropdown, sidebar, and context menu keep the current note when the primary is requested", async () => {
  const app = await bootApp({
    instance: 3,
    storage: { scratchpad_notes: NOTES },
    handlers: { load_workspace_preference: () => null }
  });
  const { document, Event, MouseEvent } = app.dom.window;
  const compareButton = document.getElementById("compare-notes-btn");

  document.getElementById("split-note-btn").click();
  compareButton.click();
  assert.ok(editorContent("editor").querySelector(".diff-line-removed"));

  const secondarySelect = document.getElementById("secondary-note-select");
  assert.equal(secondarySelect.querySelector('option[value="note-one"]').disabled, true);
  secondarySelect.value = "note-one";
  secondarySelect.dispatchEvent(new Event("change", { bubbles: true }));
  assert.equal(secondarySelect.value, "note-two");

  const primaryItem = document.querySelector('.note-item[data-id="note-one"]');
  const secondaryEditor = getAppElement("secondary-editor");
  secondaryEditor.focus();
  primaryItem.click();
  primaryItem.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  document.getElementById("ctx-open-side").click();

  assert.equal(secondarySelect.value, "note-two");
  assert.equal(secondaryEditor.value, NOTES[1].content);
  assert.equal(compareButton.getAttribute("aria-pressed"), "true");
  assert.ok(editorContent("editor").querySelector(".diff-line-removed"));
});

test("compare shows a change rail for blank lines when line numbers are off", async () => {
  const app = await bootApp({
    instance: 4,
    storage: {
      scratchpad_notes: [
        { ...NOTES[0], content: "first\nlast" },
        { ...NOTES[1], content: "first\n\nlast" }
      ]
    },
    handlers: { load_workspace_preference: () => null }
  });
  const { document } = app.dom.window;

  assert.equal(document.documentElement.classList.contains("editor-line-numbers-enabled"), false);
  document.getElementById("split-note-btn").click();
  document.getElementById("compare-notes-btn").click();

  const secondaryGutter = document.querySelector("#secondary-editor .cm-gutters");
  const blankLineMarker = secondaryGutter.querySelector(".editor-line-number-diff-added");
  assert.ok(blankLineMarker);
  assert.ok(parseFloat(blankLineMarker.style.marginTop) > 0, "the change marker skips the unchanged first line");
  assert.equal(document.getElementById("compare-notes-count").textContent, "1 changed line");

  document.getElementById("compare-notes-btn").click();
  assert.equal(document.querySelector("#secondary-editor .note-editor-diff-gutter"), null);
});

test("a single note leaves the secondary pane empty and cannot be overwritten from there", async () => {
  const app = await bootApp({
    instance: 5,
    storage: { scratchpad_notes: [NOTES[0]] },
    handlers: { load_workspace_preference: () => null }
  });
  const { document, Event } = app.dom.window;
  const compareButton = document.getElementById("compare-notes-btn");
  const secondarySelect = document.getElementById("secondary-note-select");
  const secondaryTitle = document.getElementById("secondary-note-title");
  const secondaryEditor = getAppElement("secondary-editor");

  app.click("split-note-btn");
  assert.equal(compareButton.disabled, true);
  assert.equal(compareButton.title, "Choose a different note to compare");
  assert.equal(compareButton.getAttribute("aria-pressed"), "false");
  assert.equal(secondarySelect.selectedOptions[0].textContent, "No other scratchpad");
  assert.equal(secondaryEditor.readOnly, true);
  assert.equal(secondaryTitle.readOnly, true);
  assert.equal(secondaryEditor.value, "");

  const primaryEditor = getAppElement("editor");
  primaryEditor.value = "Unsaved primary edit";
  primaryEditor.dispatchEvent(new Event("input"));
  secondaryEditor.value = "Stale secondary edit";
  secondaryEditor.dispatchEvent(new Event("input"));
  secondaryTitle.value = "Stale secondary title";
  secondaryTitle.dispatchEvent(new Event("input"));
  await settle(450);
  assert.equal(secondaryEditor.value, "");
  assert.equal(secondaryTitle.value, "");
  assert.equal(app.read("scratchpad_notes")[0].content, "Unsaved primary edit");
  assert.equal(app.read("scratchpad_notes")[0].title, NOTES[0].title);

  app.click("new-note-btn");
  assert.equal(secondarySelect.value, "note-one");
  assert.equal(secondaryEditor.readOnly, false);
  assert.equal(secondaryEditor.value, "Unsaved primary edit");
});

test("compare debounces changed text and reuses cached results for redraws", async () => {
  const app = await bootApp({
    instance: 6,
    storage: {
      scratchpad_notes: [
        { ...NOTES[0], content: "Shared\nLeft wording" },
        { ...NOTES[1], content: "Shared\nRight wording" }
      ]
    },
    handlers: { load_workspace_preference: () => null }
  });
  const { document } = app.dom.window;
  let diffCalls = 0;
  app.dom.window.Diff = {
    ...Diff,
    diffLines(...args) {
      diffCalls += 1;
      return Diff.diffLines(...args);
    }
  };

  document.getElementById("split-note-btn").click();
  document.getElementById("compare-notes-btn").click();
  assert.equal(diffCalls, 1);

  const primaryEditor = getAppElement("editor");
  for (const value of ["Shared\nFirst edit", "Shared\nSecond edit", "Shared\nFinal edit"]) {
    primaryEditor.value = value;
    primaryEditor.dispatchEvent(new app.dom.window.Event("input", { bubbles: true }));
  }

  assert.equal(diffCalls, 1);
  assert.equal(document.getElementById("compare-notes-count").textContent, "Updating comparison…");
  await settle(30);
  assert.equal(diffCalls, 1);
  assert.equal([...editorContent("editor").querySelectorAll(".cm-line")].map(line => line.textContent).join("\n"), "Shared\nFinal edit");
  assert.equal(document.querySelector(".diff-line-removed, .diff-line-added"), null);

  await settle(180);
  assert.equal(diffCalls, 2);
  assert.notEqual(document.getElementById("compare-notes-count").textContent, "Updating comparison…");
  assert.ok(editorContent("editor").querySelector(".diff-line-removed"));

  const findInput = document.getElementById("find-input");
  findInput.value = "Shared";
  findInput.dispatchEvent(new app.dom.window.Event("input", { bubbles: true }));
  assert.equal(diffCalls, 2);

  const secondaryEditor = getAppElement("secondary-editor");
  for (const value of ["Shared\nAnother edit", "Shared\nFinal secondary edit"]) {
    secondaryEditor.value = value;
    secondaryEditor.dispatchEvent(new app.dom.window.Event("input", { bubbles: true }));
  }
  assert.equal(diffCalls, 2);
  await settle(180);
  assert.equal(diffCalls, 3);
});

test("closing compare cancels a pending comparison", async () => {
  const app = await bootApp({
    instance: 7,
    storage: { scratchpad_notes: NOTES },
    handlers: { load_workspace_preference: () => null }
  });
  const { document } = app.dom.window;
  let diffCalls = 0;
  app.dom.window.Diff = {
    ...Diff,
    diffLines(...args) {
      diffCalls += 1;
      return Diff.diffLines(...args);
    }
  };

  document.getElementById("split-note-btn").click();
  document.getElementById("compare-notes-btn").click();
  assert.equal(diffCalls, 1);

  const primaryEditor = getAppElement("editor");
  primaryEditor.value = "Pending edit";
  primaryEditor.dispatchEvent(new app.dom.window.Event("input", { bubbles: true }));
  document.getElementById("close-secondary-btn").click();

  await settle(180);
  assert.equal(diffCalls, 1);
  assert.equal(document.getElementById("compare-notes-btn").getAttribute("aria-pressed"), "false");
  assert.equal(document.querySelector(".diff-line-removed, .diff-line-added"), null);
});

test("opening the secondary note in the primary pane keeps unsaved edits to both notes", async () => {
  const app = await bootApp({ instance: 8, storage: { scratchpad_notes: NOTES } });
  const { document, Event } = app.dom.window;
  const primary = getAppElement("editor");
  const secondary = getAppElement("secondary-editor");
  app.click("split-note-btn");

  primary.value = "Pending first note";
  primary.dispatchEvent(new Event("input"));
  secondary.value = "Pending second note";
  secondary.dispatchEvent(new Event("input"));
  primary.focus();
  document.querySelector('.note-item[data-id="note-two"]').click();

  assert.equal(document.getElementById("secondary-note-select").value, "note-one");
  assert.equal(secondary.value, "Pending first note");
  assert.equal(primary.value, "Pending second note");
  secondary.value += " edited again";
  secondary.dispatchEvent(new Event("input"));
  await settle(450);
  assert.deepEqual(app.read("scratchpad_notes").map(note => note.content), [
    "Pending first note edited again", "Pending second note"
  ]);
});

test("both panes derive and reset automatic titles using the same rules", async () => {
  const app = await bootApp({ instance: 9, storage: {
    scratchpad_notes: NOTES.map(note => ({ ...note, isTitleLocked: false }))
  } });
  const { document, Event } = app.dom.window;
  app.click("split-note-btn");

  for (const [editorId, titleId] of [["editor", "note-title"], ["secondary-editor", "secondary-note-title"]]) {
    const editor = getAppElement(editorId);
    const title = document.getElementById(titleId);
    for (const [text, expected] of [
      ["# A long heading to use as the title\nBody", "A long heading to use as the t"],
      ["#hashtag", "#hashtag"],
      ["", "Untitled Scratchpad"]
    ]) {
      editor.value = text;
      editor.dispatchEvent(new Event("input"));
      assert.equal(title.value, expected);
    }
    title.value = "Manual title";
    title.dispatchEvent(new Event("input"));
    editor.value = "Different first line";
    editor.dispatchEvent(new Event("input"));
    assert.equal(title.value, "Manual title");
  }
  await settle(450);
  assert.ok(app.read("scratchpad_notes").every(note => note.title === "Manual title" && note.isTitleLocked));
});

test("edits in either pane leave the other pane's preview and count update scheduled", async () => {
  const app = await bootApp({ instance: 10, globals: { marked }, storage: {
    scratchpad_notes: NOTES, scratchpad_layout_mode: "split"
  } });
  const { document, Event } = app.dom.window;
  const count = document.getElementById("word-char-count");
  const selected = document.getElementById("selection-count");
  const secondaryPreview = document.getElementById("secondary-markdown-preview");
  const primary = getAppElement("editor");
  const secondary = getAppElement("secondary-editor");
  app.click("split-note-btn");

  primary.focus();
  primary.value = "Four words\nleft here";
  primary.dispatchEvent(new Event("input"));
  primary.setSelectionRange(0, 4);
  secondary.value = "**Changed right**";
  secondary.dispatchEvent(new Event("input"));
  secondary.setSelectionRange(0, 10);
  assert.equal(selected.textContent, "1 word • 4 characters selected");
  await settle(180);
  assert.equal(count.textContent, "4 words • 20 characters • 2 lines");
  assert.equal(secondaryPreview.querySelector("strong").textContent, "Changed right");

  secondary.focus();
  assert.equal(selected.textContent, "1 word • 10 characters selected");
  secondary.value = "**Three words\nhere**";
  secondary.dispatchEvent(new Event("input"));
  primary.value = "One";
  primary.dispatchEvent(new Event("input"));
  await settle(180);
  assert.equal(count.textContent, "3 words • 20 characters • 2 lines");
  assert.equal(selected.hidden, true);
  assert.equal(secondaryPreview.querySelector("strong").textContent, "Three words\nhere");
  app.click("close-secondary-btn");
  assert.equal(document.getElementById("markdown-preview").textContent.trim(), "One");
  await settle(250);
});

test("selecting a newly restored note in an empty secondary pane clears the placeholder option", async () => {
  const app = await bootApp({
    instance: 11,
    storage: {
      scratchpad_notes: [NOTES[0]],
      scratchpad_trash: [{ id: "trash-two", deletedAt: 3, note: NOTES[1] }]
    },
    handlers: { load_workspace_preference: () => null }
  });
  const { document, Event } = app.dom.window;
  const secondarySelect = document.getElementById("secondary-note-select");
  const secondaryEditor = getAppElement("secondary-editor");

  app.click("split-note-btn");
  assert.equal(secondarySelect.querySelector('option[value=""]')?.textContent, "No other scratchpad");

  app.click("trash-btn");
  document.querySelector('[data-trash-id="trash-two"]').click();
  await settle();
  assert.equal(secondarySelect.querySelector('option[value=""]')?.textContent, "Choose a scratchpad");

  secondarySelect.value = "note-two";
  secondarySelect.dispatchEvent(new Event("change", { bubbles: true }));
  assert.equal(secondarySelect.querySelector('option[value=""]'), null);
  assert.equal(secondarySelect.value, "note-two");
  assert.equal(secondaryEditor.readOnly, false);
  assert.equal(secondaryEditor.value, NOTES[1].content);
});

test("deleting an unrelated note preserves both editor sessions", async () => {
  const app = await bootApp({ instance: 12, storage: {
    scratchpad_notes: [...NOTES, { ...NOTES[1], id: "unrelated", title: "Unrelated" }]
  } });
  const primary = getAppElement("editor");
  const secondary = getAppElement("secondary-editor");
  app.click("split-note-btn");

  for (const editor of [primary, secondary]) {
    editor.applyEdit({ value: `${editor.value} edited`, selectionStart: 1, selectionEnd: 4 });
    editor.scrollTop = 27;
  }

  document.querySelector('[data-id="unrelated"] .note-item-delete').click();
  await settle();
  assert.ok(app.read("scratchpad_trash").some(({ note }) => note.id === "unrelated"));
  assert.equal(document.querySelector('#secondary-note-select option[value="unrelated"]'), null);
  for (const [editor, note] of [[primary, NOTES[0]], [secondary, NOTES[1]]]) {
    assert.equal(editor.value, `${note.content} edited`);
    assert.equal(editor.selectionStart, 1);
    assert.equal(editor.selectionEnd, 4);
    assert.equal(editor.scrollTop, 27);
    assert.equal(editor.undo(), true);
    assert.equal(editor.value, note.content);
  }

  const primaryVersion = primary.documentVersion;
  document.querySelector(`[data-id="${NOTES[1].id}"] .note-item-delete`).click();
  await settle();
  assert.equal(primary.documentVersion, primaryVersion);
  assert.equal(secondary.value, "");
  assert.equal(secondary.readOnly, true);
  await settle(450);
});

test("creating a note in the primary pane preserves the secondary editor session", async () => {
  const app = await bootApp({ instance: 13, storage: { scratchpad_notes: NOTES } });
  const primary = getAppElement("editor");
  const secondary = getAppElement("secondary-editor");
  app.click("split-note-btn");
  secondary.applyEdit({ value: "Edited second note", selectionStart: 2, selectionEnd: 5 });
  secondary.scrollTop = 31;

  app.click("new-note-btn");
  assert.equal(primary.value, "");
  assert.equal(document.getElementById("secondary-note-select").value, NOTES[1].id);
  assert.equal(secondary.value, "Edited second note");
  assert.equal(secondary.selectionStart, 2);
  assert.equal(secondary.selectionEnd, 5);
  assert.equal(secondary.scrollTop, 31);
  assert.equal(secondary.undo(), true);
  assert.equal(secondary.value, NOTES[1].content);
  await settle(450);
});
