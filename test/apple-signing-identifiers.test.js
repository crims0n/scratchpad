// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const keyId = "FIXTUREKEY";
const issuerId = "abcdef01-2345-6789-ABCD-ef0123456789";

for (const { script, args, key, issuer, required } of [
  {
    script: "setup-macos-signing.sh",
    args: ["fixture.conf.json"],
    key: "APPLE_API_KEY",
    issuer: "APPLE_API_ISSUER",
    required: ["APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "KEYCHAIN_PASSWORD", "APPLE_API_PRIVATE_KEY"]
  },
  {
    script: "appstore-package.sh",
    args: [],
    key: "APPSTORE_API_KEY_ID",
    issuer: "APPSTORE_API_ISSUER_ID",
    required: ["APPSTORE_DISTRIBUTION_P12", "APPSTORE_DISTRIBUTION_P12_PASSWORD", "APPSTORE_INSTALLER_P12",
      "APPSTORE_INSTALLER_P12_PASSWORD", "APPSTORE_PROVISION_PROFILE", "APPSTORE_API_KEY"]
  }
]) {
  test(`${script} validates Apple identifiers before signing setup`, { skip: process.platform === "win32" }, t => {
    const directory = mkdtempSync(join(tmpdir(), "scratchpad-apple-signing-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    // Stop at the first signing configuration read, before any native tools run.
    writeFileSync(join(directory, "plutil"), '#!/bin/sh\n: > "$RUNNER_TEMP/config-read"\nexit 42\n', { mode: 0o755 });
    const scriptPath = fileURLToPath(new URL(`../scripts/${script}`, import.meta.url));
    const env = {
      PATH: [directory, process.env.PATH].join(delimiter),
      RUNNER_TEMP: directory,
      GITHUB_OUTPUT: join(directory, "output"),
      BUILD_NUMBER: "123",
      ...Object.fromEntries(required.map(name => [name, "fixture"])),
      [key]: keyId,
      [issuer]: issuerId
    };
    const run = overrides => {
      const result = spawnSync("bash", [scriptPath, ...args], { encoding: "utf8", env: { ...env, ...overrides } });
      assert.ifError(result.error);
      return result;
    };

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
}
