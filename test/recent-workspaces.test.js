// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { bootApp, getAppElement, waitForAppCondition } from "./helpers/app-harness.js";

const first = "/tmp/one/Notes.db";
const second = "/tmp/two/Notes.db";
const located = "/tmp/moved/Notes.db";
const note = title => ({ id: title, title, content: `${title} content`, updatedAt: 100, isTitleLocked: true, folderId: null });
const storage = { scratchpad_notes: [note("Local")], scratchpad_folders: [], scratchpad_trash: [] };
const recentButtons = () => [...document.querySelectorAll(".recent-workspace-item")];
const editor = () => getAppElement("editor");
const notification = () => document.getElementById("save-status").textContent;

function edit(app, content) {
  editor().value = content;
  editor().dispatchEvent(new app.dom.window.Event("input"));
}

test("recent workspaces show full paths and switch only after saving and committing native access", async () => {
  let current = first;
  let history = [first, second];
  let finishSaving;
  let finishCommit;
  let saved;
  const app = await bootApp({ storage, handlers: {
    load_workspace_preference: () => first,
    list_recent_workspaces: () => [...history],
    load_db_notes: ({ dbPath }) => [note(dbPath === first ? "First" : "Second")],
    save_workspace_db: args => { saved = args; return new Promise(resolve => { finishSaving = resolve; }); },
    select_recent_workspace: ({ recentPath }) => recentPath,
    set_last_workspace: ({ dbPath, recentPath }) => {
      assert.equal(dbPath, second);
      assert.equal(recentPath, second);
      return new Promise(resolve => { finishCommit = () => {
        current = dbPath;
        history = [dbPath, ...history.filter(path => path !== dbPath)];
        resolve(null);
      }; });
    },
    clear_recent_workspaces: () => { history = []; }
  } });
  try {
    const buttons = recentButtons();
    assert.equal(buttons.length, 2);
    assert.match(buttons[0].textContent, /Notes\.db.*Current/);
    assert.equal(buttons[0].disabled, true);
    assert.equal(buttons[0].getAttribute("aria-current"), "true");
    assert.equal(buttons[1].textContent, "Notes.db");
    assert.equal(buttons[1].title, second);
    assert.equal(document.getElementById(buttons[1].getAttribute("aria-describedby")).textContent, second);

    edit(app, "Unsaved edit to the first workspace");
    buttons[1].click();
    await waitForAppCondition(() => finishSaving);
    assert.equal(saved.dbPath, first);
    assert.equal(saved.notes[0].content, "Unsaved edit to the first workspace");
    assert.ok(editor().readOnly);
    assert.equal(app.invocations.some(call => call.command === "select_recent_workspace"), false);
    finishSaving();
    await waitForAppCondition(() => finishCommit);
    assert.equal(current, first);
    assert.deepEqual(app.sidebarTitles(), ["First"]);
    assert.ok(editor().readOnly);
    finishCommit();
    await waitForAppCondition(() => !editor().readOnly);
    assert.deepEqual(app.sidebarTitles(), ["Second"]);
    assert.deepEqual(recentButtons().map(button => button.title), [second, first]);
    assert.equal(recentButtons()[0].disabled, true);
    assert.deepEqual(app.read("scratchpad_notes"), [note("Local")]);

    app.click("clear-recent-workspaces-btn");
    await waitForAppCondition(() => document.getElementById("recent-workspaces").hidden);
    assert.deepEqual(history, []);
    assert.equal(current, second);
    assert.deepEqual(app.sidebarTitles(), ["Second"]);
    assert.equal(document.getElementById("workspace-menu-value").title, second);
    assert.equal(app.invocations.filter(call => call.command === "set_last_workspace").length, 1);
  } finally {
    app.dom.window.close();
  }
});

test("recent workspace attempts keep the current collection after save, picker, or load failure", async () => {
  let failure = "save";
  const history = [second];
  const app = await bootApp({ instance: 2, storage, handlers: {
    load_workspace_preference: () => first,
    list_recent_workspaces: () => [...history],
    save_workspace_db: () => { if (failure === "save") throw new Error("disk full"); },
    load_db_notes: ({ dbPath }) => {
      if (dbPath !== first) throw new Error("Unsupported Scratchpad workspace format");
      return [note("First")];
    },
    select_recent_workspace: () => {
      if (failure === "remove") { history.length = 0; return null; }
      if (failure === "missing") throw "Workspace file is missing";
      return second;
    }
  } });
  try {
    edit(app, "Keep my edits in the first workspace");
    recentButtons()[0].click();
    await waitForAppCondition(() => /Workspace opening cancelled/.test(notification()) && !editor().readOnly);
    assert.equal(app.invocations.some(call => call.command === "select_recent_workspace"), false);
    assert.equal(editor().value, "Keep my edits in the first workspace");

    failure = "missing";
    recentButtons()[0].click();
    await waitForAppCondition(() => /Workspace file is missing/.test(notification()) && !editor().readOnly);
    assert.equal(app.invocations.some(call => call.command === "save_workspace_db" && call.args.dbPath === second), false);

    failure = "load";
    recentButtons()[0].click();
    await waitForAppCondition(() => app.invocations.some(call => call.command === "discard_workspace_selection") && !editor().readOnly);
    assert.match(notification(), /Unsupported Scratchpad workspace format/);
    assert.equal(app.invocations.some(call => call.command === "set_last_workspace"), false);

    failure = "remove";
    recentButtons()[0].click();
    await waitForAppCondition(() => document.getElementById("recent-workspaces").hidden);
    assert.deepEqual(app.sidebarTitles(), ["First"]);
    assert.equal(editor().value, "Keep my edits in the first workspace");
  } finally {
    app.dom.window.close();
  }
});

test("locating a moved workspace replaces its stale entry only after the switch commits", async () => {
  let history = [second];
  let rejectCommit = true;
  const app = await bootApp({ instance: 3, storage, handlers: {
    list_recent_workspaces: () => [...history],
    select_recent_workspace: ({ recentPath }) => {
      assert.equal(recentPath, second);
      return located;
    },
    load_db_notes: () => [note("Moved workspace")],
    set_last_workspace: ({ dbPath, recentPath }) => {
      assert.equal(dbPath, located);
      assert.equal(recentPath, second);
      if (rejectCommit) throw new Error("This workspace was not chosen in Scratchpad");
      history = [dbPath];
      return null;
    }
  } });
  try {
    recentButtons()[0].click();
    await waitForAppCondition(() => /not chosen/.test(notification()) && !editor().readOnly);
    assert.deepEqual(app.sidebarTitles(), ["Local"]);
    assert.deepEqual(recentButtons().map(button => button.title), [second]);
    rejectCommit = false;
    recentButtons()[0].click();
    await waitForAppCondition(() => recentButtons()[0].disabled && !editor().readOnly);
    assert.deepEqual(app.sidebarTitles(), ["Moved workspace"]);
    assert.equal(recentButtons()[0].title, located);
  } finally {
    app.dom.window.close();
  }
});
