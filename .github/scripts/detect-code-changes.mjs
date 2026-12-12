// FILE: detect-code-changes.mjs
// Purpose: Decides inside each CI lane whether a change is docs-only, so no
//          lane waits for a separate filter job before it starts.
// Layer: First step after checkout in every heavy ci.yml lane.
// Usage: node .github/scripts/detect-code-changes.mjs  (writes code=true|false)

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const IMAGE = /\.(png|jpg|jpeg|gif|svg|webp|ico)$/;

/**
 * Code-free paths: prose, doc images and marketing content. Directory rules
 * stay scoped to code-free trees: marketing ships .tsx under docs/ dirs and web
 * ships a .ts module under assets/, so only the root docs/ tree is excluded.
 * Runtime images stay on the code path because browser tests validate them.
 */
export function isDocsPath(path) {
  return (
    path.endsWith(".md") ||
    path.endsWith(".mdx") ||
    path.startsWith("docs/") ||
    path.startsWith("apps/marketing/content/") ||
    (path.startsWith(".github/") && IMAGE.test(path))
  );
}

/** True unless every changed path is code-free. An empty list proves nothing. */
export function hasCodeChanges(paths) {
  return paths.length === 0 || paths.some((path) => !isDocsPath(path));
}

// Read the exact tested tree. Listing a PR through the API in 17 separate
// jobs can observe different heads, particularly during a force push.
export function changedPaths({ eventName, event, cwd }) {
  const pr = eventName === "pull_request";
  if (!pr && (eventName !== "push" || event.forced)) return null;
  const base = pr ? event.pull_request.base.sha : event.before;
  if (!base || /^0+$/.test(base)) return null;

  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const [commit, parent, second, extra] = git("log", "-1", "--format=%H %P", "HEAD")
    .trim()
    .split(" ");
  // A stale merge, missing history or multi-commit push proves nothing.
  if (parent !== base) return null;
  if (pr) {
    if (!second || second !== event.pull_request.head.sha || extra) return null;
  } else if (commit !== event.after) return null;

  // Deletion and addition expose both sides of a rename. NUL separates paths
  // even when a filename contains a newline. A Git error runs the full suite.
  return git(
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    "--ignore-submodules=none",
    "HEAD^1",
    "HEAD",
    "--",
  )
    .split("\0")
    .filter(Boolean);
}

function main() {
  const env = process.env;
  let code = true;
  try {
    const paths = changedPaths({
      eventName: env.GITHUB_EVENT_NAME,
      event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")),
    });
    if (paths === null) console.log("Exact parent diff unavailable: running every lane.");
    else code = hasCodeChanges(paths);
  } catch (error) {
    // Never skip validation because the file list could not be read.
    console.log(`::warning::Change detection failed (${error.message}): running every lane.`);
  }
  console.log(`code=${code}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `code=${code}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
