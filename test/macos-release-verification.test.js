// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("../scripts/verify-macos-release.sh", import.meta.url));

test("macOS verification requires a successful, enabled Gatekeeper status", { skip: process.platform === "win32" }, () => {
  const directory = mkdtempSync(join(tmpdir(), "scratchpad-gatekeeper-"));
  try {
    // Stop at the nonexistent artifact after the status check. No signing or
    // mounting tools are mocked or invoked by this test.
    writeFileSync(join(directory, "spctl"), '#!/bin/sh\nprintf "%s\\n" "$TEST_GATEKEEPER_STATUS"\nexit "$TEST_GATEKEEPER_EXIT"\n', { mode: 0o755 });
    const artifact = join(directory, "missing.app");
    for (const [status, exitCode, expected] of [
      ["assessments disabled", "0", /Gatekeeper assessments must be enabled/],
      ["unknown status", "0", /Gatekeeper assessments must be enabled/],
      ["assessments enabled", "1", /Could not read Gatekeeper status/],
      ["assessments enabled", "0", /missing\.app does not exist/]
    ]) {
      const result = spawnSync("bash", [script, "--team", "B62UYUQ6C3", artifact], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${directory}${delimiter}${process.env.PATH}`,
          TEST_GATEKEEPER_STATUS: status,
          TEST_GATEKEEPER_EXIT: exitCode
        }
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.match(result.stdout + result.stderr, expected);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("macOS release verifies stapled assets after credential cleanup and records evidence on success", { skip: process.platform === "win32" }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "scratchpad-finalize-macos-")));
  try {
    const assets = join(root, "release-assets");
    const scripts = join(root, "scripts");
    mkdirSync(assets);
    mkdirSync(scripts);
    for (const name of ["finalize-macos-release.sh", "release-verification.mjs", "check-stable-release.mjs"]) {
      copyFileSync(new URL(`../scripts/${name}`, import.meta.url), join(scripts, name));
    }
    const fake = (name, body) => writeFileSync(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    fake("codesign", "exit 0");
    fake("xcrun", 'if [ "$1" = notarytool ]; then echo accepted; else printf "ticket" >> "$3"; fi');
    fake("plutil", 'if [ "$2" = status ]; then echo "$TEST_NOTARY_STATUS"; else echo submission-id; fi');
    fake("security", '[ "$1" = delete-keychain ] || exit 2\n[ "$TEST_CLEANUP_EXIT" = 0 ] || exit 1\nrm "$2"');
    fake("gh", 'echo "Unexpected GitHub access" >&2; exit 99');
    fake("scripts/verify-macos-release.sh", `
[ "$1" = --team ] && [ "$2" = TESTTEAM00 ] || exit 2
[ ! -e "$RUNNER_TEMP/scratchpad-signing.keychain-db" ] || exit 3
[ ! -e "$RUNNER_TEMP/private_keys" ] && [ ! -e "$RUNNER_TEMP/developer-id.p12" ] || exit 4
grep -q ticket "$3" && grep -q 'signed app archive' "$4" || exit 5
exit "$TEST_VERIFY_EXIT"`);

    const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
    const commandsFor = name => workflow.split(`      - name: ${name}\n`)[1]
      .split("\n      - name: ")[0].split("        run: |\n")[1];
    const cleanup = commandsFor("Remove macOS signing credentials");
    const verify = commandsFor("Verify macOS release and record evidence");
    const dmg = "Scratchpad_1.0.0_universal.dmg";
    const archive = "Scratchpad_1.0.0_universal.app.tar.gz";
    const evidence = join(root, "macos.json");
    const keychain = join(root, "scratchpad-signing.keychain-db");
    const keyDir = join(root, "private_keys");
    const certificate = join(root, "developer-id.p12");
    writeFileSync(join(assets, archive), "signed app archive");
    for (const failure of ["notarization", "cleanup", "verification", null]) {
      writeFileSync(join(assets, dmg), "signed DMG");
      writeFileSync(keychain, "fixture keychain");
      mkdirSync(keyDir);
      writeFileSync(join(keyDir, "AuthKey_test.p8"), "fixture notary key");
      writeFileSync(certificate, "fixture certificate");
      const env = { ...process.env, PATH: `${root}${delimiter}${process.env.PATH}`, RUNNER_TEMP: root,
        MACOS_SIGNING_TEAM_ID: "TESTTEAM00", VERIFICATION_EVIDENCE_PATH: evidence,
        RELEASE_ARCHITECTURE: "universal", RELEASE_ID: "123", RELEASE_VERSION: "1.0.0",
        GITHUB_SHA: "a".repeat(40), GITHUB_RUN_ID: "456" };
      const signResult = spawnSync("bash", [join(scripts, "finalize-macos-release.sh"), "--assets-dir", assets], {
        cwd: root, encoding: "utf8", env: { ...env, MACOS_SIGNING_IDENTITY: "test", APPLE_API_KEY: "test",
          APPLE_API_ISSUER: "test", APPLE_API_KEY_PATH: join(keyDir, "AuthKey_test.p8"),
          TEST_NOTARY_STATUS: failure === "notarization" ? "Invalid" : "Accepted" }
      });
      assert.ifError(signResult.error);
      assert.equal(signResult.status, failure === "notarization" ? 1 : 0, signResult.stdout + signResult.stderr);
      assert.equal(readFileSync(join(assets, dmg), "utf8"), failure === "notarization" ? "signed DMG" : "signed DMGticket");
      assert.equal(existsSync(evidence), false);
      assert.equal(readdirSync(root).some(name => name.startsWith("macos-release.")), false);

      const cleanupResult = spawnSync("bash", ["-e", "-c", cleanup], {
        cwd: root, encoding: "utf8", env: { ...env, TEST_CLEANUP_EXIT: failure === "cleanup" ? "1" : "0" }
      });
      assert.ifError(cleanupResult.error);
      assert.equal(cleanupResult.status, failure === "cleanup" ? 1 : 0, cleanupResult.stdout + cleanupResult.stderr);
      assert.equal(existsSync(keychain), failure === "cleanup");
      assert.equal(existsSync(keyDir), false);
      assert.equal(existsSync(certificate), false);
      if (signResult.status || cleanupResult.status) continue;

      const verifyResult = spawnSync("bash", ["-e", "-c", verify], {
        cwd: root, encoding: "utf8", env: { ...env, TEST_VERIFY_EXIT: failure === "verification" ? "1" : "0" }
      });
      assert.ifError(verifyResult.error);
      assert.equal(verifyResult.status, failure === "verification" ? 1 : 0, verifyResult.stdout + verifyResult.stderr);
      assert.equal(existsSync(evidence), failure === null);
    }
    const record = JSON.parse(readFileSync(evidence, "utf8"));
    assert.equal(record.platform, "macos");
    assert.equal(record.assets.find(asset => asset.name === dmg).size, Buffer.byteLength("signed DMGticket"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
