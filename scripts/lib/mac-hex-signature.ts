// Electron signs nested apps and follows executable symlinks. Preserve only
// the already-signed, pinned Hex helper and its exact launch alias.
import { createHash } from "node:crypto";
import { readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { findHexEngineArtifact } from "../../packages/hex-stt/src/engineManifest.ts";
import { runMacCommand } from "./mac-notarization.ts";

// osx-sign walks every binary resource, including the stapled ticket and icons.
// Re-signing either embedded executable breaks the pinned app's resource seal.
export const MAC_HEX_SIGNED_PATHS = [
  "/Contents/Resources/hex/(?:hex|Hex\\.app(?:/Contents/(?:",
  "CodeResources|Resources/(?:AppIcon\\.icns|Assets\\.car)|",
  "MacOS/(?:hex|scrawl-helper)|Library/HexMicrophone\\.driver/Contents/MacOS/HexMicrophoneDriver",
  "))?)$",
].join("");

export function verifyMacHexBundle(directory: string): void {
  const alias = join(directory, "hex");
  const target = "Hex.app/Contents/MacOS/hex";
  if (
    readlinkSync(alias) !== target ||
    realpathSync(alias) !== join(realpathSync(directory), target)
  ) {
    throw new Error("The Hex launcher must point to its bundled executable.");
  }
  const expected = findHexEngineArtifact("darwin", "arm64")?.executableSha256;
  if (!expected || createHash("sha256").update(readFileSync(alias)).digest("hex") !== expected) {
    throw new Error("The macOS Hex executable does not match the pinned upstream release.");
  }

  runMacCommand(
    "/usr/bin/codesign",
    [
      "--verify",
      "--deep",
      "--strict",
      "--test-requirement",
      '=anchor apple generic and identifier "anomaly.hex" and certificate leaf[subject.OU] = "5NZ4Q7NXJ4" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
      join(directory, "Hex.app"),
    ],
    "hex-signature-validation",
  );
}
