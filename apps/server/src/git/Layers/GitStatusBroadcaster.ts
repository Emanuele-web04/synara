import { realpathSync } from "node:fs";

import { Deferred, Effect, Layer, PubSub, Ref, Stream } from "effect";
import type {
  GitStatusLocalResult,
  GitStatusRemoteResult,
  GitStatusResult,
  GitStatusStreamEvent,
} from "@synara/contracts";
import { mergeGitStatusParts } from "@synara/shared/git";

import { GitCore } from "../Services/GitCore";
import { GitManager } from "../Services/GitManager";
import {
  GitStatusBroadcaster,
  type GitStatusBroadcasterShape,
} from "../Services/GitStatusBroadcaster";
import {
  canReuseCachedRemoteStatus,
  type CachedGitStatus,
  isCachedRemoteStatusFresh,
  makeCachedStatusValue,
  setCachedGitStatus,
  splitLocalStatus,
  splitLocalStatusDetails,
  splitRemoteStatus,
  splitRemoteStatusDetails,
} from "../gitStatusCache";

interface GitStatusChange {
  readonly cwd: string;
  readonly event: GitStatusStreamEvent;
}

function normalizeCwd(cwd: string): string {
  try {
    return realpathSync.native(cwd);
  } catch {
    return cwd;
  }
}

export const GitStatusBroadcasterLive = Layer.effect(
  GitStatusBroadcaster,
  Effect.gen(function* () {
    const gitCore = yield* GitCore;
    const gitManager = yield* GitManager;
    const changesPubSub = yield* Effect.acquireRelease(
      PubSub.unbounded<GitStatusChange>(),
      (pubsub) => PubSub.shutdown(pubsub),
    );
    const cacheRef = yield* Ref.make(new Map<string, CachedGitStatus>());
    const generationByCwd = new Map<string, number>();
    const currentGeneration = (cwd: string) => generationByCwd.get(cwd) ?? 0;
    const advanceGeneration = (cwd: string) => {
      const next = currentGeneration(cwd) + 1;
      generationByCwd.delete(cwd);
      generationByCwd.set(cwd, next);
      while (generationByCwd.size > 256) {
        const oldest = generationByCwd.keys().next().value;
        if (oldest === undefined) break;
        generationByCwd.delete(oldest);
      }
      return next;
    };
    type StatusFlightOutcome =
      | { readonly _tag: "settled"; readonly status: GitStatusResult }
      | { readonly _tag: "abandoned" };
    const ABANDONED_STATUS_FLIGHT: StatusFlightOutcome = { _tag: "abandoned" };
    const inFlightStatusByKey = new Map<string, Deferred.Deferred<StatusFlightOutcome, unknown>>();

    const singleFlightStatus = <E, R>(
      cwd: string,
      compute: (generation: number) => Effect.Effect<GitStatusResult, E, R>,
    ): Effect.Effect<GitStatusResult, E, R> =>
      Effect.suspend(() => {
        const generation = currentGeneration(cwd);
        const key = `${cwd}\0${generation}`;
        const existing = inFlightStatusByKey.get(key);
        if (existing) {
          return (Deferred.await(existing) as Effect.Effect<StatusFlightOutcome, E>).pipe(
            Effect.flatMap(
              (outcome): Effect.Effect<GitStatusResult, E, R> =>
                outcome._tag === "settled"
                  ? Effect.succeed(outcome.status)
                  : singleFlightStatus(cwd, compute),
            ),
          );
        }
        return Effect.gen(function* () {
          const deferred = yield* Deferred.make<StatusFlightOutcome, unknown>();
          inFlightStatusByKey.set(key, deferred);
          return yield* compute(generation).pipe(
            Effect.tap((status) => Deferred.succeed(deferred, { _tag: "settled", status })),
            Effect.tapError((error) => Deferred.fail(deferred, error)),
            Effect.ensuring(
              Effect.suspend(() => {
                if (inFlightStatusByKey.get(key) === deferred) {
                  inFlightStatusByKey.delete(key);
                }
                return Deferred.succeed(deferred, ABANDONED_STATUS_FLIGHT);
              }),
            ),
          );
        });
      });

    const getCachedStatus = (cwd: string) =>
      Ref.get(cacheRef).pipe(Effect.map((cache) => cache.get(cwd) ?? null));

    const updateCachedLocalStatus = (
      cwd: string,
      local: GitStatusLocalResult,
      options?: { readonly publish?: boolean; readonly generation?: number },
    ) =>
      Effect.gen(function* () {
        if (options?.generation !== undefined && currentGeneration(cwd) !== options.generation) {
          return local;
        }
        const nextLocal = makeCachedStatusValue(local);
        const shouldPublish = yield* Ref.modify(cacheRef, (cache) => {
          const previous = cache.get(cwd) ?? { local: null, remote: null };
          const nextCache = setCachedGitStatus(cache, cwd, { ...previous, local: nextLocal });
          return [previous.local?.fingerprint !== nextLocal.fingerprint, nextCache] as const;
        });

        if (options?.publish && shouldPublish) {
          yield* PubSub.publish(changesPubSub, {
            cwd,
            event: { _tag: "localUpdated", local },
          });
        }

        return local;
      });

    const updateCachedRemoteStatus = (
      cwd: string,
      remote: GitStatusRemoteResult | null,
      options?: { readonly publish?: boolean; readonly generation?: number },
    ) =>
      Effect.gen(function* () {
        if (options?.generation !== undefined && currentGeneration(cwd) !== options.generation) {
          return remote;
        }
        const nextRemote = makeCachedStatusValue(remote);
        const shouldPublish = yield* Ref.modify(cacheRef, (cache) => {
          const previous = cache.get(cwd) ?? { local: null, remote: null };
          const nextCache = setCachedGitStatus(cache, cwd, { ...previous, remote: nextRemote });
          return [previous.remote?.fingerprint !== nextRemote.fingerprint, nextCache] as const;
        });

        if (options?.publish && shouldPublish) {
          yield* PubSub.publish(changesPubSub, {
            cwd,
            event: { _tag: "remoteUpdated", remote },
          });
        }

        return remote;
      });

    const loadStatus = (
      cwd: string,
      options?: { readonly publish?: boolean; readonly generation?: number },
    ) =>
      Effect.gen(function* () {
        const status = yield* gitManager.status({ cwd });
        const local = yield* updateCachedLocalStatus(cwd, splitLocalStatus(status), options);
        const remote = yield* updateCachedRemoteStatus(cwd, splitRemoteStatus(status), options);
        return mergeGitStatusParts(local, remote) as GitStatusResult;
      });

    const getStatus: GitStatusBroadcasterShape["getStatus"] = (input) =>
      Effect.suspend(() => {
        const normalizedCwd = normalizeCwd(input.cwd);
        return singleFlightStatus(normalizedCwd, (generation) =>
          Effect.gen(function* () {
            const cached = yield* getCachedStatus(normalizedCwd);
            if (cached?.remote && isCachedRemoteStatusFresh({ cached })) {
              const details = yield* gitCore.statusDetails(normalizedCwd, {
                includeRemoteMetadata: false,
              });
              if (canReuseCachedRemoteStatus({ cached, details })) {
                const local = yield* updateCachedLocalStatus(
                  normalizedCwd,
                  splitLocalStatusDetails(details),
                  { generation },
                );
                const remote = splitRemoteStatusDetails(details, cached.remote.value);
                return mergeGitStatusParts(local, remote) as GitStatusResult;
              }
            }
            return yield* loadStatus(normalizedCwd, { generation });
          }),
        );
      });

    const refreshStatus: GitStatusBroadcasterShape["refreshStatus"] = (cwd) =>
      Effect.suspend(() => {
        const normalizedCwd = normalizeCwd(cwd);
        const generation = advanceGeneration(normalizedCwd);
        return loadStatus(normalizedCwd, { publish: true, generation });
      });

    const refreshLocalStatus: GitStatusBroadcasterShape["refreshLocalStatus"] = (cwd) =>
      refreshStatus(cwd).pipe(Effect.map(splitLocalStatus));

    const streamStatus: GitStatusBroadcasterShape["streamStatus"] = (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const normalizedCwd = normalizeCwd(input.cwd);
          const subscription = yield* PubSub.subscribe(changesPubSub);
          const status = yield* getStatus({ cwd: normalizedCwd });
          const snapshot: GitStatusStreamEvent = {
            _tag: "snapshot",
            local: splitLocalStatus(status),
            remote: splitRemoteStatus(status),
          };

          return Stream.concat(
            Stream.make(snapshot),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((change) => change.cwd === normalizedCwd),
              Stream.map((change) => change.event),
            ),
          );
        }),
      );

    return {
      getStatus,
      refreshLocalStatus,
      refreshStatus,
      streamStatus,
    } satisfies GitStatusBroadcasterShape;
  }),
);
