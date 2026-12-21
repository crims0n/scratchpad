// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { bootApp } from "./helpers/app-harness.js";
import { styleNonce } from "../src/style-nonce.js";

// The app CSP's style-src has no 'unsafe-inline', so style attributes in
// markup are ignored. Styles must come from styles.css or the CSSOM.
const src = new URL("../src/", import.meta.url);

test("app pages and scripts never write inline style attributes", async () => {
  for (const name of await readdir(src)) {
    if (!/\.(html|js)$/.test(name)) continue;
    // The standalone HTML export carries its own CSP and is never rendered under the app's.
    if (name === "note-html-export.js") continue;
    const text = await readFile(new URL(name, src), "utf8");
    assert.doesNotMatch(text, /\sstyle\s*=\s*["'`$]/, `${name} has an inline style attribute`);
    assert.doesNotMatch(text, /setAttribute\(\s*["'`]style["'`]/, `${name} sets a style attribute`);
    assert.doesNotMatch(text, /<style[\s>]/i, `${name} has an inline <style> element`);
    // A <style> element only applies with the page's CSP nonce.
    const created = text.match(/createElement\(\s*["'`]style["'`]\s*\)/g)?.length ?? 0;
    const nonced = text.match(/setAttribute\("nonce", styleNonce\(\)\)/g)?.length ?? 0;
    assert.ok(created <= nonced, `${name} creates a <style> element without the CSP nonce`);
  }
});

test("both pages expose Tauri's per-load style nonce, and only a real nonce is used", async () => {
  for (const page of ["index.html", "note-print.html"]) {
    const html = await readFile(new URL(page, src), "utf8");
    assert.match(html, /<meta name="style-nonce" content="__TAURI_STYLE_NONCE__">/, page);
  }
  const doc = content => ({ querySelector: () => (content === null ? null : { getAttribute: () => content }) });
  assert.equal(styleNonce(doc("8301442190341287")), "8301442190341287");
  for (const unreplaced of ["__TAURI_STYLE_NONCE__", "", "1 2", "abc", null]) {
    assert.equal(styleNonce(doc(unreplaced)), "", String(unreplaced));
  }
});

test("CodeMirror's generated <style> element carries the page nonce", async () => {
  const app = await bootApp({ instance: 7402, beforeBoot: window => {
    window.document.querySelector('meta[name="style-nonce"]').setAttribute("content", "424242");
  } });
  const styles = [...document.querySelectorAll("style")];
  assert.ok(styles.length > 0, "CodeMirror mounts its theme in the document");
  for (const style of styles) assert.equal(style.getAttribute("nonce"), "424242");
  app.dom.window.close();
});

test("initially hidden elements start with an inline display: none set through the CSSOM", async () => {
  const html = await readFile(new URL("index.html", src), "utf8");
  const ids = [...html.matchAll(/<[^>]*class="[^"]*\bstart-hidden\b[^"]*"[^>]*>/g)]
    .map(([tag]) => tag.match(/\bid="([^"]+)"/)?.[1]);
  assert.ok(ids.length > 20);
  assert.ok(ids.every(Boolean), "every start-hidden element has an id");
  const app = await bootApp({ instance: 7400 });
  assert.equal(document.querySelectorAll(".start-hidden").length, 0);
  for (const id of ["db-disconnect-btn", "trash-context-menu", "help-modal-backdrop", "custom-context-menu", "replace-row"]) {
    assert.ok(ids.includes(id), id);
  }
  for (const id of ids) {
    if (id === "db-disconnect-btn") continue; // Start-up workspace state decides this one.
    assert.equal(document.getElementById(id).style.display, "none", id);
  }
  app.dom.window.close();
});

test("theme previews take their colours from CSS custom properties", async () => {
  const app = await bootApp({ instance: 7401 });
  document.getElementById("theme-toggle").click();
  const cards = document.querySelectorAll(".theme-card");
  assert.ok(cards.length > 0);
  for (const card of cards) {
    assert.equal(card.querySelector("[style]:not(.theme-card-preview)"), null);
    const preview = card.querySelector(".theme-card-preview");
    for (const property of ["background", "sidebar", "border", "foreground", "accent"]) {
      assert.notEqual(preview.style.getPropertyValue(`--swatch-${property}`), "", property);
    }
  }
  app.dom.window.close();
});
