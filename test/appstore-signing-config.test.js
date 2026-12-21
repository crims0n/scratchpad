// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("App Store packaging passes an escaped signing configuration to Tauri", { skip: process.platform === "win32" }, t => {
  const directory = mkdtempSync(join(tmpdir(), "scratchpad-appstore-config-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const runnerTemp = join(directory, 'Signer "Équipe" \\ assets\t');
  const signingIdentity = 'Apple Distribution: "Équipe" \\ Studio (B62UYUQ6C3)';
  const buildNumber = "123";
  const argsFile = join(directory, "npm-args");
  const stub = (name, body) => writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

  stub("security", `
if [ "$1" = find-identity ]; then
  printf '  1) AA "%s"\\n' "$FIXTURE_SIGNING_IDENTITY"
  printf '  2) BB "Mac Installer Distribution: Fixture (B62UYUQ6C3)"\\n'
fi`);
  stub("plutil", `
case "$1:$2" in
  -extract:identifier) echo io.github.crims0n.scratchpad ;;
  -extract:productName|-extract:mainBinaryName) echo Fixture ;;
  -extract:version) echo 1.2.3 ;;
  -extract:Platform.0) echo OSX ;;
  -extract:Entitlements.*) echo B62UYUQ6C3.io.github.crims0n.scratchpad ;;
  -extract:TeamIdentifier.0) echo B62UYUQ6C3 ;;
  -extract:ExpirationDate) echo 2099-01-01T00:00:00Z ;;
  -insert:*) ;;
  *) exit 2 ;;
esac`);
  stub("date", 'if [ "$2" = -j ]; then echo 4070908800; else echo 0; fi');
  stub("npm", 'printf "%s\\n" "$@" > "$FIXTURE_NPM_ARGS"\nexit 42');

  const script = fileURLToPath(new URL("../scripts/appstore-package.sh", import.meta.url));
  const fixtureBytes = Buffer.from("fixture").toString("base64");
  const result = spawnSync("bash", [script], {
    encoding: "utf8",
    env: {
      PATH: [directory, dirname(process.execPath), process.env.PATH].join(delimiter),
      RUNNER_TEMP: runnerTemp,
      BUILD_NUMBER: buildNumber,
      APPSTORE_DISTRIBUTION_P12: fixtureBytes,
      APPSTORE_DISTRIBUTION_P12_PASSWORD: "fixture",
      APPSTORE_INSTALLER_P12: fixtureBytes,
      APPSTORE_INSTALLER_P12_PASSWORD: "fixture",
      APPSTORE_PROVISION_PROFILE: fixtureBytes,
      APPSTORE_API_KEY: Buffer.from("-----BEGIN PRIVATE KEY-----").toString("base64"),
      APPSTORE_API_KEY_ID: "FIXTUREKEY",
      APPSTORE_API_ISSUER_ID: "abcdef01-2345-6789-ABCD-ef0123456789",
      FIXTURE_SIGNING_IDENTITY: signingIdentity,
      FIXTURE_NPM_ARGS: argsFile
    }
  });
  assert.ifError(result.error);
  assert.equal(result.status, 42, result.stdout + result.stderr);

  const args = readFileSync(argsFile, "utf8").split("\n");
  const signingConfig = args[args.lastIndexOf("--config") + 1];
  const work = join(runnerTemp, "appstore");
  assert.equal(signingConfig, join(work, "tauri.signing.conf.json"));
  assert.deepEqual(JSON.parse(readFileSync(signingConfig, "utf8")), {
    bundle: {
      macOS: {
        signingIdentity,
        entitlements: join(work, "entitlements.plist"),
        bundleVersion: buildNumber,
        files: { "embedded.provisionprofile": join(work, "embedded.provisionprofile") }
      }
    }
  });
});
