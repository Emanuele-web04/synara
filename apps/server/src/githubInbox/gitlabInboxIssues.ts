// FILE: gitlabInboxIssues.ts
// Purpose: Read-only GitLab issues for the code review inbox. A project whose preferred GitLab
//          remote resolves lists that project's issues through `glab`, as inbox issue rows with
//          a `host/namespace/project` repository reference. Projects without a GitLab remote add
//          nothing, and a missing or signed-out `glab` becomes a per-project note, never a
//          failure of the GitHub list.
// Layer: GitHub inbox service (GitLab source)
// Exports: resolveGitLabProject, buildGitLabInboxRows, makeGitLabInboxIssues

import type {
  GitHubInboxItem,
  GitHubInboxListError,
  GitHubInboxRepositoryBatch,
  GitHubInboxSort,
  GitHubInboxState,
  GitHubIssueDetail,
  OrchestrationProject,
} from "@synara/contracts";
import { coalescePullRequestListEntries } from "@synara/shared/githubRepository";
import {
  gitlabRepositoryReference,
  isLikelyGitLabHost,
  parseGitLabRemoteUrl,
  parseGitLabRepositoryReference,
  type GitLabProjectRef,
} from "@synara/shared/gitlabRepository";
import { Effect, Result } from "effect";

import type { GitLabCliError } from "../git/Errors";
import type { GitLabCliShape, GitLabIssueData, GitLabIssueList } from "../git/Services/GitLabCli";
import { makeKeyedSingleFlightCache } from "../pullRequests/KeyedSingleFlightCache";
import {
  GITHUB_INBOX_SNAPSHOT_TTL_MS,
  GITHUB_ITEM_DETAIL_CACHE_TTL_MS,
  buildIssueListEntry,
  githubItemCacheKey,
} from "./githubInbox.logic";

const PROJECT_CACHE_MAX_ENTRIES = 256;
/** Local git config rarely changes; project add/remove/edit events invalidate it explicitly. */
const PROJECT_CACHE_TTL_MS = 5 * 60_000;
const LIST_CACHE_MAX_ENTRIES = 64;
const DETAIL_CACHE_MAX_ENTRIES = 64;
/** GitLab has no viewer search here, so no GitLab row claims to involve the viewer. */
const NOT_INVOLVED = { authored: false, assigned: false, involved: false } as const;

/**
 * The first remote, in preference order, that points at GitLab: GitLab.com, a host named after
 * GitLab, or any other host `glab` is signed in to (self-hosted instances on custom domains).
 */
export function resolveGitLabProject(input: {
  readonly remoteUrls: ReadonlyArray<string>;
  readonly isAuthenticatedHost: (host: string) => Effect.Effect<boolean>;
}): Effect.Effect<GitLabProjectRef | null> {
  return Effect.gen(function* () {
    for (const url of input.remoteUrls) {
      const project = parseGitLabRemoteUrl(url);
      if (!project) continue;
      if (isLikelyGitLabHost(project.host) || (yield* input.isAuthenticatedHost(project.host))) {
        return project;
      }
    }
    return null;
  });
}

/** One row per GitLab issue, carrying every local project that has the same GitLab remote. */
export function buildGitLabInboxRows(input: {
  readonly repository: string;
  readonly projects: ReadonlyArray<OrchestrationProject>;
  readonly issues: ReadonlyArray<GitLabIssueData>;
}): GitHubInboxItem[] {
  return input.issues.map((issue) => {
    const [entry] = coalescePullRequestListEntries(
      input.projects.map((project) =>
        buildIssueListEntry({
          project,
          repository: input.repository,
          issue: { ...issue, stateReason: null },
          viewerInvolvement: NOT_INVOLVED,
          // Pins are keyed to GitHub repositories and cleaned up against them.
          isPinned: false,
        }),
      ),
    );
    return { kind: "issue", ...entry! };
  });
}

export interface GitLabInboxListResult {
  readonly items: ReadonlyArray<GitHubInboxItem>;
  readonly errors: ReadonlyArray<GitHubInboxListError>;
  readonly repositoryBatches: ReadonlyArray<GitHubInboxRepositoryBatch>;
}

export interface GitLabInboxIssuesDependencies {
  readonly gitlab: GitLabCliShape;
  /** The project's GitLab remote, or null when it has none. */
  readonly resolveProject: (
    project: OrchestrationProject,
  ) => Effect.Effect<GitLabProjectRef | null, unknown>;
  readonly now?: () => number;
}

export const makeGitLabInboxIssues = (dependencies: GitLabInboxIssuesDependencies) =>
  Effect.gen(function* () {
    const now = dependencies.now ?? Date.now;
    const projectCache = yield* makeKeyedSingleFlightCache<GitLabProjectRef | null, unknown>({
      maxEntries: PROJECT_CACHE_MAX_ENTRIES,
      ttlMs: PROJECT_CACHE_TTL_MS,
    });
    const listCache = yield* makeKeyedSingleFlightCache<GitLabIssueList, GitLabCliError>({
      maxEntries: LIST_CACHE_MAX_ENTRIES,
      ttlMs: GITHUB_INBOX_SNAPSHOT_TTL_MS,
    });
    const detailCache = yield* makeKeyedSingleFlightCache<GitLabIssueData, GitLabCliError>({
      maxEntries: DETAIL_CACHE_MAX_ENTRIES,
      ttlMs: GITHUB_ITEM_DETAIL_CACHE_TTL_MS,
    });

    // A project that is not a readable repository has no GitLab remote; the GitHub inventory
    // already reports that project's error.
    const resolveProject = (project: OrchestrationProject) =>
      projectCache
        .get(project.workspaceRoot, dependencies.resolveProject(project))
        .pipe(Effect.catch(() => Effect.succeed(null)));

    const list = (input: {
      readonly projects: ReadonlyArray<OrchestrationProject>;
      readonly state: GitHubInboxState;
      readonly sort: GitHubInboxSort;
      readonly forceRefresh: boolean;
    }): Effect.Effect<GitLabInboxListResult> =>
      Effect.gen(function* () {
        if (input.forceRefresh) {
          yield* Effect.all([projectCache.invalidateAll, listCache.invalidateAll], {
            discard: true,
          });
        }
        const resolved = yield* Effect.forEach(
          input.projects,
          (project) => resolveProject(project).pipe(Effect.map((ref) => ({ project, ref }))),
          { concurrency: 6 },
        );
        const groups = new Map<
          string,
          { ref: GitLabProjectRef; projects: OrchestrationProject[] }
        >();
        for (const { project, ref } of resolved) {
          if (!ref) continue;
          const key = gitlabRepositoryReference(ref).toLowerCase();
          const group = groups.get(key) ?? { ref, projects: [] };
          group.projects.push(project);
          groups.set(key, group);
        }

        const loads = yield* Effect.forEach(
          groups.values(),
          ({ ref, projects }) =>
            listCache
              .get(
                [gitlabRepositoryReference(ref).toLowerCase(), input.state, input.sort].join(
                  "\u0000",
                ),
                dependencies.gitlab.listIssues({
                  cwd: projects[0]!.workspaceRoot,
                  project: ref,
                  state: input.state,
                  sort: input.sort,
                }),
              )
              .pipe(
                Effect.result,
                Effect.map((result) => ({ ref, projects, result })),
              ),
          { concurrency: 4 },
        );

        const items: GitHubInboxItem[] = [];
        const errors: GitHubInboxListError[] = [];
        const repositoryBatches: GitHubInboxRepositoryBatch[] = [];
        for (const { ref, projects, result } of loads) {
          const repository = gitlabRepositoryReference(ref);
          if (Result.isFailure(result)) {
            for (const project of projects) {
              errors.push({
                projectId: project.id,
                projectTitle: project.title,
                repository,
                message: result.failure.detail,
                reason: "unavailable",
                retryAt: null,
                showingCachedData: false,
              });
            }
            continue;
          }
          items.push(
            ...buildGitLabInboxRows({ repository, projects, issues: result.success.issues }),
          );
          repositoryBatches.push({
            repository,
            projectIds: projects.map((project) => project.id),
            truncatedPullRequests: false,
            truncatedIssues: result.success.truncated,
            fetchedAt: new Date(now()).toISOString(),
          });
        }
        return { items, errors, repositoryBatches };
      });

    const detail = (input: {
      readonly project: OrchestrationProject;
      readonly repository: string;
      readonly number: number;
      readonly forceRefresh: boolean;
    }): Effect.Effect<GitHubIssueDetail, unknown> =>
      Effect.gen(function* () {
        const requested = parseGitLabRepositoryReference(input.repository);
        const ref = yield* resolveProject(input.project);
        if (
          !requested ||
          !ref ||
          gitlabRepositoryReference(ref).toLowerCase() !==
            gitlabRepositoryReference(requested).toLowerCase()
        ) {
          return yield* Effect.fail(
            new Error("GitLab project does not belong to the selected project."),
          );
        }
        const repository = gitlabRepositoryReference(ref);
        const key = githubItemCacheKey(repository, input.number);
        if (input.forceRefresh) yield* detailCache.invalidate(key);
        const issue = yield* detailCache.get(
          key,
          dependencies.gitlab.getIssue({
            cwd: input.project.workspaceRoot,
            project: ref,
            number: input.number,
          }),
        );
        return {
          projectId: input.project.id,
          projectTitle: input.project.title,
          workspaceRoot: input.project.workspaceRoot,
          repository,
          number: issue.number,
          title: issue.title,
          url: issue.url,
          author: issue.author,
          state: issue.state,
          stateReason: null,
          labels: issue.labels,
          assignees: issue.assignees,
          commentCount: issue.commentCount,
          createdAt: issue.createdAt,
          updatedAt: issue.updatedAt,
          closedAt: issue.closedAt,
          body: issue.body,
          // Comments stay in GitLab for this read-only view; the panel links there instead.
          comments: [],
          commentsTruncated: issue.commentCount > 0,
        } satisfies GitHubIssueDetail;
      });

    return { list, detail, invalidateProjects: projectCache.invalidateAll };
  });
