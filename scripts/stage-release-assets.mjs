// SPDX-License-Identifier: GPL-3.0-or-later

import { appendFile, copyFile, lstat, mkdir, readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { hashFile, platformAssetNames } from "./release-verification.mjs";

const bundleDirectories = { linux: ["appimage", "deb"], macos: ["dmg", "macos"], windows: ["nsis", "msi"] };

export async function releaseBundlePaths(bundleDir, platform) {
  const directories = bundleDirectories[platform];
  if (!bundleDir || !Array.isArray(directories)) throw new Error("Expected a bundle directory and supported release platform");
  const paths = await Promise.all(directories.map(async format => {
    const dir = join(bundleDir, format);
    return (await readdir(dir)).map(name => join(dir, name));
  }));
  return paths.flat();
}

// Normalize the macOS app archive name and copy the exact platform package bytes.
export async function stageReleaseAssets({ platform, architecture, version, artifactPaths, outputDir }) {
  const names = platformAssetNames(version, platform, architecture).filter(name => !name.startsWith("SHA256SUMS"));
  if (!Array.isArray(artifactPaths) || artifactPaths.some(path => typeof path !== "string" || !path)) {
    throw new Error("Expected an array of bundle paths");
  }
  const sources = new Map(names.map(name => [name, new Set()]));
  for (let source of artifactPaths) {
    let name = basename(source);
    if (platform === "macos" && (name === "Scratchpad.app" || name === "Scratchpad.app.tar.gz")) {
      if (name.endsWith(".app")) source += ".tar.gz";
      name = names.find(name => name.endsWith(".app.tar.gz"));
    }
    if (sources.has(name)) sources.get(name).add(resolve(source));
    else if (/\.(AppImage|deb|exe|msi|dmg|app\.tar\.gz)$/i.test(name)) throw new Error(`Unexpected built installer: ${name}`);
  }
  const selected = [];
  for (const name of names) {
    const candidates = [...sources.get(name)];
    if (candidates.length !== 1 || !(await lstat(candidates[0])).isFile()) {
      throw new Error(`Expected exactly one regular built artifact for ${name}`);
    }
    selected.push({ name, source: candidates[0], hash: await hashFile(candidates[0]) });
  }
  await mkdir(outputDir);
  const files = [];
  for (const { name, source, hash } of selected) {
    const destination = join(outputDir, name);
    await copyFile(source, destination);
    const copied = await hashFile(destination);
    if (copied.sha256 !== hash.sha256 || copied.size !== hash.size) throw new Error(`Staged file mismatch: ${name}`);
    files.push(destination);
  }
  return files;
}

async function main() {
  const platform = process.env.RELEASE_PLATFORM;
  const files = await stageReleaseAssets({ platform, version: process.env.RELEASE_VERSION,
    architecture: process.env.RELEASE_ARCHITECTURE,
    artifactPaths: await releaseBundlePaths(process.env.TAURI_BUNDLE_DIR, platform), outputDir: process.env.RELEASE_ASSETS_DIR });
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `asset_paths=${JSON.stringify(files)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
