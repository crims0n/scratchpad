// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { assertNativeToolchain } from "../scripts/check-native-toolchain.mjs";
import { appImagePayloadOffset, appImageSigningData } from "../scripts/appimage-signature.mjs";
import { verifyLinuxPayloads } from "../scripts/verify-linux-release.mjs";
import { appImageFixture } from "./helpers/appimage-fixture.js";

function type2RuntimeFixture(architecture, sectionAfterTable) {
  const names = Buffer.from("\0.shstrtab\0");
  const tableOffset = sectionAfterTable ? 64 : 128;
  const namesOffset = sectionAfterTable ? 192 : 64;
  const runtime = Buffer.alloc(Math.max(tableOffset + 128, namesOffset + names.length));
  const { bytes } = appImageFixture(architecture, "");
  bytes.copy(runtime, 0, 0, 64);
  runtime.write("AI\x02", 8);
  runtime.writeBigUInt64LE(BigInt(tableOffset), 40);
  runtime.writeUInt16LE(2, 60);
  runtime.writeUInt16LE(1, 62);
  const namesEntry = tableOffset + 64;
  runtime.writeUInt32LE(1, namesEntry);
  runtime.writeUInt32LE(3, namesEntry + 4);
  runtime.writeBigUInt64LE(BigInt(namesOffset), namesEntry + 24);
  runtime.writeBigUInt64LE(BigInt(names.length), namesEntry + 32);
  names.copy(runtime, namesOffset);
  return runtime;
}

test("one native-host guard rejects emulated Node.js and near-matching Rust hosts", () => {
  const input = { architecture: "arm64", target: "aarch64-pc-windows-msvc", nodeArchitecture: "arm64",
    rustDetails: "release: 1.98.0\nhost: aarch64-pc-windows-msvc\n" };
  assert.doesNotThrow(() => assertNativeToolchain(input));
  assert.throws(() => assertNativeToolchain({ ...input, nodeArchitecture: "x64" }), /Node.js/);
  assert.throws(() => assertNativeToolchain({ ...input, rustDetails: "release: 1.98.0\nhost: aarch64-pc-windows-msvc-extra\n" }), /Rust host/);
  assert.throws(() => assertNativeToolchain({ architecture: "x64", nodeArchitecture: "x64", target: "x86_64-unknown-linux-gnu",
    rustDetails: "release: 1.98.0\nhost: x86_64-unknown-linux-gnux32\n" }), /Rust host/);
  assert.throws(() => execFileSync(process.execPath, ["scripts/check-native-toolchain.mjs", "invalid", "invalid"], { stdio: "pipe" }));
});

test("Linux package inspection rejects wrong-architecture shared libraries and unnamed ELF helpers", async t => {
  const root = await mkdtemp(join(tmpdir(), "sp-payloads-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const architecture of ["x64", "arm64"]) {
    const base = join(root, architecture);
    const roots = [join(base, "deb"), join(base, "appimage")];
    const bytes = appImageFixture(architecture, "application").bytes;
    await mkdir(base);
    const built = join(base, "scratchpad");
    await writeFile(built, bytes);
    for (const directory of roots) {
      await mkdir(join(directory, "usr/bin"), { recursive: true });
      await mkdir(join(directory, "usr/lib"));
      await writeFile(join(directory, "usr/bin/scratchpad"), bytes);
      await writeFile(join(directory, "AppRun"), "#!/bin/sh\nexec usr/bin/scratchpad\n");
    }
    const library = Buffer.from(bytes.subarray(0, 64));
    library.writeUInt16LE(3, 16); library.writeBigUInt64LE(0n, 24);
    const path = join(roots[1], "usr/lib/libhelper.so.1");
    await writeFile(path, library);
    const input = { architecture, built, binaryName: "scratchpad", roots };
    assert.equal((await verifyLinuxPayloads(input)).elfFiles, 3);
    const wrong = Buffer.from(library);
    wrong.writeUInt16LE(architecture === "arm64" ? 62 : 183, 18);
    await writeFile(path, wrong);
    await assert.rejects(verifyLinuxPayloads(input), /bundled ELF payload.*libhelper/);
    await writeFile(path, library);
    const helper = join(roots[0], "usr/bin/helper-without-extension");
    await writeFile(helper, wrong);
    await assert.rejects(verifyLinuxPayloads(input), /bundled ELF payload.*helper-without/);
    await writeFile(helper, Buffer.from("\x7fELF"));
    await assert.rejects(verifyLinuxPayloads(input), /malformed/);
  }
});

test("AppImage metadata parsing rejects truncated, oversized, overlapping and duplicate signing sections", async t => {
  const root = await mkdtemp(join(tmpdir(), "sp-elf-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = appImageFixture("arm64", "payload").bytes;
  const path = join(root, "fixture.AppImage");
  const variants = [Buffer.alloc(12), Buffer.from(original), Buffer.from(original), Buffer.from(original), Buffer.from(original)];
  variants[1].writeBigUInt64LE(0xffffffffffffffffn, 40);
  variants[2].writeBigUInt64LE(512n, 64 + 2 * 64 + 24); // overlapping signature/key
  variants[3].writeUInt32LE(1, 64 + 2 * 64); // duplicate .sha256_sig name
  variants[4].writeBigUInt64LE(1024n * 1024n + 1n, 64 + 64 + 32);
  for (const bytes of variants) {
    await writeFile(path, bytes);
    await assert.rejects(appImageSigningData(path));
  }
});

test("AppImage offset follows the ELF layout and requires a type-2 SquashFS payload", async t => {
  const root = await mkdtemp(join(tmpdir(), "sp-appimage-offset-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "test.AppImage");
  for (const sectionAfterTable of [false, true]) {
    const runtime = type2RuntimeFixture("x64", sectionAfterTable);
    await writeFile(path, Buffer.concat([runtime, Buffer.from("hsqs")]));
    assert.equal(await appImagePayloadOffset(path), runtime.length);
    await writeFile(path, runtime);
    await assert.rejects(appImagePayloadOffset(path), /payload offset/);
    await writeFile(path, Buffer.concat([runtime, Buffer.from("test")]));
    await assert.rejects(appImagePayloadOffset(path), /SquashFS/);
    runtime[10] = 1;
    await writeFile(path, Buffer.concat([runtime, Buffer.from("hsqs")]));
    await assert.rejects(appImagePayloadOffset(path), /type-2/);
  }
});

test("Linux inspection extracts both package formats without changing staged AppImages", { skip: process.platform !== "linux" }, async t => {
  try {
    execFileSync("dpkg-deb", ["--version"], { stdio: "pipe" });
    execFileSync("mksquashfs", ["-version"], { stdio: "pipe" });
    execFileSync("unsquashfs", ["-help"], { stdio: "pipe" });
  } catch (cause) {
    const message = "Linux package inspection needs dpkg-deb and squashfs-tools";
    if (process.env.CI === "true") throw new Error(message, { cause });
    t.skip(message);
    return;
  }
  const root = await mkdtemp(join(tmpdir(), "sp-inspect-linux-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [architecture, debArchitecture] of [["x64", "amd64"], ["arm64", "arm64"]]) {
    const base = join(root, architecture);
    const staging = join(base, "staged packages");
    const files = join(base, "files");
    const built = join(files, "usr/bin/scratchpad");
    const squashfs = join(base, "payload.squashfs");
    const inspection = join(base, "inspection");
    await mkdir(staging, { recursive: true });
    await mkdir(join(files, "usr/bin"), { recursive: true });
    const application = appImageFixture(architecture, "application").bytes;
    await writeFile(built, application);
    execFileSync("mksquashfs", [files, squashfs, "-noappend", "-no-progress", "-processors", "1"], { stdio: "pipe" });
    const appimage = join(staging, "Scratchpad.AppImage");
    const packageBytes = Buffer.concat([type2RuntimeFixture(architecture, architecture === "arm64"), await readFile(squashfs)]);
    await writeFile(appimage, packageBytes, { mode: 0o644 });
    const mode = (await stat(appimage)).mode;
    await mkdir(join(files, "DEBIAN"));
    await writeFile(join(files, "DEBIAN/control"),
      `Package: scratchpad-test\nVersion: 1.0.0\nArchitecture: ${debArchitecture}\nMaintainer: Test\nDescription: Package inspection fixture\n`);
    execFileSync("dpkg-deb", ["--build", files, join(staging, "Scratchpad.deb")], { stdio: "pipe" });
    execFileSync("bash", ["scripts/inspect-linux-packages.sh", architecture, staging, built, "scratchpad", inspection], { stdio: "pipe" });
    assert.deepEqual(await readFile(join(inspection, "deb/usr/bin/scratchpad")), application);
    assert.deepEqual(await readFile(join(inspection, "appimage/squashfs-root/usr/bin/scratchpad")), application);
    assert.deepEqual(await readFile(appimage), packageBytes);
    assert.equal((await stat(appimage)).mode, mode);
  }
});
