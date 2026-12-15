import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  HEX_ENGINE_PATH_ENV,
  bundledEngineDirectory,
  hexModelsDirectory,
  hexSettingsPath,
  hexSupportDirectory,
  probeHexEngine,
  resolveHexEngine,
  verifyHexEngineBinary,
} from "./engine";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "synara-hex-engine-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function fakeExecutable(name: string, body: string): string {
  const path = join(root, name);
  writeFileSync(path, body, "utf8");
  chmodSync(path, 0o755);
  return path;
}

describe("resolveHexEngine", () => {
  it("prefers an explicit setting over the environment and PATH", () => {
    const explicit = fakeExecutable("explicit-hex", "#!/bin/sh\nexit 0\n");
    const fromEnv = fakeExecutable("env-hex", "#!/bin/sh\nexit 0\n");
    const resolution = resolveHexEngine({
      explicitPath: explicit,
      env: { [HEX_ENGINE_PATH_ENV]: fromEnv },
      platform: "linux",
    });
    expect(resolution.available).toBe(true);
    expect(resolution.source).toBe("explicit");
    expect(resolution.executable).toBe(explicit);
    expect(resolution.command).toEqual([explicit, "service", "--embedded"]);
  });

  it("falls back to the packaged bundle when nothing else is configured", () => {
    const bundle = join(root, "resources", "hex");
    mkdirSync(bundle, { recursive: true });
    const executable = join(bundle, "hex");
    writeFileSync(executable, "#!/bin/sh\nexit 0\n", "utf8");
    chmodSync(executable, 0o755);
    const resolution = resolveHexEngine({
      bundledDirectory: bundledEngineDirectory(join(root, "resources")),
      env: {},
      platform: "linux",
    });
    expect(resolution.available).toBe(true);
    expect(resolution.source).toBe("bundled");
  });

  it("finds hex on PATH", () => {
    const executable = fakeExecutable("hex", "#!/bin/sh\nexit 0\n");
    const resolution = resolveHexEngine({ env: { PATH: root }, platform: "linux" });
    expect(resolution.source).toBe("path");
    expect(resolution.executable).toBe(executable);
  });

  it("skips directories and non-executables shadowing the helper on PATH", () => {
    const early = join(root, "early");
    mkdirSync(early);
    mkdirSync(join(early, "hex"));
    const executable = fakeExecutable("hex", "#!/bin/sh\nexit 0\n");
    const resolution = resolveHexEngine({ env: { PATH: early + ":" + root }, platform: "linux" });
    expect(resolution.executable).toBe(executable);
  });

  it("reports a configured but non-executable path instead of claiming readiness", () => {
    const path = join(root, "hex");
    writeFileSync(path, "not a program", "utf8");
    chmodSync(path, 0o644);
    const resolution = resolveHexEngine({ explicitPath: path, env: {}, platform: "linux" });
    expect(resolution.available).toBe(false);
    expect(resolution.reason).toBe("not-executable");
    expect(resolution.searched).toContain(path);
  });

  it("reports not-found with every path it tried", () => {
    const resolution = resolveHexEngine({ env: { PATH: "/nonexistent" }, platform: "linux" });
    expect(resolution.available).toBe(false);
    expect(resolution.reason).toBe("not-found");
    expect(resolution.command).toBeNull();
  });
});

describe("probeHexEngine", () => {
  it("reads the version from a working helper", async () => {
    const executable = fakeExecutable("hex", "#!/bin/sh\necho 'hex 3.6.1'\n");
    const probe = await probeHexEngine([executable, "service", "--embedded"]);
    expect(probe.ok).toBe(true);
    expect(probe.version).toBe("3.6.1");
  });

  it("drains noisy version checks and stops hung probes", async () => {
    const noisy = fakeExecutable(
      "noisy",
      "#!/bin/sh\ndd if=/dev/zero bs=65536 count=20 >&2 2>/dev/null\necho 'hex 3.8.1'\n",
    );
    expect((await probeHexEngine([noisy])).ok).toBe(true);
    const stuck = fakeExecutable("stuck", "#!/bin/sh\nexec sleep 60\n");
    await expect(probeHexEngine([stuck], { timeoutMs: 50 })).resolves.toMatchObject({
      ok: false,
      detail: "hex --version timed out",
    });
  });

  it("treats a helper that exits non-zero as unavailable", async () => {
    const executable = fakeExecutable("hex", "#!/bin/sh\necho 'boom' >&2\nexit 3\n");
    const probe = await probeHexEngine([executable, "service", "--embedded"]);
    expect(probe.ok).toBe(false);
    expect(probe.version).toBeNull();
  });
});

describe("verifyHexEngineBinary", () => {
  it("matches a helper byte-for-byte against the pinned artifact", async () => {
    const executable = fakeExecutable("hex", "#!/bin/sh\necho 'hex 3.6.1'\n");
    const { createHash } = await import("node:crypto");
    const { readFileSync } = await import("node:fs");
    const sha256 = createHash("sha256").update(readFileSync(executable)).digest("hex");
    expect(await verifyHexEngineBinary(executable, { sha256 }, "3.6.1")).toEqual({
      sha256,
      matchesPinnedArtifact: true,
      pinnedVersion: "3.6.1",
    });
  });

  it("matches the unpacked executable hash when the pinned download is an archive", async () => {
    const executable = fakeExecutable("hex", "#!/bin/sh\necho 'hex 3.6.1'\n");
    const { createHash } = await import("node:crypto");
    const { readFileSync } = await import("node:fs");
    const sha256 = createHash("sha256").update(readFileSync(executable)).digest("hex");
    const verification = await verifyHexEngineBinary(
      executable,
      { sha256: "0".repeat(64), executableSha256: sha256 },
      "3.6.1",
    );
    expect(verification.matchesPinnedArtifact).toBe(true);
  });

  it("reports a different binary as unverified instead of trusting its path", async () => {
    const executable = fakeExecutable("hex", "#!/bin/sh\necho 'hex 9.9.9'\n");
    const verification = await verifyHexEngineBinary(
      executable,
      { sha256: "0".repeat(64) },
      "3.6.1",
    );
    expect(verification.matchesPinnedArtifact).toBe(false);
    expect(verification.sha256).toHaveLength(64);
  });

  it("reports unverified when the platform has no pinned artifact", async () => {
    const executable = fakeExecutable("hex", "#!/bin/sh\n");
    expect((await verifyHexEngineBinary(executable, null, null)).matchesPinnedArtifact).toBe(false);
  });
});

describe("support paths", () => {
  it("keeps models and settings under Synara's own state directory", () => {
    const support = hexSupportDirectory("/home/u/.synara/userdata");
    expect(support).toBe("/home/u/.synara/userdata/hex");
    expect(hexSettingsPath(support)).toBe("/home/u/.synara/userdata/hex/settings.json");
    expect(hexModelsDirectory(support)).toBe("/home/u/.synara/userdata/hex/models");
  });
});
