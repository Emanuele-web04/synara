import { ProjectId, type OrchestrationProject } from "@synara/contracts";
import type { GitLabProjectRef } from "@synara/shared/gitlabRepository";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { GitHubCliError, GitLabCliError } from "../git/Errors";
import type { GitHubCliShape } from "../git/Services/GitHubCli";
import type { GitLabCliShape, GitLabIssueData } from "../git/Services/GitLabCli";
import {
  createGitHubCliWithFakeGh,
  fakeInboxGraphQlJson,
  fakeInboxPullRequestNode,
} from "../git/testing/fakeGitHubCli";
import { resolveGitLabProject } from "./gitlabInboxIssues";
import { makeGitHubInboxService } from "./Layers/GitHubInboxService";

const now = "2026-11-30T00:00:00.000Z";
const gitlabRef: GitLabProjectRef = { host: "gitlab.example.com", path: "group/sub/app" };

function makeProject(id: string, title: string): OrchestrationProject {
  return {
    id: ProjectId.makeUnsafe(id),
    kind: "project",
    title,
    workspaceRoot: `/tmp/${id}`,
    defaultModelSelection: null,
    scripts: [],
    isPinned: false,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

function makeIssue(number: number, overrides: Partial<GitLabIssueData> = {}): GitLabIssueData {
  return {
    number,
    title: `Issue ${number}`,
    url: `https://gitlab.example.com/group/sub/app/-/issues/${number}`,
    author: { login: "reporter", name: null, avatarUrl: null, url: null },
    state: "open",
    labels: [],
    assignees: [],
    commentCount: 2,
    createdAt: now,
    updatedAt: now,
    closedAt: null,
    body: `Body of ${number}`,
    ...overrides,
  };
}

function makeGitLab(input: { issues?: ReadonlyArray<GitLabIssueData>; failure?: GitLabCliError }): {
  gitlab: GitLabCliShape;
  calls: string[];
} {
  const calls: string[] = [];
  const gitlab: GitLabCliShape = {
    listIssues: ({ project, state }) =>
      Effect.suspend(() => {
        calls.push(`list:${project.host}/${project.path}:${state}`);
        return input.failure
          ? Effect.fail(input.failure)
          : Effect.succeed({ issues: input.issues ?? [], truncated: false });
      }),
    getIssue: ({ number }) =>
      Effect.suspend(() => {
        calls.push(`view:${number}`);
        return input.failure ? Effect.fail(input.failure) : Effect.succeed(makeIssue(number));
      }),
    isAuthenticatedHost: () => Effect.succeed(false),
  };
  return { gitlab, calls };
}

/** Exercise both providers through the inbox service with scripted CLI responses. */
function runInbox<A>(input: {
  projects: ReadonlyArray<OrchestrationProject>;
  gitlabRefs: ReadonlyMap<string, GitLabProjectRef>;
  gitlab: GitLabCliShape;
  github?: GitHubCliShape;
  githubProjectId?: ProjectId;
  body: (
    service: Effect.Success<ReturnType<typeof makeGitHubInboxService>>,
  ) => Effect.Effect<A, unknown>;
}) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const service = yield* makeGitHubInboxService({
          github: input.github ?? createGitHubCliWithFakeGh().service,
          pins: {
            listByProjectIds: () => Effect.succeed([]),
            setPinned: () => Effect.void,
          },
          listProjects: () => Effect.succeed(input.projects),
          resolveRepositories: (project) =>
            Effect.succeed({
              repositories:
                project.id === input.githubProjectId
                  ? [{ nameWithOwner: "acme/app", url: "https://github.com/acme/app" }]
                  : [],
              authoritative: true,
            }),
          includeUpstreams: () => Effect.succeed(false),
          now: () => Date.parse(now),
          gitlab: {
            gitlab: input.gitlab,
            resolveProject: (project) => Effect.succeed(input.gitlabRefs.get(project.id) ?? null),
          },
        });
        return yield* input.body(service);
      }),
    ),
  );
}

describe("resolveGitLabProject", () => {
  const authenticated = (hosts: ReadonlyArray<string>) => (host: string) =>
    Effect.succeed(hosts.includes(host));

  it("takes the first GitLab remote in preference order and skips GitHub", async () => {
    const result = await Effect.runPromise(
      resolveGitLabProject({
        remoteUrls: ["git@github.com:acme/app.git", "git@gitlab.com:acme/group/app.git"],
        isAuthenticatedHost: authenticated([]),
      }),
    );
    expect(result).toEqual({ host: "gitlab.com", path: "acme/group/app" });
  });

  it("accepts a custom self-hosted domain only when glab is signed in to it", async () => {
    const remoteUrls = ["https://git.example.com/team/app.git"];
    await expect(
      Effect.runPromise(
        resolveGitLabProject({ remoteUrls, isAuthenticatedHost: authenticated([]) }),
      ),
    ).resolves.toBeNull();
    await expect(
      Effect.runPromise(
        resolveGitLabProject({
          remoteUrls,
          isAuthenticatedHost: authenticated(["git.example.com"]),
        }),
      ),
    ).resolves.toEqual({ host: "git.example.com", path: "team/app" });
  });
});

describe("GitHubInboxService with GitLab issues", () => {
  it("lists GitLab issues as unpinned issue rows without any GitHub repository", async () => {
    const project = makeProject("gitlab-project", "App");
    const plain = makeProject("plain-project", "Notes");
    const { gitlab, calls } = makeGitLab({ issues: [makeIssue(7), makeIssue(3)] });
    const result = await runInbox({
      projects: [project, plain],
      gitlabRefs: new Map([[project.id, gitlabRef]]),
      gitlab,
      body: (service) => service.list({ state: "open" }),
    });
    expect(calls).toEqual(["list:gitlab.example.com/group/sub/app:open"]);
    expect(result.errors).toEqual([]);
    expect(result.items.map((item) => [item.kind, item.repository, item.number])).toEqual([
      ["issue", "gitlab.example.com/group/sub/app", 7],
      ["issue", "gitlab.example.com/group/sub/app", 3],
    ]);
    expect(result.items.every((item) => item.isPinned === false)).toBe(true);
    expect(result.repositoryBatches).toEqual([
      expect.objectContaining({
        repository: "gitlab.example.com/group/sub/app",
        projectIds: [project.id],
        truncatedIssues: false,
      }),
    ]);
  });

  it.each(["not-installed", "not-authenticated"] as const)(
    "keeps GitLab issues and cached GitHub rows when gh reports %s",
    async (reason) => {
      const githubProject = makeProject("github-project", "GitHub App");
      const gitlabProject = makeProject("gitlab-project", "GitLab App");
      const { gitlab } = makeGitLab({ issues: [makeIssue(7)] });
      const { service: availableGitHub } = createGitHubCliWithFakeGh({
        repositoryInboxJson: {
          "acme/app:open": fakeInboxGraphQlJson({ pullRequests: [fakeInboxPullRequestNode(42)] }),
        },
      });
      const setupError = new GitHubCliError({
        operation: "listRepositoryInbox",
        detail: "GitHub CLI needs setup.",
        reason,
      });
      let githubUnavailable = true;
      const github: GitHubCliShape = {
        ...availableGitHub,
        listRepositoryInbox: (input) =>
          githubUnavailable ? Effect.fail(setupError) : availableGitHub.listRepositoryInbox(input),
      };
      const [initial, restored, cached] = await runInbox({
        projects: [githubProject, gitlabProject],
        gitlabRefs: new Map([[gitlabProject.id, gitlabRef]]),
        gitlab,
        github,
        githubProjectId: githubProject.id,
        body: (service) =>
          Effect.gen(function* () {
            const initial = yield* service.list({ state: "open" });
            githubUnavailable = false;
            const restored = yield* service.list({ state: "open" });
            githubUnavailable = true;
            yield* service.invalidateRepository("acme/app");
            const cached = yield* service.list({ state: "open" });
            return [initial, restored, cached] as const;
          }),
      });
      expect(initial.items.map((item) => item.number)).toEqual([7]);
      expect(initial.errors).toEqual([
        expect.objectContaining({
          projectId: githubProject.id,
          message: "GitHub CLI needs setup.",
          showingCachedData: false,
        }),
      ]);
      expect(restored.errors).toEqual([]);
      expect(cached.items.map((item) => item.number).toSorted((a, b) => a - b)).toEqual([7, 42]);
      expect(cached.errors).toEqual([
        expect.objectContaining({ projectId: githubProject.id, showingCachedData: true }),
      ]);
    },
  );

  it("turns a missing glab into a note on the GitLab project only", async () => {
    const project = makeProject("gitlab-project", "App");
    const { gitlab } = makeGitLab({
      failure: new GitLabCliError({
        operation: "listIssues",
        host: "gitlab.example.com",
        detail: "GitLab CLI (`glab`) is required to list GitLab issues. Install it, then retry.",
        reason: "not-installed",
      }),
    });
    const result = await runInbox({
      projects: [project],
      gitlabRefs: new Map([[project.id, gitlabRef]]),
      gitlab,
      body: (service) => service.list({ state: "open" }),
    });
    expect(result.items).toEqual([]);
    expect(result.errors).toEqual([
      {
        projectId: project.id,
        projectTitle: "App",
        repository: "gitlab.example.com/group/sub/app",
        message: "GitLab CLI (`glab`) is required to list GitLab issues. Install it, then retry.",
        reason: "unavailable",
        retryAt: null,
        showingCachedData: false,
      },
    ]);
  });

  it("serves GitLab issue detail with the description and rejects foreign repositories", async () => {
    const project = makeProject("gitlab-project", "App");
    const { gitlab, calls } = makeGitLab({});
    const detail = await runInbox({
      projects: [project],
      gitlabRefs: new Map([[project.id, gitlabRef]]),
      gitlab,
      body: (service) =>
        service.issueDetail({
          projectId: project.id,
          repository: "GitLab.example.com/group/sub/app",
          number: 7,
        }),
    });
    expect(calls).toEqual(["view:7"]);
    expect(detail).toMatchObject({
      repository: "gitlab.example.com/group/sub/app",
      number: 7,
      body: "Body of 7",
      comments: [],
      commentsTruncated: true,
    });

    await expect(
      runInbox({
        projects: [project],
        gitlabRefs: new Map([[project.id, gitlabRef]]),
        gitlab,
        body: (service) =>
          service.issueDetail({
            projectId: project.id,
            repository: "gitlab.example.com/other/app",
            number: 7,
          }),
      }),
    ).rejects.toThrow("GitLab project does not belong to the selected project.");
  });
});
