// The release splits one artifact build into a --prepare-only run and a
// packaging run that continues from its stage. Every way the handoff can go
// wrong must stop before anything is staged or packaged.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("./build-desktop-artifact.ts", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "" },
    timeout: 30_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

// The marker a successful --prepare-only run writes for this host's default build.
const hostMarker = () => {
  const platform = { darwin: "mac", linux: "linux", win32: "win" }[process.platform as string];
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
  return {
    schema: 1,
    platform,
    arch: process.arch,
    flavor: "production",
    commitHash: git.status === 0 ? git.stdout.trim().toLowerCase() : "unknown",
    lockfileSha256: createHash("sha256")
      .update(readFileSync(join(repoRoot, "bun.lock")))
      .digest("hex"),
  };
};

describe("build-desktop-artifact stage handoff", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "synara-stage-handoff-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("needs a stage directory to prepare into", () => {
    const result = run("--prepare-only");
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("--prepare-only needs --stage-dir");
  });

  it("never takes signing into the prepare phase", () => {
    const result = run("--prepare-only", "--stage-dir", join(root, "stage"), "--signed");
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("--prepare-only never signs");
  });

  // One build-script process per case: two in one case passed the 5 s limit on
  // a loaded release runner.
  it.each([
    ["the repository root", repoRoot],
    ["a directory inside it", join(repoRoot, "release-stage")],
  ])("keeps the stage outside the repository: %s", (_label, stage) => {
    const result = run("--prepare-only", "--stage-dir", stage);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("--stage-dir must be outside the repository");
  });

  it("prepares only into a new or empty directory", () => {
    const stage = join(root, "stage");
    mkdirSync(stage);
    writeFileSync(join(stage, "leftover"), "");
    const result = run("--prepare-only", "--stage-dir", stage);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("needs a new or empty --stage-dir");
  });

  it("packages only a stage that a prepare run completed", () => {
    const result = run("--stage-dir", root);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("was not completed by a --prepare-only run");
  });

  it("refuses a stage prepared for another build", () => {
    const marker = { ...hostMarker(), arch: process.arch === "arm64" ? "x64" : "arm64" };
    writeFileSync(join(root, "prepared-stage.json"), JSON.stringify(marker));
    const result = run("--stage-dir", root);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("was prepared for another build (arch:");
  });

  it("refuses a stage that was already packaged", () => {
    writeFileSync(join(root, "prepared-stage.json"), JSON.stringify(hostMarker()));
    mkdirSync(join(root, "app", "apps", "server", "dist"), { recursive: true });
    const result = run("--stage-dir", root);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("was already packaged (apps/server/dist exists)");
  });
});
