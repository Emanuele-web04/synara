import { existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

vi.mock("../../processRunner", () => ({
  runProcess: vi.fn(),
}));

import { runProcess } from "../../processRunner";
import { GitLabCliError } from "../Errors.ts";
import { GitLabCli } from "../Services/GitLabCli.ts";
import {
  GITLAB_ISSUE_LIST_LIMIT,
  GitLabCliLive,
  normalizeGitLabCliError,
  parseGlabIssue,
  parseGlabIssueList,
} from "./GitLabCli.ts";

const mockedRunProcess = vi.mocked(runProcess);
const project = { host: "gitlab.example.com", path: "group/sub/app" };

const processResult = (stdout: string, code = 0) => ({
  stdout,
  stderr: "",
  code,
  signal: null,
  timedOut: false,
});

/** Trimmed from `glab issue list --output json` (GitLab REST issue objects). */
const glabIssueFixture = {
  id: 9001,
  iid: 12,
  project_id: 77,
  title: "  Crash when saving  ",
  description: "Steps:\n\n1. Save\n\n<script>alert(1)</script>",
  state: "opened",
  created_at: "2026-11-01T09:30:00.000+01:00",
  updated_at: "2026-11-02T10:00:00.000Z",
  closed_at: null,
  labels: ["bug", "priority::high"],
  assignees: [
    {
      id: 3,
      username: "dev",
      name: "Dev One",
      avatar_url: "https://secure.gravatar.com/avatar/abc",
      web_url: "https://gitlab.example.com/dev",
    },
  ],
  author: {
    id: 2,
    username: "reporter",
    name: "Reporter",
    avatar_url: "javascript:alert(1)",
    web_url: "https://evil.example.net/reporter",
  },
  user_notes_count: 4,
  web_url: "https://gitlab.example.com/group/sub/app/-/issues/12",
};

beforeEach(() => {
  mockedRunProcess.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("parseGlabIssue", () => {
  it("normalizes a GitLab issue and keeps the description as text", () => {
    expect(parseGlabIssue(glabIssueFixture, project)).toEqual({
      number: 12,
      title: "Crash when saving",
      url: "https://gitlab.example.com/group/sub/app/-/issues/12",
      author: { login: "reporter", name: "Reporter", avatarUrl: null, url: null },
      state: "open",
      labels: [
        { name: "bug", color: null },
        { name: "priority::high", color: null },
      ],
      assignees: [
        {
          login: "dev",
          name: "Dev One",
          avatarUrl: "https://secure.gravatar.com/avatar/abc",
          url: "https://gitlab.example.com/dev",
        },
      ],
      commentCount: 4,
      createdAt: "2026-11-01T08:30:00.000Z",
      updatedAt: "2026-11-02T10:00:00.000Z",
      closedAt: null,
      body: "Steps:\n\n1. Save\n\n<script>alert(1)</script>",
    });
  });

  it("falls back to the project's own issue URL when web_url points elsewhere", () => {
    const issue = parseGlabIssue(
      { ...glabIssueFixture, web_url: "https://evil.example.net/x", state: "closed" },
      project,
    );
    expect(issue?.url).toBe("https://gitlab.example.com/group/sub/app/-/issues/12");
    expect(issue?.state).toBe("closed");
  });

  it("drops issues without an iid, title, or creation time", () => {
    expect(parseGlabIssue({ ...glabIssueFixture, iid: 0 }, project)).toBeNull();
    expect(parseGlabIssue({ ...glabIssueFixture, title: " " }, project)).toBeNull();
    expect(parseGlabIssue({ ...glabIssueFixture, created_at: "nope" }, project)).toBeNull();
    expect(parseGlabIssue("not an object", project)).toBeNull();
  });

  it("reads label objects with colors", () => {
    const issue = parseGlabIssue(
      { ...glabIssueFixture, labels: [{ name: "ux", color: "#AABBCC" }, { name: 3 }] },
      project,
    );
    expect(issue?.labels).toEqual([{ name: "ux", color: "AABBCC" }]);
  });
});

describe("parseGlabIssueList", () => {
  it("parses an empty project and marks a full page as truncated", () => {
    expect(parseGlabIssueList("[]\n", project)).toEqual({ issues: [], truncated: false });
    expect(parseGlabIssueList("", project)).toEqual({ issues: [], truncated: false });
    const full = JSON.stringify(
      Array.from({ length: GITLAB_ISSUE_LIST_LIMIT }, (_, index) => ({
        ...glabIssueFixture,
        iid: index + 1,
      })),
    );
    const parsed = parseGlabIssueList(full, project);
    expect(parsed.issues).toHaveLength(GITLAB_ISSUE_LIST_LIMIT);
    expect(parsed.truncated).toBe(true);
  });

  it("rejects output that is not a JSON array", () => {
    expect(() => parseGlabIssueList("No issues match your search", project)).toThrow(
      GitLabCliError,
    );
    expect(() => parseGlabIssueList('{"message":"x"}', project)).toThrow(GitLabCliError);
  });
});

describe("normalizeGitLabCliError", () => {
  it("classifies a missing glab", () => {
    const error = normalizeGitLabCliError(
      "listIssues",
      "gitlab.com",
      new Error("Command not found: glab"),
    );
    expect(error.reason).toBe("not-installed");
  });

  it("classifies a signed-out host from stderr and names the login command", () => {
    const error = normalizeGitLabCliError(
      "listIssues",
      "gitlab.example.com",
      new Error(
        "glab issue list --repo https://gitlab.example.com/group/app failed (code=1, signal=null). GET https://gitlab.example.com/api/v4/projects/group%2Fapp/issues: 401 {message: 401 Unauthorized}",
      ),
    );
    expect(error.reason).toBe("not-authenticated");
    expect(error.detail).toContain("glab auth login --hostname gitlab.example.com");
  });

  it("ignores digits in the command line and keeps only the last stderr line", () => {
    const error = normalizeGitLabCliError(
      "getIssue",
      "gitlab.com",
      new Error(
        "glab issue view 401 --repo https://gitlab.com/acme/app failed (code=1, signal=null). warning: x\nERROR: connection refused",
      ),
    );
    expect(error.reason).toBe("other");
    expect(error.detail).toBe("GitLab CLI failed: connection refused");
  });
});

it.layer(GitLabCliLive.pipe(Layer.provide(NodeServices.layer)))("GitLabCliLive", (it) => {
  it.effect("lists issues through glab with the remote's host", () =>
    Effect.gen(function* () {
      mockedRunProcess.mockResolvedValueOnce(processResult(JSON.stringify([glabIssueFixture])));
      const gitlab = yield* GitLabCli;
      const result = yield* gitlab.listIssues({
        project,
        state: "open",
        sort: "updated",
      });
      assert.strictEqual(result.issues.length, 1);
      const [command, args, options] = mockedRunProcess.mock.calls[0]!;
      assert.strictEqual(command, "glab");
      assert.deepStrictEqual(args, [
        "issue",
        "list",
        "--repo",
        "https://gitlab.example.com/group/sub/app",
        "--output",
        "json",
        "--per-page",
        String(GITLAB_ISSUE_LIST_LIMIT),
        "--order",
        "updated_at",
        "--sort",
        "desc",
      ]);
      assert.strictEqual(options?.env?.GITLAB_HOST, "gitlab.example.com");
      assert.strictEqual(options?.env?.NO_PROMPT, "true");
    }),
  );

  it.effect("isolates issue and auth commands while keeping saved host configuration", () =>
    Effect.gen(function* () {
      const excluded = [
        "API_PROTOCOL",
        "CI_JOB_TOKEN",
        "CLIENT_CERT",
        "CLIENT_KEY",
        "GIT_COMMON_DIR",
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GITLAB_ACCESS_TOKEN",
        "GITLAB_API_HOST",
        "GITLAB_CI",
        "GITLAB_REPO",
        "GITLAB_TOKEN",
        "GLAB_API_PROTOCOL",
        "GLAB_CLIENT_CERT",
        "GLAB_CLIENT_CERT_PASSWORD",
        "GLAB_CLIENT_KEY",
        "GLAB_ENABLE_CI_AUTOLOGIN",
        "JOB_TOKEN",
        "OAUTH_TOKEN",
        "OAUTH2_REFRESH_TOKEN",
        "REFRESH_TOKEN",
      ];
      for (const key of excluded) vi.stubEnv(key, "fixture-only");
      vi.stubEnv("GIT_CEILING_DIRECTORIES", "/fixture/old-ceiling");
      vi.stubEnv("GITLAB_HOST", "gitlab.example.org");
      vi.stubEnv("GLAB_CONFIG_DIR", "/fixture/glab");

      const workdirs: string[] = [];
      mockedRunProcess.mockImplementation(async (_command, args, options) => {
        const cwd = options?.cwd;
        if (cwd === undefined) throw new Error("Missing GitLab CLI working directory");
        expect(readdirSync(cwd)).toEqual([]);
        expect(options?.env?.GIT_CEILING_DIRECTORIES).toBe(dirname(cwd));
        expect(options?.env?.GITLAB_HOST).toBe(project.host);
        expect(options?.env?.GLAB_CONFIG_DIR).toBe("/fixture/glab");
        for (const key of excluded) expect(options?.env?.[key]).toBeUndefined();
        workdirs.push(cwd);
        return processResult(args[1] === "view" ? JSON.stringify(glabIssueFixture) : "[]");
      });
      const gitlab = yield* GitLabCli;
      yield* gitlab.listIssues({ project, state: "open", sort: "updated" });
      yield* gitlab.getIssue({ project, number: 12 });
      yield* gitlab.isAuthenticatedHost({ host: project.host });

      expect(new Set(workdirs).size).toBe(3);
      expect(workdirs.some((cwd) => existsSync(cwd))).toBe(false);
    }),
  );

  it.effect("passes --closed for the closed list", () =>
    Effect.gen(function* () {
      mockedRunProcess.mockResolvedValueOnce(processResult("[]"));
      const gitlab = yield* GitLabCli;
      yield* gitlab.listIssues({ project, state: "closed", sort: "created" });
      const args = mockedRunProcess.mock.calls[0]![1];
      expect(args).toContain("--closed");
      expect(args).toContain("created_at");
    }),
  );

  it.effect("reads one issue and rejects a mismatched iid", () =>
    Effect.gen(function* () {
      const gitlab = yield* GitLabCli;
      mockedRunProcess.mockResolvedValueOnce(processResult(JSON.stringify(glabIssueFixture)));
      const issue = yield* gitlab.getIssue({ project, number: 12 });
      assert.strictEqual(issue.title, "Crash when saving");
      assert.deepStrictEqual(mockedRunProcess.mock.calls[0]![1].slice(0, 3), [
        "issue",
        "view",
        "12",
      ]);

      mockedRunProcess.mockResolvedValueOnce(processResult(JSON.stringify(glabIssueFixture)));
      const error = yield* gitlab.getIssue({ project, number: 13 }).pipe(Effect.flip);
      assert.strictEqual(error.reason, "not-found");
    }),
  );

  it.effect("maps a missing glab to not-installed", () =>
    Effect.gen(function* () {
      mockedRunProcess.mockRejectedValueOnce(new Error("Command not found: glab"));
      const gitlab = yield* GitLabCli;
      const error = yield* gitlab
        .listIssues({ project, state: "open", sort: "updated" })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "not-installed");
    }),
  );

  it.effect("reports host authentication from the exit code and never fails", () =>
    Effect.gen(function* () {
      const gitlab = yield* GitLabCli;
      mockedRunProcess.mockResolvedValueOnce(processResult("", 0));
      assert.isTrue(yield* gitlab.isAuthenticatedHost({ host: "git.example.com" }));
      mockedRunProcess.mockResolvedValueOnce(processResult("", 1));
      assert.isFalse(yield* gitlab.isAuthenticatedHost({ host: "git.example.com" }));
      mockedRunProcess.mockRejectedValueOnce(new Error("Command not found: glab"));
      assert.isFalse(yield* gitlab.isAuthenticatedHost({ host: "git.example.com" }));
    }),
  );
});
