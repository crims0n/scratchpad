// SPDX-License-Identifier: GPL-3.0-or-later

// Earlier commits on this branch set notes aside under their own key while
// local storage was still shared between the local-only collection and the
// active workspace. Anyone who ran those builds gets them folded back in.

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp } from "./helpers/app-harness.js";

const STASHED = [
  { id: "local-1", title: "Set aside", content: "older copy", updatedAt: 1, isTitleLocked: true },
  { id: "local-2", title: "Only stashed", content: "stashed body", updatedAt: 2, isTitleLocked: true, folderId: "removed" },
  { id: "local-3", title: "In a folder", content: "filed body", updatedAt: 3, folderId: "existing" }
];

const CURRENT = [
  { id: "local-1", title: "Set aside", content: "newer copy", updatedAt: 5, isTitleLocked: true }
];

const app = await bootApp({
  storage: {
    scratchpad_notes: CURRENT,
    scratchpad_folders: [{ id: "existing", name: "Keep" }],
    scratchpad_local_notes: STASHED
  },
  handlers: { load_workspace_preference: () => null }
});

test("set-aside notes are folded back into the local collection", () => {
  const stored = app.read("scratchpad_notes");

  assert.deepEqual(
    stored.map((note) => note.id).sort(),
    ["local-1", "local-2", "local-3"],
    "notes held only in the set-aside copy are kept"
  );
  assert.equal(stored.find(note => note.id === "local-2").folderId, null);
  assert.equal(stored.find(note => note.id === "local-3").folderId, "existing");
  assert.equal(
    stored.find((note) => note.id === "local-1").content,
    "newer copy",
    "the more recently updated version of a shared note wins"
  );
});

test("the old key is cleared once folded in", () => {
  assert.equal(app.storage.getItem("scratchpad_local_notes"), null);
});

test("a malformed stashed record leaves the entire stash and current collection intact", async () => {
  const stash = JSON.stringify([...STASHED, { ...STASHED[1], id: "invalid", isPinned: "true" }]);
  const app = await bootApp({ instance: 2, storage: {
    scratchpad_notes: CURRENT,
    scratchpad_local_notes: stash
  } });
  assert.deepEqual(app.read("scratchpad_notes"), CURRENT);
  assert.deepEqual(app.sidebarTitles(), ["Set aside"]);
  assert.equal(app.storage.getItem("scratchpad_local_notes"), stash);
});

test("a failed adoption keeps the stash for a later launch", async () => {
  const app = await bootApp({ instance: 3, storage: {
    scratchpad_notes: CURRENT,
    scratchpad_local_notes: STASHED
  }, beforeBoot(window) {
    const setItem = window.Storage.prototype.setItem;
    window.Storage.prototype.setItem = function (key, value) {
      if (key === "scratchpad_notes") throw new Error("Quota exceeded");
      return setItem.call(this, key, value);
    };
  } });
  assert.deepEqual(app.read("scratchpad_notes"), CURRENT);
  assert.deepEqual(app.sidebarTitles(), ["Set aside"]);
  assert.deepEqual(app.read("scratchpad_local_notes"), STASHED);

  const restarted = await bootApp({ instance: 4, storage: app.dumpStorage() });
  assert.equal(restarted.read("scratchpad_notes").length, 3);
  assert.equal(restarted.storage.getItem("scratchpad_local_notes"), null);
});
