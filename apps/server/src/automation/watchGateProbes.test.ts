import { createHash } from "node:crypto";

import {
  AutomationId,
  ProjectId,
  type AutomationWatchGate,
  type PullRequestDetail,
} from "@synara/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { ExecuteGitInput, ExecuteGitResult } from "../git/Services/GitCore.ts";
import { makeWatchGateEvaluator, type WatchGateProbeDependencies } from "./watchGateProbes.ts";

const hubId = ProjectId.makeUnsafe("hub");
const appId = ProjectId.makeUnsafe("app");
const definition = { id: AutomationId.makeUnsafe("watch"), projectId: hubId };
const projects = [
  { id: hubId, workspaceRoot: "/hub" },
  { id: appId, workspaceRoot: "/app" },
];
const SHA = "a".repeat(40);

function harness(overrides: Partial<WatchGateProbeDependencies> = {}) {
  const gitCalls: Array<{ cwd: string; args: ReadonlyArray<string> }> = [];
  const git: Record<string, ExecuteGitResult> = {};
  const deps: WatchGateProbeDependencies = {
    projectsFor: () => Effect.succeed(projects),
    execGit: (input: ExecuteGitInput) =>
      Effect.sync(() => {
        gitCalls.push({ cwd: input.cwd, args: input.args });
        return git[`${input.cwd} ${input.args.join(" ")}`] ?? { code: 1, stdout: "", stderr: "" };
      }),
    ...overrides,
  };
  const evaluate = (gate: AutomationWatchGate) =>
    Effect.runPromise(makeWatchGateEvaluator(deps)(definition, gate));
  return { evaluate, git, gitCalls };
}

describe("pr-checks probe", () => {
  it("reads the PR through the first project that owns its repository", async () => {
    const asked: Array<string> = [];
    const { evaluate } = harness({
      readPullRequest: (input) => {
        asked.push(input.projectId);
        return input.projectId === appId
          ? Effect.succeed({
              state: "open",
              isDraft: false,
              mergeability: "mergeable",
              mergeStateStatus: "CLEAN",
              checks: [{ name: "test", status: "success" }],
            } as unknown as PullRequestDetail)
          : Effect.fail(new Error("GitHub repository does not belong to the selected project."));
      },
    });
    const result = await evaluate({ type: "pr-checks", repository: "acme/app", number: 7 });
    expect(asked).toEqual([hubId, appId]);
    expect(result).toEqual({
      ok: true,
      value: { pr: "open", checks: "passing", merge: "clean" },
    });
  });

  it("reports why no project could read it", async () => {
    const { evaluate } = harness({
      readPullRequest: () => Effect.fail(new Error("does not belong")),
    });
    expect(await evaluate({ type: "pr-checks", repository: "acme/other", number: 1 })).toEqual({
      ok: false,
      error: "does not belong",
    });
    expect(
      await harness().evaluate({ type: "pr-checks", repository: "acme/app", number: 1 }),
    ).toEqual({ ok: false, error: "Pull requests are unavailable." });
  });
});

describe("branch-head probe", () => {
  it("reads the local branch from the first repository that has it", async () => {
    const { evaluate, git, gitCalls } = harness();
    git["/app rev-parse --verify --quiet refs/heads/main^{commit}"] = {
      code: 0,
      stdout: `${SHA}\n`,
      stderr: "",
    };
    expect(await evaluate({ type: "branch-head", branch: "main" })).toEqual({
      ok: true,
      value: { head: SHA.slice(0, 12) },
    });
    expect(gitCalls.map((call) => call.cwd)).toEqual(["/hub", "/app"]);
  });

  it("reads a configured remote with ls-remote and never an unknown one", async () => {
    const { evaluate, git, gitCalls } = harness();
    git["/app remote"] = { code: 0, stdout: "origin\nupstream\n", stderr: "" };
    git["/app ls-remote origin refs/heads/release"] = {
      code: 0,
      stdout: `${SHA}\trefs/heads/release\n`,
      stderr: "",
    };
    const gate = { type: "branch-head", branch: "release", projectId: appId } as const;
    expect(await evaluate({ ...gate, remote: "origin" })).toEqual({
      ok: true,
      value: { head: SHA.slice(0, 12) },
    });
    gitCalls.length = 0;
    expect(await evaluate({ ...gate, remote: "evil" })).toEqual({
      ok: false,
      error: "Remote evil is not configured.",
    });
    expect(gitCalls.map((call) => call.args[0])).toEqual(["remote"]);
  });

  it("refuses a project that is not the automation's or linked to it", async () => {
    const { evaluate, gitCalls } = harness();
    const result = await evaluate({
      type: "branch-head",
      branch: "main",
      projectId: ProjectId.makeUnsafe("elsewhere"),
    });
    expect(result.ok).toBe(false);
    expect(gitCalls).toEqual([]);
  });
});

describe("url probe", () => {
  it("records the status and a hash of the body", async () => {
    const body = new TextEncoder().encode("all systems go");
    const fetched: Array<string> = [];
    const { evaluate } = harness({
      fetchUrl: async (url) => {
        fetched.push(url);
        return { status: 200, body };
      },
    });
    const result = await evaluate({ type: "url", url: "https://status.example.com/" });
    expect(fetched).toEqual(["https://status.example.com/"]);
    expect(result).toEqual({
      ok: true,
      value: {
        status: "200",
        body: createHash("sha256").update(body).digest("hex").slice(0, 16),
      },
    });
  });

  it("turns a failed request into a failed check", async () => {
    const { evaluate } = harness({
      fetchUrl: async () => {
        throw new Error("Outbound destination DNS lookup failed.");
      },
    });
    expect(await evaluate({ type: "url", url: "https://status.example.com/" })).toEqual({
      ok: false,
      error: "Could not read the URL: Outbound destination DNS lookup failed.",
    });
  });

  it("refuses private addresses through the default client", async () => {
    const result = await harness().evaluate({ type: "url", url: "https://127.0.0.1/" });
    expect(result.ok).toBe(false);
  });
});
