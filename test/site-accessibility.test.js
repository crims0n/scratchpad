// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { contrastRatio, mix, parseColor } from "../src/theme-colors.js";

const css = await readFile(new URL("../site/styles.css", import.meta.url), "utf8");
const html = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
const variable = name => parseColor(css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`))[1]);

test("secondary website text meets WCAG AA contrast on every page surface", () => {
  const bg = variable("bg");
  // The download panel's lightest corner: rgba(30, 38, 64, 0.88) over the page.
  const downloadPanel = mix(bg, parseColor("#1e2640"), 0.88);
  for (const [name, surface] of [["page", bg], ["panel", variable("panel-solid")], ["download panel", downloadPanel]]) {
    for (const text of ["muted", "subtle"]) {
      assert.ok(contrastRatio(variable(text), surface) >= 4.5, `--${text} on the ${name}`);
    }
  }
});

test("the primary download button keeps white text readable across its gradient", () => {
  const gradient = css.match(/\.primary-download \{[^}]*background: linear-gradient\(135deg, (#[0-9a-fA-F]{6}), var\(--purple-dark\)\)/);
  assert.ok(gradient, "the button gradient starts with a literal colour");
  const white = parseColor("#ffffff");
  for (const stop of [parseColor(gradient[1]), variable("purple-dark")]) {
    assert.ok(contrastRatio(white, stop) >= 4.5);
  }
});

test("the hero preview is named by its image, not an aria-label on a generic element", () => {
  const document = new JSDOM(html).window.document;
  const hero = document.querySelector(".hero-visual");
  assert.equal(hero.hasAttribute("aria-label"), false);
  assert.ok(hero.querySelector("img").getAttribute("alt").trim());
  const labelledGeneric = [...document.querySelectorAll("div[aria-label], span[aria-label]")]
    .filter(element => !element.hasAttribute("role"));
  assert.deepEqual(labelledGeneric.map(element => element.outerHTML.slice(0, 60)), []);
});
