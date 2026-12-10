import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { resolveReleaseBuildScope } from "./release-build-scope.ts";

const runnerTargetPairs = (entries: ReadonlyArray<{ runner: string; arch: string }>) =>
  entries.map(({ runner, arch }) => `${runner}/${arch}`).toSorted();
const packageTargets = (scope: ReturnType<typeof resolveReleaseBuildScope>) =>
  [...scope.mac_matrix.include, ...scope.non_mac_matrix.include].map((entry) => entry.id);
describe("release validation scope", () => {
  it("qualifies every supported Remote platform without weakening publication gates", () => {
    for (const platform of ["all"]) {
      const scope = resolveReleaseBuildScope(platform, "artifact", true, "", "remote");
      expect(packageTargets(scope)).toEqual(["mac-arm64", "linux-x64", "win-x64"]);
      expect(scope.cua_matrix.include.map((entry) => entry.id)).toEqual(["mac-arm64", "linux-x64"]);
      expect(scope).toMatchObject({
        build_server: false,
        quality_gates: true,
        build_icon: true,
        build_js: true,
        build_native: true,
        package_artifacts: true,
      });
    }
    for (const platform of ["mac-arm64", "linux-x64", "win-x64"]) {
      expect(
        packageTargets(resolveReleaseBuildScope(platform, "artifact", false, "", "remote")),
      ).toEqual([platform]);
      expect(() => resolveReleaseBuildScope(platform, "artifact", true, "", "remote")).toThrow(
        "Publication requires",
      );
    }
    for (const platform of ["mac-x64"])
      expect(() => resolveReleaseBuildScope(platform, "artifact", false, "", "remote")).toThrow(
        "mac-arm64, linux-x64 and win-x64",
      );
    expect(() => resolveReleaseBuildScope("mac-arm64", "native", true, "", "remote")).toThrow(
      "Publication requires",
    );
    expect(() => resolveReleaseBuildScope("mac-arm64", "artifact", true, "", "production")).toThrow(
      "Publication requires",
    );
  });
  it("requires the complete five-platform artifact gate for publication", () => {
    const release = resolveReleaseBuildScope("all", "artifact", true);
    expect(packageTargets(release)).toHaveLength(5);
    expect(release.mac_matrix.include.find((entry) => entry.id === "mac-x64")).toMatchObject({
      runner: "macos-15-intel",
      arch: "x64",
    });
    // release-platform.yml launches each app in the job that packaged it, which
    // proves startup only when the runner has the target's architecture.
    const runnerArch: Record<string, string> = {
      "macos-15": "arm64",
      "macos-15-intel": "x64",
      "ubuntu-24.04": "x64",
      "ubuntu-24.04-arm": "arm64",
      "windows-2022": "x64",
    };
    for (const entry of [...release.mac_matrix.include, ...release.non_mac_matrix.include])
      expect(runnerArch[entry.runner], entry.id).toBe(entry.arch);
    for (const stage of ["native", "icon", "js"])
      expect(() => resolveReleaseBuildScope("all", stage, true)).toThrow("Publication requires");
    for (const platform of ["mac-arm64", "mac-x64", "linux-x64", "linux-arm64", "win-x64"])
      expect(() => resolveReleaseBuildScope(platform, "artifact", true)).toThrow(
        "Publication requires",
      );
  });
  it("qualifies Linux without an icon job or unrelated platforms", () => {
    for (const platform of ["linux-x64", "linux-arm64"]) {
      const scope = resolveReleaseBuildScope(platform, "native");
      expect(packageTargets(scope)).toEqual([platform]);
      expect(scope.package_non_mac).toBe(false);
      expect(scope.cua_matrix.include.map((entry) => entry.id)).toEqual([platform]);
      expect(scope).toMatchObject({
        build_icon: false,
        build_js: false,
        build_native: true,
        prepare_cua: true,
        package_artifacts: false,
        build_server: false,
      });
    }
  });
  it("packages Linux arm64 on the arm64 runner and keeps it out of the compatibility lane", () => {
    const arm64 = resolveReleaseBuildScope("all", "artifact").non_mac_matrix.include.find(
      (entry) => entry.id === "linux-arm64",
    );
    expect(arm64).toMatchObject({
      runner: "ubuntu-24.04-arm",
      platform: "linux",
      target: "AppImage",
      arch: "arm64",
    });
    expect(
      packageTargets(
        resolveReleaseBuildScope("all", "artifact", false, "", "production", "bridge"),
      ),
    ).toEqual(["mac-arm64", "mac-x64", "linux-x64", "win-x64"]);
    expect(() =>
      resolveReleaseBuildScope("all", "artifact", false, "", "production", "ship" as "clean"),
    ).toThrow("Unknown release lane");
    expect(() => resolveReleaseBuildScope("linux-arm64", "artifact", false, "", "remote")).toThrow(
      "mac-arm64, linux-x64 and win-x64",
    );
    expect(() =>
      resolveReleaseBuildScope("linux-arm64", "artifact", false, "", "production", "bridge"),
    ).toThrow("not part of the pinned compatibility lane");
    expect(() =>
      resolveReleaseBuildScope("linux-arm62", "artifact", false, "", "production"),
    ).toThrow("Unknown build platform");
  });
  it("runs the independent icon and JS stages without native packaging", () => {
    expect(resolveReleaseBuildScope("all", "icon")).toMatchObject({
      build_icon: true,
      build_native: false,
      prepare_cua: false,
      build_js: false,
    });
    expect(resolveReleaseBuildScope("all", "js")).toMatchObject({
      build_icon: false,
      build_native: false,
      prepare_cua: false,
      build_js: true,
    });
  });
  it("runs only the quality gates for the preflight stage", () => {
    expect(resolveReleaseBuildScope("all", "preflight")).toMatchObject({
      quality_gates: true,
      build_icon: false,
      build_js: false,
      build_native: false,
      prepare_cua: false,
      package_artifacts: false,
      build_server: false,
    });
    expect(resolveReleaseBuildScope("all", "artifact")).toMatchObject({
      quality_gates: true,
      package_artifacts: true,
    });
    for (const stage of ["native", "icon", "js"])
      expect(resolveReleaseBuildScope("all", stage)).toMatchObject({ quality_gates: false });
    expect(() => resolveReleaseBuildScope("all", "preflight", true)).toThrow(
      "Publication requires",
    );
  });
  it("keeps build-only native preparation off the packaging critical path", () => {
    const all = resolveReleaseBuildScope("all", "artifact");
    expect(all.prepare_cua).toBe(false);
    expect(all.cua_matrix.include.map((entry) => entry.id)).toEqual([
      "mac-arm64",
      "mac-x64",
      "linux-x64",
      "linux-arm64",
    ]);
    for (const platform of ["mac-arm64", "mac-x64", "linux-x64", "linux-arm64"]) {
      const artifact = resolveReleaseBuildScope(platform, "artifact");
      expect(artifact.prepare_cua).toBe(false);
      expect(packageTargets(artifact)).toEqual([platform]);
      const isMac = platform.startsWith("mac-");
      expect(artifact.mac_matrix.include.map((entry) => entry.id)).toEqual(isMac ? [platform] : []);
      expect(artifact.non_mac_matrix.include.map((entry) => entry.id)).toEqual(
        isMac ? [] : [platform],
      );
      expect(artifact.package_non_mac).toBe(!isMac);
      const native = resolveReleaseBuildScope(platform, "native");
      expect(native.prepare_cua).toBe(true);
      expect(native.cua_matrix.include.map((entry) => entry.id)).toEqual([platform]);
    }
    const windows = resolveReleaseBuildScope("win-x64", "artifact");
    expect(windows.prepare_cua).toBe(false);
    expect(windows.cua_matrix.include).toEqual([]);
    expect(windows.package_artifacts).toBe(true);
  });
  it("pre-warms exactly the runner and target pairs every release Cua leg restores", () => {
    // The cache key binds the runner's OS, toolchain and target, so a missing or
    // mismatched producer leg leaves that release leg compiling from source.
    const producer = parse(
      readFileSync(
        new URL("../../.github/workflows/cua-release-cache.yml", import.meta.url),
        "utf8",
      ),
    ) as { jobs: { prepare: { strategy: { matrix: { include: object[] } } } } };
    expect(
      runnerTargetPairs(
        producer.jobs.prepare.strategy.matrix.include as { runner: string; arch: string }[],
      ),
    ).toEqual(runnerTargetPairs(resolveReleaseBuildScope("all", "artifact").cua_matrix.include));
  });
  it("rejects typos and unsupported Windows source compilation", () => {
    expect(() => resolveReleaseBuildScope("linux")).toThrow("Unknown build platform");
    expect(() => resolveReleaseBuildScope("all", "package")).toThrow("Unknown build stage");
    expect(() => resolveReleaseBuildScope("win-x64", "native")).toThrow("Windows");
  });
  it("restricts paired Cua benchmarks to one build-only native Mac", () => {
    const baseline = "a".repeat(40);
    expect(resolveReleaseBuildScope("mac-x64", "native", false, baseline)).toMatchObject({
      benchmark_native: true,
      package_artifacts: false,
      build_js: false,
      build_icon: false,
    });
    for (const platform of ["all", "linux-x64", "win-x64"])
      expect(() => resolveReleaseBuildScope(platform, "native", false, baseline)).toThrow();
    expect(() => resolveReleaseBuildScope("mac-x64", "artifact", false, baseline)).toThrow();
    expect(() => resolveReleaseBuildScope("all", "artifact", true, baseline)).toThrow();
    expect(() => resolveReleaseBuildScope("mac-x64", "native", false, "main")).toThrow();
  });
});
