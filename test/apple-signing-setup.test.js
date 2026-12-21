// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const keyId = "FIXTUREKEY";
const issuerId = "abcdef01-2345-6789-ABCD-ef0123456789";

function signingFixture(t, { script, args, key, issuer, required }) {
  const directory = mkdtempSync(join(tmpdir(), "scratchpad-apple-signing-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const scriptPath = fileURLToPath(new URL(`../scripts/${script}`, import.meta.url));
  const env = {
    PATH: [directory, process.env.PATH].join(delimiter),
    RUNNER_TEMP: directory,
    GITHUB_OUTPUT: join(directory, "output"),
    BUILD_NUMBER: "123",
    ...Object.fromEntries(required.map(name => [name, "Zml4dHVyZQ=="])),
    [key]: keyId,
    [issuer]: issuerId
  };
  const stub = (name, body) => writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const run = overrides => {
    const result = spawnSync("bash", [scriptPath, ...args], { encoding: "utf8", env: { ...env, ...overrides } });
    assert.ifError(result.error);
    return result;
  };
  return { directory, stub, run };
}

for (const entry of [
  {
    script: "setup-macos-signing.sh",
    args: ["fixture.conf.json"],
    key: "APPLE_API_KEY",
    issuer: "APPLE_API_ISSUER",
    keychain: "scratchpad-signing.keychain-db",
    required: ["APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "KEYCHAIN_PASSWORD", "APPLE_API_PRIVATE_KEY"]
  },
  {
    script: "appstore-package.sh",
    args: [],
    key: "APPSTORE_API_KEY_ID",
    issuer: "APPSTORE_API_ISSUER_ID",
    keychain: "scratchpad-appstore.keychain-db",
    required: ["APPSTORE_DISTRIBUTION_P12", "APPSTORE_DISTRIBUTION_P12_PASSWORD", "APPSTORE_INSTALLER_P12",
      "APPSTORE_INSTALLER_P12_PASSWORD", "APPSTORE_PROVISION_PROFILE", "APPSTORE_API_KEY"]
  }
]) {
  const { script, key, issuer } = entry;
  test(`${script} validates Apple identifiers before signing setup`, { skip: process.platform === "win32" }, t => {
    const { directory, stub, run } = signingFixture(t, entry);
    // Stop at the first signing configuration read, before any native tools run.
    stub("plutil", ': > "$RUNNER_TEMP/config-read"\nexit 42');

    for (const [name, value, message] of [
      [key, "SHORT", "must be a 10-character App Store Connect key ID"],
      [key, "FIXTURE-01", "must be a 10-character App Store Connect key ID"],
      [key, `${keyId}\n`, "must be a 10-character App Store Connect key ID"],
      [issuer, "fixture", "must be an App Store Connect issuer UUID"],
      [issuer, `${issuerId}\n`, "must be an App Store Connect issuer UUID"]
    ]) {
      const result = run({ [name]: value });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.equal(result.stdout, `::error::${name} ${message}.\n`);
      assert.equal(result.stderr, "");
      assert.deepEqual(readdirSync(directory), ["plutil"]);
    }

    run({});
    assert.deepEqual(readdirSync(directory).sort(), ["config-read", "plutil"]);
  });

  test(`${script} clears its previous temporary keychain before creating another`, { skip: process.platform === "win32" }, t => {
    const { directory, stub, run } = signingFixture(t, entry);
    const keychain = join(directory, entry.keychain);
    const otherKeychain = join(directory, "other.keychain-db");
    const log = join(directory, "operations");
    const env = { FIXTURE_KEYCHAIN: keychain };

    stub("plutil", `
case "$2" in
  bundle.macOS.signingIdentity) echo 'Developer ID Application: Fixture (B62UYUQ6C3)' ;;
  *) echo fixture ;;
esac`);
    stub("openssl", "echo fixture");
    stub("security", `
case "$1" in
  delete-keychain)
    printf 'delete %s\\n' "$2" >> "$RUNNER_TEMP/operations"
    [ "$#" = 2 ] && [ "$2" = "$FIXTURE_KEYCHAIN" ] && [ -f "$2" ] || exit 97
    [ "\${FIXTURE_DELETE_FAIL:-}" != yes ] || exit 98
    rm -f "$2"
    ;;
  create-keychain)
    printf 'create %s\\n' "$4" >> "$RUNNER_TEMP/operations"
    [ "$#" = 4 ] && [ "$4" = "$FIXTURE_KEYCHAIN" ] && [ ! -e "$4" ] || exit 97
    exit 42
    ;;
  *) exit 97 ;;
esac`);
    writeFileSync(keychain, "previous");
    writeFileSync(otherKeychain, "unrelated");

    const failedCleanup = run({ ...env, FIXTURE_DELETE_FAIL: "yes" });
    assert.equal(failedCleanup.status, 1, failedCleanup.stdout + failedCleanup.stderr);
    assert.match(failedCleanup.stdout, /Could not remove the previous temporary signing keychain/);
    assert.equal(readFileSync(log, "utf8"), `delete ${keychain}\n`);
    assert.equal(readFileSync(keychain, "utf8"), "previous");
    assert.equal(existsSync(join(directory, "developer-id.p12")), false);
    assert.equal(existsSync(join(directory, "appstore")), false);

    const retry = run(env);
    assert.equal(retry.status, 42, retry.stdout + retry.stderr);
    assert.equal(readFileSync(log, "utf8"), `delete ${keychain}\ndelete ${keychain}\ncreate ${keychain}\n`);

    const cleanSetup = run(env);
    assert.equal(cleanSetup.status, 42, cleanSetup.stdout + cleanSetup.stderr);
    assert.equal(readFileSync(log, "utf8"), `delete ${keychain}\ndelete ${keychain}\ncreate ${keychain}\ncreate ${keychain}\n`);
    assert.equal(readFileSync(otherKeychain, "utf8"), "unrelated");
  });
}
