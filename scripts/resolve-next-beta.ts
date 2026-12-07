import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import {
  higherBaseBetaTag,
  highestStableTag,
  latestBetaTag,
  nextBetaBase,
  nextBetaNumber,
} from "./lib/beta-version.ts";

function git(args: readonly string[]): string {
  return execFileSync("git", args, { encoding: "utf8", timeout: 30_000 }).trim();
}

function tags(): string[] {
  return git(["tag", "--list", "v*"]).split("\n").filter(Boolean);
}

function remoteTagExists(tag: string): boolean {
  return git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`]).length > 0;
}

function releaseRunBusy(): boolean {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!repository) return false;
  for (const status of ["in_progress", "queued", "requested", "waiting", "pending"]) {
    const count = execFileSync(
      "gh",
      [
        "api",
        `repos/${repository}/actions/workflows/release.yml/runs?status=${status}&per_page=1`,
        "--jq",
        ".total_count",
      ],
      { encoding: "utf8", timeout: 30_000 },
    ).trim();
    if (Number(count) > 0) return true;
  }
  return false;
}

function isAncestor(ancestor: string, descendant: string): boolean {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function checkedOutVersion(): string | null {
  try {
    const pkg = JSON.parse(readFileSync("apps/desktop/package.json", "utf8")) as {
      version?: unknown;
    };
    return typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function writeOutputs(values: Record<string, string>): void {
  const lines = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
  const output = process.env.GITHUB_OUTPUT;
  if (output) appendFileSync(output, lines);
  else process.stdout.write(lines);
}

function skip(reason: string): void {
  console.log(reason);
  writeOutputs({ skip: "true", version: "", tag: "" });
}

function cut(version: string, tag: string): void {
  writeOutputs({ skip: "false", version, tag });
}

const mode = argument("--mode");
const allTags = tags();

if (mode === "after-stable") {
  const releaseVersion = argument("--release-version") ?? "";
  if (!/^\d+\.\d+\.\d+$/.test(releaseVersion)) {
    throw new Error(`Expected a stable X.Y.Z release version, got: ${releaseVersion}`);
  }
  const highest = highestStableTag(allTags);
  if (highest !== `v${releaseVersion}`) {
    skip(
      `v${releaseVersion} is not the highest stable tag (${highest ?? "none"}); skipping auto-beta.`,
    );
  } else {
    const base = nextBetaBase(releaseVersion, null);
    const higher = higherBaseBetaTag(allTags, base);
    if (higher) {
      skip(`A beta for a higher base (${higher}) already exists; skipping ${base}.`);
    } else if (remoteTagExists(`v${base}-beta.1`)) {
      skip(`A beta for ${base} already exists; skipping.`);
    } else {
      cut(`${base}-beta.1`, `v${base}-beta.1`);
    }
  }
} else if (mode === "cadence") {
  const highest = highestStableTag(allTags);
  if (!highest) {
    skip("No stable tag exists yet; beta naming needs a stable base.");
  } else {
    const base = nextBetaBase(highest.slice(1), checkedOutVersion());
    const higher = higherBaseBetaTag(allTags, base);
    const latest = latestBetaTag(allTags, base);
    if (higher) {
      skip(`A beta for a higher base (${higher}) already exists; skipping ${base}.`);
    } else if (releaseRunBusy()) {
      skip("A release run is in progress or queued; skipping this cadence tick.");
    } else if (latest && isAncestor("HEAD", latest)) {
      skip(`No new commits on main since ${latest}; skipping.`);
    } else {
      const version = `${base}-beta.${nextBetaNumber(allTags, base)}`;
      const tag = `v${version}`;
      if (remoteTagExists(tag)) skip(`Tag ${tag} already exists on the remote; skipping.`);
      else cut(version, tag);
    }
  }
} else {
  throw new Error(
    "Usage: node scripts/resolve-next-beta.ts --mode cadence|after-stable [--release-version X.Y.Z]",
  );
}
