// FILE: fetch-engine.ts
// Purpose: Download the pinned Hex helper into packages/hex-stt/vendor for local
//          dictation and for the desktop release to copy into its resources.
// Layer: Developer/CI script
// Usage: bun packages/hex-stt/scripts/fetch-engine.ts [--target linux-x64] [--out <dir>] [--if-supported]

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";

import {
  HEX_ENGINE_ARTIFACTS,
  HEX_ENGINE_NOTICES_SHA256,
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
const macExecutable = artifact.fileName.endsWith(".zip") ? "Hex.app/Contents/MacOS/hex" : null;
const executableName = macExecutable ? "hex" : artifact.fileName;
const executablePath = join(outDir, executableName);
const expectedExecutableSha256 = artifact.executableSha256 ?? artifact.sha256;
mkdirSync(outDir, { recursive: true });

// The release copies this directory into its resources.
copyFileSync(join(import.meta.dirname, "..", "ATTRIBUTION.md"), join(outDir, "ATTRIBUTION.md"));
const noticesPath = join(outDir, "THIRD_PARTY_NOTICES.md");
if (!existsSync(noticesPath) || sha256(noticesPath) !== HEX_ENGINE_NOTICES_SHA256) {
  const url = `https://raw.githubusercontent.com/anomalyco/hex/v${HEX_ENGINE_VERSION}/THIRD_PARTY_NOTICES.md`;
  const notices = await fetch(url);
  if (!notices.ok) throw new Error(`Hex notices download failed: ${notices.status}`);
  const bytes = new Uint8Array(await notices.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== HEX_ENGINE_NOTICES_SHA256) {
    throw new Error(`Checksum mismatch for ${url}`);
  }
  await Bun.write(noticesPath, bytes);
}

if (
  existsSync(executablePath) &&
  (!macExecutable ||
    (lstatSync(executablePath).isSymbolicLink() &&
      readlinkSync(executablePath) === macExecutable)) &&
  sha256(executablePath) === expectedExecutableSha256
) {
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

if (macExecutable) {
  // macOS checks the executable against its signed bundle. Keep the bundle
  // intact and expose the same relative helper path after packaging.
  const extracted = Bun.spawnSync(["unzip", "-o", "-q", downloadPath, "-d", outDir]);
  rmSync(downloadPath, { force: true });
  if (extracted.exitCode !== 0) {
    console.error(`Could not unpack the Hex archive: ${extracted.stderr?.toString() ?? ""}`);
    process.exit(1);
  }
  if (!existsSync(join(outDir, macExecutable))) {
    rmSync(join(outDir, "Hex.app"), { recursive: true, force: true });
    console.error("The Hex archive did not contain Contents/MacOS/hex.");
    process.exit(1);
  }
  rmSync(executablePath, { force: true });
  symlinkSync(macExecutable, executablePath);
} else {
  copyFileSync(downloadPath, executablePath);
  rmSync(downloadPath, { force: true });
  chmodSync(executablePath, 0o755);
}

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
