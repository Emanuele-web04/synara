import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { releasePlatforms, resolveReleaseBuildScope } from "./release-build-scope.ts";

const packageTargets = (scope: ReturnType<typeof resolveReleaseBuildScope>) =>
  [...scope.mac_matrix.include, ...scope.non_mac_matrix.include].map((entry) => entry.id);

describe("release build scope", () => {
  it("publishes only the complete platform set", () => {
    const release = resolveReleaseBuildScope("all", true);
    expect(packageTargets(release)).toEqual([
      "mac-arm64",
      "mac-x64",
      "linux-x64",
      "linux-arm64",
      "win-x64",
    ]);
    expect(release).toMatchObject({ package_mac: true, package_non_mac: true, build_server: true });
    for (const { id } of releasePlatforms)
      expect(() => resolveReleaseBuildScope(id, true)).toThrow("Publication requires");
  });

  it("builds exactly one platform for build-only validation", () => {
    for (const { id, platform } of releasePlatforms) {
      const scope = resolveReleaseBuildScope(id);
      expect(packageTargets(scope)).toEqual([id]);
      expect(scope.package_mac).toBe(platform === "mac");
      expect(scope.package_non_mac).toBe(platform !== "mac");
      expect(scope.build_server).toBe(false);
    }
  });

  it("packages every leg on a runner of its own architecture", () => {
    // release-platform.yml launches each app in the job that packaged it, which
    // proves startup only when the runner has the target's architecture.
    const runnerArch: Record<string, string> = {
      "macos-15": "arm64",
      "macos-15-intel": "x64",
      "ubuntu-24.04": "x64",
      "ubuntu-24.04-arm": "arm64",
      "windows-2022": "x64",
    };
    for (const entry of releasePlatforms)
      expect(runnerArch[entry.runner], entry.id).toBe(entry.arch);
  });

  it("qualifies every supported Remote platform and no others", () => {
    const remote = resolveReleaseBuildScope("all", true, "remote");
    expect(packageTargets(remote)).toEqual(["mac-arm64", "linux-x64", "win-x64"]);
    expect(remote.build_server).toBe(false);
    for (const platform of ["mac-x64", "linux-arm64"])
      expect(() => resolveReleaseBuildScope(platform, false, "remote")).toThrow(
        "mac-arm64, linux-x64 and win-x64",
      );
  });

  it("keeps Linux arm64 out of the compatibility lane", () => {
    expect(packageTargets(resolveReleaseBuildScope("all", false, "production", "bridge"))).toEqual([
      "mac-arm64",
      "mac-x64",
      "linux-x64",
      "win-x64",
    ]);
    expect(() => resolveReleaseBuildScope("linux-arm64", false, "production", "bridge")).toThrow(
      "not part of the pinned compatibility lane",
    );
    expect(() => resolveReleaseBuildScope("all", false, "production", "ship" as "clean")).toThrow(
      "Unknown release lane",
    );
  });

  it("rejects unknown platforms", () => {
    for (const platform of ["linux", "linux-arm62", ""])
      expect(() => resolveReleaseBuildScope(platform)).toThrow("Unknown build platform");
  });

  it("pre-warms exactly the runner and target pairs every release Cua leg restores", () => {
    // The cache key binds the runner's OS, toolchain and target, so a missing or
    // mismatched producer leg leaves that release leg compiling from source.
    const producer = parse(
      readFileSync(
        new URL("../../.github/workflows/cua-release-cache.yml", import.meta.url),
        "utf8",
      ),
    ) as {
      jobs: { prepare: { strategy: { matrix: { include: { runner: string; arch: string }[] } } } };
    };
    const pairs = (entries: ReadonlyArray<{ runner: string; arch: string }>) =>
      entries.map(({ runner, arch }) => `${runner}/${arch}`).toSorted();
    expect(pairs(producer.jobs.prepare.strategy.matrix.include)).toEqual(
      pairs(releasePlatforms.filter((entry) => entry.platform !== "win")),
    );
  });
});
