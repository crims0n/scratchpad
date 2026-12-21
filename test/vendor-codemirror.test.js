// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("CodeMirror vendoring checks the licenses of the installed package versions it bundles", async t => {
  const root = await mkdtemp(join(tmpdir(), "scratchpad-vendor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts");
  const modules = join(root, "node_modules");
  const vendor = join(root, "src", "vendor");
  const script = join(scripts, "vendor-codemirror.mjs");
  await mkdir(scripts);
  await mkdir(modules);
  await symlink(fileURLToPath(new URL("../node_modules/esbuild", import.meta.url)), join(modules, "esbuild"), "junction");
  await copyFile(new URL("../scripts/vendor-codemirror.mjs", import.meta.url), script);

  async function install(directory, { name, version, notice, source, license = "MIT" }) {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "package.json"), JSON.stringify({ name, version, license, type: "module", main: "index.js" }));
    await writeFile(join(directory, "LICENSE"), notice);
    await writeFile(join(directory, "index.js"), source);
  }

  const parent = join(modules, "fixture-parent");
  const nested = join(parent, "node_modules", "@fixture", "shared");
  const nestedPackage = { name: "@fixture/shared", version: "2.0.0", notice: "Nested fixture notice", source: 'export const value = "nested";' };
  await install(join(modules, "@fixture", "shared"), {
    name: "@fixture/shared", version: "1.0.0", notice: "Top-level fixture notice", source: 'export const value = "top-level";'
  });
  await install(parent, {
    name: "fixture-parent", version: "1.0.0", notice: "Parent fixture notice", source: 'export { value } from "@fixture/shared";'
  });
  await install(nested, nestedPackage);
  await writeFile(join(scripts, "codemirror-entry.js"), `
export { value as topLevel } from "@fixture/shared";
export { value as nested } from "fixture-parent";
`);

  const run = () => {
    const result = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
    assert.ifError(result.error);
    return result;
  };
  const result = run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const bundlePath = join(vendor, "codemirror.js");
  const noticePath = join(vendor, "codemirror.LICENSE.txt");
  const bundle = await readFile(bundlePath, "utf8");
  const notices = await readFile(noticePath, "utf8");
  const { topLevel, nested: nestedValue } = await import(`data:text/javascript,${encodeURIComponent(bundle)}`);
  assert.equal(topLevel, "top-level");
  assert.equal(nestedValue, "nested");
  assert.deepEqual(notices.split("\n---\n\n"), [
    "@fixture/shared 1.0.0\n\nTop-level fixture notice\n",
    "@fixture/shared 2.0.0\n\nNested fixture notice\n",
    "fixture-parent 1.0.0\n\nParent fixture notice\n"
  ]);

  await install(nested, { ...nestedPackage, license: "ISC", source: 'export const value = "changed";' });
  const rejected = run();
  assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
  assert.match(rejected.stderr, /Review the license for @fixture\/shared 2\.0\.0: ISC/);
  assert.equal(await readFile(bundlePath, "utf8"), bundle);
  assert.equal(await readFile(noticePath, "utf8"), notices);
});
