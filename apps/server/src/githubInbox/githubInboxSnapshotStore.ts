import type { GitHubInboxRateLimit, GitHubInboxSort, GitHubInboxState } from "@synara/contracts";
import { Effect, type Scope } from "effect";

import { GitHubCliError } from "../git/Errors";
import type {
  GitHubCliShape,
  GitHubGraphQlRateLimit,
  GitHubInboxIssue,
  GitHubInboxPullRequest,
  GitHubRepositoryInboxInvolvement,
  GitHubRepositoryInboxLists,
  GitHubRepositoryInboxSnapshot,
} from "../git/Services/GitHubCli";
import { makeKeyedSingleFlightCache } from "../pullRequests/KeyedSingleFlightCache";
import { isGlobalGitHubCliError } from "../pullRequests/projectRepositoryAccess";
import {
  GITHUB_INBOX_FORCE_REFRESH_COOLDOWN_MS,
  GITHUB_INBOX_MAX_PROBE_EXTENSION_MS,
  GITHUB_INBOX_RATE_LIMIT_FALLBACK_PAUSE_MS,
  GITHUB_INBOX_RATE_LIMIT_FLOOR,
  GITHUB_INBOX_SNAPSHOT_TTL_MS,
  githubInboxFailureBackoffMs,
  summarizeGitHubInboxError,
} from "./githubInbox.logic";

const MAX_STORED_SNAPSHOTS = 512;

export interface GitHubInboxSnapshotEntry {
  readonly snapshot: GitHubRepositoryInboxSnapshot;
  readonly etag: string | null;
  readonly fetchedAt: number;
  readonly validatedAt: number;
  readonly involvementError: GitHubCliError | null;
}

export type GitHubInboxSnapshotLoad =
  | { readonly _tag: "fresh"; readonly entry: GitHubInboxSnapshotEntry }
  | {
      readonly _tag: "stale";
      readonly entry: GitHubInboxSnapshotEntry | null;
      readonly error: GitHubCliError;
      readonly retryAt: number | null;
    };

export interface GitHubInboxSnapshotStore {
  readonly load: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly state: GitHubInboxState;
    readonly sort: GitHubInboxSort;
    readonly forceRefresh: boolean;
    readonly allowSetupFailure?: boolean;
  }) => Effect.Effect<GitHubInboxSnapshotLoad, GitHubCliError>;
  readonly invalidateRepository: (repository: string) => Effect.Effect<void>;
  readonly rateLimit: () => GitHubInboxRateLimit | null;
}

function snapshotKey(repository: string, state: GitHubInboxState, sort: GitHubInboxSort): string {
  return `${repository.trim().toLowerCase()}\u0000${state}\u0000${sort}`;
}

function lowerRemaining(
  left: GitHubGraphQlRateLimit | null,
  right: GitHubGraphQlRateLimit | null,
): GitHubGraphQlRateLimit | null {
  if (!left || !right) return left ?? right;
  return right.remaining < left.remaining ? right : left;
}

export function mergeRepositoryInbox(
  lists: GitHubRepositoryInboxLists,
  involvement: GitHubRepositoryInboxInvolvement | null,
): GitHubRepositoryInboxSnapshot {
  if (!involvement) return { ...lists, involvedNumbers: [] };
  const present = new Set<number>();
  for (const item of lists.pullRequests) present.add(item.number);
  for (const item of lists.issues) present.add(item.number);
  const pullRequests: GitHubInboxPullRequest[] = [...lists.pullRequests];
  const issues: GitHubInboxIssue[] = [...lists.issues];
  for (const remote of involvement.items) {
    if (present.has(remote.item.number)) continue;
    present.add(remote.item.number);
    if (remote.kind === "pullRequest") pullRequests.push(remote.item);
    else issues.push(remote.item);
  }
  return {
    ...lists,
    pullRequests,
    issues,
    involvedNumbers: involvement.involvedNumbers,
    rateLimit: lowerRemaining(lists.rateLimit, involvement.rateLimit),
  };
}

export const makeGitHubInboxSnapshotStore = (dependencies: {
  readonly github: GitHubCliShape;
  readonly withGitHubRead: GitHubCliShape["withRead"];
  readonly now?: () => number;
}): Effect.Effect<GitHubInboxSnapshotStore, never, Scope.Scope> =>
  Effect.gen(function* () {
    const now = dependencies.now ?? Date.now;
    const entries = new Map<string, GitHubInboxSnapshotEntry>();
    // Bumped by invalidation so a read that started earlier cannot store its result.
    const generations = new Map<string, number>();
    const fullReadRequired = new Set<string>();
    const failures = new Map<
      string,
      { readonly count: number; readonly retryAt: number; readonly error: GitHubCliError }
    >();
    let latestRateLimit: { readonly remaining: number; readonly resetAt: number } | null = null;
    let pausedUntil = 0;

    const inFlight = yield* makeKeyedSingleFlightCache<GitHubInboxSnapshotEntry, GitHubCliError>({
      maxEntries: MAX_STORED_SNAPSHOTS,
      ttlMs: 0,
    });

    const isCurrentGeneration = (key: string, generation: number) =>
      (generations.get(key) ?? 0) === generation;

    const store = (key: string, generation: number, entry: GitHubInboxSnapshotEntry) => {
      if (!isCurrentGeneration(key, generation)) return;
      entries.delete(key);
      entries.set(key, entry);
      fullReadRequired.delete(key);
      while (entries.size > MAX_STORED_SNAPSHOTS) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    };

    const recordRateLimit = (snapshot: GitHubRepositoryInboxSnapshot) => {
      const rateLimit = snapshot.rateLimit;
      const resetAt = rateLimit ? Date.parse(rateLimit.resetAt) : Number.NaN;
      if (!rateLimit || !Number.isFinite(resetAt)) return;
      latestRateLimit = { remaining: rateLimit.remaining, resetAt };
      if (rateLimit.remaining < GITHUB_INBOX_RATE_LIMIT_FLOOR) {
        pausedUntil = Math.max(pausedUntil, resetAt);
      }
    };

    const pauseAfterRateLimitError = (at: number) => {
      const knownReset =
        latestRateLimit &&
        latestRateLimit.resetAt > at &&
        latestRateLimit.remaining < GITHUB_INBOX_RATE_LIMIT_FLOOR
          ? latestRateLimit.resetAt
          : null;
      pausedUntil = Math.max(
        pausedUntil,
        knownReset ?? at + GITHUB_INBOX_RATE_LIMIT_FALLBACK_PAUSE_MS,
      );
      return pausedUntil;
    };

    const readInvolvement = (input: {
      readonly cwd: string;
      readonly repository: string;
      readonly state: GitHubInboxState;
      readonly sort: GitHubInboxSort;
    }) =>
      dependencies
        .withGitHubRead(
          dependencies.github.listRepositoryInboxInvolvement({
            cwd: input.cwd,
            repository: input.repository,
            state: input.state,
            sort: input.sort,
          }),
        )
        .pipe(
          Effect.map((involvement) => ({ involvement, error: null })),
          Effect.catch((error) =>
            isGlobalGitHubCliError(error)
              ? Effect.fail(error)
              : Effect.succeed({
                  involvement: null,
                  error: new GitHubCliError({
                    operation: "listRepositoryInboxInvolvement",
                    detail: `Older items involving you could not be loaded: ${summarizeGitHubInboxError(error)}`,
                    reason: error.reason,
                  }),
                }),
          ),
        );

    const read = (input: {
      readonly key: string;
      readonly generation: number;
      readonly cwd: string;
      readonly repository: string;
      readonly state: GitHubInboxState;
      readonly sort: GitHubInboxSort;
      readonly skipProbe: boolean;
    }) =>
      Effect.gen(function* () {
        const previous = entries.get(input.key);
        const startedAt = now();
        const canProbe =
          !input.skipProbe &&
          !fullReadRequired.has(input.key) &&
          previous?.etag != null &&
          startedAt - previous.fetchedAt < GITHUB_INBOX_MAX_PROBE_EXTENSION_MS;

        const probe = yield* dependencies
          .withGitHubRead(
            dependencies.github.probeRepositoryInboxChanges({
              cwd: input.cwd,
              repository: input.repository,
              etag: canProbe ? (previous?.etag ?? null) : null,
            }),
          )
          .pipe(
            Effect.catch((error) =>
              error.reason === "rate-limited" || isGlobalGitHubCliError(error)
                ? Effect.fail(error)
                : Effect.succeed({ changed: true as const, etag: null }),
            ),
          );
        if (!probe.changed && previous) {
          const extended = { ...previous, validatedAt: now() };
          store(input.key, input.generation, extended);
          return extended;
        }

        const [lists, involved] = yield* Effect.all(
          [
            dependencies.withGitHubRead(
              dependencies.github.listRepositoryInbox({
                cwd: input.cwd,
                repository: input.repository,
                state: input.state,
                sort: input.sort,
              }),
            ),
            readInvolvement(input),
          ],
          { concurrency: 2 },
        );
        const snapshot = mergeRepositoryInbox(lists, involved.involvement);
        recordRateLimit(snapshot);
        const readAt = now();
        const entry: GitHubInboxSnapshotEntry = {
          snapshot,
          etag: probe.changed && involved.error === null ? probe.etag : null,
          fetchedAt: readAt,
          validatedAt: readAt,
          involvementError: involved.error,
        };
        store(input.key, input.generation, entry);
        return entry;
      });

    const staleAfterFailure = (
      key: string,
      generation: number,
      entry: GitHubInboxSnapshotEntry | null,
      error: GitHubCliError,
    ): GitHubInboxSnapshotLoad => {
      const failedAt = now();
      if (error.reason === "rate-limited") {
        return { _tag: "stale", entry, error, retryAt: pauseAfterRateLimitError(failedAt) };
      }
      // Existing waiters may finish after invalidation, but their failure must not replace the newer generation's backoff.
      if (!isCurrentGeneration(key, generation)) {
        return { _tag: "stale", entry, error, retryAt: null };
      }
      const count = (failures.get(key)?.count ?? 0) + 1;
      const retryAt = failedAt + githubInboxFailureBackoffMs(count);
      failures.set(key, { count, retryAt, error });
      return { _tag: "stale", entry, error, retryAt };
    };

    const load: GitHubInboxSnapshotStore["load"] = (input) =>
      Effect.gen(function* () {
        const key = snapshotKey(input.repository, input.state, input.sort);
        const startedAt = now();
        const existing = entries.get(key) ?? null;
        const forceRefresh =
          input.forceRefresh &&
          !(
            existing &&
            existing.involvementError === null &&
            !fullReadRequired.has(key) &&
            startedAt - existing.fetchedAt < GITHUB_INBOX_FORCE_REFRESH_COOLDOWN_MS
          );
        const generation = (generations.get(key) ?? 0) + (forceRefresh ? 1 : 0);
        if (forceRefresh) {
          generations.set(key, generation);
          failures.delete(key);
          yield* inFlight.invalidate(key);
        }

        if (
          !forceRefresh &&
          existing &&
          existing.involvementError === null &&
          !fullReadRequired.has(key) &&
          startedAt - existing.validatedAt < GITHUB_INBOX_SNAPSHOT_TTL_MS
        ) {
          return { _tag: "fresh", entry: existing } as const;
        }

        const failure = failures.get(key);
        if (!forceRefresh && failure && failure.retryAt > startedAt) {
          return {
            _tag: "stale",
            entry: existing,
            error: failure.error,
            retryAt: failure.retryAt,
          } as const;
        }
        if (pausedUntil > startedAt) {
          return {
            _tag: "stale",
            entry: existing,
            error: new GitHubCliError({
              operation: "listRepositoryInbox",
              detail: "GitHub rate limit is nearly exhausted; waiting for it to reset.",
              reason: "rate-limited",
            }),
            retryAt: pausedUntil,
          } as const;
        }

        return yield* inFlight
          .get(
            key,
            read({
              key,
              generation,
              cwd: input.cwd,
              repository: input.repository,
              state: input.state,
              sort: input.sort,
              skipProbe: forceRefresh,
            }),
          )
          .pipe(
            Effect.map((entry): GitHubInboxSnapshotLoad => {
              if (entry.involvementError) {
                return staleAfterFailure(key, generation, entry, entry.involvementError);
              }
              if (isCurrentGeneration(key, generation)) failures.delete(key);
              return { _tag: "fresh", entry };
            }),
            Effect.catch((error): Effect.Effect<GitHubInboxSnapshotLoad, GitHubCliError> => {
              if (isGlobalGitHubCliError(error)) {
                if (!input.allowSetupFailure) return Effect.fail(error);
                return Effect.succeed({
                  _tag: "stale",
                  entry: entries.get(key) ?? null,
                  error,
                  retryAt: null,
                });
              }
              return Effect.succeed(
                staleAfterFailure(key, generation, entries.get(key) ?? null, error),
              );
            }),
          );
      });

    const invalidateRepository: GitHubInboxSnapshotStore["invalidateRepository"] = (repository) =>
      Effect.gen(function* () {
        for (const state of ["open", "closed"] as const) {
          for (const sort of ["created", "updated"] as const) {
            const key = snapshotKey(repository, state, sort);
            generations.set(key, (generations.get(key) ?? 0) + 1);
            fullReadRequired.add(key);
            yield* inFlight.invalidate(key);
          }
        }
      });

    return {
      load,
      invalidateRepository,
      rateLimit: () =>
        latestRateLimit
          ? {
              remaining: latestRateLimit.remaining,
              resetAt: new Date(latestRateLimit.resetAt).toISOString(),
            }
          : null,
    } satisfies GitHubInboxSnapshotStore;
  });
