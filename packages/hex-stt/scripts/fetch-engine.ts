// FILE: fetch-engine.ts
// Purpose: Download the pinned Hex helper into packages/hex-stt/vendor for local
//          dictation and for the desktop release to copy into its resources.
// Layer: Developer/CI script
// Usage: bun packages/hex-stt/scripts/fetch-engine.ts [--target linux-x64] [--out <dir>]

import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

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
  console.error(
    `No pinned Hex ${HEX_ENGINE_VERSION} helper for ${platform}-${arch}. Supported: ${HEX_ENGINE_ARTIFACTS.map((entry) => entry.target).join(", ")}`,
  );
  process.exit(1);
}

const outDir = flag("out") ?? join(import.meta.dirname, "..", "vendor", artifact.target);
const destination = join(outDir, artifact.fileName);
mkdirSync(outDir, { recursive: true });

if (existsSync(destination) && sha256(destination) === artifact.sha256) {
  console.log(`Hex ${HEX_ENGINE_VERSION} helper already verified at ${destination}`);
  process.exit(0);
}

const downloadPath = `${destination}.download`;
console.log(
  `Downloading Hex ${HEX_ENGINE_VERSION} helper (${(artifact.size / 1e6).toFixed(0)} MB)`,
);
const response = await fetch(artifact.url);
if (!response.ok || !response.body) {
  console.error(`Download failed: ${response.status} ${response.statusText}`);
  process.exit(1);
}
await Bun.write(downloadPath, response);
const actual = sha256(downloadPath);
if (actual !== artifact.sha256) {
  rmSync(downloadPath, { force: true });
  console.error(
    `Checksum mismatch for ${artifact.url}\n  expected ${artifact.sha256}\n  actual   ${actual}`,
  );
  process.exit(1);
}

if (artifact.fileName.endsWith(".zip")) {
  // The macOS helper ships inside the app bundle; extract the executable out of it.
  const extracted = Bun.spawnSync(["unzip", "-o", "-q", downloadPath, "-d", outDir]);
  if (extracted.exitCode !== 0) {
    console.error(`Could not unpack ${downloadPath}: ${extracted.stderr?.toString() ?? ""}`);
    process.exit(1);
  }
  rmSync(downloadPath, { force: true });
  const bundled = join(outDir, "Hex.app", "Contents", "MacOS", "Hex");
  if (existsSync(bundled)) {
    copyFileSync(bundled, join(outDir, "hex"));
    chmodSync(join(outDir, "hex"), 0o755);
  }
} else {
  copyFileSync(downloadPath, destination);
  rmSync(downloadPath, { force: true });
  chmodSync(destination, 0o755);
}

console.log(`Verified Hex ${HEX_ENGINE_VERSION} helper at ${dirname(destination)}`);

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
