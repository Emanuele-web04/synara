// FILE: release-build-scope.ts
// Purpose: Selects qualified release platforms without weakening publication gates.
export const releasePlatforms = [
  {
    id: "mac-arm64",
    label: "macOS arm64",
    runner: "macos-15",
    platform: "mac",
    target: "dmg",
    arch: "arm64",
  },
  {
    id: "mac-x64",
    label: "macOS x64",
    // Build natively when GitHub's Apple Silicon runners have capacity limits.
    runner: "macos-15-intel",
    platform: "mac",
    target: "dmg",
    arch: "x64",
  },
  {
    id: "linux-x64",
    label: "Linux x64",
    runner: "ubuntu-24.04",
    platform: "linux",
    target: "AppImage",
    arch: "x64",
  },
  {
    id: "linux-arm64",
    label: "Linux arm64",
    // node-pty and the patched Cua driver compile natively, so an arm64
    // package needs an arm64 host; GitHub hosts that runner for public repos.
    runner: "ubuntu-24.04-arm",
    platform: "linux",
    target: "AppImage",
    arch: "arm64",
  },
  {
    id: "win-x64",
    label: "Windows x64",
    runner: "windows-2022",
    platform: "win",
    target: "nsis",
    arch: "x64",
  },
] as const;

export function resolveReleaseBuildScope(
  platform = "all",
  publish = false,
  flavor: "production" | "remote" = "production",
  lane: "bridge" | "clean" = "clean",
) {
  if (lane !== "bridge" && lane !== "clean") throw new Error(`Unknown release lane: ${lane}`);
  if (platform !== "all" && !releasePlatforms.some((entry) => entry.id === platform))
    throw new Error(`Unknown build platform: ${platform}`);
  if (lane === "bridge" && platform === "linux-arm64")
    throw new Error("Linux arm64 is not part of the pinned compatibility lane.");
  if (flavor === "remote" && !["all", "mac-arm64", "linux-x64", "win-x64"].includes(platform))
    throw new Error("Synara Remote supports mac-arm64, linux-x64 and win-x64.");
  if (publish && platform !== "all") throw new Error("Publication requires all platforms.");
  const selected = releasePlatforms.filter(
    (entry) =>
      (platform === "all" || platform === entry.id) &&
      (flavor !== "remote" || (entry.id !== "mac-x64" && entry.id !== "linux-arm64")) &&
      // The pinned compatibility release predates arm64 Linux support, so it
      // must not publish an arm64 build that would read the x86_64 feed.
      (lane !== "bridge" || entry.id !== "linux-arm64"),
  );
  const mac = selected.filter((entry) => entry.platform === "mac");
  const nonMac = selected.filter((entry) => entry.platform !== "mac");
  return {
    mac_matrix: { include: mac },
    non_mac_matrix: { include: nonMac },
    // The macOS legs and both icon jobs run only when a Mac is selected.
    package_mac: mac.length > 0,
    package_non_mac: nonMac.length > 0,
    build_server: platform === "all" && flavor !== "remote",
  };
}
