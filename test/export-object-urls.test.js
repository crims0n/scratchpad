// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { bootApp } from "./helpers/app-harness.js";

test("browser Markdown and theme downloads release their object URLs after the download starts", async t => {
  const app = await bootApp({ storage: { scratchpad_notes: [
    { id: "note", title: "Leaky", content: "# Leaky", updatedAt: 1 }
  ] }, beforeBoot: win => { delete win.__TAURI__; } });
  let next = 0;
  const revoked = [];
  const clicked = [];
  t.mock.method(URL, "createObjectURL", () => `blob:test-${next++}`);
  t.mock.method(URL, "revokeObjectURL", url => revoked.push(url));
  t.mock.method(app.dom.window.HTMLAnchorElement.prototype, "click", function () { clicked.push(this.download); });

  app.click("export-btn");
  app.click("theme-export-btn");
  assert.equal(clicked.length, 2);
  assert.equal(clicked[0], "leaky.md");
  assert.match(clicked[1], /-theme\.json$/);
  assert.deepEqual(revoked, [], "revoking in the click's own task can cancel the download");
  await app.settle(1050);
  assert.deepEqual(revoked.sort(), ["blob:test-0", "blob:test-1"]);
});
