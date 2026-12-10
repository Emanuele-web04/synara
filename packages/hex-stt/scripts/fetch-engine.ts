// FILE: fetch-engine.ts
// Purpose: Download the pinned Hex helper into packages/hex-stt/vendor for local
//          dictation and for the desktop release to copy into its resources.
// Layer: Developer/CI script
// Usage: bun packages/hex-stt/scripts/fetch-engine.ts [--target linux-x64] [--out <dir>] [--if-supported]

import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  HEX_ENGINE_ARTIFACTS,
  HEX_ENGINE_VERSION,
  findHexEngineArtifact,
} from "../src/engineManifest";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};

const [platform, arch] = (flag("target") ?? `${process.platform}-${process.arch}`).split("-");
const artifact = findHexEngineArtifact(platform, arch);
if (!artifact) {
  const message = `No pinned Hex ${HEX_ENGINE_VERSION} helper for ${platform}-${arch}. Supported: ${HEX_ENGINE_ARTIFACTS.map((entry) => entry.target).join(", ")}`;
  if (args.includes("--if-supported")) {
    console.log(message);
    process.exit(0);
  }
  console.error(message);
  process.exit(1);
}

const outDir = flag("out") ?? join(import.meta.dirname, "..", "vendor", artifact.target);
const executableName = artifact.fileName.endsWith(".zip") ? "hex" : artifact.fileName;
const executablePath = join(outDir, executableName);
const expectedExecutableSha256 = artifact.executableSha256 ?? artifact.sha256;
mkdirSync(outDir, { recursive: true });

if (existsSync(executablePath) && sha256(executablePath) === expectedExecutableSha256) {
  console.log(`Hex ${HEX_ENGINE_VERSION} helper already verified at ${executablePath}`);
  process.exit(0);
}

const downloadPath = join(outDir, `${artifact.fileName}.download`);
console.log(
  `Downloading Hex ${HEX_ENGINE_VERSION} helper (${(artifact.size / 1e6).toFixed(0)} MB)`,
);
const response = await fetch(artifact.url);
if (!response.ok || !response.body) {
  console.error(`Download failed: ${response.status} ${response.statusText}`);
  process.exit(1);
}
await Bun.write(downloadPath, response);
const actualArchiveSha256 = sha256(downloadPath);
if (actualArchiveSha256 !== artifact.sha256) {
  rmSync(downloadPath, { force: true });
  console.error(
    `Checksum mismatch for ${artifact.url}\n  expected ${artifact.sha256}\n  actual   ${actualArchiveSha256}`,
  );
  process.exit(1);
}

if (artifact.fileName.endsWith(".zip")) {
  // The macOS helper ships inside the app bundle; extract only the executable
  // Synara runs so the release does not copy a second desktop application.
  const extracted = Bun.spawnSync(["unzip", "-o", "-q", downloadPath, "-d", outDir]);
  rmSync(downloadPath, { force: true });
  if (extracted.exitCode !== 0) {
    console.error(`Could not unpack the Hex archive: ${extracted.stderr?.toString() ?? ""}`);
    process.exit(1);
  }
  const bundled = [
    join(outDir, "Hex.app", "Contents", "MacOS", "hex"),
    join(outDir, "Hex.app", "Contents", "MacOS", "Hex"),
  ].find((path) => existsSync(path));
  if (!bundled) {
    rmSync(join(outDir, "Hex.app"), { recursive: true, force: true });
    console.error("The Hex archive did not contain Contents/MacOS/hex.");
    process.exit(1);
  }
  copyFileSync(bundled, executablePath);
  rmSync(join(outDir, "Hex.app"), { recursive: true, force: true });
} else {
  copyFileSync(downloadPath, executablePath);
  rmSync(downloadPath, { force: true });
}
chmodSync(executablePath, 0o755);

const actualExecutableSha256 = sha256(executablePath);
if (actualExecutableSha256 !== expectedExecutableSha256) {
  rmSync(executablePath, { force: true });
  console.error(
    `Extracted Hex helper checksum mismatch\n  expected ${expectedExecutableSha256}\n  actual   ${actualExecutableSha256}`,
  );
  process.exit(1);
}

console.log(`Verified Hex ${HEX_ENGINE_VERSION} helper at ${executablePath}`);

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
