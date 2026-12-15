// FILE: desktop-stage-minify.ts
// Purpose: Minifies oversized unminified third-party JS bundles in the desktop packaging stage.
// Layer: Release/build helper
// Depends on: rolldown/experimental (resolved from the workspace tsdown installation).

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

interface RolldownMinifyResult {
  readonly code: string;
  readonly errors?: ReadonlyArray<{ readonly message?: string }>;
}

interface RolldownMinifyOptions {
  readonly compress?: boolean;
  readonly mangle?: boolean | { readonly keepNames?: boolean };
}

type RolldownMinifySync = (
  filename: string,
  sourceText: string,
  options?: RolldownMinifyOptions,
) => RolldownMinifyResult;

export interface StagedMinifyTarget {
  readonly relativePath: string;
  readonly mangle: boolean | { readonly keepNames: boolean };
}

// These three files are shipped unminified upstream (~15.3 MiB combined, >370k lines)
// and sit directly inside app.asar. Minifying only in the temporary desktop stage keeps
// workspace node_modules and the published @synara/cli package untouched.
export const STAGED_DESKTOP_MINIFY_TARGETS: ReadonlyArray<StagedMinifyTarget> = [
  {
    relativePath: "node_modules/typescript/lib/typescript.js",
    mangle: true,
  },
  {
    relativePath: "node_modules/playwright-core/lib/coreBundle.js",
    mangle: { keepNames: true },
  },
  {
    relativePath: "node_modules/playwright-core/lib/utilsBundle.js",
    mangle: { keepNames: true },
  },
];

export interface StagedMinifyEntryResult {
  readonly relativePath: string;
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly savedBytes: number;
}

export interface StagedMinifySummary {
  readonly skipped: boolean;
  readonly entries: ReadonlyArray<StagedMinifyEntryResult>;
  readonly totalSavedBytes: number;
}

let cachedMinifySync: RolldownMinifySync | undefined;

function loadRolldownMinifySync(): RolldownMinifySync {
  if (cachedMinifySync) return cachedMinifySync;
  const serverRequire = createRequire(new URL("../../apps/server/package.json", import.meta.url));
  const tsdownEntry = serverRequire.resolve("tsdown");
  const tsdownRequire = createRequire(tsdownEntry);
  const mod = tsdownRequire("rolldown/experimental") as {
    readonly minifySync?: RolldownMinifySync;
  };
  if (typeof mod.minifySync !== "function") {
    throw new Error("Could not resolve minifySync from rolldown/experimental.");
  }
  cachedMinifySync = mod.minifySync;
  return cachedMinifySync;
}

export function minifyStagedDesktopDependencies(
  stageAppDir: string,
  options: {
    readonly diagnostics?: boolean;
    readonly targets?: ReadonlyArray<StagedMinifyTarget>;
  } = {},
): StagedMinifySummary {
  if (options.diagnostics) {
    return { skipped: true, entries: [], totalSavedBytes: 0 };
  }

  const minifySync = loadRolldownMinifySync();
  const targets = options.targets ?? STAGED_DESKTOP_MINIFY_TARGETS;
  const entries: StagedMinifyEntryResult[] = [];
  let totalSavedBytes = 0;

  for (const target of targets) {
    const filePath = join(stageAppDir, target.relativePath);
    if (!existsSync(filePath)) continue;

    const source = readFileSync(filePath, "utf8");
    const result = minifySync(filePath, source, {
      compress: true,
      mangle: target.mangle,
    });
    if (result.errors && result.errors.length > 0) {
      const detail = result.errors
        .map((error) => error.message ?? "unknown minification error")
        .join("; ");
      throw new Error(`Failed to minify staged ${target.relativePath}: ${detail}`);
    }

    const beforeBytes = Buffer.byteLength(source, "utf8");
    const afterBytes = Buffer.byteLength(result.code, "utf8");
    if (afterBytes >= beforeBytes) continue;

    // Write to a sibling temp file and rename so hardlinked/symlinked entries
    // from Bun's package cache are replaced only inside stageAppDir and never
    // mutated in-place.
    const tempPath = `${filePath}.${process.pid}.minify.tmp`;
    try {
      writeFileSync(tempPath, result.code, "utf8");
      renameSync(tempPath, filePath);
    } catch (error) {
      rmSync(tempPath, { force: true });
      throw error;
    }
    const savedBytes = beforeBytes - afterBytes;
    totalSavedBytes += savedBytes;
    entries.push({
      relativePath: target.relativePath,
      beforeBytes,
      afterBytes,
      savedBytes,
    });
  }

  return { skipped: false, entries, totalSavedBytes };
}
