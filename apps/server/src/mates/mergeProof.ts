// FILE: mergeProof.ts
// Purpose: The SynMate merge proof (HoloBot's rule): Merge is enabled only when the PR's checks
//          are green on its current head and the PR is up to date with its base; red flags from
//          the diff are always shown, never trusted away. An agent's own claims are never read.
// Layer: Pure domain logic (no I/O)
// Exports: evaluateMergeProof, findMergeRedFlags, summarizeChecks

import type {
  MateMergeProof,
  MateMergeRedFlag,
  PullRequestDetail,
  ThreadId,
} from "@synara/contracts";
import { filesOutsideMateScope } from "@synara/shared/mates";

const MAX_RED_FLAGS = 24;

const TEST_FILE =
  /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py|rs)$|Tests?\.swift$|(^|\/)test_[^/]+\.py$/i;
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const SKIP_MARKER =
  /\b(?:it|test|describe)\.(?:skip|todo)\s*\(|\bx(?:it|describe|test)\s*\(|@(?:Disabled|Ignore)\b|#\[ignore\]|pytest\.mark\.skip|\bt\.Skip\(|\bXCTSkip\b|\.skip\(\s*["'`]/;
const ASSERTION = /\b(?:expect|assert(?:[A-Z][A-Za-z]*)?|XCTAssert[A-Za-z]*|should)\s*[.(]/;
const FAILURE_IGNORED = /\|\|\s*true\b|continue-on-error:\s*true/;
const TEST_STEP =
  /^\s*(?:-\s*)?run:\s*.*\b(test|vitest|jest|pytest|cargo test|go test|xcodebuild test|swift test|bun run test)\b/i;

interface FileDiff {
  readonly path: string;
  readonly deleted: boolean;
  readonly added: string[];
  readonly removed: string[];
}

function parsePatch(patch: string): FileDiff[] {
  const files: FileDiff[] = [];
  let current: { path: string; deleted: boolean; added: string[]; removed: string[] } | null = null;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      current = { path: match?.[2] ?? match?.[1] ?? "", deleted: false, added: [], removed: [] };
      files.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("deleted file mode")) {
      current.deleted = true;
    } else if (line.startsWith("+++ ") || line.startsWith("--- ")) {
      continue;
    } else if (line.startsWith("+")) {
      current.added.push(line.slice(1));
    } else if (line.startsWith("-")) {
      current.removed.push(line.slice(1));
    }
  }
  return files;
}

const clip = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length > 160 ? `${trimmed.slice(0, 159)}…` : trimmed;
};

/**
 * Diff-based red flags: shown on the card, never used to hide anything. Signs that tests were
 * weakened come first; files outside the mate's scope only fill what room is left, so a wide
 * change cannot crowd them out.
 */
export function findMergeRedFlags(
  patch: string,
  scopePaths?: readonly string[],
): MateMergeRedFlag[] {
  const flags: MateMergeRedFlag[] = [];
  const push = (flag: MateMergeRedFlag) => {
    if (flags.length < MAX_RED_FLAGS) flags.push(flag);
  };
  const parsed = parsePatch(patch);
  for (const file of parsed) {
    const isTest = TEST_FILE.test(file.path);
    if (isTest && file.deleted) {
      push({ kind: "test-removed", file: file.path, detail: "Test file deleted" });
      continue;
    }
    for (const line of file.added) {
      if (SKIP_MARKER.test(line)) {
        push({ kind: "test-skipped", file: file.path, detail: clip(line) });
      }
      if (FAILURE_IGNORED.test(line)) {
        push({ kind: "failure-ignored", file: file.path, detail: clip(line) });
      }
    }
    if (isTest) {
      const removedAssertions = file.removed.filter((line) => ASSERTION.test(line)).length;
      const addedAssertions = file.added.filter((line) => ASSERTION.test(line)).length;
      if (removedAssertions > addedAssertions) {
        push({
          kind: "assertion-removed",
          file: file.path,
          detail: `${removedAssertions - addedAssertions} fewer assertion${removedAssertions - addedAssertions === 1 ? "" : "s"}`,
        });
      }
    }
    if (WORKFLOW_FILE.test(file.path)) {
      const removedSteps = file.removed.filter((line) => TEST_STEP.test(line));
      const addedSteps = file.added.filter((line) => TEST_STEP.test(line));
      if (removedSteps.length > addedSteps.length) {
        push({ kind: "ci-step-removed", file: file.path, detail: clip(removedSteps[0]!) });
      }
    }
  }
  if (scopePaths && scopePaths.length > 0) {
    const outside = filesOutsideMateScope(
      parsed.map((file) => file.path).filter((path) => path.length > 0),
      scopePaths,
    );
    // The scope can list many paths; the contract caps a flag's detail.
    const detail = clip(`Outside ${scopePaths.join(", ")}`);
    for (const file of outside) push({ kind: "outside-scope", file, detail });
  }
  return flags;
}

const FAILING_CHECK_STATES = new Set(["failure", "cancelled"]);

/** A PR's checks in one word, with the names of the failing ones. */
export function summarizeChecks(checks: PullRequestDetail["checks"]): {
  readonly state: MateMergeProof["checks"];
  readonly failing: string[];
} {
  const failing = checks
    .filter((check) => FAILING_CHECK_STATES.has(check.status))
    .map((check) => check.name);
  const state: MateMergeProof["checks"] =
    checks.length === 0
      ? "none"
      : failing.length > 0
        ? "failing"
        : checks.some((check) => check.status === "pending")
          ? "pending"
          : "passing";
  return { state, failing };
}

/**
 * Builds the proof from a fresh PR detail and its patch. `ready` requires: open and not a draft,
 * at least one check, every check settled with none failing (GitHub's UNSTABLE — non-required
 * checks failing — still blocks: the rule is green on the current head), not behind its base,
 * no conflicts, a known head commit (Merge pins the head the user saw), and the whole patch
 * read (red flags cannot be ruled out in a patch that failed to load or was cut short).
 */
export function evaluateMergeProof(input: {
  readonly threadId: ThreadId;
  readonly detail: PullRequestDetail;
  readonly patch: string;
  /** False when the patch could not be read or was truncated. */
  readonly patchComplete: boolean;
  /** Optional mate scope path globs; files outside them surface as a non-blocking warning. */
  readonly scopePaths?: readonly string[];
  readonly checkedAt: string;
}): MateMergeProof {
  const { detail } = input;
  const { state: checks, failing: failingChecks } = summarizeChecks(detail.checks);
  const mergeState = (detail.mergeStateStatus ?? "").toUpperCase();
  const behind = mergeState === "BEHIND";
  const conflicts = mergeState === "DIRTY" || detail.mergeability === "conflicting";
  const state: MateMergeProof["state"] =
    detail.state === "merged" ? "merged" : detail.state === "closed" ? "closed" : "open";
  const headSha = detail.commits.at(-1)?.oid;
  const ready =
    headSha !== undefined &&
    input.patchComplete &&
    state === "open" &&
    !detail.isDraft &&
    checks === "passing" &&
    !behind &&
    !conflicts &&
    mergeState !== "BLOCKED" &&
    mergeState !== "DRAFT";
  return {
    threadId: input.threadId,
    prNumber: detail.number,
    prUrl: detail.url,
    headSha: headSha ?? "unknown",
    baseBranch: detail.baseBranch,
    state,
    checks,
    failingChecks,
    behind,
    conflicts,
    redFlags: findMergeRedFlags(input.patch, input.scopePaths),
    additions: detail.additions,
    deletions: detail.deletions,
    changedFiles: detail.changedFiles,
    ready,
    checkedAt: input.checkedAt,
  };
}
