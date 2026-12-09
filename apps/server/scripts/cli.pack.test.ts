import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnProcessSync } from "@synara/shared/processRuntime";
import { expect, it } from "vitest";

import { PUBLISH_ICON_OVERRIDES } from "../../../scripts/lib/brand-assets.ts";

const repoRoot = resolve(import.meta.dirname, "../../..");
const notices = ["LICENSE", "ATTRIBUTION.md"];

function run(command: string, args: readonly string[], cwd: string): string {
  const result = spawnProcessSync(command, args, { cwd, encoding: "utf8", timeout: 15_000 });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

it("preserves the current license notices in the server tarball and npm package", () => {
  const root = mkdtempSync(join(tmpdir(), "synara-cli-dist-"));
  try {
    for (const source of [
      "package.json",
      "apps/server/package.json",
      "apps/server/scripts/cli.ts",
      "scripts/lib/brand-assets.ts",
      "scripts/lib/resolve-catalog.ts",
      ...notices,
      ...PUBLISH_ICON_OVERRIDES.map((icon) => icon.sourceRelativePath),
    ]) {
      const target = join(root, source);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(repoRoot, source), target);
    }
    const serverDir = join(root, "apps/server");
    const dist = join(serverDir, "dist");
    symlinkSync(
      join(repoRoot, "apps/server/node_modules"),
      join(serverDir, "node_modules"),
      "junction",
    );
    mkdirSync(join(dist, "client"), { recursive: true });
    for (const entry of ["index.mjs", "restoreMigrationBackup.mjs", "compactDatabase.mjs"]) {
      writeFileSync(join(dist, entry), "#!/usr/bin/env node\n");
    }
    writeFileSync(join(dist, "client/index.html"), "<!doctype html>");
    for (const icon of PUBLISH_ICON_OVERRIDES) {
      writeFileSync(join(serverDir, icon.targetRelativePath), "built icon");
    }
    writeFileSync(join(dist, "ATTRIBUTION.md"), "Stale build notice");

    const release = join(root, "release");
    run(
      process.execPath,
      [join(serverDir, "scripts/cli.ts"), "pack", "--out", release, "--app-version", "0.0.0"],
      root,
    );
    const staged = join(root, "staged");
    mkdirSync(staged);
    run("tar", ["-xzf", join(release, "synara-server-0.0.0.tar.gz"), "-C", staged], root);

    // The server tarball captures the same staged tree that the publish command uses.
    const [packed] = JSON.parse(
      run(
        "npm",
        ["pack", "--offline", "--ignore-scripts", "--json", "--cache", join(root, "npm-cache")],
        staged,
      ),
    ) as Array<{ filename: string }>;
    expect(packed).toBeDefined();
    const npmExtracted = join(root, "npm-extracted");
    mkdirSync(npmExtracted);
    run("tar", ["-xzf", join(staged, packed!.filename), "-C", npmExtracted], root);

    for (const name of notices) {
      const original = readFileSync(join(repoRoot, name));
      expect(readFileSync(join(staged, "dist", name))).toEqual(original);
      expect(readFileSync(join(npmExtracted, "package", "dist", name))).toEqual(original);
    }
    expect(readFileSync(join(dist, "ATTRIBUTION.md"), "utf8")).toBe("Stale build notice");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
