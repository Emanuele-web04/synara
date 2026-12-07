import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  commitProvesCodeChanges,
  hasVerifiedReleaseCi,
  REQUIRED_RELEASE_CI_JOBS,
} from "./lib/release-ci-reuse";

const sha = "a".repeat(40);
const success = {
  id: 1,
  run_attempt: 2,
  path: ".github/workflows/ci.yml",
  head_sha: sha,
  head_branch: "main",
  event: "push",
  status: "completed",
  conclusion: "success",
};

const runsPayload = (runs: unknown[] = [success]) => ({
  total_count: runs.length,
  workflow_runs: runs,
});
const successfulJobs = REQUIRED_RELEASE_CI_JOBS.map((name, index) => ({
  id: index + 10,
  name,
  run_id: success.id,
  run_attempt: success.run_attempt,
  head_sha: sha,
  status: "completed",
  conclusion: "success",
}));
const jobsPayload = (jobs: unknown[] = successfulJobs) => ({ total_count: jobs.length, jobs });

describe("release CI reuse", () => {
  it("accepts successful jobs from the exact main commit, run and latest attempt", () => {
    expect(hasVerifiedReleaseCi(runsPayload(), sha, jobsPayload())).toBe(true);
  });
  it.each([
    { head_sha: "b".repeat(40) },
    { head_branch: "feature" },
    { event: "pull_request" },
    { path: ".github/workflows/unrelated.yml" },
    { status: "in_progress" },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { run_attempt: 0 },
    { run_attempt: undefined },
  ])("rejects insufficient evidence %j", (override) => {
    expect(
      hasVerifiedReleaseCi(runsPayload([{ ...success, ...override }]), sha, jobsPayload()),
    ).toBe(false);
  });
  it.each(["failure", null])("does not reuse old success over a newer run: %s", (conclusion) => {
    expect(
      hasVerifiedReleaseCi(
        runsPayload([success, { ...success, id: 2, conclusion }]),
        sha,
        jobsPayload(),
      ),
    ).toBe(false);
  });
  it("rejects successful aggregate results when required jobs were skipped", () => {
    const jobs = successfulJobs.map((job) => ({
      ...job,
      conclusion: [
        "Detect code changes",
        "Static Checks (fast)",
        "Format, Lint, Typecheck, Test, Browser Test, Build",
      ].includes(job.name)
        ? "success"
        : "skipped",
    }));
    expect(hasVerifiedReleaseCi(runsPayload(), sha, jobsPayload(jobs))).toBe(false);
  });
  it("requires every mandatory lane even when the aggregate passed", () => {
    for (const name of REQUIRED_RELEASE_CI_JOBS) {
      const jobs = successfulJobs.filter((job) => job.name !== name);
      expect(hasVerifiedReleaseCi(runsPayload(), sha, jobsPayload(jobs)), name).toBe(false);
    }
  });
  it.each([
    { run_id: 2 },
    { run_attempt: 1 },
    { head_sha: "b".repeat(40) },
    { status: "in_progress", conclusion: null },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { conclusion: "skipped" },
    { conclusion: "neutral" },
  ])("rejects a stale or unsuccessful required job: %j", (override) => {
    const jobs = successfulJobs.map((job, index) => (index === 2 ? { ...job, ...override } : job));
    expect(hasVerifiedReleaseCi(runsPayload(), sha, jobsPayload(jobs))).toBe(false);
  });
  it("rejects jobs from an earlier run or attempt after metadata refresh", () => {
    for (const override of [{ id: 2 }, { run_attempt: 3 }]) {
      expect(
        hasVerifiedReleaseCi(runsPayload([{ ...success, ...override }]), sha, jobsPayload()),
      ).toBe(false);
    }
  });
  it("rejects duplicate job identities and incomplete job pages", () => {
    const duplicateName = [...successfulJobs, { ...successfulJobs[0]!, id: 999 }];
    const duplicateId = successfulJobs.map((job, index) =>
      index === 1 ? { ...job, id: 10 } : job,
    );
    for (const payload of [
      jobsPayload(duplicateName),
      jobsPayload(duplicateId),
      { ...jobsPayload(), total_count: successfulJobs.length + 1 },
    ]) {
      expect(hasVerifiedReleaseCi(runsPayload(), sha, payload)).toBe(false);
    }
  });
  it.each([null, {}, { jobs: null }, jobsPayload([null, 7, {}])])(
    "fails closed for malformed job evidence: %j",
    (payload) => {
      expect(hasVerifiedReleaseCi(runsPayload(), sha, payload)).toBe(false);
    },
  );
  it("rejects incomplete, duplicate or malformed workflow pages", () => {
    for (const payload of [
      { ...runsPayload(), total_count: 2 },
      runsPayload([success, success]),
      runsPayload([success, { ...success, id: undefined }]),
    ]) {
      expect(hasVerifiedReleaseCi(payload, sha, jobsPayload())).toBe(false);
    }
  });
  it.each([null, {}, { workflow_runs: null }, { workflow_runs: [null, 7, {}] }])(
    "fails closed for malformed or missing evidence: %j",
    (payload) => {
      expect(hasVerifiedReleaseCi(payload, sha, jobsPayload())).toBe(false);
    },
  );
});

describe("release source commit", () => {
  const commit = (files: unknown[]) => ({ sha, files });
  it("accepts a commit that changed code", () => {
    expect(commitProvesCodeChanges(commit([{ filename: "apps/web/src/App.tsx" }]))).toBe(true);
  });
  it("accepts a rename away from a code path", () => {
    expect(
      commitProvesCodeChanges(
        commit([{ filename: "docs/old-name.md", previous_filename: "scripts/release.ts" }]),
      ),
    ).toBe(true);
  });
  it.each([
    { files: [{ filename: "README.md" }] },
    { files: [{ filename: "docs/release.md" }] },
    { files: [{ filename: "apps/marketing/content/post.mdx" }] },
    { files: [{ filename: ".github/screenshot.png" }] },
    { files: [{ filename: "docs/a.md" }, { filename: "docs/b.md" }] },
  ])("rejects a docs-only commit %j", ({ files }) => {
    expect(commitProvesCodeChanges(commit(files))).toBe(false);
  });
  it.each([
    null,
    {},
    { files: null },
    { files: [] },
    { files: [null] },
    { files: [{ filename: 7 }] },
    { files: [{ filename: "docs/a.md", previous_filename: 7 }] },
    { files: Array.from({ length: 300 }, () => ({ filename: "docs/a.md" })) },
  ])("fails closed when code changes cannot be proven: %j", (payload) => {
    expect(commitProvesCodeChanges(payload)).toBe(false);
  });
});

// The reuse decision compares the release gates with what ci.yml actually
// runs. These workspaces have tests but no ci.yml unit filter, so the release
// job must always run them itself. Losing a ci.yml filter or adding a tested
// workspace fails this contract instead of silently dropping a suite.
const EXPECTED_UNCOVERED_RELEASE_TEST_PACKAGES: readonly string[] = [
  "@synara/api",
  "@synara/e2e",
  "@synara/profile-ui",
  "@synara/profiles",
];

interface WorkflowStep {
  if?: string;
  uses?: string;
  run?: string;
}

describe("release test coverage contract", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const ci = parseYaml(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: { unit: { strategy: { matrix: { include: { filters?: string }[] } } } };
  };
  const release = parseYaml(readFileSync(join(root, ".github/workflows/release.yml"), "utf8")) as {
    jobs: Record<string, { steps: WorkflowStep[] }>;
  };

  const ciTestedPackages = new Set(
    ci.jobs.unit.strategy.matrix.include
      .flatMap((entry) => entry.filters?.match(/--filter=@synara\/[\w-]+/g) ?? [])
      .map((filter) => filter.replace("--filter=", "")),
  );

  const workspaceTestPackages = ["apps", "packages"]
    .flatMap((directory) =>
      readdirSync(join(root, directory)).map((name) => join(root, directory, name, "package.json")),
    )
    .concat(join(root, "scripts/package.json"))
    .filter((path) => {
      try {
        readFileSync(path);
        return true;
      } catch {
        return false;
      }
    });
  const releaseTestPackages = workspaceTestPackages
    .map(
      (path) =>
        JSON.parse(readFileSync(path, "utf8")) as {
          name?: string;
          scripts?: Record<string, string>;
        },
    )
    .filter((pkg) => pkg.scripts?.test && pkg.name && pkg.name !== "@synara/cli")
    .map((pkg) => pkg.name!);
  const uncovered = releaseTestPackages.filter((name) => !ciTestedPackages.has(name));

  it("finds the packages ci.yml tests from its unit filters", () => {
    expect(ciTestedPackages).toContain("@synara/contracts");
    expect(ciTestedPackages).toContain("@synara/cli");
  });

  it("keeps the known ci.yml coverage gap from growing", () => {
    expect(
      EXPECTED_UNCOVERED_RELEASE_TEST_PACKAGES.filter((name) => !uncovered.includes(name)),
    ).toEqual([]);
    expect(
      uncovered.filter((name) => !EXPECTED_UNCOVERED_RELEASE_TEST_PACKAGES.includes(name)),
    ).toEqual([]);
  });

  // Evaluate the real step conditions: a test step must never run without the
  // dependency setup it needs. quality_gates is true in every publication case.
  function evaluates(condition: string | undefined, verifiedCommit: boolean): boolean {
    if (!condition) return true;
    const expression = condition.replace(/^\$\{\{\s*|\s*\}\}$/g, "");
    const needs = {
      preflight: {
        outputs: { verified_commit: verifiedCommit ? "true" : "", quality_gates: "true" },
      },
    };
    return Boolean(new Function("needs", `return ${expression};`)(needs));
  }

  it.each(["quality", "server_tests"])("runs setup whenever %s tests run", (jobName) => {
    const steps = release.jobs[jobName]?.steps ?? [];
    const setup = steps.find((step) => step.uses === "./.github/actions/setup-workspace");
    expect(setup).toBeDefined();
    for (const test of steps.filter((step) => step.run?.includes("turbo run test"))) {
      for (const verified of [true, false]) {
        if (evaluates(test.if, verified) && !evaluates(setup?.if, verified)) {
          throw new Error(
            `${jobName}: a test step runs without its setup when verified_commit=${verified}`,
          );
        }
      }
    }
  });
});
