// FILE: desktop-runtime-resources.ts
// Purpose: Stages runtime resources without bundling installer-only artwork.
// Layer: Release/build helper

import { Effect, FileSystem, Path } from "effect";

// Build-time output and external executables that only the app bundle reads
// (via extraFiles/extraResources): the DMG artwork, the compiled Icon Composer
// catalog and its ICNS, and helper binaries. Copying them into prod-resources
// would duplicate megabytes of assets inside app.asar that the app never resolves.
const BUNDLE_ONLY_RESOURCE_ENTRIES = new Set([
  "dmgly",
  "Assets.car",
  "Synara.icns",
  "cua-driver",
  "cloudflared",
]);

export const stageDesktopRuntimeResources = Effect.fn("stageDesktopRuntimeResources")(function* (
  buildResourcesDir: string,
  runtimeResourcesDir: string,
  repositoryRoot: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // electron-builder excludes build resources from the app; mirror only runtime assets.
  const entries = yield* fs.readDirectory(buildResourcesDir);
  yield* fs.makeDirectory(runtimeResourcesDir, { recursive: true });
  for (const entry of entries) {
    if (BUNDLE_ONLY_RESOURCE_ENTRIES.has(entry)) continue;
    yield* fs.copy(path.join(buildResourcesDir, entry), path.join(runtimeResourcesDir, entry));
  }
  // Keep the complete root notices in the packaged app's resource tree.
  for (const notice of ["LICENSE", "ATTRIBUTION.md"]) {
    yield* fs.copyFile(path.join(repositoryRoot, notice), path.join(runtimeResourcesDir, notice));
  }
});
