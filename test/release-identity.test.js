// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const readConfig = async name => JSON.parse(await readFile(new URL(`../src-tauri/${name}`, import.meta.url), "utf8"));

test("the release override keeps the published storage, executable and MCP identity", async () => {
  const config = await readConfig("tauri.release.conf.json");
  assert.equal(config.productName, "Scratchpad");
  assert.equal(config.identifier, "io.github.crims0n.scratchpad.beta");
  assert.equal(config.mainBinaryName, "scratchpad");
});

test("plain dev and local build commands cannot use release storage or MSI identity", async () => {
  const config = await readConfig("tauri.conf.json");
  const release = await readConfig("tauri.release.conf.json");
  assert.equal(config.identifier, "io.github.crims0n.scratchpad.dev");
  assert.notEqual(config.productName, release.productName);
  assert.notEqual(config.mainBinaryName, release.mainBinaryName);
  assert.equal(config.bundle.windows?.wix?.upgradeCode, undefined);
  assert.equal(config.bundle.windows?.nsis?.installerHooks, undefined);
  assert.equal(config.bundle.linux?.deb?.conflicts, undefined);
  assert.equal(config.bundle.linux?.deb?.replaces, undefined);
});

test("the renamed MSI retains the published Scratchpad Beta upgrade code", async () => {
  const config = await readConfig("tauri.release.conf.json");
  // Tauri 2.12.3's original default: UUIDv5(DNS, "Scratchpad Beta.exe.app.x64").
  // This installation identity must survive future product-name changes too.
  assert.equal(config.bundle.windows.wix.upgradeCode, "425f5eeb-5cef-5929-8fcc-d21bcbaf7de9");
});

test("the renamed Debian package replaces the previously published beta", async () => {
  const config = await readConfig("tauri.release.conf.json");
  assert.deepEqual(config.bundle.linux.deb.conflicts, ["scratchpad-beta"]);
  assert.deepEqual(config.bundle.linux.deb.replaces, ["scratchpad-beta"]);
});

const workflow = name => readFile(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");

function job(source, id) {
  const start = source.indexOf(`\n  ${id}:\n`);
  assert.notEqual(start, -1, `Expected job ${id}`);
  const next = source.slice(start + 1).search(/\n  [\w-]+:\n/);
  return source.slice(start, next === -1 ? undefined : start + 1 + next);
}

const signJobs = ["sign-macos", "sign-linux", "sign-windows"];

test("all five stable executables compile with the production identity and without signing access", async () => {
  const [release, matrix, compiler, unsigned] = await Promise.all(
    ["release", "compile-stable", "compile-executable", "release-bundle-check"].map(workflow));
  const platforms = ["macos-universal", "linux-x64", "linux-arm64", "windows-x64", "windows-arm64"];
  for (const target of platforms) {
    assert.match(job(matrix, target), /uses: \.\/\.github\/workflows\/compile-executable\.yml\s+with:\s+stable: true/);
    assert.ok(matrix.includes(`jobs.${target}.outputs.executable_artifact_id`));
  }
  for (const source of [matrix, compiler, unsigned]) {
    assert.doesNotMatch(source, /secrets[.:]|environment:|id-token:|contents: write/);
  }
  assert.match(compiler, /Compile stable executable without bundling[\s\S]*?tauri -- build --target "\$TARGET" --no-bundle\s+--config src-tauri\/tauri\.release\.conf\.json -- --locked/);
  assert.match(job(release, "compile"), /needs: prepare/);
  assert.match(job(release, "compile"), /uses: \.\/\.github\/workflows\/compile-stable\.yml/);
  assert.match(job(unsigned, "compile"), /uses: \.\/\.github\/workflows\/compile-stable\.yml/);
  assert.match(job(unsigned, "bundle"), /uses: \.\/\.github\/actions\/prepare-stable-bundle/);
  for (const id of signJobs) {
    const sign = job(release, id);
    assert.match(sign, /needs: \[validate, prepare, compile\]/);
    assert.match(sign, /environment: release-signing/);
    assert.match(sign, /uses: \.\/\.github\/actions\/prepare-stable-bundle/);
    assert.match(sign, /artifact-id: \$\{\{ needs\.compile\.outputs/);
    assert.match(sign, /tauri -- bundle --target/);
    assert.match(sign, /--config src-tauri\/tauri\.release\.conf\.json/);
    assert.doesNotMatch(sign, /tauri -- build|cargo (build|rustc)/);
    assert.equal(sign.includes("id-token: write"), id === "sign-windows");
  }
  assert.equal((release.match(/id-token: write/g) || []).length, 1);
  assert.match(job(release, "sign-linux"), /--bundles deb[^\n]*\n[^]*?Import Linux release-signing key[^]*?APPIMAGETOOL_SIGN_PASSPHRASE:[^\n]*\n[^]*?--bundles appimage/);
  assert.equal(existsSync(new URL("../.github/workflows/beta-release.yml", import.meta.url)), false);
  assert.equal(existsSync(new URL("../src-tauri/tauri.beta.conf.json", import.meta.url)), false);
  assert.match(release, /scripts\/check-stable-release.mjs/);
});

test("repository write access is confined to dependency-free draft preparation, upload and confirmation jobs", async () => {
  const release = await workflow("release");
  for (const id of ["prepare", "upload-draft", "confirm-draft"]) {
    const draft = job(release, id);
    assert.match(draft, /if: github.ref == 'refs\/heads\/main'/);
    assert.match(draft, /contents: write/);
    assert.doesNotMatch(draft, /npm (ci|install|run)|cargo |tauri-action@/);
    assert.match(draft, /GH_TOKEN: \$\{\{ github.token \}\}/);
  }
  for (const id of [...signJobs, "verify-draft", "linux-checksums"]) {
    const readOnly = job(release, id);
    assert.match(readOnly, /contents: read/);
    assert.doesNotMatch(readOnly, /contents: write|(?:GH_TOKEN|GITHUB_TOKEN):|github.token/);
  }
  assert.equal((release.match(/contents: write/g) || []).length, 3);
  assert.equal((release.match(/node scripts\/prepare-stable-release.mjs/g) || []).length, 1);
  for (const id of [...signJobs, "upload-draft", "verify-draft", "confirm-draft"]) {
    assert.match(job(release, id), /RELEASE_ID: \$\{\{ needs.prepare.outputs.release_id \}\}/);
  }
  assert.doesNotMatch(release, /tauri-action@|gh release download/);
});

test("signed files and independent evidence stay within this run and verification uses the downloaded snapshot", async () => {
  const release = await workflow("release");
  for (const [platform, arch] of [["macos", "universal"], ["linux", "${{ matrix.architecture }}"], ["windows", "${{ matrix.architecture }}"]]) {
    const sign = job(release, `sign-${platform}`);
    assert.match(sign, /node scripts\/stage-release-assets.mjs/);
    assert.ok(sign.includes(`name: signed-release-${platform}-${arch}`));
    assert.ok(sign.includes(`name: release-verification-${platform}-${arch}`));
  }
  assert.match(job(release, "sign-windows"), /ARTIFACT_PATHS: \$\{\{ steps.stage_assets.outputs.asset_paths \}\}/);
  const upload = job(release, "upload-draft");
  assert.match(upload, /needs: \[validate, prepare, sign-macos, sign-linux, sign-windows, linux-checksums\]/);
  assert.match(upload, /pattern: signed-release-\*/);
  assert.match(upload, /node scripts\/upload-release-draft.mjs/);
  const verify = job(release, "verify-draft");
  assert.match(verify, /needs: \[validate, prepare, upload-draft\]/);
  assert.match(verify, /name: uploaded-draft-\$\{\{ needs.prepare.outputs.release_id \}\}/);
  assert.match(verify, /--release "\$RUNNER_TEMP\/uploaded-draft\/release.json"/);
  assert.match(verify, /--assets-dir "\$RUNNER_TEMP\/uploaded-draft\/assets"/);
  assert.doesNotMatch(verify, /--download|gh api/);
  assert.match(verify, /verified_draft: \$\{\{ steps.verify.outputs.verified_draft \}\}/);
  const confirm = job(release, "confirm-draft");
  assert.match(confirm, /needs: \[validate, prepare, verify-draft\]/);
  assert.match(confirm, /VERIFIED_DRAFT: \$\{\{ needs.verify-draft.outputs.verified_draft \}\}/);
  assert.match(confirm, /node scripts\/confirm-release-draft.mjs/);
  assert.equal((release.match(/digest-mismatch: error/g) || []).length, 6);
  assert.doesNotMatch(release, /run-id:|github-token:|repository:/);
});

test("only renamed release installers run the Beta transition", async () => {
  const release = await readConfig("tauri.release.conf.json");
  assert.equal(release.bundle.windows.nsis.installMode, "currentUser");
  const hook = await readFile(new URL(`../src-tauri/${release.bundle.windows.nsis.installerHooks}`, import.meta.url), "utf8");
  assert.match(hook, /!macro NSIS_HOOK_PREINSTALL/);
});
