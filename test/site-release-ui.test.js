// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import {
  detectPlatform,
  detectArchitecture,
  formatBytes,
  groupAssets,
  isValidManifest,
  selectPrimaryAsset
} from "../site/release-ui.js";

const assets = [
  { architecture: "Universal", platform: "macos", format: "DMG", primary: true },
  { architecture: "Universal", platform: "macos", format: "App archive", primary: false },
  { architecture: "x64", platform: "windows", format: "EXE installer", primary: true },
  { architecture: "x64", platform: "linux", format: "AppImage", primary: true }
];

test("platform detection recognizes desktop operating systems", () => {
  assert.equal(detectPlatform({ userAgentDataPlatform: "macOS" }), "macos");
  assert.equal(detectPlatform({ platform: "Win32" }), "windows");
  assert.equal(detectPlatform({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" }), "linux");
  assert.equal(detectPlatform({ platform: "iPhone" }), "unknown");
  assert.equal(detectPlatform({ userAgent: "Unknown" }), "unknown");
  assert.equal(detectPlatform({ platform: "MacIntel", maxTouchPoints: 5 }), "unknown");
  assert.equal(detectPlatform({ userAgent: "X11; CrOS x86_64", platform: "Linux x86_64" }), "unknown");
  assert.equal(detectPlatform({ userAgentDataPlatform: "Chrome OS", platform: "Linux x86_64" }), "unknown");
  assert.equal(detectPlatform({ userAgentDataPlatform: "Windows", userAgent: "Macintosh" }), "windows");
  assert.equal(detectPlatform({ userAgentDataPlatform: "Linux", mobile: true }), "unknown");
  assert.equal(detectPlatform({ userAgentDataPlatform: "Windows", platform: "Win32",
    userAgent: "Mozilla/5.0 Windows NT 10.0; Microsoft Outlook" }), "windows");
  assert.equal(detectPlatform({ userAgentDataPlatform: "Windows", platform: "Win32",
    userAgent: "Windows browser; Macintosh compatibility", maxTouchPoints: 10 }), "windows");
});

test("architecture detection uses supported 64-bit Client Hints and never frozen UA strings", async () => {
  for (const platform of ["windows", "linux"]) {
    for (const [architecture, expected] of [["arm", "arm64"], ["x86", "x64"], ["riscv", "unknown"], ["", "unknown"]]) {
      const navigator = { userAgentData: { getHighEntropyValues: async hints => {
        assert.deepEqual(hints, ["architecture", "bitness"]);
        return { platform, architecture, bitness: "64" };
      } } };
      assert.equal(await detectArchitecture(navigator, platform), expected);
    }
  }
  for (const navigator of [{ userAgent: "Windows NT 10.0; Win64; x64", platform: "Win32" },
    { userAgent: "X11; Linux x86_64", platform: "Linux x86_64" },
    { userAgentData: { getHighEntropyValues: async () => ({ architecture: "x86", bitness: "32", platform: "Windows" }) } },
    { userAgentData: { getHighEntropyValues: async () => ({ architecture: "arm", platform: "Windows" }) } },
    { userAgentData: { getHighEntropyValues: async () => ({ architecture: "arm", bitness: "64", platform: "Android" }) } },
    { userAgentData: { getHighEntropyValues: async () => { throw new Error("denied"); } } }]) {
    assert.equal(await detectArchitecture(navigator, "windows"), "unknown");
  }
  assert.equal(await detectArchitecture({ userAgentData: { getHighEntropyValues: () => new Promise(() => {}) } }, "linux", { timeoutMs: 5 }), "unknown");
  const noHints = { userAgentData: { getHighEntropyValues: () => assert.fail("no architecture hint needed") } };
  assert.equal(await detectArchitecture(noHints, "macos"), "universal");
  assert.equal(await detectArchitecture(noHints, "unknown"), "unknown");
});

test("the recommended asset uses the primary package for the detected platform", () => {
  assert.equal(selectPrimaryAsset(assets, "macos").format, "DMG");
  assert.equal(selectPrimaryAsset(assets, "windows", "x64").format, "EXE installer");
  assert.equal(selectPrimaryAsset(assets, "unknown"), null);
  assert.equal(selectPrimaryAsset(assets, "windows"), null);
  assert.equal(selectPrimaryAsset(assets, "linux", "arm64"), null);
  const arm = [{ platform: "linux", architecture: "arm64", format: "Debian package", primary: false },
    { platform: "linux", architecture: "arm64", format: "AppImage", primary: false }];
  assert.equal(selectPrimaryAsset([...arm, ...assets], "linux", "arm64").format, "AppImage");
  assert.equal(selectPrimaryAsset([...arm, ...assets], "linux", "x64").architecture, "x64");
});

test("download helpers group platforms and format sizes", () => {
  assert.deepEqual(groupAssets(assets).map(({ platform }) => platform), ["macos", "windows", "linux"]);
  assert.equal(formatBytes(10_485_760), "10.0 MB");
  assert.equal(formatBytes(0), "Size unavailable");
});

test("unrecognized and unspecified architectures retain every card in an Other group", () => {
  const extra = [{ platform: "linux", architecture: "riscv64", name: "future package" },
    { platform: "linux", name: "unspecified package" }];
  const linux = groupAssets([...assets, ...extra]).find(group => group.platform === "linux");
  assert.deepEqual(linux.architectures.map(group => group.architecture), ["x64", "unknown"]);
  assert.deepEqual(linux.architectures[1].assets, extra);
  assert.equal(linux.architectures.flatMap(group => group.assets).length, 3);
});

test("manifest validation requires a usable release and assets", () => {
  const download = "https://github.com/crims0n/scratchpad/releases/download/v0.4.0/";
  const valid = () => ({ schemaVersion: 1, release: { version: "0.4.0", notes: "Notes.",
    url: "https://github.com/crims0n/scratchpad/releases/tag/v0.4.0",
    assets: assets.map(asset => ({ ...asset, url: `${download}${asset.format}` })) } });
  const without = change => { const manifest = valid(); change(manifest.release); return manifest; };
  assert.equal(isValidManifest(valid()), true);
  assert.equal(isValidManifest(without(release => { delete release.notes; })), true);
  assert.equal(isValidManifest({ schemaVersion: 1, release: { assets: [] } }), false);
  for (const url of ["https://example.com", "http://github.com/crims0n/scratchpad/releases/tag/v0.4.0",
    "https://github.com/someone/scratchpad/releases/tag/v0.4.0", "https://user@github.com/crims0n/scratchpad/releases/tag/v0.4.0",
    "javascript:alert(1)", `${download}x.dmg`, 42, undefined]) {
    assert.equal(isValidManifest(without(release => { release.url = url; })), false, String(url));
  }
  for (const url of ["https://evil.example/x.dmg", "javascript:alert(1)", "/relative.dmg",
    "https://github.com/crims0n/scratchpad/releases/tag/v0.4.0", null]) {
    assert.equal(isValidManifest(without(release => { release.assets[1].url = url; })), false, String(url));
  }
  assert.equal(isValidManifest(without(release => { release.assets.push(null); })), false);
  assert.equal(isValidManifest(without(release => { delete release.assets[0].format; })), false);
  assert.equal(isValidManifest(without(release => { release.notes = ["not", "text"]; })), false);
});
