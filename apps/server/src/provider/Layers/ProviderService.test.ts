// FILE: ProviderService.test.ts
// Purpose: Verifies cross-provider routing, persistence, recovery, and runtime lifecycle behavior.
// Layer: Provider service integration tests
// Depends on: ProviderServiceLive with in-memory adapter and SQLite fakes.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

import type {
  ModelSelection,
  ProviderApprovalDecision,
  ProviderForkThreadResult,
  ProviderRuntimeEvent,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderStartReviewInput,
  ProviderSteerTurnInput,
  ProviderTurnStartResult,
} from "@synara/contracts";
import {
  ApprovalRequestId,
  EventId,
  type ProviderInstanceId,
  type ServerSettings,
  type ProviderKind,
  ProviderSessionStartInput,
  RuntimeItemId,
  RuntimeTaskId,
  RuntimeRequestId,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { it, assert, vi } from "@effect/vitest";
import { afterAll, beforeAll } from "vitest";
import { assertFailure } from "@effect/vitest/utils";

import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  PubSub,
  Ref,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import * as Scheduler from "effect/Scheduler";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import {
  buildCodexProcessEnv,
  isCodexSharedContinuationStatePrepared,
  prepareCodexHomeOverlay,
  readCodexSharedContinuationGeneration,
} from "../../codexProcessEnv.ts";

import {
  ProviderAdapterProcessError,
  ProviderAdapterValidationError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderSessionDirectoryPersistenceError,
  ProviderUnsupportedError,
  ProviderValidationError,
  type ProviderAdapterError,
} from "../Errors.ts";
import type {
  ProviderAdapterForkThreadInput,
  ProviderAdapterSessionStartInput,
  ProviderAdapterShape,
} from "../Services/ProviderAdapter.ts";
import { ProviderAdapterRegistry } from "../Services/ProviderAdapterRegistry.ts";
import { AntigravityAdapter } from "../Services/AntigravityAdapter.ts";
import { ClaudeAdapter } from "../Services/ClaudeAdapter.ts";
import { CodexAdapter } from "../Services/CodexAdapter.ts";
import { CursorAdapter } from "../Services/CursorAdapter.ts";
import { DevinAdapter } from "../Services/DevinAdapter.ts";
import { DroidAdapter } from "../Services/DroidAdapter.ts";
import { GrokAdapter } from "../Services/GrokAdapter.ts";
import { OpenCodeAdapter } from "../Services/OpenCodeAdapter.ts";
import { OmpAdapter } from "../Services/OmpAdapter.ts";
import { PiAdapter } from "../Services/PiAdapter.ts";
import { ProviderAdapterRegistryLive } from "./ProviderAdapterRegistry.ts";
import { ProviderService } from "../Services/ProviderService.ts";
import {
  ProviderSessionDirectory,
  type ProviderSessionDirectoryShape,
} from "../Services/ProviderSessionDirectory.ts";
import { makeKeyedLock } from "../keyedLock.ts";
import {
  credentialsFingerprintForProvider,
  makeProviderServiceLive as makeProviderServiceLiveBase,
  PROVIDER_RUNTIME_QUARANTINE_CAUSE_MAX_BYTES,
  summarizeProviderRuntimeQuarantineCause,
} from "./ProviderService.ts";
import { ProviderSessionDirectoryLive } from "./ProviderSessionDirectory.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ServerSecretStore } from "../../auth/Services/ServerSecretStore.ts";
import { ProviderSessionRuntimeRepositoryLive } from "../../persistence/Layers/ProviderSessionRuntime.ts";
import { ProviderSessionRuntimeRepository } from "../../persistence/Services/ProviderSessionRuntime.ts";
import { ProviderRuntimeEventRepositoryLive } from "../../persistence/Layers/ProviderRuntimeEvents.ts";
import { ProviderRuntimeEventRepository } from "../../persistence/Services/ProviderRuntimeEvents.ts";
import {
  makeSqlitePersistenceLive,
  SqlitePersistenceMemory,
} from "../../persistence/Layers/Sqlite.ts";
import { AGENT_GATEWAY_TURN_AUTHORITY_RETIRED } from "../../agentGateway/sessionLease.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { PersistenceSqlError } from "../../persistence/Errors.ts";
import { OrchestrationEventDeliveryRepositoryLive } from "../../persistence/Layers/OrchestrationEventDeliveries.ts";
import {
  OrchestrationEventDeliveryRepository,
  PROVIDER_COMMAND_REACTOR_CONSUMER,
} from "../../persistence/Services/OrchestrationEventDeliveries.ts";

// The fake adapter never prepares Codex storage. Give lifecycle tests real
// continuation metadata without reading or writing the developer's Codex home.
let defaultCodexFixtureRoot: string | undefined;
const previousCodexHome = process.env.CODEX_HOME;
const previousSynaraHome = process.env.SYNARA_HOME;
beforeAll(async () => {
  defaultCodexFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-default-"));
  const codexHome = path.join(defaultCodexFixtureRoot, "codex");
  const synaraHome = path.join(defaultCodexFixtureRoot, "synara");
  fs.mkdirSync(codexHome);
  fs.writeFileSync(path.join(codexHome, "config.toml"), "", "utf8");
  await buildCodexProcessEnv({
    env: { ...process.env, CODEX_HOME: codexHome, SYNARA_HOME: synaraHome },
  });
  process.env.CODEX_HOME = codexHome;
  process.env.SYNARA_HOME = synaraHome;
});
afterAll(() => {
  if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = previousCodexHome;
  if (previousSynaraHome === undefined) delete process.env.SYNARA_HOME;
  else process.env.SYNARA_HOME = previousSynaraHome;
  if (defaultCodexFixtureRoot) fs.rmSync(defaultCodexFixtureRoot, { recursive: true, force: true });
});

const asRequestId = (value: string): ApprovalRequestId => ApprovalRequestId.makeUnsafe(value);
const asEventId = (value: string): EventId => EventId.makeUnsafe(value);
const asProviderInstanceId = (value: string): ProviderInstanceId => value as ProviderInstanceId;
const asThreadId = (value: string): ThreadId => ThreadId.makeUnsafe(value);
const asTurnId = (value: string): TurnId => TurnId.makeUnsafe(value);

async function makeSharedCodexContinuationFixture(
  accountIds: readonly string[],
  preparedAccountIds: readonly string[] = accountIds,
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-continuation-"));
  const homePath = path.join(root, "codex-home");
  const runtimeHomePath = path.join(root, "synara-runtime");
  const environment = { SYNARA_HOME: runtimeHomePath };
  const instanceEnvironment = [{ name: "SYNARA_HOME", value: runtimeHomePath, sensitive: false }];
  fs.mkdirSync(homePath, { recursive: true });
  fs.writeFileSync(path.join(homePath, "config.toml"), "", "utf8");
  const shadowHomePaths = new Map<string, string>();
  const preparedAccounts = new Set(preparedAccountIds);
  for (const accountId of accountIds) {
    const shadowHomePath = path.join(root, `codex-shadow-${accountId}`);
    fs.mkdirSync(shadowHomePath, { recursive: true });
    fs.writeFileSync(path.join(shadowHomePath, "auth.json"), JSON.stringify({ accountId }), "utf8");
    shadowHomePaths.set(accountId, shadowHomePath);
    if (preparedAccounts.has(accountId)) {
      await buildCodexProcessEnv({
        env: { ...process.env, ...environment },
        homePath,
        shadowHomePath,
        accountId,
      });
    }
  }
  return {
    root,
    homePath,
    environment,
    instanceEnvironment,
    shadowHomePath: (accountId: string) => shadowHomePaths.get(accountId)!,
  };
}

function providerInstanceForSharedCodexFixture(
  fixture: Awaited<ReturnType<typeof makeSharedCodexContinuationFixture>>,
  accountId: string,
) {
  return {
    driver: "codex" as const,
    environment: fixture.instanceEnvironment,
    config: {
      homePath: fixture.homePath,
      shadowHomePath: fixture.shadowHomePath(accountId),
      accountId,
    },
  };
}

function requireSharedCodexFixtureGeneration(
  fixture: Awaited<ReturnType<typeof makeSharedCodexContinuationFixture>>,
  accountId: string,
): string {
  const generation = readCodexSharedContinuationGeneration({
    env: { ...process.env, ...fixture.environment },
    homePath: fixture.homePath,
    shadowHomePath: fixture.shadowHomePath(accountId),
    accountId,
  });
  if (!generation) {
    assert.fail(`Expected prepared Codex continuation generation for '${accountId}'`);
  }
  return generation;
}

const providerServiceSecretBytes = new Map<string, Uint8Array>();
const ProviderServiceTestSecretStoreLayer = Layer.succeed(ServerSecretStore, {
  get: (name) => Effect.succeed(providerServiceSecretBytes.get(name) ?? null),
  set: (name, value) =>
    Effect.sync(() => {
      providerServiceSecretBytes.set(name, Uint8Array.from(value));
    }),
  getOrCreateRandom: (name, bytes) =>
    Effect.sync(() => {
      const existing = providerServiceSecretBytes.get(name);
      if (existing) return existing;
      const generated = Uint8Array.from({ length: bytes }, (_, index) => (index * 17 + 23) % 256);
      providerServiceSecretBytes.set(name, generated);
      return generated;
    }),
  remove: (name) =>
    Effect.sync(() => {
      providerServiceSecretBytes.delete(name);
    }),
});
const makeProviderServiceLive = (options?: Parameters<typeof makeProviderServiceLiveBase>[0]) =>
  makeProviderServiceLiveBase(options).pipe(Layer.provide(ProviderServiceTestSecretStoreLayer));

// Builds a ProviderService over a registry that exposes only the given adapters,
// sharing an optional directory layer so a second service can "restart" over it.
const makeSingleAdapterServiceLayers = <RIn = never>(
  adapters: ReadonlyArray<ReturnType<typeof makeFakeCodexAdapter>["adapter"]>,
  options?: {
    readonly directoryLayer?: Layer.Layer<ProviderSessionDirectory, unknown, RIn>;
    readonly settingsLayer?: ReturnType<typeof ServerSettingsService.layerTest>;
  },
) => {
  const registry: typeof ProviderAdapterRegistry.Service = {
    getByProvider: (provider) => {
      const adapter = adapters.find((candidate) => candidate.provider === provider);
      return adapter
        ? Effect.succeed(adapter)
        : Effect.fail(new ProviderUnsupportedError({ provider }));
    },
    listProviders: () => Effect.succeed(adapters.map((adapter) => adapter.provider)),
  };
  const directoryLayer =
    options?.directoryLayer ??
    ProviderSessionDirectoryLive.pipe(
      Layer.provide(
        ProviderSessionRuntimeRepositoryLive.pipe(Layer.provide(SqlitePersistenceMemory)),
      ),
    );
  const serviceLayer = makeProviderServiceLive().pipe(
    Layer.provide(Layer.succeed(ProviderAdapterRegistry, registry)),
    Layer.provide(directoryLayer),
    Layer.provide(options?.settingsLayer ?? ServerSettingsService.layerTest()),
    Layer.provide(NodeServices.layer),
  );
  return { directoryLayer, serviceLayer, layer: Layer.merge(serviceLayer, directoryLayer) };
};

type LegacyProviderRuntimeEvent = {
  readonly type: string;
  readonly eventId: EventId;
  readonly provider: ProviderRuntimeEvent["provider"];
  readonly createdAt: string;
  readonly threadId: ThreadId;
  readonly turnId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly payload?: unknown | undefined;
  readonly [key: string]: unknown;
};

type ReleaseListSessions = (sessions: ReadonlyArray<ProviderSession>) => void;

it("bounds durable quarantine cause details while preserving diagnostics", () => {
  const cause = "💥 failure ".repeat(PROVIDER_RUNTIME_QUARANTINE_CAUSE_MAX_BYTES);
  const summary = summarizeProviderRuntimeQuarantineCause(cause);

  assert.equal(summary.causeTruncated, true);
  assert.equal(summary.causeOriginalBytes, Buffer.byteLength(cause, "utf8"));
  assert.equal(summary.causeSha256?.length, 64);
  assert.ok(
    Buffer.byteLength(summary.cause, "utf8") <= PROVIDER_RUNTIME_QUARANTINE_CAUSE_MAX_BYTES,
  );
  assert.equal(summary.cause.includes("\uFFFD"), false);
});

it("keys provider credential fingerprints instead of persisting a raw secret hash", () => {
  const options = {
    opencode: {
      environment: { OPENCODE_API_KEY: "opencode-env-secret" },
      serverPassword: "opencode-password",
    },
  };
  const key = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
  const otherKey = Uint8Array.from({ length: 32 }, (_, index) => index + 2);
  const rawSecretFingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        environment: [["OPENCODE_API_KEY", "opencode-env-secret"]],
        serverPassword: "opencode-password",
      }),
    )
    .digest("hex");

  const fingerprint = credentialsFingerprintForProvider("opencode", options, key);
  assert.equal(typeof fingerprint, "string");
  assert.notEqual(fingerprint, rawSecretFingerprint);
  assert.equal(fingerprint, credentialsFingerprintForProvider("opencode", options, key));
  assert.notEqual(fingerprint, credentialsFingerprintForProvider("opencode", options, otherKey));
});

// Converts deferred listSessions callbacks into typed release handles for race tests.
function requireReleaseListSessions(release: ReleaseListSessions | undefined): ReleaseListSessions {
  if (typeof release !== "function") {
    assert.fail("Expected listSessions release callback");
  }
  return release;
}

const holdAdapterCall = () => {
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();
  return {
    block: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
    started: Deferred.await(entered),
    resume: Deferred.succeed(release, undefined),
  };
};

function withoutResumeCursor(session: ProviderSession): ProviderSession {
  const { resumeCursor: _omittedResumeCursor, ...rest } = session;
  return rest;
}

function makeSession(
  threadId: ThreadId,
  provider: ProviderKind,
  resumeCursor: unknown,
): ProviderSession {
  const now = new Date().toISOString();
  return {
    provider,
    status: "ready",
    runtimeMode: "full-access",
    threadId,
    resumeCursor,
    cwd: process.cwd(),
    createdAt: now,
    updatedAt: now,
  };
}

function asRuntimePayloadRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function makeFakeCodexAdapter(
  provider: ProviderKind = "codex",
  options?: {
    readonly conversationRollback?: "native" | "restart-session";
    readonly runtimeEventDelivery?: "fresh-ids-once";
    readonly runtimeEventCapacity?: number;
    readonly didResumeSession?: NonNullable<
      ProviderAdapterShape<ProviderAdapterError>["didResumeSession"]
    >;
  },
) {
  const sessions = new Map<ThreadId, ProviderSession>();
  // Retained-stopped sessions stay registered: the faithful fake models the
  // production state where an interrupted stop marked the context stopped but
  // never reached the map deletion.
  const stoppedSessions = new Set<ThreadId>();
  const runtimeEventPubSub = Effect.runSync(
    options?.runtimeEventCapacity === undefined
      ? PubSub.unbounded<ProviderRuntimeEvent>()
      : PubSub.bounded<ProviderRuntimeEvent>(options.runtimeEventCapacity),
  );

  const startSession = vi.fn(
    (
      input: ProviderAdapterSessionStartInput,
    ): Effect.Effect<ProviderSession, ProviderAdapterError> =>
      Effect.sync(() => {
        const now = new Date().toISOString();
        const session: ProviderSession = {
          provider,
          status: "ready",
          runtimeMode: input.runtimeMode,
          threadId: input.threadId,
          ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
          resumeCursor: input.resumeCursor ?? { opaque: `resume-${String(input.threadId)}` },
          cwd: input.cwd ?? process.cwd(),
          createdAt: now,
          updatedAt: now,
        };
        sessions.set(session.threadId, session);
        stoppedSessions.delete(session.threadId);
        return session;
      }),
  );

  const sendTurn = vi.fn(
    (
      input: ProviderSendTurnInput,
    ): Effect.Effect<ProviderTurnStartResult, ProviderAdapterError> => {
      if (!sessions.has(input.threadId)) {
        return Effect.fail(
          new ProviderAdapterSessionNotFoundError({
            provider,
            threadId: input.threadId,
          }),
        );
      }
      if (stoppedSessions.has(input.threadId)) {
        return Effect.fail(
          new ProviderAdapterSessionClosedError({
            provider,
            threadId: input.threadId,
          }),
        );
      }

      return Effect.succeed({
        threadId: input.threadId,
        turnId: TurnId.makeUnsafe(`turn-${String(input.threadId)}`),
      });
    },
  );

  const steerTurn = vi.fn(
    (input: ProviderSteerTurnInput): Effect.Effect<ProviderTurnStartResult, ProviderAdapterError> =>
      Effect.succeed({
        threadId: input.threadId,
        turnId: TurnId.makeUnsafe(`steer-${String(input.threadId)}`),
      }),
  );

  const startReview = vi.fn(
    (
      input: ProviderStartReviewInput,
    ): Effect.Effect<ProviderTurnStartResult, ProviderAdapterError> =>
      Effect.succeed({
        threadId: input.threadId,
        turnId: TurnId.makeUnsafe(`review-${String(input.threadId)}`),
      }),
  );

  const interruptTurn = vi.fn(
    (
      _threadId: ThreadId,
      _turnId?: TurnId,
      _providerThreadId?: string,
    ): Effect.Effect<void, ProviderAdapterError> => Effect.void,
  );

  const respondToRequest = vi.fn(
    (
      _threadId: ThreadId,
      _requestId: string,
      _decision: ProviderApprovalDecision,
    ): Effect.Effect<void, ProviderAdapterError> => Effect.void,
  );

  const respondToUserInput = vi.fn(
    (
      _threadId: ThreadId,
      _requestId: string,
      _answers: Record<string, unknown>,
    ): Effect.Effect<void, ProviderAdapterError> => Effect.void,
  );

  const stopSession = vi.fn(
    (threadId: ThreadId): Effect.Effect<void, ProviderAdapterError> =>
      Effect.sync(() => {
        sessions.delete(threadId);
        stoppedSessions.delete(threadId);
      }),
  );
  const renewAgentGatewayCredential = vi.fn((_threadId: ThreadId) => Effect.succeed(false));
  const agentGatewayCredentialRetired = vi.fn((_threadId: ThreadId) => Effect.succeed(false));

  const listSessions = vi.fn(
    (): Effect.Effect<ReadonlyArray<ProviderSession>> =>
      Effect.sync(() => Array.from(sessions.values())),
  );

  const hasSession = vi.fn(
    (threadId: ThreadId): Effect.Effect<boolean> =>
      Effect.succeed(sessions.has(threadId) && !stoppedSessions.has(threadId)),
  );

  const readThread = vi.fn(
    (
      threadId: ThreadId,
    ): Effect.Effect<
      {
        threadId: ThreadId;
        turns: ReadonlyArray<{ id: TurnId; items: readonly [] }>;
      },
      ProviderAdapterError
    > =>
      Effect.succeed({
        threadId,
        turns: [{ id: asTurnId("turn-1"), items: [] }],
      }),
  );

  const rollbackThread = vi.fn(
    (
      threadId: ThreadId,
      _numTurns: number,
    ): Effect.Effect<{ threadId: ThreadId; turns: readonly [] }, ProviderAdapterError> =>
      Effect.succeed({ threadId, turns: [] }),
  );

  const compactThread = vi.fn(
    (_threadId: ThreadId): Effect.Effect<void, ProviderAdapterError> => Effect.void,
  );

  const forkThread = vi.fn(
    (
      input: ProviderAdapterForkThreadInput,
    ): Effect.Effect<ProviderForkThreadResult, ProviderAdapterError> =>
      Effect.succeed({
        threadId: input.threadId,
        resumeCursor: { opaque: `fork-${String(input.threadId)}` },
      }),
  );

  const stopAll = vi.fn(
    (): Effect.Effect<void, ProviderAdapterError> =>
      Effect.sync(() => {
        sessions.clear();
        stoppedSessions.clear();
      }),
  );

  const prepareSessionReplacement = vi.fn<
    NonNullable<ProviderAdapterShape<ProviderAdapterError>["prepareSessionReplacement"]>
  >(() => Effect.succeed(undefined));
  const adapter: ProviderAdapterShape<ProviderAdapterError> = {
    provider,
    capabilities: {
      sessionModelSwitch: "in-session",
      supportsTurnSteering: true,
      ...(options?.conversationRollback
        ? { conversationRollback: options.conversationRollback }
        : {}),
    },
    startSession,
    ...(provider === "claudeAgent" ? { prepareSessionReplacement } : {}),
    ...(options?.didResumeSession ? { didResumeSession: options.didResumeSession } : {}),
    ...(options?.runtimeEventDelivery
      ? { runtimeEventDelivery: options.runtimeEventDelivery }
      : {}),
    sendTurn,
    steerTurn,
    startReview,
    interruptTurn,
    respondToRequest,
    respondToUserInput,
    stopSession,
    renewAgentGatewayCredential,
    agentGatewayCredentialRetired,
    listSessions,
    hasSession,
    ...(provider === "pi" || provider === "antigravity"
      ? { hasRetainedSession: (threadId: ThreadId) => Effect.sync(() => sessions.has(threadId)) }
      : {}),
    readThread,
    rollbackThread,
    compactThread,
    forkThread,
    stopAll,
    streamEvents: Stream.fromPubSub(runtimeEventPubSub),
  };

  const publish = (event: LegacyProviderRuntimeEvent) =>
    PubSub.publish(runtimeEventPubSub, event as unknown as ProviderRuntimeEvent);
  const emit = (event: LegacyProviderRuntimeEvent): void => {
    Effect.runSync(publish(event));
  };

  const waitForRuntimeSubscribers = (count = 1): Effect.Effect<void> =>
    waitUntil(
      () => runtimeEventPubSub.subscribers.size >= count,
      500,
      20,
      `${provider} runtime event subscriber`,
    );

  const updateSession = (
    threadId: ThreadId,
    update: (session: ProviderSession) => ProviderSession,
  ): void => {
    const existing = sessions.get(threadId);
    if (!existing) {
      return;
    }
    sessions.set(threadId, update(existing));
  };

  return {
    adapter,
    prepareSessionReplacement,
    emit,
    publish,
    waitForRuntimeSubscribers,
    updateSession,
    startSession,
    sendTurn,
    steerTurn,
    startReview,
    interruptTurn,
    respondToRequest,
    respondToUserInput,
    stopSession,
    renewAgentGatewayCredential,
    agentGatewayCredentialRetired,
    listSessions,
    hasSession,
    readThread,
    rollbackThread,
    compactThread,
    forkThread,
    stopAll,
    retainStopped: (threadId: ThreadId): void => {
      if (sessions.has(threadId)) {
        stoppedSessions.add(threadId);
      }
    },
  };
}

const sleep = (ms: number) =>
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

const waitUntil = (
  predicate: () => boolean,
  timeoutMs = 500,
  intervalMs = 20,
  description = "condition",
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs;
    while (!predicate() && Date.now() < deadline) {
      yield* sleep(intervalMs);
    }
    if (!predicate()) {
      assert.fail(`Timed out waiting for ${description}`);
    }
  });

const waitUntilEffect = <E = never, R = never>(
  predicate: () => Effect.Effect<boolean, E, R>,
  timeoutMs = 500,
  intervalMs = 20,
  description = "condition",
): Effect.Effect<void, E, R> =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs;
    let matched = yield* predicate();
    while (!matched && Date.now() < deadline) {
      yield* sleep(intervalMs);
      matched = yield* predicate();
    }
    if (!matched) {
      assert.fail(`Timed out waiting for ${description}`);
    }
  });

function makeProviderServiceLayer(
  options?: Parameters<typeof makeProviderServiceLive>[0],
  providers?: {
    readonly freshRuntimeEventDelivery?: boolean;
    readonly antigravityEventCapacity?: number;
    readonly includeRestartRollbackDroid?: boolean;
    readonly includeOpenCode?: boolean;
    readonly codexDidResumeSession?: NonNullable<
      ProviderAdapterShape<ProviderAdapterError>["didResumeSession"]
    >;
    readonly providerInstances?: Parameters<
      typeof ServerSettingsService.layerTest
    >[0] extends infer Settings
      ? Settings extends { readonly providerInstances?: infer Instances }
        ? Instances
        : never
      : never;
  },
) {
  const codex = makeFakeCodexAdapter("codex", {
    ...(providers?.freshRuntimeEventDelivery
      ? { runtimeEventDelivery: "fresh-ids-once" as const }
      : {}),
    ...(providers?.codexDidResumeSession
      ? { didResumeSession: providers.codexDidResumeSession }
      : {}),
  });
  const claude = makeFakeCodexAdapter("claudeAgent");
  const antigravity = makeFakeCodexAdapter(
    "antigravity",
    providers?.antigravityEventCapacity === undefined
      ? undefined
      : { runtimeEventCapacity: providers.antigravityEventCapacity },
  );
  const droid = makeFakeCodexAdapter("droid", { conversationRollback: "restart-session" });
  const openCode = makeFakeCodexAdapter("opencode");
  const registry: typeof ProviderAdapterRegistry.Service = {
    getByProvider: (provider) =>
      provider === "codex"
        ? Effect.succeed(codex.adapter)
        : provider === "claudeAgent"
          ? Effect.succeed(claude.adapter)
          : provider === "antigravity"
            ? Effect.succeed(antigravity.adapter)
            : provider === "droid" && providers?.includeRestartRollbackDroid === true
              ? Effect.succeed(droid.adapter)
              : provider === "opencode" && providers?.includeOpenCode === true
                ? Effect.succeed(openCode.adapter)
                : Effect.fail(new ProviderUnsupportedError({ provider })),
    listProviders: () =>
      Effect.succeed([
        "codex",
        "claudeAgent",
        "antigravity",
        ...(providers?.includeRestartRollbackDroid === true ? (["droid"] as const) : []),
        ...(providers?.includeOpenCode === true ? (["opencode"] as const) : []),
      ] as const),
  };

  const providerAdapterLayer = Layer.succeed(ProviderAdapterRegistry, registry);
  const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
    Layer.provide(SqlitePersistenceMemory),
  );
  const directoryLayer = ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer));
  const serverSettingsLayer = ServerSettingsService.layerTest(
    providers?.providerInstances ? { providerInstances: providers.providerInstances } : {},
  );

  const rawLayer = Layer.mergeAll(
    makeProviderServiceLive(options).pipe(
      Layer.provide(providerAdapterLayer),
      Layer.provide(directoryLayer),
      Layer.provide(serverSettingsLayer),
    ),
    directoryLayer,
    runtimeRepositoryLayer,
    serverSettingsLayer,
    NodeServices.layer,
  );
  const layer = it.layer(rawLayer);

  return {
    codex,
    claude,
    antigravity,
    droid,
    openCode,
    layer,
    rawLayer,
    providerAdapterLayer,
    registry,
  };
}

const routingImportRoot = fs.mkdtempSync(
  path.join(os.tmpdir(), "synara-provider-private-imports-"),
);
const routingCodexImportHome = path.join(routingImportRoot, "codex-imports");
const routing = makeProviderServiceLayer({ codexImportHome: routingCodexImportHome });
afterAll(() => fs.rmSync(routingImportRoot, { recursive: true, force: true }));
const replacementEvents = new Map<string, ProviderRuntimeEvent>();
const replacementRouting = makeProviderServiceLayer({
  persistRuntimeEvent: (event) =>
    Effect.sync(() => {
      replacementEvents.set(String(event.eventId), event);
      return { sequence: replacementEvents.size, event };
    }),
});
replacementRouting.layer("Claude replacement preparation", (it) => {
  it.effect(
    "finishes an already-started retirement instead of timing out with a live binding",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("slow-retirement");
        const input = {
          threadId,
          provider: "claudeAgent" as const,
          runtimeMode: "full-access" as const,
        };
        yield* provider.startSession(threadId, input);
        const before = Option.getOrThrow(yield* directory.getBinding(threadId));
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        replacementRouting.claude.prepareSessionReplacement.mockImplementationOnce(() =>
          replacementRouting.claude
            .stopSession(threadId)
            .pipe(
              Effect.andThen(Deferred.succeed(entered, undefined)),
              Effect.andThen(Deferred.await(release)),
              Effect.as(undefined),
            ),
        );
        const pending = yield* provider
          .startSession(threadId, input)
          .pipe(Effect.result, Effect.forkChild);
        yield* Deferred.await(entered);
        yield* TestClock.adjust("61 seconds");
        assert.isUndefined(pending.pollUnsafe());
        assert.isFalse(yield* replacementRouting.claude.hasSession(threadId));
        yield* Deferred.succeed(release, undefined);
        assert.equal((yield* Fiber.join(pending))._tag, "Success");
        const after = Option.getOrThrow(yield* directory.getBinding(threadId));
        assert.notEqual(after.lifecycleGeneration, before.lifecycleGeneration);
        assert.isTrue(yield* replacementRouting.claude.hasSession(threadId));
      }),
  );
  for (const failure of ["background", "unsupported-auto"] as const) {
    it.effect(
      `preserves events and generation when preparation rejects (${failure}), then resumes idle`,
      () =>
        Effect.gen(function* () {
          const provider = yield* ProviderService;
          const directory = yield* ProviderSessionDirectory;
          const threadId = asThreadId(`claude-replacement-${failure}`);
          const startInput = {
            threadId,
            provider: "claudeAgent" as const,
            runtimeMode: "full-access" as const,
            providerOptions: { claudeAgent: { binaryPath: "/persisted/bin/claude" } },
          };
          yield* replacementRouting.claude.waitForRuntimeSubscribers();
          yield* provider.startSession(threadId, startInput);
          const before = Option.getOrThrow(yield* directory.getBinding(threadId));
          const starts = replacementRouting.claude.startSession.mock.calls.length;
          const stops = replacementRouting.claude.stopSession.mock.calls.length;
          replacementRouting.claude.prepareSessionReplacement.mockImplementationOnce(
            (preparedInput) =>
              Effect.gen(function* () {
                assert.equal(
                  preparedInput.providerOptions?.claudeAgent?.binaryPath,
                  "/persisted/bin/claude",
                );
                assert.equal(
                  preparedInput.runtimeMode,
                  failure === "background" ? "full-access" : "auto",
                );
                // Background output arrives during asynchronous preparation with no activeTurnId.
                replacementRouting.claude.emit({
                  type: "content.delta",
                  eventId: asEventId(`${failure}-background-output`),
                  provider: "claudeAgent",
                  threadId,
                  lifecycleGeneration: before.lifecycleGeneration,
                  createdAt: "2026-09-17T20:00:00.000Z",
                  payload: { streamKind: "assistant_text", delta: "still working" },
                });
                yield* waitUntil(() => replacementEvents.has(`${failure}-background-output`));
                return yield* new ProviderAdapterValidationError({
                  provider: "claudeAgent",
                  operation: "session/reconfigure",
                  issue:
                    failure === "background"
                      ? "Background work is active"
                      : "Claude CLI 2.1.110 does not support Auto mode",
                });
              }),
          );
          const rejected = yield* provider
            .startSession(threadId, {
              threadId,
              provider: "claudeAgent",
              runtimeMode: failure === "background" ? "full-access" : "auto",
            })
            .pipe(Effect.result);
          assert.equal(rejected._tag, "Failure");
          assert.equal(replacementRouting.claude.startSession.mock.calls.length, starts);
          assert.equal(replacementRouting.claude.stopSession.mock.calls.length, stops);
          assert.isTrue(yield* replacementRouting.claude.hasSession(threadId));
          assert.equal(
            Option.getOrThrow(yield* directory.getBinding(threadId)).lifecycleGeneration,
            before.lifecycleGeneration,
          );
          const latestCursor = {
            resume: "same-native-session",
            trackedTasks: [{ id: "todo", status: "pending" }],
          };
          replacementRouting.claude.prepareSessionReplacement.mockImplementationOnce(() =>
            Effect.gen(function* () {
              const session = (yield* replacementRouting.claude.listSessions()).find(
                (item) => item.threadId === threadId,
              )!;
              yield* replacementRouting.claude.stopSession(threadId);
              return {
                previousSession: { ...session, resumeCursor: latestCursor },
                startSession: replacementRouting.claude.startSession,
              };
            }),
          );
          yield* provider.startSession(threadId, startInput);
          assert.deepEqual(
            replacementRouting.claude.startSession.mock.calls.at(-1)?.[0].resumeCursor,
            latestCursor,
          );
          assert.notEqual(
            Option.getOrThrow(yield* directory.getBinding(threadId)).lifecycleGeneration,
            before.lifecycleGeneration,
          );
          replacementRouting.claude.prepareSessionReplacement.mockImplementationOnce(() =>
            Effect.gen(function* () {
              const session = (yield* replacementRouting.claude.listSessions()).find(
                (item) => item.threadId === threadId,
              )!;
              yield* replacementRouting.claude.stopSession(threadId);
              return {
                previousSession: { ...session, resumeCursor: latestCursor },
                startSession: replacementRouting.claude.startSession,
              };
            }),
          );
          const explicitCursor = { resume: "intentional-other-boundary" };
          yield* provider.startSession(threadId, { ...startInput, resumeCursor: explicitCursor });
          assert.deepEqual(
            replacementRouting.claude.startSession.mock.calls.at(-1)?.[0].resumeCursor,
            explicitCursor,
          );
        }),
    );
  }
});

const rotationRetryPersistAttempts = new Map<string, number>();
const ROTATION_RETRY_FAILURE_EVENT_ID = "terminal-rotation-settlement-retry";
const rotationRetry = makeProviderServiceLayer({
  persistRuntimeEvent: (event) =>
    Effect.suspend(() => {
      const eventId = String(event.eventId);
      const attempts = (rotationRetryPersistAttempts.get(eventId) ?? 0) + 1;
      rotationRetryPersistAttempts.set(eventId, attempts);
      if (eventId === ROTATION_RETRY_FAILURE_EVENT_ID && attempts === 1) {
        return Effect.fail(new Error("injected transient runtime persistence failure"));
      }
      return Effect.succeed({ sequence: attempts, event });
    }),
  runtimeEventRetryBaseDelayMs: 1,
  runtimeEventRetryMaxDelayMs: 1,
});
const restartRollbackRouting = makeProviderServiceLayer(undefined, {
  includeRestartRollbackDroid: true,
});
const adapterConfirmedFreshRouting = makeProviderServiceLayer(undefined, {
  codexDidResumeSession: () => false,
});
const unboundStoppedOpenCodeRouting = makeProviderServiceLayer(undefined, {
  includeOpenCode: true,
});
const stoppedOpenCodeRouting = makeProviderServiceLayer(undefined, { includeOpenCode: true });
const stoppedOpenCodeDisabledRouting = makeProviderServiceLayer(
  { providerIsEnabled: (provider) => Effect.succeed(provider !== "opencode") },
  { includeOpenCode: true },
);

const privateMateHome = path.join(routingImportRoot, "mate-history");
const mateRouting = makeProviderServiceLayer({
  codexImportHome: privateMateHome,
  isMateCoordinator: (id) =>
    id === "lookup-error"
      ? Effect.fail(new Error("storage unavailable"))
      : Effect.succeed(id === "mate"),
});

mateRouting.layer("Codex Mate history", (it) => {
  it.effect("keeps a private native cursor across restarts without changing ordinary chats", () =>
    Effect.gen(function* () {
      const service = yield* ProviderService;
      const threadId = asThreadId("mate");
      const input = { provider: "codex", threadId, runtimeMode: "full-access" } as const;
      // The fake adapter does not create the real app-server's overlay.
      yield* Effect.promise(() => prepareCodexHomeOverlay({ codexImportHome: privateMateHome }));
      const first = yield* service.startSession(threadId, input);
      assert.equal(
        mateRouting.codex.startSession.mock.lastCall?.[0].codexImportHome,
        privateMateHome,
      );
      yield* service.stopRuntimeSession!({ threadId });
      yield* service.startSession(threadId, input);
      const resumed = mateRouting.codex.startSession.mock.lastCall?.[0];
      assert.deepEqual(resumed?.resumeCursor, first.resumeCursor);
      assert.equal(resumed?.codexImportHome, privateMateHome);
      assert.isString(resumed?.expectedCodexContinuationGeneration);

      const ordinary = asThreadId("ordinary");
      assert.isNull(
        yield* service.forkThread!({
          sourceThreadId: threadId,
          threadId: ordinary,
          runtimeMode: input.runtimeMode,
        }),
      );
      yield* service.startSession(ordinary, { ...input, threadId: ordinary });
      assert.isUndefined(mateRouting.codex.startSession.mock.lastCall?.[0].codexImportHome);
    }),
  );

  it.effect("fails closed when ownership cannot be checked and leaves other providers alone", () =>
    Effect.gen(function* () {
      const service = yield* ProviderService;
      const threadId = asThreadId("lookup-error");
      const calls = mateRouting.codex.startSession.mock.calls.length;
      const input = { threadId, runtimeMode: "full-access" } as const;
      const outcome = yield* Effect.result(
        service.startSession(threadId, { ...input, provider: "codex" }),
      );
      assert.equal(outcome._tag, "Failure");
      assert.equal(mateRouting.codex.startSession.mock.calls.length, calls);
      yield* service.startSession(threadId, { ...input, provider: "claudeAgent" });
      assert.isUndefined(mateRouting.claude.startSession.mock.lastCall?.[0].codexImportHome);
    }),
  );
});

it.effect("moves an existing Mate off shared Codex history with one transcript bootstrap", () => {
  let isMate = false;
  const codexImportHome = path.join(routingImportRoot, "legacy-mate");
  const legacy = makeProviderServiceLayer({
    codexImportHome,
    isMateCoordinator: () => Effect.succeed(isMate),
  });
  return Effect.gen(function* () {
    const service = yield* ProviderService;
    const threadId = asThreadId("legacy-mate");
    const input = { provider: "codex", threadId, runtimeMode: "full-access" } as const;
    const shared = yield* service.startSession(threadId, input);
    yield* service.stopRuntimeSession!({ threadId });
    isMate = true;
    yield* Effect.promise(() => prepareCodexHomeOverlay({ codexImportHome }));
    const first = yield* service.startSessionWithOutcome!(threadId, {
      ...input,
      resumeCursor: shared.resumeCursor,
    });
    assert.isTrue(first.priorTranscriptBootstrapPending);
    assert.isFalse(first.nativeResumeAttempted);
    assert.isUndefined(legacy.codex.startSession.mock.lastCall?.[0].resumeCursor);
    assert.equal(legacy.codex.startSession.mock.lastCall?.[0].codexImportHome, codexImportHome);
    yield* service.completePriorTranscriptBootstrap!({ threadId });
    yield* service.stopRuntimeSession!({ threadId });
    const next = yield* service.startSessionWithOutcome!(threadId, input);
    assert.isTrue(next.nativeResumeSucceeded);
    assert.isFalse(next.priorTranscriptBootstrapPending);
  }).pipe(Effect.provide(legacy.rawLayer));
});

routing.layer("ProviderServiceLive native forks", (it) => {
  it.effect("forks across Codex account instances sharing continuation storage", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const serverSettings = yield* ServerSettingsService;
      const sourceThreadId = asThreadId("thread-fork-source-personal");
      const targetThreadId = asThreadId("thread-fork-target-work");
      const fixture = yield* Effect.promise(() =>
        makeSharedCodexContinuationFixture(["personal", "work"], ["personal"]),
      );
      const sharedHomePath = fixture.homePath;

      yield* serverSettings.updateSettings({
        providerInstances: {
          codex_personal: {
            driver: "codex",
            config: {
              homePath: sharedHomePath,
              shadowHomePath: fixture.shadowHomePath("personal"),
              accountId: "personal",
            },
            environment: fixture.instanceEnvironment,
          },
          codex_work: {
            driver: "codex",
            config: {
              homePath: sharedHomePath,
              shadowHomePath: fixture.shadowHomePath("work"),
              accountId: "work",
            },
            environment: fixture.instanceEnvironment,
          },
        },
      });

      const source = yield* provider.startSession(sourceThreadId, {
        provider: "codex",
        providerInstanceId: "codex_personal",
        threadId: sourceThreadId,
        runtimeMode: "full-access",
      });
      assert.equal(
        isCodexSharedContinuationStatePrepared({
          env: { ...process.env, ...fixture.environment },
          homePath: sharedHomePath,
          shadowHomePath: fixture.shadowHomePath("work"),
          accountId: "work",
        }),
        false,
      );
      routing.codex.forkThread.mockClear();

      assert.equal(typeof provider.forkThread, "function");
      if (!provider.forkThread) {
        return;
      }

      const result = yield* provider.forkThread({
        sourceThreadId,
        threadId: targetThreadId,
        modelSelection: {
          provider: "codex",
          instanceId: "codex_work",
          model: "gpt-5.4",
        },
        runtimeMode: "full-access",
      });

      assert.notEqual(result, null);
      assert.equal(
        isCodexSharedContinuationStatePrepared({
          env: { ...process.env, ...fixture.environment },
          homePath: sharedHomePath,
          shadowHomePath: fixture.shadowHomePath("work"),
          accountId: "work",
        }),
        true,
      );
      assert.equal(routing.codex.forkThread.mock.calls.length, 1);
      const forkInput = routing.codex.forkThread.mock.calls[0]?.[0];
      assert.deepEqual(forkInput?.sourceResumeCursor, source.resumeCursor);
      assert.match(forkInput?.expectedCodexContinuationGeneration ?? "", /^[0-9a-f-]{36}$/);
      assert.equal(forkInput?.modelSelection?.instanceId, "codex_work");
      assert.deepEqual(forkInput?.providerOptions, {
        codex: {
          homePath: sharedHomePath,
          shadowHomePath: fixture.shadowHomePath("work"),
          accountId: "work",
          environment: fixture.environment,
        },
      });
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }),
  );

  it.effect("falls back without invoking native fork across incompatible Codex homes", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const serverSettings = yield* ServerSettingsService;
      const sourceThreadId = asThreadId("thread-fork-source-home-a");
      const targetThreadId = asThreadId("thread-fork-target-home-b");

      yield* serverSettings.updateSettings({
        providerInstances: {
          codex_personal: {
            driver: "codex",
            config: {
              homePath: "/tmp/codex-fork-home-a",
              shadowHomePath: "/tmp/codex-fork-home-a-auth",
              accountId: "personal",
            },
          },
          codex_work: {
            driver: "codex",
            config: {
              homePath: "/tmp/codex-fork-home-b",
              shadowHomePath: "/tmp/codex-fork-home-b-auth",
              accountId: "work",
            },
          },
        },
      });

      yield* provider.startSession(sourceThreadId, {
        provider: "codex",
        providerInstanceId: "codex_personal",
        threadId: sourceThreadId,
        runtimeMode: "full-access",
      });
      routing.codex.forkThread.mockClear();

      assert.equal(typeof provider.forkThread, "function");
      if (!provider.forkThread) {
        return;
      }

      const result = yield* provider.forkThread({
        sourceThreadId,
        threadId: targetThreadId,
        modelSelection: {
          provider: "codex",
          instanceId: "codex_work",
          model: "gpt-5.4",
        },
        runtimeMode: "full-access",
      });

      assert.equal(result, null);
      assert.equal(routing.codex.forkThread.mock.calls.length, 0);
    }),
  );
});

it.effect.each([
  "observations",
  "failed start",
  "failed steer",
  "failed compaction",
  "failed approval",
  "inactive control",
  "new runtime",
  "leased reconcile",
] as const)("ProviderService inherited lineage after %s", (operation) => {
  const threadId = asThreadId(`inherited-${operation.replaceAll(" ", "-")}`);
  const claude = makeFakeCodexAdapter("claudeAgent");
  const registry: typeof ProviderAdapterRegistry.Service = {
    getByProvider: (provider) =>
      provider === "claudeAgent"
        ? Effect.succeed(claude.adapter)
        : Effect.fail(new ProviderUnsupportedError({ provider })),
    listProviders: () => Effect.succeed(["claudeAgent"]),
  };
  const directoryLayer = ProviderSessionDirectoryLive.pipe(
    Layer.provide(
      ProviderSessionRuntimeRepositoryLive.pipe(Layer.provide(SqlitePersistenceMemory)),
    ),
  );
  const seededDirectoryLayer = Layer.effect(
    ProviderSessionDirectory,
    Effect.gen(function* () {
      const directory = yield* ProviderSessionDirectory;
      yield* directory.upsert({
        threadId,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        status: "stopped",
        lifecycleGeneration: "inherited-runtime",
        resumeCursor: { opaque: "inherited-synthetic" },
        runtimePayload: {
          modelSelection: { provider: "claudeAgent", model: "claude-fable-5-1" },
          launchOptionsAuthoritative: true,
        },
      });
      return directory;
    }),
  ).pipe(Layer.provide(directoryLayer));
  const providerLayer = makeProviderServiceLive().pipe(
    Layer.provideMerge(
      OrchestrationEventDeliveryRepositoryLive.pipe(Layer.provide(SqlitePersistenceMemory)),
    ),
    Layer.provideMerge(seededDirectoryLayer),
    Layer.provide(Layer.succeed(ProviderAdapterRegistry, registry)),
    Layer.provide(ServerSettingsService.layerTest()),
  );
  return Effect.gen(function* () {
    const provider = yield* ProviderService;
    const observe = () => provider.getRuntimeSessionStopTarget!({ threadId });
    assert.equal((yield* observe()).inheritedLifecycleGeneration, "inherited-runtime");
    const failure = new ProviderAdapterRequestError({
      provider: "claudeAgent",
      method: "synthetic-ownership",
      detail: "Synthetic operation failed",
    });
    let outcome: Exit.Exit<unknown, unknown> | undefined;
    if (operation === "observations") {
      yield* provider.listSessions();
      yield* provider.listRetainedSessions!();
      yield* provider.getPersistedSessionProfile(threadId);
    } else if (operation === "inactive control") {
      outcome = yield* provider
        .interruptTurn({
          threadId,
          turnId: asTurnId("old-turn"),
          expectedLifecycleGeneration: "inherited-runtime",
        })
        .pipe(Effect.exit);
      assert.equal(claude.interruptTurn.mock.calls.length, 0);
    } else if (operation === "leased reconcile") {
      const deliveries = yield* OrchestrationEventDeliveryRepository;
      const now = new Date().toISOString();
      yield* deliveries.advanceCursor({
        consumerName: PROVIDER_COMMAND_REACTOR_CONSUMER,
        eventSequence: 0,
        updatedAt: now,
      });
      yield* deliveries.claim({
        consumerName: PROVIDER_COMMAND_REACTOR_CONSUMER,
        eventSequence: 1,
        threadId,
        claimOwner: "previous-owner",
        claimedAt: now,
        claimExpiresAt: now,
      });
      yield* deliveries.markTerminalFailure({
        consumerName: PROVIDER_COMMAND_REACTOR_CONSUMER,
        eventSequence: 1,
        expectedClaimOwner: "previous-owner",
        state: "uncertain",
        error: "Synthetic ambiguity",
        updatedAt: now,
      });
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const routeReady = yield* Deferred.make<void>();
      const recover = provider.withRuntimeSessionStopTarget!({ threadId }, () =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(
            deliveries.reconcile({
              reconciliationId: "leased-recovery",
              consumerName: PROVIDER_COMMAND_REACTOR_CONSUMER,
              eventSequence: 1,
              threadId,
              expectedState: "uncertain",
              outcome: "abandon",
              reconciledBy: "test-explicit-recovery",
              reconciledAt: now,
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const recovering = yield* recover.pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        claude.agentGatewayCredentialRetired.mockImplementationOnce(() =>
          Effect.succeed(false).pipe(Effect.onExit(() => Deferred.succeed(routeReady, undefined))),
        );
        yield* Effect.gen(function* () {
          const compacting = yield* provider.compactThread({ threadId }).pipe(Effect.forkChild);
          yield* Deferred.await(routeReady);
          yield* Effect.yieldNow;
          // The direct compaction reached routing, but query recovery must
          // wait until the actual reconcile SQL leaves the lifecycle lease.
          assert.equal(claude.startSession.mock.calls.length, 0);
          assert.isUndefined(compacting.pollUnsafe());
          yield* Deferred.succeed(release, undefined);
          const reconciled = yield* Fiber.join(recovering);
          assert.isTrue(Option.isSome(reconciled));
          yield* Fiber.join(compacting);
          assert.equal(claude.startSession.mock.calls.length, 1);
          assert.equal(
            Option.getOrThrow(
              yield* deliveries.getDelivery({
                consumerName: PROVIDER_COMMAND_REACTOR_CONSUMER,
                eventSequence: 1,
              }),
            ).state,
            "succeeded",
          );
        });
      }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
    } else if (operation === "failed start" || operation === "new runtime") {
      if (operation === "failed start")
        claude.startSession.mockImplementationOnce(() => Effect.fail(failure));
      outcome = yield* provider
        .startSession(threadId, {
          threadId,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        })
        .pipe(Effect.exit);
    } else if (operation === "failed steer") {
      claude.steerTurn.mockImplementationOnce(() => Effect.fail(failure));
      outcome = yield* provider.steerTurn({ threadId, input: "Synthetic steer" }).pipe(Effect.exit);
    } else if (operation === "failed compaction") {
      claude.compactThread.mockImplementationOnce(() => Effect.fail(failure));
      outcome = yield* provider.compactThread({ threadId }).pipe(Effect.exit);
    } else {
      // Seed a current query under the inherited generation, then fail its
      // actual control. A later read must not re-adopt the old lineage.
      yield* claude.adapter.startSession({
        threadId,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      claude.respondToRequest.mockImplementationOnce(() => Effect.fail(failure));
      outcome = yield* provider
        .respondToRequest({
          threadId,
          requestId: asRequestId("synthetic-approval"),
          decision: "accept",
          lifecycleGeneration: "inherited-runtime",
        })
        .pipe(Effect.exit);
    }
    if (outcome) assert.equal(Exit.isSuccess(outcome), operation === "new runtime");
    const after = yield* observe();
    const preservesLineage = operation === "observations" || operation === "inactive control";
    assert.equal(
      after.inheritedLifecycleGeneration,
      preservesLineage ? "inherited-runtime" : undefined,
    );
    if (operation === "failed start") assert.equal(after.lifecycleGeneration, "inherited-runtime");
    yield* provider.listSessions();
    assert.equal(
      (yield* observe()).inheritedLifecycleGeneration,
      after.inheritedLifecycleGeneration,
    );
  }).pipe(Effect.provide(providerLayer), Effect.provide(NodeServices.layer));
});

it.effect("ProviderServiceLive keeps persisted resumable sessions on startup", () =>
  Effect.gen(function* () {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-service-"));
    const dbPath = path.join(tempDir, "orchestration.sqlite");

    const codex = makeFakeCodexAdapter();
    const registry: typeof ProviderAdapterRegistry.Service = {
      getByProvider: (provider) =>
        provider === "codex"
          ? Effect.succeed(codex.adapter)
          : Effect.fail(new ProviderUnsupportedError({ provider })),
      listProviders: () => Effect.succeed(["codex"]),
    };

    const persistenceLayer = makeSqlitePersistenceLive(dbPath);
    const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
      Layer.provide(persistenceLayer),
    );
    const directoryLayer = ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer));

    yield* Effect.gen(function* () {
      const directory = yield* ProviderSessionDirectory;
      yield* directory.upsert({
        provider: "codex",
        threadId: ThreadId.makeUnsafe("thread-stale"),
      });
    }).pipe(Effect.provide(directoryLayer));

    const providerLayer = makeProviderServiceLive().pipe(
      Layer.provide(Layer.succeed(ProviderAdapterRegistry, registry)),
      Layer.provide(directoryLayer),
      Layer.provide(ServerSettingsService.layerTest()),
    );

    yield* Effect.gen(function* () {
      yield* ProviderService;
    }).pipe(Effect.provide(providerLayer));

    const persistedProvider = yield* Effect.gen(function* () {
      const directory = yield* ProviderSessionDirectory;
      return yield* directory.getProvider(asThreadId("thread-stale"));
    }).pipe(Effect.provide(directoryLayer));
    assert.equal(persistedProvider, "codex");

    const runtime = yield* Effect.gen(function* () {
      const repository = yield* ProviderSessionRuntimeRepository;
      return yield* repository.getByThreadId({ threadId: asThreadId("thread-stale") });
    }).pipe(Effect.provide(runtimeRepositoryLayer));
    assert.equal(Option.isSome(runtime), true);

    const legacyTableRows = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql<{ readonly name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table' AND name = 'provider_sessions'
      `;
    }).pipe(Effect.provide(persistenceLayer));
    assert.equal(legacyTableRows.length, 0);

    fs.rmSync(tempDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "ProviderServiceLive persists active sessions as stopped when adapter cleanup fails",
  () =>
    Effect.gen(function* () {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-service-stopall-"));
      const dbPath = path.join(tempDir, "orchestration.sqlite");
      const persistenceLayer = makeSqlitePersistenceLive(dbPath);
      const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
        Layer.provide(persistenceLayer),
      );

      const codex = makeFakeCodexAdapter();
      const threadId = asThreadId("thread-stopall");
      const resumeCursor = {
        threadId,
        resume: "resume-session-stopall",
        resumeSessionAt: "assistant-message-stopall",
        turnCount: 1,
      };
      codex.stopAll.mockImplementation(() =>
        Effect.fail(
          new ProviderAdapterSessionNotFoundError({
            provider: "codex",
            threadId,
          }),
        ),
      );

      const registry: typeof ProviderAdapterRegistry.Service = {
        getByProvider: (provider) =>
          provider === "codex"
            ? Effect.succeed(codex.adapter)
            : Effect.fail(new ProviderUnsupportedError({ provider })),
        listProviders: () => Effect.succeed(["codex"]),
      };

      const providerLayer = makeProviderServiceLive().pipe(
        Layer.provide(Layer.succeed(ProviderAdapterRegistry, registry)),
        Layer.provide(ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer))),
        Layer.provide(ServerSettingsService.layerTest()),
      );

      yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        yield* provider.startSession(threadId, {
          provider: "codex",
          cwd: "/tmp/project",
          runtimeMode: "full-access",
          threadId,
        });
        codex.updateSession(threadId, (existing) => ({
          ...existing,
          status: "running",
          activeTurnId: asTurnId("turn-stopall"),
          resumeCursor,
        }));
      }).pipe(Effect.provide(providerLayer));

      const persisted = yield* Effect.gen(function* () {
        const repository = yield* ProviderSessionRuntimeRepository;
        return yield* repository.getByThreadId({ threadId });
      }).pipe(Effect.provide(runtimeRepositoryLayer));

      assert.equal(Option.isSome(persisted), true);
      if (Option.isSome(persisted)) {
        const runtimePayload = persisted.value.runtimePayload as Record<string, unknown>;
        assert.equal(persisted.value.status, "stopped");
        assert.deepEqual(persisted.value.resumeCursor, resumeCursor);
        assert.equal(runtimePayload.activeTurnId, null);
        assert.equal(runtimePayload.lastRuntimeEvent, "provider.stopAll");
      }

      fs.rmSync(tempDir, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
);

type ShutdownCursorOrderingScenario =
  | "newer-runtime-write"
  | "ignored-runtime-event"
  | "cursorless-runtime-write"
  | "mid-list-runtime-write"
  | "blocked-runtime-write"
  | "queued-runtime-write"
  | "late-nonterminal-runtime-write";

function verifyShutdownCursorOrdering(scenario: ShutdownCursorOrderingScenario) {
  return Effect.gen(function* () {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-stopall-race-"));
    const dbPath = path.join(tempDir, "orchestration.sqlite");
    const persistenceLayer = makeSqlitePersistenceLive(dbPath);
    const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
      Layer.provide(persistenceLayer),
    );
    const directoryLayer = ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer));
    const releaseStoppedSessionSweep = yield* Deferred.make<void>();
    const runtimeEventObserved = yield* Deferred.make<void>();
    const runtimeWriteStarted = yield* Deferred.make<void>();
    const runtimeCursorCaptureStarted = yield* Deferred.make<void>();
    const providerTeardownStarted = yield* Deferred.make<void>();
    let shutdownStarted = false;
    let shutdownRequested = false;

    const delayedDirectoryLayer = Layer.effect(
      ProviderSessionDirectory,
      Effect.gen(function* () {
        const directory = yield* ProviderSessionDirectory;
        return {
          ...directory,
          getBinding: (threadId) => {
            const read =
              scenario === "queued-runtime-write" && shutdownRequested
                ? Deferred.succeed(runtimeWriteStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(providerTeardownStarted)),
                    Effect.andThen(directory.getBinding(threadId)),
                  )
                : directory.getBinding(threadId);
            return read.pipe(
              Effect.tap(() =>
                scenario === "ignored-runtime-event" && shutdownStarted
                  ? Deferred.succeed(runtimeEventObserved, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              ),
            );
          },
          listThreadIds: () =>
            Deferred.await(releaseStoppedSessionSweep).pipe(
              Effect.andThen(directory.listThreadIds()),
            ),
          upsert: (binding) => {
            const lastRuntimeEvent = asRuntimePayloadRecord(
              binding.runtimePayload,
            ).lastRuntimeEvent;
            const persist =
              scenario === "cursorless-runtime-write" && lastRuntimeEvent === "provider.stopAll"
                ? Deferred.await(providerTeardownStarted).pipe(
                    Effect.andThen(directory.upsert(binding)),
                  )
                : scenario === "blocked-runtime-write" && lastRuntimeEvent === "turn.completed"
                  ? Deferred.succeed(runtimeWriteStarted, undefined).pipe(
                      Effect.andThen(Deferred.await(providerTeardownStarted)),
                      Effect.andThen(directory.upsert(binding)),
                    )
                  : directory.upsert(binding);
            return persist.pipe(
              Effect.tap(() =>
                scenario !== "ignored-runtime-event" && lastRuntimeEvent === "turn.completed"
                  ? Deferred.succeed(runtimeEventObserved, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              ),
            );
          },
        } satisfies ProviderSessionDirectoryShape;
      }),
    ).pipe(Layer.provide(directoryLayer));

    const codex = makeFakeCodexAdapter();
    const threadId = asThreadId("thread-stopall-terminal-race");
    const shutdownSnapshotCursor = { resume: "shutdown-snapshot" };
    const terminalCursor = { resume: "terminal-cursor" };
    const expectedCursor =
      scenario === "newer-runtime-write" ||
      scenario === "mid-list-runtime-write" ||
      scenario === "blocked-runtime-write" ||
      scenario === "queued-runtime-write"
        ? terminalCursor
        : shutdownSnapshotCursor;
    const registry: typeof ProviderAdapterRegistry.Service = {
      getByProvider: (provider) =>
        provider === "codex"
          ? Effect.succeed(codex.adapter)
          : Effect.fail(new ProviderUnsupportedError({ provider })),
      listProviders: () => Effect.succeed(["codex"]),
    };

    const updateSessionWithTerminalCursor = (): void => {
      codex.updateSession(threadId, (session) => ({
        ...session,
        status: "closed",
        resumeCursor: terminalCursor,
        updatedAt: new Date().toISOString(),
      }));
    };
    const emitTerminalTurn = (): void => {
      codex.emit({
        type: "turn.completed",
        eventId: asEventId("event-stopall-terminal-race"),
        provider: "codex",
        createdAt: new Date().toISOString(),
        threadId,
        payload: { state: "completed" },
      });
    };

    if (
      scenario === "mid-list-runtime-write" ||
      scenario === "queued-runtime-write" ||
      scenario === "late-nonterminal-runtime-write"
    ) {
      const listSessions = codex.listSessions.getMockImplementation();
      assert.ok(listSessions);
      let emittedDuringShutdownList = false;
      let runtimeCursorCapturePending = false;
      codex.listSessions.mockImplementation(() => {
        const currentSessions = listSessions();
        if (runtimeCursorCapturePending) {
          runtimeCursorCapturePending = false;
          return Deferred.succeed(runtimeCursorCaptureStarted, undefined).pipe(
            Effect.andThen(Deferred.await(providerTeardownStarted)),
            Effect.andThen(listSessions()),
          );
        }
        if (!shutdownRequested || emittedDuringShutdownList) {
          return currentSessions;
        }
        emittedDuringShutdownList = true;
        return Effect.gen(function* () {
          const staleSessions = (yield* currentSessions).map((session) => ({ ...session }));
          if (scenario === "late-nonterminal-runtime-write") {
            runtimeCursorCapturePending = true;
            codex.emit({
              type: "turn.tasks.updated",
              eventId: asEventId("event-stopall-late-nonterminal-race"),
              provider: "codex",
              createdAt: new Date().toISOString(),
              threadId,
              payload: { tasks: [{ task: "Finishing shutdown", status: "inProgress" }] },
            });
            yield* Deferred.await(runtimeCursorCaptureStarted);
            return staleSessions;
          } else {
            updateSessionWithTerminalCursor();
            emitTerminalTurn();
          }
          yield* Deferred.await(
            scenario === "queued-runtime-write" ? runtimeWriteStarted : runtimeEventObserved,
          );
          return staleSessions;
        });
      });
    }

    codex.stopAll.mockImplementation(() =>
      Effect.gen(function* () {
        shutdownStarted = true;
        if (scenario === "newer-runtime-write") {
          updateSessionWithTerminalCursor();
          emitTerminalTurn();
        } else if (scenario === "cursorless-runtime-write") {
          yield* Deferred.succeed(providerTeardownStarted, undefined);
          yield* codex.stopSession(threadId);
          emitTerminalTurn();
        } else if (scenario === "ignored-runtime-event") {
          codex.emit({
            type: "session.exited",
            eventId: asEventId("event-stopall-terminal-race"),
            provider: "claudeAgent",
            createdAt: new Date().toISOString(),
            threadId,
            payload: { exitKind: "graceful" },
          });
        } else if (scenario === "blocked-runtime-write") {
          yield* Deferred.succeed(providerTeardownStarted, undefined);
        } else if (scenario === "queued-runtime-write") {
          yield* codex.stopSession(threadId);
          yield* Deferred.succeed(providerTeardownStarted, undefined);
        } else if (scenario === "late-nonterminal-runtime-write") {
          yield* codex.stopSession(threadId);
          yield* Deferred.succeed(providerTeardownStarted, undefined);
          yield* Deferred.succeed(releaseStoppedSessionSweep, undefined);
          return;
        }
        yield* Deferred.await(runtimeEventObserved);
        yield* Deferred.succeed(releaseStoppedSessionSweep, undefined);
      }),
    );

    const providerLayer = makeProviderServiceLive().pipe(
      Layer.provide(Layer.succeed(ProviderAdapterRegistry, registry)),
      Layer.provide(delayedDirectoryLayer),
      Layer.provide(ServerSettingsService.layerTest()),
    );

    yield* Effect.gen(function* () {
      const provider = yield* ProviderService;
      yield* provider.startSession(threadId, {
        provider: "codex",
        cwd: "/tmp/project",
        runtimeMode: "full-access",
        threadId,
      });
      codex.updateSession(threadId, (session) => ({
        ...session,
        resumeCursor: shutdownSnapshotCursor,
      }));
      yield* codex.waitForRuntimeSubscribers();
      if (scenario === "blocked-runtime-write") {
        updateSessionWithTerminalCursor();
        emitTerminalTurn();
        yield* Deferred.await(runtimeWriteStarted);
      }
      shutdownRequested = true;
    }).pipe(Effect.provide(providerLayer));

    const persisted = yield* Effect.gen(function* () {
      const repository = yield* ProviderSessionRuntimeRepository;
      return yield* repository.getByThreadId({ threadId });
    }).pipe(Effect.provide(runtimeRepositoryLayer));

    assert.equal(Option.isSome(persisted), true);
    if (Option.isSome(persisted)) {
      assert.equal(persisted.value.status, "stopped");
      assert.deepEqual(persisted.value.resumeCursor, expectedCursor);
    }

    fs.rmSync(tempDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer));
}

it.effect("ProviderServiceLive preserves a terminal cursor newer than its shutdown snapshot", () =>
  verifyShutdownCursorOrdering("newer-runtime-write"),
);

it.effect("ProviderServiceLive retains its shutdown snapshot after an ignored runtime event", () =>
  verifyShutdownCursorOrdering("ignored-runtime-event"),
);

it.effect("ProviderServiceLive preserves its snapshot across a cursorless shutdown event", () =>
  verifyShutdownCursorOrdering("cursorless-runtime-write"),
);

it.effect("ProviderServiceLive refreshes a session snapshot after a mid-list cursor write", () =>
  verifyShutdownCursorOrdering("mid-list-runtime-write"),
);

it.effect("ProviderServiceLive starts teardown while an earlier binding write is blocked", () =>
  verifyShutdownCursorOrdering("blocked-runtime-write"),
);

it.effect("ProviderServiceLive preserves a cursor from a writer queued before shutdown", () =>
  verifyShutdownCursorOrdering("queued-runtime-write"),
);

it.effect("ProviderServiceLive keeps a late nonterminal shutdown write stopped", () =>
  verifyShutdownCursorOrdering("late-nonterminal-runtime-write"),
);

it.effect(
  "ProviderServiceLive restores rollback routing after restart using persisted thread mapping",
  () =>
    Effect.gen(function* () {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-service-restart-"));
      const dbPath = path.join(tempDir, "orchestration.sqlite");
      const fixture = yield* Effect.promise(() => makeSharedCodexContinuationFixture(["default"]));
      const providerInstanceId = asProviderInstanceId("codex_restart");
      const serverSettingsLayer = ServerSettingsService.layerTest({
        providerInstances: {
          codex_restart: providerInstanceForSharedCodexFixture(fixture, "default"),
        },
      });
      const persistenceLayer = makeSqlitePersistenceLive(dbPath);
      const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
        Layer.provide(persistenceLayer),
      );

      const firstCodex = makeFakeCodexAdapter();
      const firstRegistry: typeof ProviderAdapterRegistry.Service = {
        getByProvider: (provider) =>
          provider === "codex"
            ? Effect.succeed(firstCodex.adapter)
            : Effect.fail(new ProviderUnsupportedError({ provider })),
        listProviders: () => Effect.succeed(["codex"]),
      };

      const firstDirectoryLayer = ProviderSessionDirectoryLive.pipe(
        Layer.provide(runtimeRepositoryLayer),
      );
      const firstProviderLayer = makeProviderServiceLive().pipe(
        Layer.provide(Layer.succeed(ProviderAdapterRegistry, firstRegistry)),
        Layer.provide(firstDirectoryLayer),
        Layer.provide(serverSettingsLayer),
      );
      const updatedResumeCursor = {
        threadId: asThreadId("thread-1"),
        resume: "resume-session-1",
        resumeSessionAt: "assistant-message-1",
        turnCount: 1,
      };

      const startedSession = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        const threadId = asThreadId("thread-1");
        const session = yield* provider.startSession(threadId, {
          provider: "codex",
          cwd: "/tmp/project",
          providerInstanceId,
          runtimeMode: "full-access",
          threadId,
        });
        firstCodex.updateSession(threadId, (existing) => ({
          ...existing,
          status: "ready",
          resumeCursor: updatedResumeCursor,
          updatedAt: new Date(Date.now() + 1_000).toISOString(),
        }));
        return session;
      }).pipe(Effect.provide(firstProviderLayer));

      const persistedAfterStopAll = yield* Effect.gen(function* () {
        const repository = yield* ProviderSessionRuntimeRepository;
        return yield* repository.getByThreadId({ threadId: startedSession.threadId });
      }).pipe(Effect.provide(runtimeRepositoryLayer));
      assert.equal(Option.isSome(persistedAfterStopAll), true);
      if (Option.isSome(persistedAfterStopAll)) {
        assert.equal(persistedAfterStopAll.value.status, "stopped");
        assert.deepEqual(persistedAfterStopAll.value.resumeCursor, updatedResumeCursor);
      }

      const secondCodex = makeFakeCodexAdapter();
      const secondRegistry: typeof ProviderAdapterRegistry.Service = {
        getByProvider: (provider) =>
          provider === "codex"
            ? Effect.succeed(secondCodex.adapter)
            : Effect.fail(new ProviderUnsupportedError({ provider })),
        listProviders: () => Effect.succeed(["codex"]),
      };
      const secondDirectoryLayer = ProviderSessionDirectoryLive.pipe(
        Layer.provide(runtimeRepositoryLayer),
      );
      const secondProviderLayer = makeProviderServiceLive().pipe(
        Layer.provide(Layer.succeed(ProviderAdapterRegistry, secondRegistry)),
        Layer.provide(secondDirectoryLayer),
        Layer.provide(serverSettingsLayer),
      );

      secondCodex.startSession.mockClear();
      secondCodex.rollbackThread.mockClear();

      yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        yield* provider.rollbackConversation({
          threadId: startedSession.threadId,
          numTurns: 1,
        });
      }).pipe(Effect.provide(secondProviderLayer));

      assert.equal(secondCodex.startSession.mock.calls.length, 1);
      const resumedStartInput = secondCodex.startSession.mock.calls[0]?.[0];
      assert.equal(typeof resumedStartInput === "object" && resumedStartInput !== null, true);
      if (resumedStartInput && typeof resumedStartInput === "object") {
        const startPayload = resumedStartInput as {
          provider?: string;
          cwd?: string;
          expectedCodexContinuationGeneration?: string;
          resumeCursor?: unknown;
          threadId?: string;
        };
        assert.equal(startPayload.provider, "codex");
        assert.equal(startPayload.cwd, "/tmp/project");
        assert.deepEqual(startPayload.resumeCursor, updatedResumeCursor);
        assert.equal(startPayload.threadId, startedSession.threadId);
        assert.equal(
          startPayload.expectedCodexContinuationGeneration,
          requireSharedCodexFixtureGeneration(fixture, "default"),
        );
      }
      assert.equal(secondCodex.rollbackThread.mock.calls.length, 1);
      const rollbackCall = secondCodex.rollbackThread.mock.calls[0];
      assert.equal(typeof rollbackCall?.[0], "string");
      assert.equal(rollbackCall?.[1], 1);

      fs.rmSync(tempDir, { recursive: true, force: true });
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
);

adapterConfirmedFreshRouting.layer("ProviderServiceLive resume confirmation", (it) => {
  it.effect("keeps transcript bootstrap pending when the adapter rejects a supplied cursor", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-adapter-rejected-resume");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* provider.stopRuntimeSession!({ threadId });
      const outcome = yield* provider.startSessionWithOutcome!(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });

      assert.equal(outcome.nativeResumeAttempted, true);
      assert.equal(outcome.nativeResumeSucceeded, false);
      assert.equal(outcome.priorTranscriptBootstrapPending, true);
      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(
        asRuntimePayloadRecord(binding?.runtimePayload).priorTranscriptBootstrapPending,
        true,
      );
      yield* provider.stopSession({ threadId });
    }),
  );
});

const deletedRouting = makeProviderServiceLayer();

const makeRegistrySwitchLayer = (
  driver: "pi" | "antigravity",
  source: ProviderAdapterShape<ProviderAdapterError>,
  replacement: ProviderAdapterShape<ProviderAdapterError>,
  settingsLayer: ReturnType<typeof ServerSettingsService.layerTest>,
) => {
  const adapterFor = <P extends ProviderKind>(provider: P) => ({
    ...(provider === driver
      ? source
      : provider === "droid"
        ? replacement
        : makeFakeCodexAdapter(provider).adapter),
    provider,
  });
  const registryLayer = ProviderAdapterRegistryLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(CodexAdapter, adapterFor("codex")),
        Layer.succeed(ClaudeAdapter, {
          ...adapterFor("claudeAgent"),
          steerTurn: () => Effect.die("Unexpected turn steering"),
          stopTask: () => Effect.die("Unexpected task stop"),
          backgroundTask: () => Effect.die("Unexpected background task"),
          steerSubagent: () => Effect.die("Unexpected subagent steering"),
        }),
        Layer.succeed(CursorAdapter, adapterFor("cursor")),
        Layer.succeed(DevinAdapter, {
          ...adapterFor("devin"),
          stopTask: () => Effect.die("Unexpected task stop"),
          backgroundTask: () => Effect.die("Unexpected background task"),
        }),
        Layer.succeed(AntigravityAdapter, adapterFor("antigravity")),
        Layer.succeed(GrokAdapter, adapterFor("grok")),
        Layer.succeed(DroidAdapter, adapterFor("droid")),
        Layer.succeed(OpenCodeAdapter, adapterFor("opencode")),
        Layer.succeed(OmpAdapter, adapterFor("omp")),
        Layer.succeed(PiAdapter, adapterFor("pi")),
        settingsLayer,
      ),
    ),
  );
  const directoryLayer = ProviderSessionDirectoryLive.pipe(
    Layer.provide(ProviderSessionRuntimeRepositoryLive),
    Layer.provide(SqlitePersistenceMemory),
  );
  const serviceLayer = makeProviderServiceLive().pipe(
    Layer.provide(registryLayer),
    Layer.provide(directoryLayer),
    Layer.provide(settingsLayer),
  );
  return Layer.mergeAll(serviceLayer, directoryLayer, settingsLayer);
};

for (const driver of ["pi", "antigravity"] as const) {
  for (const sourceState of ["enabled", "disabled", "deleted"] as const) {
    for (const action of ["switch", "clear", "preserve-active-clear"] as const) {
      it.effect(
        `retries retained ${driver} cleanup before ${action} with ${sourceState === "enabled" ? "an" : "a"} ${sourceState} source`,
        () =>
          Effect.gen(function* () {
            const source = makeFakeCodexAdapter(driver);
            const replacement = makeFakeCodexAdapter("droid");
            const threadId = asThreadId(`retained-${driver}-${sourceState}-${action}`);
            const sourceId = asProviderInstanceId(`${driver}_source`);
            const targetId = asProviderInstanceId("droid_target");
            const settingsLayer = ServerSettingsService.layerTest({
              providerInstances: {
                [sourceId]: { driver, enabled: true },
                [targetId]: { driver: "droid", enabled: true },
              },
            });
            yield* Effect.gen(function* () {
              const provider = yield* ProviderService;
              const directory = yield* ProviderSessionDirectory;
              const settings = yield* ServerSettingsService;
              yield* provider.startSession(threadId, {
                provider: driver,
                providerInstanceId: sourceId,
                threadId,
                runtimeMode: "full-access",
              });
              const stopError = new ProviderAdapterProcessError({
                provider: driver,
                threadId,
                detail: "session teardown could not prove exit",
              });
              const originalStop = source.stopSession.getMockImplementation()!;
              source.stopSession.mockImplementation((id) =>
                Effect.sync(() => source.retainStopped(id)).pipe(
                  Effect.andThen(Effect.fail(stopError)),
                ),
              );
              assertFailure(
                yield* Effect.result(provider.stopRuntimeSession!({ threadId })),
                stopError,
              );
              assert.isFalse(yield* source.hasSession(threadId));
              assert.lengthOf(yield* source.listSessions(), 1);
              yield* settings.updateSettings({
                providerInstances: {
                  ...(sourceState !== "deleted"
                    ? { [sourceId]: { driver, enabled: sourceState === "enabled" } }
                    : {}),
                  [targetId]: { driver: "droid", enabled: true },
                },
              });
              const before = Option.getOrThrow(yield* directory.getBinding(threadId));
              const operation = () =>
                action === "switch"
                  ? provider
                      .startSession(threadId, {
                        provider: "droid",
                        providerInstanceId: targetId,
                        threadId,
                        runtimeMode: "full-access",
                      })
                      .pipe(Effect.asVoid)
                  : provider.clearSessionResumeCursor!({
                      threadId,
                      ...(action === "preserve-active-clear"
                        ? { preserveActiveRuntime: true }
                        : {}),
                    });
              const result = yield* Effect.result(operation());
              assert.equal(result._tag, "Failure", "unproven cleanup must fail the operation");
              if (result._tag === "Failure") assert.deepEqual(result.failure, stopError);
              assert.lengthOf(source.stopSession.mock.calls, 2);
              assert.lengthOf(replacement.startSession.mock.calls, 0);
              assert.deepEqual(Option.getOrThrow(yield* directory.getBinding(threadId)), before);
              source.stopSession.mockImplementation(originalStop);
              yield* operation();
              assert.lengthOf(source.stopSession.mock.calls, 3);
              assert.lengthOf(yield* source.listSessions(), 0);
              const after = Option.getOrThrow(yield* directory.getBinding(threadId));
              if (action === "switch") {
                assert.equal(after.providerInstanceId, targetId);
                assert.lengthOf(replacement.startSession.mock.calls, 1);
              } else {
                assert.equal(after.resumeCursor, null);
                assert.equal(after.status, "stopped");
                assert.notEqual(after.lifecycleGeneration, before.lifecycleGeneration);
              }
              if (sourceState === "enabled" && action === "preserve-active-clear") {
                yield* provider.startSession(threadId, {
                  provider: driver,
                  providerInstanceId: sourceId,
                  threadId,
                  runtimeMode: "full-access",
                });
                const liveBinding = Option.getOrThrow(yield* directory.getBinding(threadId));
                assert.isNotNull(liveBinding.resumeCursor);
                yield* provider.clearSessionResumeCursor!({
                  threadId,
                  preserveActiveRuntime: true,
                });
                const preserved = Option.getOrThrow(yield* directory.getBinding(threadId));
                assert.equal(preserved.resumeCursor, null);
                assert.equal(preserved.status, liveBinding.status);
                assert.equal(preserved.lifecycleGeneration, liveBinding.lifecycleGeneration);
                assert.isTrue(yield* source.hasSession(threadId));
                yield* provider.sendTurn({ threadId, input: "still live" });
                assert.lengthOf(source.sendTurn.mock.calls, 1);
                assert.lengthOf(source.startSession.mock.calls, 2);
                assert.lengthOf(source.stopSession.mock.calls, 3);
              }
            }).pipe(
              Effect.provide(
                makeRegistrySwitchLayer(driver, source.adapter, replacement.adapter, settingsLayer),
              ),
            );
          }),
      );
    }
  }
}

for (const driver of ["pi", "antigravity"] as const) {
  for (const sourceState of ["live", "enabled", "disabled", "deleted"] as const) {
    for (const failure of ["start", "persistence"] as const) {
      it.effect(
        sourceState === "live"
          ? `restores a live ${driver} source when the replacement ${failure} fails`
          : `does not restart a retained ${driver} source with ${sourceState === "enabled" ? "an" : "a"} ${sourceState} instance when the replacement ${failure} fails`,
        () =>
          Effect.gen(function* () {
            const source = makeFakeCodexAdapter(driver);
            const replacement = makeFakeCodexAdapter("droid");
            const threadId = asThreadId(`switch-rollback-${driver}-${sourceState}-${failure}`);
            const sourceId = asProviderInstanceId(`${driver}_source`);
            const targetId = asProviderInstanceId("droid_target");
            const settingsLayer = ServerSettingsService.layerTest({
              providerInstances: {
                [sourceId]: { driver, enabled: true },
                [targetId]: { driver: "droid", enabled: true },
              },
            });
            yield* Effect.gen(function* () {
              const provider = yield* ProviderService;
              const directory = yield* ProviderSessionDirectory;
              const settings = yield* ServerSettingsService;
              yield* provider.startSession(threadId, {
                provider: driver,
                providerInstanceId: sourceId,
                threadId,
                runtimeMode: "full-access",
              });
              if (sourceState !== "live") {
                const stopError = new ProviderAdapterProcessError({
                  provider: driver,
                  threadId,
                  detail: "session teardown could not prove exit",
                });
                source.stopSession.mockImplementationOnce((id) =>
                  Effect.sync(() => source.retainStopped(id)).pipe(
                    Effect.andThen(Effect.fail(stopError)),
                  ),
                );
                assertFailure(
                  yield* Effect.result(provider.stopRuntimeSession!({ threadId })),
                  stopError,
                );
                assert.isFalse(yield* source.hasSession(threadId));
                assert.lengthOf(yield* source.listSessions(), 1);
                yield* settings.updateSettings({
                  providerInstances: {
                    ...(sourceState !== "deleted"
                      ? { [sourceId]: { driver, enabled: sourceState === "enabled" } }
                      : {}),
                    [targetId]: { driver: "droid", enabled: true },
                  },
                });
              }
              const before = Option.getOrThrow(yield* directory.getBinding(threadId));
              const replacementError =
                failure === "start"
                  ? new ProviderAdapterProcessError({
                      provider: "droid",
                      threadId,
                      detail: "replacement could not start",
                    })
                  : new ProviderSessionDirectoryPersistenceError({
                      operation: "test",
                      detail: "replacement binding could not persist",
                    });
              if (replacementError._tag === "ProviderAdapterProcessError") {
                replacement.startSession.mockImplementationOnce(() =>
                  Effect.fail(replacementError),
                );
              } else {
                const upsert = directory.upsert;
                vi.spyOn(directory, "upsert").mockImplementation((binding) =>
                  binding.provider === "droid" ? Effect.fail(replacementError) : upsert(binding),
                );
              }
              assertFailure(
                yield* Effect.result(
                  provider.startSession(threadId, {
                    provider: "droid",
                    providerInstanceId: targetId,
                    threadId,
                    runtimeMode: "full-access",
                  }),
                ),
                replacementError,
              );
              assert.lengthOf(source.stopSession.mock.calls, sourceState === "live" ? 1 : 2);
              assert.lengthOf(replacement.startSession.mock.calls, 1);
              assert.lengthOf(replacement.stopSession.mock.calls, failure === "start" ? 0 : 1);
              assert.lengthOf(yield* replacement.listSessions(), 0);
              const after = Option.getOrThrow(yield* directory.getBinding(threadId));
              if (sourceState === "live") {
                assert.lengthOf(source.startSession.mock.calls, 2);
                assert.isTrue(yield* source.hasSession(threadId));
                assert.equal(after.providerInstanceId, sourceId);
                assert.equal(after.lifecycleGeneration, before.lifecycleGeneration);
                yield* provider.sendTurn({ threadId, input: "restored" });
                assert.lengthOf(source.sendTurn.mock.calls, 1);
              } else {
                assert.lengthOf(source.startSession.mock.calls, 1, "inactive source restarted");
                assert.lengthOf(yield* source.listSessions(), 0);
                assert.deepEqual(after, before);
              }
            }).pipe(
              Effect.provide(
                makeRegistrySwitchLayer(driver, source.adapter, replacement.adapter, settingsLayer),
              ),
            );
          }),
      );
    }
  }
}

// A Pi startup that fails after registering its context, with teardown
// unproven, keeps the stopped context and persists no binding.
const startRetainedPiWithoutBinding = (
  source: ReturnType<typeof makeFakeCodexAdapter>,
  threadId: ThreadId,
  sourceId: ProviderInstanceId,
) =>
  Effect.gen(function* () {
    const provider = yield* ProviderService;
    const directory = yield* ProviderSessionDirectory;
    const startError = new ProviderAdapterRequestError({
      provider: "pi",
      method: "session/start-cleanup",
      detail: "Failed to prove Pi startup cleanup completed.",
    });
    const originalStart = source.startSession.getMockImplementation()!;
    source.startSession.mockImplementationOnce((input) =>
      originalStart(input).pipe(
        Effect.andThen(Effect.sync(() => source.retainStopped(input.threadId))),
        Effect.andThen(Effect.fail(startError)),
      ),
    );
    assertFailure(
      yield* Effect.result(
        provider.startSession(threadId, {
          provider: "pi",
          providerInstanceId: sourceId,
          threadId,
          runtimeMode: "full-access",
        }),
      ),
      startError,
    );
    assert.isTrue(Option.isNone(yield* directory.getBinding(threadId)));
    assert.isFalse(yield* source.hasSession(threadId));
    assert.lengthOf(yield* source.listSessions(), 1);
  });

const makeRetainedPiLayer = (source: ReturnType<typeof makeFakeCodexAdapter>) =>
  makeRegistrySwitchLayer(
    "pi",
    source.adapter,
    makeFakeCodexAdapter("droid").adapter,
    ServerSettingsService.layerTest({
      providerInstances: { pi_source: { driver: "pi", enabled: true } },
    }),
  );

it.effect("starts Pi using only the host provider's configured installation and profile", () => {
  const pi = makeFakeCodexAdapter("pi");
  const instanceId = asProviderInstanceId("pi_selected");
  const settings = ServerSettingsService.layerTest({
    providerInstances: {
      [instanceId]: {
        driver: "pi",
        enabled: true,
        config: { binaryPath: "/host/bin/pi" },
      },
    },
  });
  return Effect.gen(function* () {
    const provider = yield* ProviderService;
    const threadId = asThreadId("pi-settings-owned-install");
    yield* provider.startSession(threadId, {
      provider: "pi",
      providerInstanceId: instanceId,
      threadId,
      runtimeMode: "full-access",
      providerOptions: {
        pi: {
          binaryPath: "/client/bin/pi",
          agentDir: "/client/pi-profile",
          environment: { PATH: "/client/bin" },
        },
      },
    });
    assert.deepEqual(pi.startSession.mock.calls[0]?.[0].providerOptions, {
      pi: { binaryPath: "/host/bin/pi" },
    });
  }).pipe(
    Effect.provide(
      makeRegistrySwitchLayer("pi", pi.adapter, makeFakeCodexAdapter("droid").adapter, settings),
    ),
  );
});

it.effect("resumes a saved Pi session after selecting a CLI, within the same profile", () => {
  const pi = makeFakeCodexAdapter("pi");
  const settings = ServerSettingsService.layerTest({
    providerInstances: { pi: { driver: "pi", enabled: true } },
  });
  return Effect.gen(function* () {
    const provider = yield* ProviderService;
    const serverSettings = yield* ServerSettingsService;
    const threadId = asThreadId("pi-bundled-session");
    const startInput = { provider: "pi", threadId, runtimeMode: "full-access" } as const;
    const saved = yield* provider.startSession(threadId, startInput);
    assert.isDefined(saved.resumeCursor);
    yield* provider.stopRuntimeSession!({ threadId });

    const binaryPath = "/host/bin/pi";
    yield* serverSettings.updateSettings({
      providerInstances: { pi: { driver: "pi", enabled: true, config: { binaryPath } } },
    });
    yield* provider.startSession(threadId, startInput);
    assert.deepEqual(pi.startSession.mock.lastCall?.[0].resumeCursor, saved.resumeCursor);
    assert.equal(pi.startSession.mock.lastCall?.[0].providerOptions?.pi?.binaryPath, binaryPath);
    yield* provider.stopRuntimeSession!({ threadId });

    const agentDir = "/other/pi/account";
    yield* serverSettings.updateSettings({
      providerInstances: {
        pi: { driver: "pi", enabled: true, config: { binaryPath, agentDir } },
      },
    });
    yield* provider.startSession(threadId, startInput);
    assert.isUndefined(pi.startSession.mock.lastCall?.[0].resumeCursor);
    yield* provider.stopRuntimeSession!({ threadId });

    yield* serverSettings.updateSettings({
      providerInstances: {
        pi: {
          driver: "pi",
          enabled: true,
          config: { binaryPath, agentDir },
          environment: [{ name: "PI_CODING_AGENT_SESSION_DIR", value: "/other/pi/sessions" }],
        },
      },
    });
    yield* provider.startSession(threadId, startInput);
    assert.isUndefined(pi.startSession.mock.lastCall?.[0].resumeCursor);
  }).pipe(
    Effect.provide(
      makeRegistrySwitchLayer("pi", pi.adapter, makeFakeCodexAdapter("droid").adapter, settings),
    ),
  );
});

it.effect("stops a retained pi context without a binding after a failed startup", () =>
  Effect.gen(function* () {
    const source = makeFakeCodexAdapter("pi");
    const threadId = asThreadId("retained-pi-startup-stop");
    yield* Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      yield* startRetainedPiWithoutBinding(source, threadId, asProviderInstanceId("pi_source"));
      const stopError = new ProviderAdapterProcessError({
        provider: "pi",
        threadId,
        detail: "session teardown could not prove exit",
      });
      source.stopSession.mockImplementationOnce(() => Effect.fail(stopError));
      const retried = yield* Effect.result(provider.stopSession({ threadId }));
      assert.lengthOf(source.stopSession.mock.calls, 1, "retained context was not stopped");
      assert.equal(retried._tag, "Failure", "unproven cleanup must fail the stop");
      if (retried._tag === "Failure") assert.deepEqual(retried.failure, stopError);
      assert.lengthOf(yield* source.listSessions(), 1);
      yield* provider.stopSession({ threadId });
      assert.lengthOf(source.stopSession.mock.calls, 2);
      assert.lengthOf(yield* source.listSessions(), 0);
      yield* provider.stopSession({ threadId });
      assert.lengthOf(source.stopSession.mock.calls, 2);
      assert.isTrue(Option.isNone(yield* directory.getBinding(threadId)));
    }).pipe(Effect.provide(makeRetainedPiLayer(source)));
  }),
);

it.effect("keeps command routing on hasSession for a retained pi context without a binding", () =>
  Effect.gen(function* () {
    const source = makeFakeCodexAdapter("pi");
    const threadId = asThreadId("retained-pi-startup-route");
    yield* Effect.gen(function* () {
      const provider = yield* ProviderService;
      yield* startRetainedPiWithoutBinding(source, threadId, asProviderInstanceId("pi_source"));
      const sent = yield* Effect.result(provider.sendTurn({ threadId, input: "recover" }));
      assert.lengthOf(source.sendTurn.mock.calls, 0, "retained context received a turn");
      assert.equal(sent._tag, "Failure", "a retained context must not route a turn");
      if (sent._tag === "Failure") {
        assert.deepEqual(
          sent.failure,
          new ProviderValidationError({
            operation: "ProviderService.sendTurn",
            issue: `Cannot route thread '${threadId}' because no persisted provider binding exists.`,
            reason: "runtime-unavailable",
          }),
        );
      }
      assert.lengthOf(source.startSession.mock.calls, 1);
      assert.lengthOf(yield* source.listSessions(), 1);
    }).pipe(Effect.provide(makeRetainedPiLayer(source)));
  }),
);

for (const driver of ["pi", "antigravity"] as const) {
  it.effect(`persists the cursor a retained ${driver} context learned before a stop retry`, () =>
    Effect.gen(function* () {
      const source = makeFakeCodexAdapter(driver);
      const threadId = asThreadId(`retained-${driver}-stop-retry-cursor`);
      const sourceId = asProviderInstanceId(`${driver}_source`);
      const settingsLayer = ServerSettingsService.layerTest({
        providerInstances: { [sourceId]: { driver, enabled: true } },
      });
      yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const started = yield* provider.startSession(threadId, {
          provider: driver,
          providerInstanceId: sourceId,
          threadId,
          runtimeMode: "full-access",
        });
        // The adapter learned a native cursor before its binding write landed.
        const learnedCursor = { opaque: `learned-${driver}` };
        source.updateSession(threadId, (session) => ({ ...session, resumeCursor: learnedCursor }));
        const before = Option.getOrThrow(yield* directory.getBinding(threadId));
        assert.deepEqual(before.resumeCursor, started.resumeCursor);
        const stopError = new ProviderAdapterProcessError({
          provider: driver,
          threadId,
          detail: "session teardown could not prove exit",
        });
        source.stopSession.mockImplementationOnce((id) =>
          Effect.sync(() => source.retainStopped(id)).pipe(Effect.andThen(Effect.fail(stopError))),
        );
        assertFailure(yield* Effect.result(provider.stopRuntimeSession!({ threadId })), stopError);
        assert.isFalse(yield* source.hasSession(threadId));
        assert.lengthOf(yield* source.listSessions(), 1);
        assert.deepEqual(Option.getOrThrow(yield* directory.getBinding(threadId)), before);
        yield* provider.stopRuntimeSession!({ threadId });
        assert.lengthOf(source.stopSession.mock.calls, 2);
        assert.lengthOf(yield* source.listSessions(), 0);
        const stopped = Option.getOrThrow(yield* directory.getBinding(threadId));
        assert.equal(stopped.status, "stopped");
        assert.deepEqual(stopped.resumeCursor, learnedCursor, "retry persisted a stale cursor");
        yield* provider.sendTurn({ threadId, input: "resume" });
        assert.lengthOf(source.startSession.mock.calls, 2);
        assert.deepEqual(source.startSession.mock.calls[1]?.[0].resumeCursor, learnedCursor);
        assert.lengthOf(source.sendTurn.mock.calls, 1);
      }).pipe(
        Effect.provide(
          makeRegistrySwitchLayer(
            driver,
            source.adapter,
            makeFakeCodexAdapter("droid").adapter,
            settingsLayer,
          ),
        ),
      );
    }),
  );
}

for (const driver of ["pi", "antigravity"] as const) {
  it.effect(
    `hides a retained ${driver} context from routing but not safety checks after a failed stop of an active turn`,
    () =>
      Effect.gen(function* () {
        const source = makeFakeCodexAdapter(driver);
        const threadId = asThreadId(`retained-${driver}-active-turn-listing`);
        const sourceId = asProviderInstanceId(`${driver}_source`);
        const settingsLayer = ServerSettingsService.layerTest({
          providerInstances: { [sourceId]: { driver, enabled: true } },
        });
        yield* Effect.gen(function* () {
          const provider = yield* ProviderService;
          yield* provider.startSession(threadId, {
            provider: driver,
            providerInstanceId: sourceId,
            threadId,
            runtimeMode: "full-access",
          });
          const activeTurnId = asTurnId(`turn-${driver}-active`);
          source.updateSession(threadId, (session) => ({
            ...session,
            status: "running",
            activeTurnId,
          }));
          assert.deepEqual(
            (yield* provider.listSessions()).map((session) => [
              session.threadId,
              session.status,
              session.activeTurnId,
            ]),
            [[threadId, "running", activeTurnId]],
          );
          const stopError = new ProviderAdapterProcessError({
            provider: driver,
            threadId,
            detail: "session teardown could not prove exit",
          });
          // Pi lists a stopped context as closed. Antigravity keeps the running
          // turn it could not settle, so its snapshot still carries the turn id.
          source.stopSession.mockImplementationOnce((id) =>
            Effect.sync(() => {
              source.retainStopped(id);
              if (driver === "pi") {
                source.updateSession(id, (session) => ({ ...session, status: "closed" }));
              }
            }).pipe(Effect.andThen(Effect.fail(stopError))),
          );
          assertFailure(
            yield* Effect.result(provider.stopRuntimeSession!({ threadId })),
            stopError,
          );
          assert.isFalse(yield* source.hasSession(threadId));
          assert.isTrue(yield* source.adapter.hasRetainedSession!(threadId));
          assert.lengthOf(yield* source.listSessions(), 1, "the adapter must keep the context");
          // The live listing hides the retained context from routing and
          // queued turns. The retained listing keeps its turn visible to the
          // checkpoint revert guard, which must not race a process the stop
          // could not prove gone.
          assert.lengthOf(
            (yield* provider.listSessions()).filter((session) => session.threadId === threadId),
            0,
            "a retained context was listed as a live session",
          );
          assert.deepEqual(
            (yield* provider.listRetainedSessions!()).map((session) => [
              session.threadId,
              session.status,
              session.activeTurnId,
            ]),
            [[threadId, driver === "pi" ? "closed" : "running", activeTurnId]],
            "the retained context must stay visible to safety checks",
          );
          // The next send reaches recovery, which retries the cleanup and
          // starts a fresh runtime instead of waiting on the retained turn.
          yield* provider.sendTurn({ threadId, input: "recover" });
          assert.lengthOf(source.stopSession.mock.calls, 2);
          assert.lengthOf(source.startSession.mock.calls, 2);
          assert.lengthOf(source.sendTurn.mock.calls, 1);
          assert.isTrue(yield* source.hasSession(threadId));
          assert.deepEqual(yield* provider.listRetainedSessions!(), []);
          assert.deepEqual(
            (yield* provider.listSessions()).map((session) => [session.threadId, session.status]),
            [[threadId, "ready"]],
          );
        }).pipe(
          Effect.provide(
            makeRegistrySwitchLayer(
              driver,
              source.adapter,
              makeFakeCodexAdapter("droid").adapter,
              settingsLayer,
            ),
          ),
        );
      }),
  );
}

deletedRouting.layer("ProviderServiceLive deleted provider instances", (it) => {
  it.effect("stops sessions whose provider instance was deleted from settings", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const serverSettings = yield* ServerSettingsService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-deleted-instance");

      yield* serverSettings.updateSettings({
        providerInstances: {
          codex_work: {
            driver: "codex",
            displayName: "Codex Work",
          },
        },
      });

      yield* provider.startSession(threadId, {
        provider: "codex",
        providerInstanceId: "codex_work",
        threadId,
        runtimeMode: "full-access",
      });

      yield* serverSettings.updateSettings({ providerInstances: {} });
      deletedRouting.codex.stopSession.mockClear();

      yield* provider.stopSession({ threadId });

      assert.equal(deletedRouting.codex.stopSession.mock.calls.length, 1);
      assert.deepEqual(deletedRouting.codex.stopSession.mock.calls[0]?.[0], threadId);
      const binding = yield* directory.getBinding(threadId);
      assert.equal(Option.isNone(binding), true);
    }),
  );
});

it.effect(
  "ProviderServiceLive stops runtime sessions through the bound provider when instance ids are reused",
  () =>
    Effect.gen(function* () {
      const codex = makeFakeCodexAdapter("codex");
      const claude = makeFakeCodexAdapter("claudeAgent");
      const threadId = asThreadId("thread-bound-provider-cleanup");
      const providerInstanceId = asProviderInstanceId("work");
      const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
        Layer.provide(SqlitePersistenceMemory),
      );
      const directoryLayer = ProviderSessionDirectoryLive.pipe(
        Layer.provide(runtimeRepositoryLayer),
      );
      const registry: typeof ProviderAdapterRegistry.Service = {
        getByInstance: (instanceId) =>
          instanceId === providerInstanceId
            ? Effect.succeed(claude.adapter)
            : Effect.fail(new ProviderUnsupportedError({ provider: String(instanceId) })),
        getByProvider: (provider) =>
          provider === "codex"
            ? Effect.succeed(codex.adapter)
            : provider === "claudeAgent"
              ? Effect.succeed(claude.adapter)
              : Effect.fail(new ProviderUnsupportedError({ provider })),
        listProviders: () => Effect.succeed(["codex", "claudeAgent"]),
      };
      const providerLayer = makeProviderServiceLive().pipe(
        Layer.provide(Layer.succeed(ProviderAdapterRegistry, registry)),
        Layer.provide(directoryLayer),
        Layer.provide(
          ServerSettingsService.layerTest({
            providerInstances: {
              work: {
                driver: "claudeAgent",
                enabled: true,
              },
            },
          }),
        ),
      );

      yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        yield* codex.adapter.startSession({
          provider: "codex",
          providerInstanceId,
          threadId,
          cwd: "/tmp/project-bound-provider-cleanup",
          runtimeMode: "full-access",
        });
        yield* directory.upsert({
          threadId,
          provider: "codex",
          providerInstanceId,
          runtimeMode: "full-access",
          status: "running",
        });
        assert.equal(typeof provider.stopRuntimeSession, "function");
        if (provider.stopRuntimeSession) {
          yield* provider.stopRuntimeSession({ threadId });
        }
      }).pipe(Effect.provide(Layer.mergeAll(providerLayer, directoryLayer)));

      assert.equal(codex.stopSession.mock.calls.length, 1);
      assert.equal(claude.stopSession.mock.calls.length, 0);
    }),
);

routing.layer("ProviderServiceLive routing", (it) => {
  it.effect("keeps Claude chat launch provenance out of stored and client inputs", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-claude-interactive");
      const input = { provider: "claudeAgent", threadId, runtimeMode: "full-access" } as const;
      const adapter = routing.claude.adapter;
      const prewarmSession = vi.fn<NonNullable<typeof adapter.prewarmSession>>(() =>
        Effect.succeed(true),
      );
      Object.assign(adapter, { prewarmSession });
      yield* Effect.gen(function* () {
        yield* provider.prewarmDraftSession!(threadId, input);
        assert.deepInclude(prewarmSession.mock.calls[0]?.[0], { interactiveChat: {} });
        yield* provider.startSessionWithOutcome!(threadId, input, { interactiveChat: {} });
        assert.deepInclude(routing.claude.startSession.mock.calls.at(-1)?.[0], {
          interactiveChat: {},
        });
        yield* provider.stopSession({ threadId });
        const untrusted = { ...input, interactiveChat: {} };
        yield* provider.startSession(threadId, untrusted);
        assert.notProperty(routing.claude.startSession.mock.calls.at(-1)?.[0], "interactiveChat");
        yield* provider.stopSession({ threadId });
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            Reflect.deleteProperty(adapter, "prewarmSession");
          }),
        ),
      );
    }),
  );

  for (const action of [
    "prewarm",
    "prewarmWorktree",
    "sendTurn",
    "steerTurn",
    "automation",
  ] as const) {
    it.effect(`uses the current Claude dispatch origin on recovery for ${action}`, () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const threadId = asThreadId(`thread-claude-recover-${action}`);
        const input = { provider: "claudeAgent", threadId, runtimeMode: "full-access" } as const;
        yield* provider.startSessionWithOutcome!(
          threadId,
          input,
          action === "automation" ? { interactiveChat: {} } : {},
        );
        yield* routing.claude.stopSession(threadId);
        const count = routing.claude.startSession.mock.calls.length;
        if (action === "prewarm") {
          assert.isTrue(yield* provider.prewarmSession!({ threadId }));
        } else if (action === "prewarmWorktree") {
          // The turn that adopts this process names the same main checkout.
          assert.isTrue(yield* provider.prewarmSession!({ threadId, projectRoot: "/tmp/main" }));
        } else if (action === "automation") {
          const untrusted = { threadId, input: "background", interactiveChat: {} };
          yield* provider.sendTurn(untrusted);
        } else {
          yield* provider[action](
            { threadId, input: "continue" },
            { interactiveChat: { projectRoot: "/tmp/main" } },
          );
        }
        assert.lengthOf(routing.claude.startSession.mock.calls, count + 1);
        const resumed = routing.claude.startSession.mock.calls.at(-1)?.[0];
        assert.deepEqual(resumed?.resumeCursor, { opaque: `resume-${threadId}` });
        if (action === "automation") assert.notProperty(resumed, "interactiveChat");
        else
          assert.deepInclude(resumed, {
            interactiveChat: action === "prewarm" ? {} : { projectRoot: "/tmp/main" },
          });
        yield* provider.stopSession({ threadId });
      }),
    );
  }

  it.effect("does not stop a replacement runtime even when its createdAt is unchanged", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-runtime-stop-replacement-fence");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.updateSession(threadId, (session) => ({
        ...session,
        status: "connecting",
        createdAt: "2026-02-27T00:00:00.000Z",
      }));
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      yield* provider.stopRuntimeSession!({ threadId });
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.updateSession(threadId, (session) => ({
        ...session,
        createdAt: observed.session!.createdAt,
      }));
      const replacementTarget = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      assert.equal(replacementTarget.session!.createdAt, observed.session!.createdAt);
      assert.notEqual(replacementTarget.lifecycleGeneration, observed.lifecycleGeneration);
      const replacement = replacementTarget.session;
      const before = Option.getOrThrow(yield* directory.getBinding(threadId));
      const stops = routing.codex.stopSession.mock.calls.length;
      const stopped = yield* Effect.result(
        provider.stopRuntimeSession!({
          threadId,
          expectedLifecycleGeneration: observed.lifecycleGeneration,
        }),
      );
      assert.equal(routing.codex.stopSession.mock.calls.length, stops);
      assert.equal(stopped._tag, "Failure");
      if (stopped._tag === "Failure") {
        assert.equal(stopped.failure._tag, "ProviderValidationError");
        if (stopped.failure._tag === "ProviderValidationError")
          assert.equal(stopped.failure.reason, "stale-interaction");
      }
      assert.isTrue(yield* routing.codex.hasSession(threadId));
      assert.deepEqual(
        (yield* provider.listSessions()).find((session) => session.threadId === threadId),
        replacement,
      );
      assert.deepEqual(Option.getOrThrow(yield* directory.getBinding(threadId)), before);
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("stops the observed runtime after its ordinary status and timestamp updates", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-runtime-stop-updated-observation");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      routing.codex.updateSession(threadId, (session) => ({
        ...session,
        status: "connecting",
        updatedAt: "2099-02-27T00:00:00.000Z",
      }));
      const stops = routing.codex.stopSession.mock.calls.length;
      yield* provider.stopRuntimeSession!({
        threadId,
        expectedLifecycleGeneration: observed.lifecycleGeneration,
      });
      assert.equal(routing.codex.stopSession.mock.calls.length, stops + 1);
      assert.isFalse(yield* routing.codex.hasSession(threadId));
    }),
  );

  it.effect("does not stop an active runtime when none was observed by Stop", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-runtime-stop-unobserved-replacement");
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      assert.isNull(observed.session);
      assert.isNull(observed.lifecycleGeneration);
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const before = Option.getOrThrow(yield* directory.getBinding(threadId));
      const stops = routing.codex.stopSession.mock.calls.length;
      const stopped = yield* Effect.result(
        provider.stopRuntimeSession!({
          threadId,
          expectedLifecycleGeneration: observed.lifecycleGeneration,
        }),
      );
      assert.equal(stopped._tag, "Failure");
      assert.equal(routing.codex.stopSession.mock.calls.length, stops);
      assert.isTrue(yield* routing.codex.hasSession(threadId));
      assert.deepEqual(Option.getOrThrow(yield* directory.getBinding(threadId)), before);
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("still reaps an inactive retained runtime when none was observed by Stop", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-runtime-stop-retained-unobserved");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.retainStopped(threadId);
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      assert.isNull(observed.session);
      const stops = routing.codex.stopSession.mock.calls.length;
      yield* provider.stopRuntimeSession!({
        threadId,
        expectedLifecycleGeneration: observed.lifecycleGeneration,
      });
      assert.equal(routing.codex.stopSession.mock.calls.length, stops + 1);
      assert.isFalse(yield* routing.codex.hasSession(threadId));
      assert.isEmpty(yield* routing.codex.listSessions());
      assert.equal(Option.getOrThrow(yield* directory.getBinding(threadId)).status, "stopped");
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("preserves a pending send before the adapter exposes its active turn", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-reaper-pending-send");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const accepted = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      const originalSend = routing.codex.sendTurn.getMockImplementation()!;
      routing.codex.sendTurn.mockImplementationOnce((input) =>
        Deferred.succeed(accepted, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(originalSend(input)),
        ),
      );
      const sending = yield* provider
        .sendTurn({ threadId, input: "continue the goal", attachments: [] })
        .pipe(Effect.forkChild);
      yield* Deferred.await(accepted);
      const stops = routing.codex.stopSession.mock.calls.length;
      yield* provider.stopRuntimeSession!({ threadId, onlyIfIdleSince: new Date().toISOString() });
      assert.equal(routing.codex.stopSession.mock.calls.length, stops);
      yield* Deferred.succeed(release, undefined);
      const sent = yield* Fiber.join(sending);
      assert.isDefined(sent.turnId);
      assert.isTrue(yield* routing.codex.adapter.hasSession(threadId));
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("settles explicit Stop when an idle sweep arrives during teardown", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-stop-reaper-overlap");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const stopping = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      const originalStop = routing.codex.stopSession.getMockImplementation()!;
      routing.codex.stopSession.mockImplementationOnce((id) =>
        Deferred.succeed(stopping, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(originalStop(id)),
        ),
      );
      const explicitStop = yield* provider.stopSession({ threadId }).pipe(Effect.forkChild);
      yield* Deferred.await(stopping);
      const sweep = yield* provider.stopRuntimeSession!({
        threadId,
        onlyIfIdleSince: new Date().toISOString(),
      }).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(explicitStop);
      yield* Fiber.join(sweep);
      assert.isTrue(Option.isNone(yield* directory.getBinding(threadId)));
      assert.isFalse(yield* routing.codex.adapter.hasSession(threadId));
    }),
  );

  it.effect("starts another provider on a Codex thread only after a continuation reset", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-provider-handoff-reset");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* provider.stopSession({ threadId });
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });

      // Codex's native continuation is protected: a different provider cannot
      // silently take over a thread that still holds a Codex resume cursor.
      const refused = yield* Effect.exit(
        provider.startSession(threadId, {
          provider: "claudeAgent",
          threadId,
          runtimeMode: "full-access",
        }),
      );
      assert.isTrue(Exit.isFailure(refused));
      assert.include(
        String(Cause.squash((refused as Exit.Failure<unknown, unknown>).cause)),
        "native session storage is incompatible",
      );

      // A same-thread provider handoff requests the reset explicitly first.
      yield* provider.clearSessionResumeCursor!({ threadId });
      const handedOff = yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        runtimeMode: "full-access",
      });
      assert.equal(handedOff.provider, "claudeAgent");
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("moves a live Codex thread to Claude when the caller abandons its continuation", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-provider-rebind-abandon");
      const codex = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      assert.ok(codex.resumeCursor);
      routing.claude.startSession.mockClear();

      // A stored provider rebind (Group settings, an ordinary model save) asks
      // to leave the Codex history behind instead of resetting it first.
      const outcome = yield* provider.startSessionWithOutcome!(
        threadId,
        { provider: "claudeAgent", threadId, runtimeMode: "full-access" },
        { abandonOtherProviderContinuation: true },
      );

      assert.equal(outcome.session.provider, "claudeAgent");
      assert.isTrue(outcome.priorTranscriptBootstrapPending);
      assert.notProperty(routing.claude.startSession.mock.calls[0]?.[0] ?? {}, "resumeCursor");
      assert.isFalse(yield* routing.codex.adapter.hasSession(threadId));
      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(binding?.provider, "claudeAgent");
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect(
    "keeps a same-driver home change protected when continuation abandon is requested",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const threadId = asThreadId("thread-claude-home-abandon-boundary");
        yield* provider.startSession(threadId, {
          provider: "claudeAgent",
          threadId,
          providerOptions: { claudeAgent: { homePath: "/tmp/claude-abandon-home-a" } },
          runtimeMode: "full-access",
        });
        yield* provider.stopRuntimeSession!({ threadId });
        routing.claude.startSession.mockClear();

        const result = yield* Effect.result(
          provider.startSessionWithOutcome!(
            threadId,
            {
              provider: "claudeAgent",
              threadId,
              providerOptions: { claudeAgent: { homePath: "/tmp/claude-abandon-home-b" } },
              runtimeMode: "full-access",
            },
            { abandonOtherProviderContinuation: true },
          ),
        );

        assert.equal(result._tag, "Failure");
        assert.equal(routing.claude.startSession.mock.calls.length, 0);
      }),
  );

  it.effect("rejects transcript completion from a replaced provider generation", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      for (const targetProvider of ["codex", "claudeAgent"] as const) {
        const threadId = asThreadId(`thread-rebound-bootstrap-${targetProvider}`);
        yield* provider.startSessionWithOutcome!(
          threadId,
          { provider: "codex", threadId, runtimeMode: "full-access" },
          { registerPriorTranscriptBootstrapOnFreshStart: true },
        );
        const previousBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.ok(previousBinding?.lifecycleGeneration);
        yield* provider.stopRuntimeSession!({ threadId });
        yield* provider.startSessionWithOutcome!(
          threadId,
          { provider: targetProvider, threadId, runtimeMode: "full-access" },
          { abandonOtherProviderContinuation: true },
        );
        const currentBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.ok(currentBinding?.lifecycleGeneration);
        assert.notEqual(currentBinding?.lifecycleGeneration, previousBinding?.lifecycleGeneration);

        const staleCompletion = {
          threadId,
          expectedLifecycleGeneration: previousBinding!.lifecycleGeneration!,
        };
        const staleResult = yield* Effect.result(
          provider.completePriorTranscriptBootstrap!(staleCompletion),
        );
        assert.equal(staleResult._tag, "Failure");
        const retainedBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.isTrue(
          asRuntimePayloadRecord(retainedBinding?.runtimePayload).priorTranscriptBootstrapPending,
        );

        const acceptedCompletion = {
          threadId,
          expectedLifecycleGeneration: currentBinding!.lifecycleGeneration!,
        };
        yield* provider.completePriorTranscriptBootstrap!(acceptedCompletion);
        const completedBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.isFalse(
          asRuntimePayloadRecord(completedBinding?.runtimePayload).priorTranscriptBootstrapPending,
        );
        yield* provider.stopSession({ threadId });
      }
    }),
  );

  it.effect("retries runtime cleanup after the adapter becomes non-routable", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-runtime-cleanup-retry");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const bindingBefore = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const stopCallsBefore = routing.codex.stopSession.mock.calls.length;
      const originalStop = routing.codex.stopSession.getMockImplementation()!;
      routing.codex.stopSession.mockImplementationOnce((id) =>
        Effect.gen(function* () {
          // Real adapters stop routing before attempting process-tree cleanup.
          yield* originalStop(id);
          return yield* new ProviderAdapterProcessError({
            provider: "codex",
            threadId: id,
            detail: "Process exit could not be verified",
          });
        }),
      );
      const firstStop = yield* Effect.exit(provider.stopRuntimeSession!({ threadId }));
      assert.isTrue(Exit.isFailure(firstStop));
      assert.deepEqual(Option.getOrUndefined(yield* directory.getBinding(threadId)), bindingBefore);
      assert.isFalse(yield* routing.codex.adapter.hasSession(threadId));
      yield* provider.stopRuntimeSession!({ threadId });
      assert.equal(routing.codex.stopSession.mock.calls.length, stopCallsBefore + 2);
      const stoppedBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(stoppedBinding?.status, "stopped");
      assert.deepEqual(stoppedBinding?.resumeCursor, bindingBefore?.resumeCursor);
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("reports native resume and persists bootstrap state until completion", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-start-outcome");
      const upsertSpy = vi.spyOn(directory, "upsert");

      const initial = yield* provider.startSessionWithOutcome!(
        threadId,
        {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        },
        { registerPriorTranscriptBootstrapOnFreshStart: true },
      );
      assert.equal(upsertSpy.mock.calls.length, 1);
      const initialBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(
        asRuntimePayloadRecord(initialBinding?.runtimePayload).priorTranscriptBootstrapPending,
        true,
      );
      upsertSpy.mockRestore();
      yield* provider.stopRuntimeSession!({ threadId });
      const resumed = yield* provider.startSessionWithOutcome!(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });

      assert.equal(initial.nativeResumeAttempted, false);
      assert.equal(initial.nativeResumeSucceeded, false);
      assert.equal(initial.priorTranscriptBootstrapPending, true);
      assert.equal(resumed.nativeResumeAttempted, true);
      assert.equal(resumed.nativeResumeSucceeded, true);
      assert.equal(resumed.priorTranscriptBootstrapPending, true);
      assert.deepEqual(
        routing.codex.startSession.mock.calls.at(-1)?.[0]?.resumeCursor,
        initial.session.resumeCursor,
      );

      yield* provider.completePriorTranscriptBootstrap!({ threadId });
      yield* provider.stopRuntimeSession!({ threadId });
      const resumedAfterCompletion = yield* provider.startSessionWithOutcome!(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      assert.equal(resumedAfterCompletion.nativeResumeAttempted, true);
      assert.equal(resumedAfterCompletion.nativeResumeSucceeded, true);
      assert.equal(resumedAfterCompletion.priorTranscriptBootstrapPending, false);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("prepares a newly selected Codex account before reusing shared continuation", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-codex-shared-continuation-home");
      const fixture = yield* Effect.promise(() =>
        makeSharedCodexContinuationFixture(["personal", "work"], ["personal"]),
      );
      const initial = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        providerOptions: {
          codex: {
            homePath: fixture.homePath,
            shadowHomePath: fixture.shadowHomePath("personal"),
            accountId: "personal",
            environment: fixture.environment,
          },
        },
        runtimeMode: "full-access",
      });
      routing.codex.startSession.mockClear();
      assert.equal(
        isCodexSharedContinuationStatePrepared({
          env: { ...process.env, ...fixture.environment },
          homePath: fixture.homePath,
          shadowHomePath: fixture.shadowHomePath("work"),
          accountId: "work",
        }),
        false,
      );

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        providerOptions: {
          codex: {
            homePath: fixture.homePath,
            shadowHomePath: fixture.shadowHomePath("work"),
            accountId: "work",
            environment: fixture.environment,
          },
        },
        runtimeMode: "full-access",
      });

      assert.deepEqual(
        routing.codex.startSession.mock.calls[0]?.[0].resumeCursor,
        initial.resumeCursor,
      );
      assert.match(
        routing.codex.startSession.mock.calls[0]?.[0].expectedCodexContinuationGeneration ?? "",
        /^[0-9a-f-]{36}$/,
      );
      assert.equal(
        isCodexSharedContinuationStatePrepared({
          env: { ...process.env, ...fixture.environment },
          homePath: fixture.homePath,
          shadowHomePath: fixture.shadowHomePath("work"),
          accountId: "work",
        }),
        true,
      );
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }),
  );

  it.effect("never recreates a damaged persisted Codex continuation source", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-codex-damaged-shared-continuation-home");
      const fixture = yield* Effect.promise(() =>
        makeSharedCodexContinuationFixture(["personal", "work"], ["personal"]),
      );
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        providerOptions: {
          codex: {
            homePath: fixture.homePath,
            shadowHomePath: fixture.shadowHomePath("personal"),
            accountId: "personal",
            environment: fixture.environment,
          },
        },
        runtimeMode: "full-access",
      });
      const sourceSessionsPath = path.join(fixture.homePath, "sessions");
      fs.rmSync(sourceSessionsPath, { recursive: true, force: true });
      routing.codex.startSession.mockClear();
      routing.codex.stopSession.mockClear();

      const result = yield* Effect.result(
        provider.startSession(threadId, {
          provider: "codex",
          threadId,
          providerOptions: {
            codex: {
              homePath: fixture.homePath,
              shadowHomePath: fixture.shadowHomePath("work"),
              accountId: "work",
              environment: fixture.environment,
            },
          },
          runtimeMode: "full-access",
        }),
      );

      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.match(String(result.failure), /missing or damaged|refusing to recreate/);
      }
      assert.equal(routing.codex.startSession.mock.calls.length, 0);
      assert.equal(routing.codex.stopSession.mock.calls.length, 0);
      assert.equal(fs.existsSync(sourceSessionsPath), false);
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }),
  );

  it.effect("rejects incompatible stopped Claude home changes", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-claude-stopped-home-boundary");
      yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        providerOptions: { claudeAgent: { homePath: "/tmp/claude-stopped-home-a" } },
        runtimeMode: "full-access",
      });
      yield* provider.stopRuntimeSession!({ threadId });
      routing.claude.startSession.mockClear();

      const result = yield* Effect.result(
        provider.startSession(threadId, {
          provider: "claudeAgent",
          threadId,
          providerOptions: { claudeAgent: { homePath: "/tmp/claude-stopped-home-b" } },
          runtimeMode: "full-access",
        }),
      );

      assert.equal(result._tag, "Failure");
      assert.equal(routing.claude.startSession.mock.calls.length, 0);
    }),
  );

  it.effect("resumes a stopped Claude thread after behavior-only launch options change", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-claude-stopped-behavior-options");
      const homePath = "/tmp/claude-stopped-behavior-options";
      const initial = yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        providerOptions: {
          claudeAgent: { binaryPath: "claude", homePath, enableArtifacts: false },
        },
        runtimeMode: "full-access",
      });
      assert.ok(initial.resumeCursor);
      yield* provider.stopRuntimeSession!({ threadId });
      routing.claude.startSession.mockClear();

      yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        providerOptions: {
          claudeAgent: {
            binaryPath: "claude",
            homePath,
            enableArtifacts: true,
            maxThinkingTokens: 4096,
            permissionMode: "acceptEdits",
          },
        },
        runtimeMode: "full-access",
      });

      assert.equal(routing.claude.startSession.mock.calls.length, 1);
      const resumedStartInput = routing.claude.startSession.mock.calls[0]?.[0] as
        | { resumeCursor?: unknown }
        | undefined;
      assert.deepEqual(resumedStartInput?.resumeCursor, initial.resumeCursor);
    }),
  );

  it.effect("treats a Claude launch without an executable as the default `claude`", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-claude-default-executable");
      const homePath = "/tmp/claude-default-executable";
      // Imports used to save their copy's launch without the app-wide executable.
      const initial = yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        providerOptions: { claudeAgent: { homePath } },
        runtimeMode: "full-access",
      });
      assert.ok(initial.resumeCursor);
      yield* provider.stopRuntimeSession!({ threadId });
      routing.claude.startSession.mockClear();

      yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        providerOptions: {
          claudeAgent: { binaryPath: "claude", homePath, enableArtifacts: false },
        },
        runtimeMode: "full-access",
      });

      assert.equal(routing.claude.startSession.mock.calls.length, 1);
      const resumedStartInput = routing.claude.startSession.mock.calls[0]?.[0] as
        | { resumeCursor?: unknown }
        | undefined;
      assert.deepEqual(resumedStartInput?.resumeCursor, initial.resumeCursor);

      yield* provider.stopRuntimeSession!({ threadId });
      // A custom executable can be a wrapper with its own store, so it still must match.
      const custom = yield* Effect.result(
        provider.startSession(threadId, {
          provider: "claudeAgent",
          threadId,
          providerOptions: {
            claudeAgent: { binaryPath: "/custom/bin/claude", homePath },
          },
          runtimeMode: "full-access",
        }),
      );
      assert.equal(custom._tag, "Failure");
    }),
  );

  it.effect("skips a native fork through an earlier turn the provider cannot cut at", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const sourceThreadId = asThreadId("thread-fork-through-turn-source");
      const targetThreadId = asThreadId("thread-fork-through-turn-target");

      yield* provider.startSession(sourceThreadId, {
        provider: "codex",
        threadId: sourceThreadId,
        runtimeMode: "full-access",
      });
      const forkCallCount = routing.codex.forkThread.mock.calls.length;

      const result = yield* provider.forkThread!({
        sourceThreadId,
        threadId: targetThreadId,
        throughTurnId: TurnId.makeUnsafe("turn-earlier"),
        runtimeMode: "full-access",
      });

      // Forking at the latest point would hand the model turns the fork does not show.
      assert.equal(result, null);
      assert.equal(routing.codex.forkThread.mock.calls.length - forkCallCount, 0);
    }),
  );

  it.effect("reuses a deferred native fork binding and preserves its inherited cwd", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const sourceThreadId = asThreadId("thread-native-fork-source");
      const targetThreadId = asThreadId("thread-native-fork-target");

      yield* provider.startSession(sourceThreadId, {
        provider: "codex",
        threadId: sourceThreadId,
        cwd: "/tmp/native-fork-source",
        runtimeMode: "full-access",
      });
      const forkCallCount = routing.codex.forkThread.mock.calls.length;
      const forkInput = {
        sourceThreadId,
        threadId: targetThreadId,
        runtimeMode: "full-access" as const,
      };

      const first = yield* provider.forkThread!(forkInput);
      yield* provider.stopSession({ threadId: sourceThreadId });
      yield* directory.remove(sourceThreadId);
      const second = yield* provider.forkThread!(forkInput);
      const startsBeforeRecovery = routing.codex.startSession.mock.calls.length;
      yield* provider.sendTurn({
        threadId: targetThreadId,
        input: "continue the fork",
        attachments: [],
      });

      assert.deepEqual(second, first);
      assert.equal(routing.codex.forkThread.mock.calls.length - forkCallCount, 1);
      assert.equal(routing.codex.startSession.mock.calls.length, startsBeforeRecovery + 1);
      const recoveredStart = routing.codex.startSession.mock.calls.at(-1)?.[0];
      assert.equal(recoveredStart?.threadId, targetThreadId);
      assert.equal(recoveredStart?.cwd, "/tmp/native-fork-source");
      assert.deepEqual(recoveredStart?.resumeCursor, first?.resumeCursor);
      const targetBinding = Option.getOrUndefined(yield* directory.getBinding(targetThreadId));
      assert.equal(targetBinding?.status, "running");
      assert.equal(
        asRuntimePayloadRecord(targetBinding?.runtimePayload).cwd,
        "/tmp/native-fork-source",
      );

      yield* provider.stopSession({ threadId: targetThreadId });
    }),
  );

  it.effect("prewarms a stopped runtime from its binding and leaves a live one alone", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-prewarm");
      const prewarm = provider.prewarmSession!;

      assert.strictEqual(yield* prewarm({ threadId }), false);

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const startsAfterLaunch = routing.codex.startSession.mock.calls.length;
      assert.strictEqual(yield* prewarm({ threadId }), false);
      assert.strictEqual(routing.codex.startSession.mock.calls.length, startsAfterLaunch);

      // An idle stop leaves the binding behind; opening the chat resumes it.
      yield* routing.codex.stopSession(threadId);
      assert.strictEqual(yield* prewarm({ threadId }), true);
      assert.strictEqual(routing.codex.startSession.mock.calls.length, startsAfterLaunch + 1);
      const prewarmStart = routing.codex.startSession.mock.calls.at(-1)?.[0];
      assert.strictEqual(prewarmStart?.threadId, threadId);
      assert.deepStrictEqual(prewarmStart?.resumeCursor, { opaque: `resume-${threadId}` });

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("prewarms a draft through the adapter without binding or starting it", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-draft-prewarm");
      const otherThreadId = asThreadId("thread-draft-prewarm-other");
      const draftInput = (id: ThreadId) =>
        ({ provider: "codex", threadId: id, runtimeMode: "full-access" }) as const;
      const adapter: {
        -readonly [K in keyof ProviderAdapterShape<ProviderAdapterError>]: ProviderAdapterShape<ProviderAdapterError>[K];
      } = routing.codex.adapter;
      const startsBefore = routing.codex.startSession.mock.calls.length;

      // An adapter without the capability is left exactly as it was.
      assert.strictEqual(
        yield* provider.prewarmDraftSession!(threadId, draftInput(threadId)),
        false,
      );

      const prewarmSession = vi.fn<NonNullable<typeof adapter.prewarmSession>>(() =>
        Effect.succeed(true),
      );
      const releasePrewarmedSession = vi.fn<NonNullable<typeof adapter.releasePrewarmedSession>>(
        () => Effect.void,
      );
      Object.assign(adapter, { prewarmSession, releasePrewarmedSession });
      const previousGetByInstance = routing.registry.getByInstance;
      // The registry creates a new facade each time, even for the same provider account.
      Object.assign(routing.registry, { getByInstance: () => Effect.succeed({ ...adapter }) });
      yield* Effect.gen(function* () {
        assert.strictEqual(
          yield* provider.prewarmDraftSession!(threadId, draftInput(threadId)),
          true,
        );
        assert.deepInclude(prewarmSession.mock.calls[0]?.[0], {
          threadId,
          provider: "codex",
          runtimeMode: "full-access",
          enableComputerControl: false,
          autoApproveSynaraTools: false,
        });
        assert.strictEqual(routing.codex.startSession.mock.calls.length, startsBefore);
        // Nothing was bound: the ordinary prewarm still finds no runtime to resume.
        assert.strictEqual(yield* provider.prewarmSession!({ threadId }), false);

        yield* provider.prewarmDraftSession!(threadId, draftInput(threadId));
        assert.strictEqual(prewarmSession.mock.calls.length, 2);
        assert.deepStrictEqual(releasePrewarmedSession.mock.calls, []);

        // One holder: another draft releases the first before taking its place.
        yield* provider.prewarmDraftSession!(otherThreadId, draftInput(otherThreadId));
        assert.deepStrictEqual(releasePrewarmedSession.mock.calls, [[threadId]]);

        yield* provider.releaseDraftPrewarm!(threadId);
        assert.strictEqual(releasePrewarmedSession.mock.calls.length, 1);
        yield* provider.releaseDraftPrewarm!(otherThreadId);
        assert.deepStrictEqual(releasePrewarmedSession.mock.calls.at(-1), [otherThreadId]);

        // A thread that already runs is never prewarmed as a draft.
        yield* provider.startSession(threadId, draftInput(threadId));
        const prewarmsBefore = prewarmSession.mock.calls.length;
        assert.strictEqual(
          yield* provider.prewarmDraftSession!(threadId, draftInput(threadId)),
          false,
        );
        assert.strictEqual(prewarmSession.mock.calls.length, prewarmsBefore);
        yield* provider.stopSession({ threadId });
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            delete adapter.prewarmSession;
            delete adapter.releasePrewarmedSession;
            if (previousGetByInstance) {
              Object.assign(routing.registry, { getByInstance: previousGetByInstance });
            } else {
              Reflect.deleteProperty(routing.registry, "getByInstance");
            }
          }),
        ),
      );
    }),
  );

  it.effect("releases a draft left while its runtime is still launching", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-draft-prewarm-release-in-flight");
      const adapter: {
        -readonly [K in keyof ProviderAdapterShape<ProviderAdapterError>]: ProviderAdapterShape<ProviderAdapterError>[K];
      } = routing.codex.adapter;
      const started = yield* Deferred.make<void>();
      const complete = yield* Deferred.make<void>();
      const releasePrewarmedSession = vi.fn<NonNullable<typeof adapter.releasePrewarmedSession>>(
        () => Effect.void,
      );
      Object.assign(adapter, {
        prewarmSession: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(complete)),
            Effect.as(true),
          ),
        releasePrewarmedSession,
      });
      yield* Effect.gen(function* () {
        const prewarming = yield* provider.prewarmDraftSession!(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        }).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        const leaving = yield* provider.releaseDraftPrewarm!(threadId).pipe(Effect.forkChild);
        yield* sleep(20);
        yield* Deferred.succeed(complete, undefined);
        yield* Fiber.join(prewarming);
        yield* Fiber.join(leaving);
        assert.deepStrictEqual(releasePrewarmedSession.mock.calls, [[threadId]]);
      }).pipe(
        Effect.ensuring(Deferred.succeed(complete, undefined)),
        Effect.ensuring(
          Effect.sync(() => {
            delete adapter.prewarmSession;
            delete adapter.releasePrewarmedSession;
          }),
        ),
      );
    }),
  );

  it.effect("finishes prewarm recovery when its requesting client disconnects", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-prewarm-disconnected");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* routing.codex.stopSession(threadId);

      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const originalStart = routing.codex.startSession.getMockImplementation();
      assert.isDefined(originalStart);
      let recoveryGeneration: string | undefined;
      routing.codex.startSession.mockImplementationOnce((input) => {
        recoveryGeneration = input.lifecycleGeneration;
        return Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(originalStart!(input)),
        );
      });

      const request = yield* provider.prewarmSession!({ threadId }).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(request);
      yield* Deferred.succeed(release, undefined);
      yield* waitUntilEffect(
        () =>
          directory
            .getBinding(threadId)
            .pipe(
              Effect.map(
                Option.exists((binding) => binding.lifecycleGeneration === recoveryGeneration),
              ),
            ),
        500,
        20,
        "prewarm recovery remains owned after request cancellation",
      );

      // A ready event from the recovered runtime must still reach durable state.
      const eventId = asEventId("evt-prewarm-after-disconnect");
      routing.codex.emit({
        type: "session.state.changed",
        eventId,
        provider: "codex",
        threadId,
        lifecycleGeneration: recoveryGeneration,
        createdAt: new Date().toISOString(),
        payload: { state: "ready" },
      });
      yield* waitUntilEffect(
        () =>
          directory
            .getBinding(threadId)
            .pipe(
              Effect.map(
                Option.exists(
                  (binding) =>
                    binding.status === "running" &&
                    asRuntimePayloadRecord(binding.runtimePayload).lastRuntimeEvent ===
                      "session.state.changed",
                ),
              ),
            ),
        500,
        20,
        "recovered runtime ready event accepted",
      );
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("carries autoApproveSynaraTools and extra folders through session recovery", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-autoapprove-recovery");
      const additionalDirectories = ["/tmp/repos/api", "/tmp/repos/shared"];

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
        autoApproveSynaraTools: true,
        additionalDirectories,
      });
      const persistedPayload = asRuntimePayloadRecord(
        Option.getOrUndefined(yield* directory.getBinding(threadId))?.runtimePayload,
      );
      assert.strictEqual(persistedPayload.autoApproveSynaraTools, true);
      assert.deepStrictEqual(persistedPayload.additionalDirectories, additionalDirectories);

      // Kill the runtime out from under the binding: the next turn must
      // recover the session with the same approval set and folder grant it
      // was spawned with.
      yield* routing.codex.stopSession(threadId);
      yield* provider.sendTurn({
        threadId,
        input: "keep going",
        attachments: [],
      });

      const recoveredStart = routing.codex.startSession.mock.calls.at(-1)?.[0];
      assert.strictEqual(recoveredStart?.threadId, threadId);
      assert.strictEqual(recoveredStart?.autoApproveSynaraTools, true);
      assert.deepStrictEqual(recoveredStart?.additionalDirectories, additionalDirectories);
      const recovered = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.strictEqual(
        asRuntimePayloadRecord(recovered?.runtimePayload).autoApproveSynaraTools,
        true,
      );
      // The reactor reads these grants to notice a folder edit on a recovered runtime.
      assert.deepStrictEqual(
        yield* provider.getSessionAdditionalDirectories!(threadId),
        additionalDirectories,
      );

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("keeps a Codex import private after a failed provider switch", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const settings = yield* ServerSettingsService;
      const previousInstances = (yield* settings.getSettings).providerInstances;
      const threadId = asThreadId("external-import-copy");
      const forkCallCount = routing.codex.forkThread.mock.calls.length;
      const starts = routing.codex.startSession.mock.calls.length;
      const importRoot = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-import-"));
      const codexHome = path.join(importRoot, "codex-home");
      fs.mkdirSync(codexHome, { recursive: true });
      fs.writeFileSync(path.join(codexHome, "config.toml"), "", "utf8");
      const importEnvironment = {
        CODEX_HOME: codexHome,
        SYNARA_HOME: path.join(importRoot, "synara-runtime"),
      };
      yield* settings.updateSettings({
        providerInstances: {
          ...previousInstances,
          codex: {
            driver: "codex",
            config: { binaryPath: "/custom/bin/codex" },
            environment: Object.entries(importEnvironment).map(([name, value]) => ({
              name,
              value,
              sensitive: false,
            })),
          },
        },
      });
      const input = {
        threadId,
        provider: "codex" as const,
        externalThreadId: "external-original",
        codexImportSource: {
          home: codexHome,
          rolloutPath: path.join(codexHome, "sessions", "source.jsonl"),
        },
        sourceCwd: "/repo/original",
        cwd: "/repo/original",
        modelSelection: { provider: "codex" as const, model: "gpt-5.4" },
        providerOptions: {
          codex: {
            binaryPath: "/custom/bin/codex",
            environment: importEnvironment,
          },
        },
        runtimeMode: "full-access" as const,
      };
      routing.codex.forkThread.mockImplementationOnce(() =>
        Effect.succeed({
          threadId,
          resumeCursor: { threadId: "independent-copy" },
        }),
      );
      const first = yield* provider.importExternalThread!(input);
      const firstBinding = Option.getOrThrow(yield* directory.getBinding(threadId));
      assert.equal(typeof firstBinding.lifecycleGeneration, "string");
      const importedGeneration = readCodexSharedContinuationGeneration({
        codexImportHome: routingCodexImportHome,
      });
      assert.deepEqual(fs.readdirSync(codexHome), ["config.toml"]);
      assert.equal(first.codexImportGeneration, importedGeneration);
      if (!importedGeneration) {
        assert.fail("Expected the import to establish a private continuation generation.");
      }
      assert.deepEqual(routing.codex.forkThread.mock.calls.at(-1)?.[0], {
        threadId,
        sourceThreadId: asThreadId("external-original"),
        sourceResumeCursor: { threadId: "external-original" },
        sourceCwd: input.sourceCwd,
        cwd: input.cwd,
        // The copy is made in the resolved account.
        modelSelection: { ...input.modelSelection, instanceId: "codex" },
        providerOptions: input.providerOptions,
        providerInstanceId: "codex",
        runtimeMode: input.runtimeMode,
        lifecycleGeneration: firstBinding.lifecycleGeneration,
        expectedCodexContinuationGeneration: importedGeneration,
        codexImportHome: routingCodexImportHome,
        codexImportSource: input.codexImportSource,
        requireCompletedSource: true,
      });
      yield* provider.stopRuntimeSession!({ threadId });
      const second = yield* provider.importExternalThread!(input);
      assert.deepEqual(second, first);
      assert.equal(routing.codex.forkThread.mock.calls.length - forkCallCount, 1);
      assert.equal(routing.codex.startSession.mock.calls.length, starts);
      const stopped = Option.getOrThrow(yield* directory.getBinding(threadId));
      assert.equal(stopped.status, "stopped");
      assert.deepEqual(stopped.resumeCursor, { threadId: "independent-copy" });
      assert.equal(asRuntimePayloadRecord(stopped.runtimePayload).cwd, input.cwd);
      // Runtime environments never persist; the binding keeps the redacted copy.
      assert.deepEqual(asRuntimePayloadRecord(stopped.runtimePayload).providerOptions, {
        codex: { ...input.providerOptions.codex, environment: {} },
      });
      // The copy records the launch identity a normal start would, so it can resume.
      assert.equal(asRuntimePayloadRecord(stopped.runtimePayload).providerInstanceId, "codex");
      assert.match(
        String(asRuntimePayloadRecord(stopped.runtimePayload).continuationIdentity),
        new RegExp(`^codex:import-v1:${importedGeneration}:`),
      );
      const mismatch = yield* Effect.result(
        provider.importExternalThread!({ ...input, externalThreadId: "different-source" }),
      );
      assert.equal(mismatch._tag, "Failure");
      yield* provider.startSession(threadId, {
        threadId,
        provider: input.provider,
        cwd: input.cwd,
        modelSelection: input.modelSelection,
        providerOptions: input.providerOptions,
        runtimeMode: input.runtimeMode,
      });
      const resume = routing.codex.startSession.mock.calls.at(-1)?.[0];
      assert.deepEqual(resume?.resumeCursor, first.resumeCursor);
      assert.equal(resume?.codexImportHome, routingCodexImportHome);
      assert.equal(resume?.expectedCodexContinuationGeneration, importedGeneration);

      const replacementError = new ProviderAdapterProcessError({
        provider: "claudeAgent",
        threadId,
        detail: "replacement could not start",
      });
      routing.claude.startSession.mockImplementationOnce(() => Effect.fail(replacementError));
      assertFailure(
        yield* Effect.result(
          provider.startSessionWithOutcome!(
            threadId,
            { threadId, provider: "claudeAgent", runtimeMode: input.runtimeMode },
            { abandonOtherProviderContinuation: true },
          ),
        ),
        replacementError,
      );
      const restored = Option.getOrThrow(yield* directory.getBinding(threadId));
      const restoredLaunch = routing.codex.startSession.mock.calls.at(-1)?.[0];
      assert.deepEqual(restoredLaunch?.providerOptions?.codex?.environment, importEnvironment);
      assert.equal(restored.provider, "codex");
      assert.deepEqual(restored.resumeCursor, first.resumeCursor);
      assert.equal(
        asRuntimePayloadRecord(restored.runtimePayload).continuationIdentity,
        asRuntimePayloadRecord(stopped.runtimePayload).continuationIdentity,
      );
      assert.deepEqual(fs.readdirSync(codexHome), ["config.toml"]);
      yield* provider.stopSession({ threadId });
      yield* settings.updateSettings({ providerInstances: previousInstances });
      fs.rmSync(importRoot, { recursive: true, force: true });
    }),
  );

  it.effect(
    "establishes the Codex continuation generation on first import and reuses it on retry",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("external-import-codex-generation");
        const importRoot = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-import-retry-"));
        const codexHome = path.join(importRoot, "codex-home");
        fs.mkdirSync(codexHome, { recursive: true });
        fs.writeFileSync(path.join(codexHome, "config.toml"), "", "utf8");
        const importEnvironment = { SYNARA_HOME: path.join(importRoot, "synara-runtime") };
        const input = {
          threadId,
          provider: "codex" as const,
          externalThreadId: "external-original",
          codexImportSource: {
            home: codexHome,
            rolloutPath: path.join(codexHome, "sessions", "source.jsonl"),
          },
          sourceCwd: "/repo/original",
          modelSelection: { provider: "codex" as const, model: "gpt-5.4" },
          providerOptions: { codex: { homePath: codexHome, environment: importEnvironment } },
          runtimeMode: "full-access" as const,
        };
        // The native account's history remains independent from the import store.
        assert.equal(
          isCodexSharedContinuationStatePrepared({
            env: { ...process.env, ...importEnvironment },
            homePath: codexHome,
          }),
          false,
        );
        const forkCallCount = routing.codex.forkThread.mock.calls.length;
        routing.codex.forkThread
          .mockImplementationOnce((forkInput) =>
            Effect.succeed({
              threadId: forkInput.threadId,
              resumeCursor: { threadId: "independent-copy-first" },
            }),
          )
          .mockImplementationOnce((forkInput) =>
            Effect.succeed({
              threadId: forkInput.threadId,
              resumeCursor: { threadId: "independent-copy-second" },
            }),
          );

        yield* provider.importExternalThread!(input);
        const generation = readCodexSharedContinuationGeneration({
          codexImportHome: routingCodexImportHome,
        });
        assert.deepEqual(fs.readdirSync(codexHome), ["config.toml"]);
        assert.match(generation ?? "", /^[0-9a-f-]{36}$/);
        assert.equal(
          routing.codex.forkThread.mock.calls.at(-1)?.[0].expectedCodexContinuationGeneration,
          generation,
        );
        const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
        assert.match(
          String(asRuntimePayloadRecord(binding.runtimePayload).continuationIdentity),
          new RegExp(`^codex:import-v1:${generation}:`),
        );

        // Retrying after the first binding is discarded prepares the same
        // already-established generation instead of minting a new one.
        yield* provider.stopRuntimeSession!({ threadId });
        yield* directory.remove(threadId);
        yield* provider.importExternalThread!(input);
        assert.equal(
          routing.codex.forkThread.mock.calls.at(-1)?.[0].expectedCodexContinuationGeneration,
          generation,
        );
        assert.equal(routing.codex.forkThread.mock.calls.length - forkCallCount, 2);

        yield* provider.stopSession({ threadId });
        fs.rmSync(importRoot, { recursive: true, force: true });
      }),
  );

  it.effect("rejects Codex external imports when the prepared continuation source is damaged", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("external-import-damaged-continuation");
      const fixture = yield* Effect.promise(() => makeSharedCodexContinuationFixture(["imported"]));
      yield* Effect.promise(() =>
        prepareCodexHomeOverlay({
          codexImportHome: routingCodexImportHome,
          homePath: fixture.homePath,
          env: { ...process.env, ...fixture.environment },
        }),
      );
      const sessions = path.join(routingCodexImportHome, "sessions");
      const held = path.join(fixture.root, "held-sessions");
      fs.renameSync(sessions, held);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          fs.renameSync(held, sessions);
          fs.rmSync(fixture.root, { recursive: true, force: true });
        }),
      );
      const forkCallCount = routing.codex.forkThread.mock.calls.length;

      const result = yield* Effect.result(
        provider.importExternalThread!({
          threadId,
          provider: "codex",
          externalThreadId: "external-original",
          codexImportSource: {
            home: fixture.homePath,
            rolloutPath: path.join(fixture.homePath, "sessions", "source.jsonl"),
          },
          sourceCwd: "/repo/original",
          modelSelection: { provider: "codex", model: "gpt-5.4" },
          providerOptions: {
            codex: {
              homePath: fixture.homePath,
              shadowHomePath: fixture.shadowHomePath("imported"),
              accountId: "imported",
              environment: fixture.environment,
            },
          },
          runtimeMode: "full-access",
        }),
      );

      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.match(String(result.failure), /missing|damaged|refusing to recreate/);
      }
      assert.equal(routing.codex.forkThread.mock.calls.length - forkCallCount, 0);
      assert.equal(Option.isNone(yield* directory.getBinding(threadId)), true);
    }).pipe(Effect.scoped),
  );

  it.effect("fails native imports without transcript fallback and retires failed runtimes", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("external-import-failure");
      const stops = routing.codex.stopSession.mock.calls.length;
      routing.codex.forkThread.mockImplementationOnce(() =>
        Effect.fail(
          new ProviderAdapterRequestError({
            provider: "codex",
            method: "thread/fork",
            detail: "native copy failed",
          }),
        ),
      );
      const result = yield* Effect.result(
        provider.importExternalThread!({
          threadId,
          provider: "codex",
          externalThreadId: "source",
          codexImportSource: {
            home: routingImportRoot,
            rolloutPath: path.join(routingImportRoot, "source.jsonl"),
          },
          sourceCwd: "/missing/project",
          providerOptions: { codex: { homePath: routingImportRoot } },
          modelSelection: { provider: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
        }),
      );
      assert.equal(result._tag, "Failure");
      assert.equal(routing.codex.stopSession.mock.calls.length - stops, 2);
      assert.equal(Option.isNone(yield* directory.getBinding(threadId)), true);
    }),
  );

  it.effect("retires an interrupted native import before releasing its lifecycle lock", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("external-import-interrupted");
      const started = yield* Deferred.make<void>();
      const stops = routing.codex.stopSession.mock.calls.length;
      routing.codex.forkThread.mockImplementationOnce(() =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      );
      const fiber = yield* provider.importExternalThread!({
        threadId,
        provider: "codex",
        externalThreadId: "source",
        codexImportSource: {
          home: routingImportRoot,
          rolloutPath: path.join(routingImportRoot, "source.jsonl"),
        },
        sourceCwd: "/repo/source",
        providerOptions: { codex: { homePath: routingImportRoot } },
        modelSelection: { provider: "codex", model: "gpt-5.4" },
        runtimeMode: "full-access",
      }).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      assert.equal(routing.codex.stopSession.mock.calls.length - stops, 2);
      assert.equal(Option.isNone(yield* directory.getBinding(threadId)), true);
    }),
  );

  it.effect("rejects native imports that accidentally return the original cursor", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("external-import-original-cursor");
      routing.claude.forkThread.mockImplementationOnce(() =>
        Effect.succeed({
          threadId,
          resumeCursor: { resume: "source" },
        }),
      );
      const result = yield* Effect.result(
        provider.importExternalThread!({
          threadId,
          provider: "claudeAgent",
          externalThreadId: "source",
          sourceCwd: "/repo/project",
          modelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
          runtimeMode: "full-access",
        }),
      );
      assert.equal(result._tag, "Failure");
      assert.equal(Option.isNone(yield* directory.getBinding(threadId)), true);
    }),
  );

  it.effect(
    "copies a Claude conversation in its source account and binds the copy to the destination",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const serverSettings = yield* ServerSettingsService;
        const previous = (yield* serverSettings.getSettings).providerInstances;
        const threadId = asThreadId("external-import-other-account");
        const importRoot = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-import-dest-"));
        const workHome = path.join(importRoot, "work");
        const sourceHome = path.join(importRoot, "home");
        yield* serverSettings.updateSettings({
          providerInstances: {
            ...previous,
            claude_work: { driver: "claudeAgent", config: { homePath: workHome } },
            claude_home: { driver: "claudeAgent", config: { homePath: sourceHome } },
          },
        });
        const forkCallCount = routing.claude.forkThread.mock.calls.length;
        routing.claude.forkThread.mockImplementationOnce((forkInput) =>
          Effect.succeed({
            threadId: forkInput.threadId,
            resumeCursor: { resume: "copy-session" },
          }),
        );
        const input = {
          threadId,
          provider: "claudeAgent" as const,
          externalThreadId: "source-session",
          sourceCwd: "/repo/project",
          modelSelection: {
            provider: "claudeAgent" as const,
            instanceId: asProviderInstanceId("claude_work"),
            model: "claude-opus-4-6",
          },
          runtimeMode: "approval-required" as const,
          sourceProviderInstanceId: asProviderInstanceId("claude_home"),
        };

        const first = yield* provider.importExternalThread!(input);

        const forkInput = routing.claude.forkThread.mock.calls.at(-1)?.[0];
        assert.equal(forkInput?.providerInstanceId, "claude_work");
        assert.equal(forkInput?.providerOptions?.claudeAgent?.homePath, workHome);
        assert.equal(forkInput?.importSource?.providerInstanceId, "claude_home");
        assert.equal(forkInput?.importSource?.providerOptions?.claudeAgent?.homePath, sourceHome);
        const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
        assert.equal(binding.providerInstanceId, "claude_work");
        assert.equal(
          asRuntimePayloadRecord(binding.runtimePayload).importSourceProviderInstanceId,
          "claude_home",
        );

        // A retry with the same accounts adopts the copy; another source account cannot.
        yield* provider.stopRuntimeSession!({ threadId });
        assert.deepEqual(yield* provider.importExternalThread!(input), first);
        assert.equal(routing.claude.forkThread.mock.calls.length - forkCallCount, 1);
        const otherSource = yield* Effect.result(
          provider.importExternalThread!({
            ...input,
            sourceProviderInstanceId: asProviderInstanceId("claudeAgent"),
          }),
        );
        assert.equal(otherSource._tag, "Failure");
        const codexFromOtherStore = yield* Effect.result(
          provider.importExternalThread!({
            threadId: asThreadId("external-import-codex-other-store"),
            provider: "codex",
            externalThreadId: "codex-source",
            sourceCwd: "/repo/project",
            modelSelection: { provider: "codex", model: "gpt-5.4" },
            runtimeMode: "approval-required",
            sourceProviderInstanceId: asProviderInstanceId("codex_work"),
          }),
        );
        assert.equal(codexFromOtherStore._tag, "Failure");

        yield* provider.stopSession({ threadId });
        yield* serverSettings.updateSettings({ providerInstances: previous });
        fs.rmSync(importRoot, { recursive: true, force: true });
      }),
  );

  it.effect("fork source overrides explicit and persisted resume cursors", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-external-fork");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        resumeCursor: { threadId: "persisted-thread" },
        runtimeMode: "full-access",
      });
      routing.codex.startSession.mockClear();

      const forkSourceResumeCursor = { threadId: "external-thread" };
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        forkSourceResumeCursor,
        resumeCursor: { threadId: "explicit-thread" },
        runtimeMode: "full-access",
      });

      const startInput = routing.codex.startSession.mock.calls[0]?.[0];
      assert.deepEqual(startInput?.forkSourceResumeCursor, forkSourceResumeCursor);
      assert.equal(startInput?.resumeCursor, undefined);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("runs the idempotent adapter cleanup barrier for an inactive binding", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-explicit-stop-inactive");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      routing.codex.stopSession.mockClear();
      routing.codex.hasSession.mockReturnValueOnce(Effect.succeed(false));

      yield* provider.stopSession({ threadId });

      assert.deepEqual(routing.codex.stopSession.mock.calls, [[threadId]]);
      assert.equal(Option.isNone(yield* directory.getBinding(threadId)), true);
    }),
  );

  it.effect("serializes lifecycle mutations and persists a fresh generation per start", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-lifecycle-generation");
      const startInput: ProviderSessionStartInput = {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      };

      yield* provider.startSession(threadId, startInput);
      const firstBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const firstGeneration = firstBinding?.lifecycleGeneration;
      assert.equal(typeof firstGeneration, "string");

      yield* provider.stopSession({ threadId });
      yield* provider.stopSession({ threadId });
      yield* provider.startSession(threadId, startInput);
      const secondBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const secondGeneration = secondBinding?.lifecycleGeneration;
      assert.equal(typeof secondGeneration, "string");
      assert.notEqual(secondGeneration, firstGeneration);
      const secondStatus = secondBinding?.status;
      const secondActiveTurnId = asRuntimePayloadRecord(secondBinding?.runtimePayload).activeTurnId;

      const responseCallCount = routing.codex.respondToRequest.mock.calls.length;
      const staleResponse = yield* Effect.result(
        provider.respondToRequest({
          threadId,
          requestId: asRequestId("request-from-old-generation"),
          lifecycleGeneration: String(firstGeneration),
          decision: "accept",
        }),
      );
      assertFailure(
        staleResponse,
        new ProviderValidationError({
          operation: "ProviderService.respondToRequest",
          issue: `Cannot respond to stale request 'request-from-old-generation' from provider generation '${String(firstGeneration)}'.`,
          reason: "stale-interaction",
        }),
      );
      assert.equal(routing.codex.respondToRequest.mock.calls.length, responseCallCount);

      const userInputResponseCallCount = routing.codex.respondToUserInput.mock.calls.length;
      const staleUserInputResponse = yield* Effect.result(
        provider.respondToUserInput({
          threadId,
          requestId: asRequestId("user-input-from-old-generation"),
          lifecycleGeneration: String(firstGeneration),
          answers: { answer: "stale" },
        }),
      );
      assertFailure(
        staleUserInputResponse,
        new ProviderValidationError({
          operation: "ProviderService.respondToUserInput",
          issue: `Cannot respond to stale request 'user-input-from-old-generation' from provider generation '${String(firstGeneration)}'.`,
          reason: "stale-interaction",
        }),
      );
      assert.equal(routing.codex.respondToUserInput.mock.calls.length, userInputResponseCallCount);

      yield* routing.codex.waitForRuntimeSubscribers();
      routing.codex.emit({
        type: "session.exited",
        eventId: asEventId("runtime-old-generation-exited"),
        provider: "codex",
        threadId,
        createdAt: "2026-07-14T14:00:00.000Z",
        lifecycleGeneration: String(firstGeneration),
        payload: { reason: "late old-runtime exit" },
      });
      routing.codex.emit({
        type: "session.state.changed",
        eventId: asEventId("runtime-current-generation-ready"),
        provider: "codex",
        threadId,
        createdAt: "2026-07-14T14:00:01.000Z",
        lifecycleGeneration: String(secondGeneration),
        payload: { state: "ready" },
      });
      yield* waitUntilEffect(
        () =>
          directory
            .getBinding(threadId)
            .pipe(
              Effect.map(
                Option.exists(
                  (current) =>
                    asRuntimePayloadRecord(current.runtimePayload).lastRuntimeEvent ===
                    "session.state.changed",
                ),
              ),
            ),
        500,
        10,
        "current-generation event after stale exit",
      );
      const bindingAfterStaleEvent = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(bindingAfterStaleEvent?.lifecycleGeneration, secondGeneration);
      // An idle replacement is still newer lifecycle state. The retired
      // session's exit must not stop it merely because it has no active turn.
      assert.equal(bindingAfterStaleEvent?.status, "running");
      assert.equal(bindingAfterStaleEvent?.status, secondStatus);
      assert.equal(
        asRuntimePayloadRecord(bindingAfterStaleEvent?.runtimePayload).activeTurnId,
        secondActiveTurnId,
      );

      const defaultStart = routing.codex.startSession.getMockImplementation();
      if (!defaultStart) assert.fail("Expected the fake adapter start implementation");
      let releaseDelayedStart: () => void = () => undefined;
      const delayedStart = new Promise<void>((resolve) => {
        releaseDelayedStart = resolve;
      });
      routing.codex.startSession.mockImplementationOnce((input) =>
        Effect.promise(() => delayedStart).pipe(Effect.andThen(defaultStart(input))),
      );
      const startCallCount = routing.codex.startSession.mock.calls.length;
      const stopCallCount = routing.codex.stopSession.mock.calls.length;
      const startFiber = yield* provider.startSession(threadId, startInput).pipe(Effect.forkChild);
      yield* waitUntil(
        () => routing.codex.startSession.mock.calls.length > startCallCount,
        500,
        10,
        "delayed provider start",
      );
      const stopFiber = yield* provider.stopSession({ threadId }).pipe(Effect.forkChild);
      yield* sleep(25);
      assert.equal(routing.codex.stopSession.mock.calls.length, stopCallCount);

      releaseDelayedStart();
      yield* Fiber.join(startFiber);
      yield* Fiber.join(stopFiber);
      assert.equal(Option.isNone(yield* directory.getBinding(threadId)), true);
    }),
  );

  const staleSettlementPersistedEvents = new Map<string, ProviderRuntimeEvent>();
  const staleSettlementRouting = makeProviderServiceLayer({
    persistRuntimeEvent: (event) =>
      Effect.suspend(() => {
        staleSettlementPersistedEvents.set(String(event.eventId), event);
        return Effect.succeed({ sequence: staleSettlementPersistedEvents.size, event });
      }),
    runtimeEventRetryBaseDelayMs: 1,
    runtimeEventRetryMaxDelayMs: 1,
  });

  staleSettlementRouting.layer("ProviderServiceLive stale-generation settlement", (it) => {
    it.effect("processes stale terminal events when no lifecycle generation is current", () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const threadId = asThreadId("thread-stale-terminal-no-generation");
        yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();

        // A thread with no current lifecycle generation (retired/stopped runtime)
        // must still accept the old session's terminal events: they are the only
        // signal left that can settle the binding and projection. Non-terminal
        // stale events stay dropped.
        staleSettlementRouting.codex.emit({
          type: "content.delta",
          eventId: asEventId("stale-delta-no-generation"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:00:00.000Z",
          lifecycleGeneration: "old-generation",
          payload: { streamKind: "assistant_text", delta: "invisible" },
        });
        staleSettlementRouting.codex.emit({
          type: "session.exited",
          eventId: asEventId("stale-exit-no-generation"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:00:01.000Z",
          lifecycleGeneration: "old-generation",
          payload: { reason: "late old-runtime exit", recoverable: false, exitKind: "error" },
        });
        staleSettlementRouting.codex.emit({
          type: "runtime.error",
          eventId: asEventId("stale-error-no-generation"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:00:02.000Z",
          lifecycleGeneration: "old-generation",
          payload: {
            message: "OpenCode server exited unexpectedly (130).",
            class: "transport_error",
          },
        });

        yield* waitUntil(
          () => staleSettlementPersistedEvents.has("stale-exit-no-generation"),
          500,
          10,
          "stale session.exited to be persisted",
        );
        assert.equal(staleSettlementPersistedEvents.has("stale-delta-no-generation"), false);
        assert.equal(
          staleSettlementPersistedEvents.get("stale-exit-no-generation")?.type,
          "session.exited",
        );
        assert.equal(
          staleSettlementPersistedEvents.get("stale-error-no-generation")?.type,
          "runtime.error",
        );
      }),
    );

    for (const terminalCase of [
      {
        event: {
          type: "session.exited",
          payload: { reason: "retired runtime finished" },
        },
        status: "stopped",
      },
      {
        event: {
          type: "runtime.error",
          payload: { message: "Retired runtime failed.", class: "transport_error" },
        },
        status: "error",
      },
    ] as const) {
      it.effect(
        `settles ${terminalCase.event.type} when the retired generation still owns the binding`,
        () =>
          Effect.gen(function* () {
            const provider = yield* ProviderService;
            const directory = yield* ProviderSessionDirectory;
            const suffix = terminalCase.event.type;
            const threadId = asThreadId(`thread-retired-binding-${suffix}`);
            yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();
            yield* provider.startSession(threadId, {
              provider: "codex",
              threadId,
              cwd: "/tmp/project",
              runtimeMode: "full-access",
            });
            const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
            assert.ok(binding);
            const retiredGeneration = `retired-runtime-${suffix}`;
            // The in-memory lifecycle has rotated, but durable state still owns
            // the dying runtime. It has no turn id to attach to its final event.
            yield* directory.upsert({
              threadId,
              provider: "codex",
              lifecycleGeneration: retiredGeneration,
              status: "running",
              runtimePayload: { activeTurnId: null },
            });

            // The terminal-generation exception must not widen main's separate
            // active-turn checks for interaction or item settlement.
            staleSettlementRouting.codex.emit({
              type: "item.completed",
              eventId: asEventId(`retired-unrelated-item-${suffix}`),
              provider: "codex",
              threadId,
              turnId: TurnId.makeUnsafe("turn-unrelated"),
              itemId: RuntimeItemId.makeUnsafe("item-unrelated"),
              createdAt: "2026-07-14T14:00:00.000Z",
              lifecycleGeneration: retiredGeneration,
              payload: { itemType: "command_execution", status: "failed" },
            });
            staleSettlementRouting.codex.emit({
              type: "user-input.resolved",
              eventId: asEventId(`retired-unrelated-resolution-${suffix}`),
              provider: "codex",
              threadId,
              turnId: TurnId.makeUnsafe("turn-unrelated"),
              requestId: RuntimeRequestId.makeUnsafe("request-unrelated"),
              createdAt: "2026-07-14T14:00:01.000Z",
              lifecycleGeneration: retiredGeneration,
              payload: { answers: { cancelled: true } },
            });
            staleSettlementRouting.codex.emit({
              ...terminalCase.event,
              eventId: asEventId(`retired-terminal-${suffix}`),
              provider: "codex",
              threadId,
              createdAt: "2026-07-14T14:00:02.000Z",
              lifecycleGeneration: retiredGeneration,
            });
            staleSettlementRouting.codex.emit({
              type: "content.delta",
              eventId: asEventId(`current-marker-${suffix}`),
              provider: "codex",
              threadId,
              createdAt: "2026-07-14T14:00:03.000Z",
              lifecycleGeneration: binding.lifecycleGeneration,
              payload: { streamKind: "assistant_text", delta: "current" },
            });
            yield* waitUntil(
              () => staleSettlementPersistedEvents.has(`current-marker-${suffix}`),
              1_000,
              10,
              "current marker after retired generation settlement",
            );
            assert.equal(staleSettlementPersistedEvents.has(`retired-terminal-${suffix}`), true);
            assert.equal(
              staleSettlementPersistedEvents.has(`retired-unrelated-item-${suffix}`),
              false,
            );
            assert.equal(
              staleSettlementPersistedEvents.has(`retired-unrelated-resolution-${suffix}`),
              false,
            );
            const settledBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
            assert.equal(settledBinding?.lifecycleGeneration, retiredGeneration);
            assert.equal(settledBinding?.status, terminalCase.status);
            assert.equal(asRuntimePayloadRecord(settledBinding?.runtimePayload).activeTurnId, null);
            assert.equal(
              asRuntimePayloadRecord(settledBinding?.runtimePayload).lastRuntimeEvent,
              terminalCase.event.type,
            );
          }),
      );
    }

    const startTestSession = (id: string, driver: "codex" | "claudeAgent" = "codex") =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId(id);
        const adapter =
          driver === "codex" ? staleSettlementRouting.codex : staleSettlementRouting.claude;
        const start = provider.startSession(threadId, {
          provider: driver,
          threadId,
          runtimeMode: "full-access",
        });
        yield* adapter.waitForRuntimeSubscribers();
        yield* start;
        const binding = directory.getBinding(threadId).pipe(Effect.map(Option.getOrThrow));
        const initial = yield* binding;
        assert.ok(initial.lifecycleGeneration);
        const live = provider.hasLiveRuntimeTasks!({ threadId });
        // Publish is the barrier after the journal, binding, and task updates.
        const emit = <Type extends ProviderRuntimeEvent["type"]>(
          name: string,
          type: Type,
          payload: Extract<ProviderRuntimeEvent, { type: Type }>["payload"],
          route?: {
            lifecycleGeneration?: string | undefined;
            providerInstanceId?: string;
            turnId?: TurnId;
          },
        ) =>
          Effect.gen(function* () {
            const eventId = asEventId(name);
            const published = yield* Stream.runHead(
              provider.streamEvents.pipe(Stream.filter((event) => event.eventId === eventId)),
            ).pipe(Effect.forkChild({ startImmediately: true }));
            adapter.emit({
              provider: driver,
              threadId,
              createdAt: "2026-07-14T14:00:00.000Z",
              eventId,
              type,
              payload,
              ...route,
            });
            assert.isTrue(Option.isSome(yield* Fiber.join(published)));
          });
        return { provider, directory, threadId, adapter, start, binding, initial, live, emit };
      });

    for (const action of ["stop", "remove", "replace", "exit", "error", "early exit"] as const) {
      it.effect(`discards a late dispatch result after session ${action}`, () =>
        Effect.gen(function* () {
          const { provider, directory, threadId, adapter, start, emit } = yield* startTestSession(
            `dispatch-${action}`,
          );
          // Model a live startup session whose first row has not been written.
          if (action === "early exit") yield* directory.remove(threadId);
          const call = holdAdapterCall();
          const turnId = asTurnId("retired-turn");
          adapter.sendTurn.mockReturnValueOnce(
            call.block.pipe(Effect.as({ threadId, turnId, resumeCursor: { opaque: "retired" } })),
          );
          const send = yield* provider.sendTurn({ threadId, input: "old" }).pipe(Effect.forkChild);
          yield* call.started;
          if (action === "remove") yield* provider.stopSession({ threadId });
          if (action === "stop") yield* provider.stopRuntimeSession!({ threadId });
          if (action === "replace") yield* start;
          if (action === "exit" || action === "early exit")
            yield* emit(`dispatch-exit-${threadId}`, "session.exited", {
              reason: "stopped",
              recoverable: false,
            });
          if (action === "error")
            yield* emit(
              "dispatch-error",
              "runtime.error",
              { message: "failed", class: "provider_error" },
              { turnId },
            );
          const before = Option.getOrUndefined(yield* directory.getBinding(threadId));
          yield* call.resume;
          yield* Fiber.join(send);
          assert.deepEqual(Option.getOrUndefined(yield* directory.getBinding(threadId)), before);
        }),
      );
    }

    for (const pending of [false, true]) {
      it.effect(
        `accepts an unscoped completion after replacing a ${pending ? "pending" : "running"} turn`,
        () =>
          Effect.gen(function* () {
            const { provider, threadId, adapter, start, emit, binding } = yield* startTestSession(
              `replace-turn-${pending}`,
            );
            const call = holdAdapterCall();
            adapter.sendTurn.mockReturnValueOnce(
              call.block.pipe(Effect.as({ threadId, turnId: asTurnId("old-turn") })),
            );
            const old = yield* provider.sendTurn({ threadId, input: "old" }).pipe(Effect.forkChild);
            yield* call.started;
            if (!pending) {
              yield* call.resume;
              yield* Fiber.join(old);
            }
            yield* start;
            yield* provider.sendTurn({ threadId, input: "new" });
            yield* emit(`new-unscoped-${pending}`, "turn.completed", { state: "completed" });
            if (pending) {
              yield* call.resume;
              yield* Fiber.join(old);
            }
            const current = yield* binding;
            assert.isNull(asRuntimePayloadRecord(current.runtimePayload).activeTurnId);
            assert.equal(current.status, "stopped");
          }),
      );
    }

    it.effect("keeps a dispatch still routing when a later call's session retires", () =>
      Effect.gen(function* () {
        const { provider, threadId, adapter, start, binding } = yield* startTestSession(
          "dispatch-waiting-for-route",
        );
        const probe = holdAdapterCall();
        adapter.listSessions.mockReturnValueOnce(
          probe.block.pipe(Effect.andThen(() => adapter.listSessions())),
        );
        const waiting = yield* provider
          .sendTurn({ threadId, input: "waiting" })
          .pipe(Effect.forkChild);
        yield* probe.started;
        yield* provider.sendTurn({ threadId, input: "retired" });
        yield* start;
        const replacement = yield* binding;
        yield* probe.resume;
        const turn = yield* Fiber.join(waiting);
        const current = yield* binding;
        assert.equal(current.lifecycleGeneration, replacement.lifecycleGeneration);
        assert.equal(asRuntimePayloadRecord(current.runtimePayload).activeTurnId, turn.turnId);
      }),
    );

    for (const action of ["turn", "replacement", "stop"] as const) {
      it.effect(`keeps binding changes made during compaction by a newer ${action}`, () =>
        Effect.gen(function* () {
          const { provider, threadId, adapter, start, binding } = yield* startTestSession(
            `compact-race-${action}`,
          );
          const call = holdAdapterCall();
          adapter.compactThread.mockReturnValueOnce(call.block);
          const compact = yield* provider.compactThread({ threadId }).pipe(Effect.forkChild);
          yield* call.started;
          if (action === "replacement") yield* start;
          if (action === "stop") yield* provider.stopRuntimeSession!({ threadId });
          if (action === "turn") yield* provider.sendTurn({ threadId, input: "new" });
          const before = yield* binding;
          yield* call.resume;
          yield* Fiber.join(compact);
          assert.deepEqual(yield* binding, before);
        }),
      );
    }

    for (const event of [
      "unscoped start",
      "older compaction",
      "older error",
      "older ready",
    ] as const) {
      it.effect(`preserves the current turn after an ${event}`, () =>
        Effect.gen(function* () {
          const { provider, threadId, binding, emit } = yield* startTestSession(
            `active-${event.replace(" ", "-")}`,
          );
          const current = yield* provider.sendTurn({ threadId, input: "new" });
          const old = { turnId: asTurnId("previous") };
          if (event === "unscoped start") yield* emit("unscoped", "turn.started", {});
          if (event === "older compaction")
            yield* emit("old-compact", "thread.state.changed", { state: "compacted" }, old);
          if (event === "older error")
            yield* emit(
              "old-error",
              "runtime.error",
              { message: "failed", class: "provider_error" },
              old,
            );
          if (event === "older ready")
            yield* emit("old-ready", "session.state.changed", { state: "ready" }, old);
          const after = yield* binding;
          assert.equal(asRuntimePayloadRecord(after.runtimePayload).activeTurnId, current.turnId);
          assert.equal(after.status, "running");
        }),
      );
    }

    it.effect("journals retired completions without releasing a reused task ID", () =>
      Effect.gen(function* () {
        const { initial, binding, live, emit } = yield* startTestSession("task-reuse");
        const taskId = RuntimeTaskId.makeUnsafe("shared");
        const current = { lifecycleGeneration: initial.lifecycleGeneration };
        yield* emit("replacement-start", "task.started", { taskId }, current);
        assert.isTrue(yield* live);
        yield* emit(
          "retired-completion",
          "task.completed",
          { taskId, status: "stopped" },
          {
            lifecycleGeneration: "retired",
          },
        );
        yield* emit(
          "other-instance-completion",
          "task.completed",
          { taskId, status: "stopped" },
          {
            providerInstanceId: "codex_work",
          },
        );
        assert.isTrue(staleSettlementPersistedEvents.has("retired-completion"));
        assert.isTrue(staleSettlementPersistedEvents.has("other-instance-completion"));
        assert.deepEqual(yield* binding, initial);
        assert.isTrue(yield* live);
        yield* emit(
          "replacement-finish",
          "task.completed",
          { taskId, status: "completed" },
          current,
        );
        assert.isFalse(yield* live);
      }),
    );

    it.effect("drops unfinished predecessor tasks when a replacement commits", () =>
      Effect.gen(function* () {
        const { start, live, emit } = yield* startTestSession("task-replacement-no-terminal");
        yield* emit("unfinished-predecessor", "task.started", {
          taskId: RuntimeTaskId.makeUnsafe("unfinished"),
        });
        assert.isTrue(yield* live);
        yield* start;
        assert.isFalse(yield* live);
      }),
    );

    it.effect("a failed replacement cannot take the previous runtime's task ID", () =>
      Effect.gen(function* () {
        const { threadId, adapter, start, live, emit, initial } = yield* startTestSession(
          "task-replacement-rollback",
        );
        const taskId = RuntimeTaskId.makeUnsafe("shared");
        yield* emit("original-task", "task.started", { taskId });
        const failure = new ProviderAdapterProcessError({
          provider: "codex",
          threadId,
          detail: "failed handshake",
        });
        adapter.startSession.mockImplementationOnce(({ lifecycleGeneration }) =>
          emit("provisional-task", "task.started", { taskId }, { lifecycleGeneration }).pipe(
            Effect.andThen(Effect.fail(failure)),
          ),
        );
        assertFailure(yield* Effect.result(start), failure);
        assert.isTrue(yield* live);
        yield* emit(
          "original-finished",
          "task.completed",
          { taskId, status: "completed" },
          {
            lifecycleGeneration: initial.lifecycleGeneration,
          },
        );
        assert.isFalse(yield* live);
      }),
    );

    it.effect("a task that pauses during a failed replacement stays settled", () =>
      Effect.gen(function* () {
        const { threadId, adapter, start, live, emit, initial } = yield* startTestSession(
          "task-paused-during-replacement",
        );
        const taskId = RuntimeTaskId.makeUnsafe("pausing");
        yield* emit("before-pause", "task.started", { taskId });
        const failure = new ProviderAdapterProcessError({
          provider: "codex",
          threadId,
          detail: "failed handshake",
        });
        adapter.startSession.mockImplementationOnce(() =>
          emit(
            "paused-during-start",
            "task.updated",
            { taskId, status: "paused" },
            {
              lifecycleGeneration: initial.lifecycleGeneration,
            },
          ).pipe(Effect.andThen(Effect.fail(failure))),
        );
        assertFailure(yield* Effect.result(start), failure);
        assert.isFalse(yield* live);
        assert.isTrue(staleSettlementPersistedEvents.has("paused-during-start"));
      }),
    );

    it.effect("late workflow metadata cannot reopen a finished task", () =>
      Effect.gen(function* () {
        const { live, emit } = yield* startTestSession("task-late-workflow-details", "claudeAgent");
        const taskId = RuntimeTaskId.makeUnsafe("workflow");
        yield* emit("workflow-start", "task.started", { taskId });
        yield* emit("workflow-end", "task.completed", { taskId, status: "completed" });
        yield* emit("workflow-details", "task.updated", { taskId, workflowRunId: "run" });
        assert.isFalse(yield* live);
        yield* emit("workflow-resumed", "task.updated", { taskId, status: "running" });
        assert.isTrue(yield* live);
        yield* emit("workflow-paused", "task.updated", { taskId, status: "paused" });
        assert.isFalse(yield* live);
      }),
    );

    it.effect("ignores stale terminal events for a newer idle binding", () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-stale-terminal-no-active-turn");
        yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.equal(typeof binding?.lifecycleGeneration, "string");
        assert.equal(asRuntimePayloadRecord(binding?.runtimePayload).activeTurnId, null);
        const bindingStatus = binding?.status;

        const staleGeneration = "retired-generation-without-active-turn";
        staleSettlementRouting.codex.emit({
          type: "turn.completed",
          eventId: asEventId("stale-complete-no-active-turn"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe("turn-retired-before-binding"),
          createdAt: "2026-07-14T14:10:00.000Z",
          lifecycleGeneration: staleGeneration,
          payload: { state: "completed" },
        });
        staleSettlementRouting.codex.emit({
          type: "runtime.error",
          eventId: asEventId("stale-error-no-active-turn"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:10:01.000Z",
          lifecycleGeneration: staleGeneration,
          payload: {
            message: "Retired provider failed after lifecycle rotation.",
            class: "transport_error",
          },
        });
        staleSettlementRouting.codex.emit({
          type: "session.exited",
          eventId: asEventId("stale-exit-no-active-turn"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:10:02.000Z",
          lifecycleGeneration: staleGeneration,
          payload: { reason: "late retired runtime exit", recoverable: false, exitKind: "error" },
        });
        staleSettlementRouting.codex.emit({
          type: "content.delta",
          eventId: asEventId("current-delta-after-stale-idle-terminals"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:10:03.000Z",
          lifecycleGeneration: binding?.lifecycleGeneration,
          payload: { streamKind: "assistant_text", delta: "current" },
        });

        yield* waitUntil(
          () => staleSettlementPersistedEvents.has("current-delta-after-stale-idle-terminals"),
          1_000,
          10,
          "current-generation marker after stale idle terminal events",
        );
        assert.equal(staleSettlementPersistedEvents.has("stale-complete-no-active-turn"), false);
        assert.equal(staleSettlementPersistedEvents.has("stale-exit-no-active-turn"), false);
        assert.equal(staleSettlementPersistedEvents.has("stale-error-no-active-turn"), false);
        const preservedBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.equal(preservedBinding?.lifecycleGeneration, binding?.lifecycleGeneration);
        assert.equal(preservedBinding?.status, bindingStatus);
        assert.equal(asRuntimePayloadRecord(preservedBinding?.runtimePayload).activeTurnId, null);
      }),
    );

    it.effect("settles a stale terminal event naming the binding's active turn", () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-stale-terminal-matching-turn");
        yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        yield* provider.sendTurn({ threadId, input: "hello", attachments: [] });
        const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        const activeTurnId = asRuntimePayloadRecord(binding?.runtimePayload).activeTurnId;
        assert.equal(typeof activeTurnId, "string");

        // A stale terminal event that still names the binding's active turn is
        // accepted (it settles the same turn a newer epoch has not replaced); a
        // stale terminal event for a different turn stays dropped.
        staleSettlementRouting.codex.emit({
          type: "turn.aborted",
          eventId: asEventId("stale-abort-other-turn"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe("turn-some-other"),
          createdAt: "2026-07-14T14:00:01.000Z",
          lifecycleGeneration: "old-generation",
          payload: { reason: "late abort for a different turn" },
        });
        staleSettlementRouting.codex.emit({
          type: "turn.aborted",
          eventId: asEventId("stale-abort-matching-turn"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe(String(activeTurnId)),
          createdAt: "2026-07-14T14:00:02.000Z",
          lifecycleGeneration: "old-generation",
          payload: { reason: "late abort for the bound turn" },
        });

        yield* waitUntil(
          () => staleSettlementPersistedEvents.has("stale-abort-matching-turn"),
          500,
          10,
          "matching stale turn.aborted to be persisted",
        );
        const settledBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.equal(asRuntimePayloadRecord(settledBinding?.runtimePayload).activeTurnId, null);
        assert.equal(settledBinding?.status, "stopped");
        assert.equal(staleSettlementPersistedEvents.has("stale-abort-other-turn"), false);
      }),
    );

    it.effect("keeps a stale item closure that names the binding's active turn", () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-stale-item-closure");
        yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        yield* provider.sendTurn({ threadId, input: "hello", attachments: [] });
        const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        const activeTurnId = String(asRuntimePayloadRecord(binding?.runtimePayload).activeTurnId);

        // An interrupt that rotated the generation still force-closes the
        // turn's open calls (a subagent launch with its stopped state); those
        // closures settle the same turn, while one for another turn stays dropped.
        staleSettlementRouting.codex.emit({
          type: "item.completed",
          eventId: asEventId("stale-item-closure-active-turn"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe(activeTurnId),
          itemId: RuntimeItemId.makeUnsafe("toolu_launch"),
          createdAt: "2026-07-14T14:00:00.000Z",
          lifecycleGeneration: "old-generation",
          payload: {
            itemType: "collab_agent_tool_call",
            status: "failed",
            data: { agentStates: { toolu_launch: { status: "stopped" } } },
          },
        });
        staleSettlementRouting.codex.emit({
          type: "item.completed",
          eventId: asEventId("stale-item-closure-other-turn"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe("turn-some-other"),
          itemId: RuntimeItemId.makeUnsafe("toolu_other"),
          createdAt: "2026-07-14T14:00:01.000Z",
          lifecycleGeneration: "old-generation",
          payload: { itemType: "command_execution", status: "failed" },
        });

        yield* waitUntil(
          () => staleSettlementPersistedEvents.has("stale-item-closure-active-turn"),
          500,
          10,
          "stale item closure for the active turn to be persisted",
        );
        assert.equal(staleSettlementPersistedEvents.has("stale-item-closure-other-turn"), false);
      }),
    );

    it.effect("settles a superseded session's subagent child turn", () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-stale-subagent-child");
        yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        yield* provider.sendTurn({ threadId, input: "hello", attachments: [] });
        const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        const activeTurnId = asRuntimePayloadRecord(binding?.runtimePayload).activeTurnId;

        // An interrupt that replaced the session leaves a subagent's synthetic
        // turn open on its child thread; the old generation's settling event for
        // that child is the only thing that can close it. It must never touch the
        // parent binding, and non-settling child events stay dropped.
        const childRefs = {
          providerThreadId: "toolu_child",
          providerParentThreadId: String(threadId),
        };
        staleSettlementRouting.codex.emit({
          type: "content.delta",
          eventId: asEventId("stale-child-delta"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe("turn-child-synthetic"),
          createdAt: "2026-07-14T14:00:00.000Z",
          lifecycleGeneration: "old-generation",
          providerRefs: childRefs,
          payload: { streamKind: "assistant_text", delta: "invisible" },
        });
        staleSettlementRouting.codex.emit({
          type: "item.completed",
          eventId: asEventId("stale-child-tool-closed"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe("turn-child-synthetic"),
          itemId: RuntimeItemId.makeUnsafe("toolu_child_bash"),
          createdAt: "2026-07-14T14:00:00.500Z",
          lifecycleGeneration: "old-generation",
          providerRefs: childRefs,
          payload: { itemType: "command_execution", status: "failed", title: "Command run" },
        });
        staleSettlementRouting.codex.emit({
          type: "turn.completed",
          eventId: asEventId("stale-child-turn-completed"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe("turn-child-synthetic"),
          createdAt: "2026-07-14T14:00:01.000Z",
          lifecycleGeneration: "old-generation",
          providerRefs: childRefs,
          payload: { state: "interrupted" },
        });

        yield* waitUntil(
          () => staleSettlementPersistedEvents.has("stale-child-turn-completed"),
          500,
          10,
          "stale child turn.completed to be persisted",
        );
        assert.equal(staleSettlementPersistedEvents.has("stale-child-delta"), false);
        assert.equal(staleSettlementPersistedEvents.has("stale-child-tool-closed"), true);
        const parentBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.equal(
          asRuntimePayloadRecord(parentBinding?.runtimePayload).activeTurnId,
          activeTurnId,
        );
      }),
    );

    it.effect("counts a subagent-launched background task as live work for its runtime", () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-subagent-background-task-liveness");
        yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        yield* provider.sendTurn({ threadId, input: "hello", attachments: [] });
        assert.isFalse(yield* provider.hasLiveRuntimeTasks!({ threadId }));

        // The task belongs to a subagent thread, but the runtime hosting it is
        // the parent's. The idle teardown must see that work as live, or it
        // stops a runtime that is still running the descendant task.
        const childRefs = {
          providerThreadId: "toolu_child",
          providerParentThreadId: String(threadId),
        };
        staleSettlementRouting.codex.emit({
          type: "task.started",
          eventId: asEventId("subagent-background-task-started"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:00:00.000Z",
          providerRefs: childRefs,
          payload: {
            taskId: RuntimeTaskId.makeUnsafe("subagent-background-task"),
            taskType: "agent",
            status: "running",
          },
        });
        yield* waitUntilEffect(
          () => provider.hasLiveRuntimeTasks!({ threadId }),
          500,
          10,
          "subagent background task ownership to reach the runtime",
        );

        staleSettlementRouting.codex.emit({
          type: "task.completed",
          eventId: asEventId("subagent-background-task-completed"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:00:01.000Z",
          providerRefs: childRefs,
          payload: {
            taskId: RuntimeTaskId.makeUnsafe("subagent-background-task"),
            status: "completed",
          },
        });
        yield* waitUntilEffect(
          () => provider.hasLiveRuntimeTasks!({ threadId }).pipe(Effect.map((live) => !live)),
          500,
          10,
          "subagent background task settlement to release liveness",
        );
      }),
    );

    it.effect("settles a stale interaction resolution naming the binding's active turn", () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-stale-interaction-resolution");
        yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        yield* provider.sendTurn({ threadId, input: "hello", attachments: [] });
        const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        const activeTurnId = asRuntimePayloadRecord(binding?.runtimePayload).activeTurnId;
        assert.equal(typeof activeTurnId, "string");

        // A dying runtime cancels its outstanding user-input request during
        // teardown, after the generation has already rotated. That resolution is
        // the only signal that can settle the durable pending row, so it must
        // pass the stale-generation gate like a terminal event does. Ordinary
        // stale stream events stay dropped.
        staleSettlementRouting.codex.emit({
          type: "user-input.resolved",
          eventId: asEventId("stale-user-input-resolved-matching-turn"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe(String(activeTurnId)),
          requestId: RuntimeRequestId.makeUnsafe("request-cancelled-by-teardown"),
          createdAt: "2026-07-14T14:00:00.000Z",
          lifecycleGeneration: "old-generation",
          payload: { answers: { cancelled: true } },
        });
        staleSettlementRouting.codex.emit({
          type: "content.delta",
          eventId: asEventId("stale-delta-matching-turn"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe(String(activeTurnId)),
          createdAt: "2026-07-14T14:00:01.000Z",
          lifecycleGeneration: "old-generation",
          payload: { streamKind: "assistant_text", delta: "invisible" },
        });
        staleSettlementRouting.codex.emit({
          type: "user-input.resolved",
          eventId: asEventId("stale-user-input-resolved-other-turn"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe("turn-some-other"),
          requestId: RuntimeRequestId.makeUnsafe("request-from-another-turn"),
          createdAt: "2026-07-14T14:00:02.000Z",
          lifecycleGeneration: "old-generation",
          payload: { answers: { cancelled: true } },
        });

        yield* waitUntil(
          () => staleSettlementPersistedEvents.has("stale-user-input-resolved-matching-turn"),
          500,
          10,
          "matching stale user-input.resolved to be persisted",
        );
        assert.equal(
          staleSettlementPersistedEvents.get("stale-user-input-resolved-matching-turn")?.type,
          "user-input.resolved",
        );
        assert.equal(staleSettlementPersistedEvents.has("stale-delta-matching-turn"), false);
        assert.equal(
          staleSettlementPersistedEvents.has("stale-user-input-resolved-other-turn"),
          false,
        );

        // Accepting a resolution must not settle the turn: it is not a terminal
        // event, so the binding keeps running the turn it still owns.
        const bindingAfter = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.equal(
          asRuntimePayloadRecord(bindingAfter?.runtimePayload).activeTurnId,
          activeTurnId,
        );
        assert.equal(bindingAfter?.status, "running");
      }),
    );

    it.effect("settles a stale resolution without reviving a stopped thread's binding", () =>
      Effect.gen(function* () {
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-stale-resolution-stopped-binding");
        yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();

        // A stopped thread: the user stopped the turn, the generation was
        // retired (no current generation), and `session.exited` already parked
        // the binding. The dying runtime's cancellation still has to settle the
        // durable pending row, but it must never flip the binding back to a
        // live-looking "running" with a fresh liveness stamp — the UI would
        // show "Working" for a process that no longer exists.
        yield* directory.upsert({
          threadId,
          provider: "codex",
          status: "stopped",
          lifecycleGeneration: "old-generation",
          runtimePayload: {
            activeTurnId: null,
            lastRuntimeEvent: "session.exited",
            lastRuntimeEventAt: "2026-07-14T13:59:00.000Z",
          },
        });

        staleSettlementRouting.codex.emit({
          type: "user-input.resolved",
          eventId: asEventId("stale-resolution-stopped-binding"),
          provider: "codex",
          threadId,
          turnId: TurnId.makeUnsafe("turn-stopped-by-user"),
          requestId: RuntimeRequestId.makeUnsafe("request-cancelled-after-stop"),
          createdAt: "2026-07-14T14:00:00.000Z",
          lifecycleGeneration: "old-generation",
          payload: { answers: { cancelled: true } },
        });

        yield* waitUntil(
          () => staleSettlementPersistedEvents.has("stale-resolution-stopped-binding"),
          500,
          10,
          "stale user-input.resolved on a stopped thread to be persisted",
        );
        assert.equal(
          staleSettlementPersistedEvents.get("stale-resolution-stopped-binding")?.type,
          "user-input.resolved",
        );

        const bindingAfter = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.equal(bindingAfter?.status, "stopped");
        const payloadAfter = asRuntimePayloadRecord(bindingAfter?.runtimePayload);
        assert.equal(payloadAfter.activeTurnId, null);
        assert.equal(payloadAfter.lastRuntimeEvent, "session.exited");
        assert.equal(payloadAfter.lastRuntimeEventAt, "2026-07-14T13:59:00.000Z");
      }),
    );

    it.effect("recovers instead of routing into a session whose binding generation is stale", () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-stale-binding-routing");
        yield* staleSettlementRouting.codex.waitForRuntimeSubscribers();

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        // Rotate the runtime generation (as a stop does), keep a live adapter
        // session around (the zombie), and rewind the persisted binding to the
        // old generation — a turn send must not fast-path into that session,
        // whose events the stale-generation gate would reject.
        assert.equal(typeof provider.stopRuntimeSession, "function");
        if (!provider.stopRuntimeSession) assert.fail("Expected stopRuntimeSession");
        yield* provider.stopRuntimeSession({ threadId });
        yield* directory.upsert({
          threadId,
          provider: "codex",
          status: "running",
          lifecycleGeneration: "old-generation",
          resumeCursor: { opaque: `resume-${String(threadId)}` },
          runtimePayload: { activeTurnId: null },
        });
        yield* staleSettlementRouting.codex.startSession({
          threadId,
          provider: "codex",
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });

        const sendCallsBefore = staleSettlementRouting.codex.sendTurn.mock.calls.length;
        yield* provider.sendTurn({ threadId, input: "after the wedge", attachments: [] });
        assert.equal(staleSettlementRouting.codex.sendTurn.mock.calls.length, sendCallsBefore + 1);

        // Recovery re-adopts the persisted generation, so the still-live
        // session's events become visible again instead of being dropped.
        staleSettlementRouting.codex.emit({
          type: "content.delta",
          eventId: asEventId("stale-binding-delta"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:00:00.000Z",
          lifecycleGeneration: "old-generation",
          payload: { streamKind: "assistant_text", delta: "visible again" },
        });
        yield* waitUntil(
          () => staleSettlementPersistedEvents.has("stale-binding-delta"),
          500,
          10,
          "delta from the re-adopted generation to be persisted",
        );
      }),
    );
  });

  it.effect("serializes and rejects an incompatible cross-provider start", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-overlapping-provider-starts");
      const codexInput: ProviderSessionStartInput = {
        provider: "codex",
        threadId,
        cwd: "/tmp/provider-starts",
        runtimeMode: "full-access",
      };

      yield* provider.startSession(threadId, codexInput);
      const defaultCodexStart = routing.codex.startSession.getMockImplementation();
      if (!defaultCodexStart) assert.fail("Expected the fake Codex start implementation");

      let releaseSameProviderStart: () => void = () => undefined;
      const delayedSameProviderStart = new Promise<void>((resolve) => {
        releaseSameProviderStart = resolve;
      });
      routing.codex.startSession.mockImplementationOnce((input) =>
        Effect.promise(() => delayedSameProviderStart).pipe(
          Effect.andThen(defaultCodexStart(input)),
        ),
      );
      const codexStartCount = routing.codex.startSession.mock.calls.length;
      const claudeStartCount = routing.claude.startSession.mock.calls.length;

      const sameProviderFiber = yield* provider
        .startSession(threadId, codexInput)
        .pipe(Effect.forkChild);
      yield* waitUntil(
        () => routing.codex.startSession.mock.calls.length > codexStartCount,
        500,
        10,
        "same-provider start",
      );
      const crossProviderFiber = yield* provider
        .startSession(threadId, {
          provider: "claudeAgent",
          threadId,
          cwd: "/tmp/provider-starts",
          runtimeMode: "full-access",
        })
        .pipe(Effect.result, Effect.forkChild);
      yield* sleep(25);
      assert.equal(routing.claude.startSession.mock.calls.length, claudeStartCount);

      releaseSameProviderStart();
      yield* Fiber.join(sameProviderFiber);
      const crossProviderResult = yield* Fiber.join(crossProviderFiber);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const [codexSessions, claudeSessions] = yield* Effect.all([
        routing.codex.listSessions(),
        routing.claude.listSessions(),
      ]);
      assert.equal(crossProviderResult._tag, "Failure");
      assert.equal(binding?.provider, "codex");
      assert.equal(
        codexSessions.some((session) => session.threadId === threadId),
        true,
      );
      assert.equal(claudeSessions.filter((session) => session.threadId === threadId).length, 0);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("preserves the previous runtime when an incompatible replacement is rejected", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-failed-provider-replacement");
      const initial = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/failed-provider-replacement",
        runtimeMode: "full-access",
      });
      const originalBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const codexStartCount = routing.codex.startSession.mock.calls.length;
      const claudeStartCount = routing.claude.startSession.mock.calls.length;

      const replacement = yield* Effect.result(
        provider.startSession(threadId, {
          provider: "claudeAgent",
          threadId,
          cwd: "/tmp/failed-provider-replacement",
          runtimeMode: "full-access",
        }),
      );
      assert.equal(replacement._tag, "Failure");

      const restoredBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const [codexSessions, claudeSessions] = yield* Effect.all([
        routing.codex.listSessions(),
        routing.claude.listSessions(),
      ]);
      assert.equal(restoredBinding?.provider, "codex");
      assert.equal(restoredBinding?.status, "running");
      assert.equal(restoredBinding?.lifecycleGeneration, originalBinding?.lifecycleGeneration);
      assert.equal(codexSessions.filter((session) => session.threadId === threadId).length, 1);
      assert.equal(
        claudeSessions.some((session) => session.threadId === threadId),
        false,
      );
      assert.equal(routing.codex.startSession.mock.calls.length, codexStartCount);
      assert.equal(routing.claude.startSession.mock.calls.length, claudeStartCount);
      assert.deepEqual(restoredBinding?.resumeCursor, initial.resumeCursor);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("serializes recovery before rejecting a competing provider start", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-recovery-start-race");
      const initial = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/recovery-start-race",
        runtimeMode: "full-access",
      });
      assert.equal(typeof provider.stopRuntimeSession, "function");
      if (!provider.stopRuntimeSession) assert.fail("Expected stopRuntimeSession");
      yield* provider.stopRuntimeSession({ threadId });

      const defaultCodexStart = routing.codex.startSession.getMockImplementation();
      if (!defaultCodexStart) assert.fail("Expected the fake Codex start implementation");
      let releaseRecovery: () => void = () => undefined;
      const delayedRecovery = new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      });
      routing.codex.startSession.mockImplementationOnce((input) =>
        Effect.promise(() => delayedRecovery).pipe(Effect.andThen(defaultCodexStart(input))),
      );
      const codexStartCount = routing.codex.startSession.mock.calls.length;
      const claudeStartCount = routing.claude.startSession.mock.calls.length;

      const recoveryFiber = yield* provider
        .sendTurn({ threadId, input: "recover", attachments: [] })
        .pipe(Effect.forkChild);
      yield* waitUntil(
        () => routing.codex.startSession.mock.calls.length > codexStartCount,
        500,
        10,
        "provider recovery start",
      );
      const competingStartFiber = yield* provider
        .startSession(threadId, {
          provider: "claudeAgent",
          threadId,
          cwd: "/tmp/recovery-start-race",
          runtimeMode: "full-access",
        })
        .pipe(Effect.result, Effect.forkChild);
      yield* sleep(25);
      assert.equal(routing.claude.startSession.mock.calls.length, claudeStartCount);

      releaseRecovery();
      yield* Fiber.join(recoveryFiber);
      const competingStartResult = yield* Fiber.join(competingStartFiber);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const [codexSessions, claudeSessions] = yield* Effect.all([
        routing.codex.listSessions(),
        routing.claude.listSessions(),
      ]);
      const recoveryCall = routing.codex.startSession.mock.calls.findLast(
        ([input]) => input.threadId === threadId,
      )?.[0];
      assert.equal(competingStartResult._tag, "Failure");
      assert.equal(binding?.provider, "codex");
      assert.equal(
        codexSessions.some((session) => session.threadId === threadId),
        true,
      );
      assert.equal(claudeSessions.filter((session) => session.threadId === threadId).length, 0);
      assert.deepEqual(recoveryCall?.resumeCursor, initial.resumeCursor);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("requires the source lifecycle generation for modern Claude interactions", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-claude-interaction-generation");

      yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "approval-required",
      });
      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const lifecycleGeneration = binding?.lifecycleGeneration;
      assert.equal(typeof lifecycleGeneration, "string");

      const approvalCallCount = routing.claude.respondToRequest.mock.calls.length;
      const missingApprovalGeneration = yield* Effect.result(
        provider.respondToRequest({
          threadId,
          requestId: asRequestId("claude-approval-without-generation"),
          decision: "accept",
        }),
      );
      assertFailure(
        missingApprovalGeneration,
        new ProviderValidationError({
          operation: "ProviderService.respondToRequest",
          issue:
            "Cannot respond to request 'claude-approval-without-generation' without its provider lifecycle generation.",
        }),
      );
      assert.equal(routing.claude.respondToRequest.mock.calls.length, approvalCallCount);

      const userInputCallCount = routing.claude.respondToUserInput.mock.calls.length;
      const missingUserInputGeneration = yield* Effect.result(
        provider.respondToUserInput({
          threadId,
          requestId: asRequestId("claude-user-input-without-generation"),
          answers: { answer: "continue" },
        }),
      );
      assertFailure(
        missingUserInputGeneration,
        new ProviderValidationError({
          operation: "ProviderService.respondToUserInput",
          issue:
            "Cannot respond to request 'claude-user-input-without-generation' without its provider lifecycle generation.",
        }),
      );
      assert.equal(routing.claude.respondToUserInput.mock.calls.length, userInputCallCount);

      yield* provider.respondToRequest({
        threadId,
        requestId: asRequestId("claude-approval-current-generation"),
        lifecycleGeneration,
        decision: "accept",
      });
      yield* provider.respondToUserInput({
        threadId,
        requestId: asRequestId("claude-user-input-current-generation"),
        lifecycleGeneration,
        answers: { answer: "continue" },
      });
      assert.equal(routing.claude.respondToRequest.mock.calls.length, approvalCallCount + 1);
      assert.equal(routing.claude.respondToUserInput.mock.calls.length, userInputCallCount + 1);
      yield* provider.stopSession({ threadId });
      routing.claude.startSession.mockClear();
      routing.claude.respondToRequest.mockClear();
      routing.claude.respondToUserInput.mockClear();
      routing.claude.stopSession.mockClear();
    }),
  );

  it.effect("routes provider operations and rollback conversation", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      routing.codex.sendTurn.mockClear();
      routing.codex.interruptTurn.mockClear();
      routing.codex.startSession.mockClear();
      routing.codex.stopSession.mockClear();
      routing.codex.respondToRequest.mockClear();
      routing.codex.respondToUserInput.mockClear();

      const session = yield* provider.startSession(asThreadId("thread-1"), {
        provider: "codex",
        threadId: asThreadId("thread-1"),
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      assert.equal(session.provider, "codex");
      const binding = Option.getOrUndefined(yield* directory.getBinding(session.threadId));
      const lifecycleGeneration = binding?.lifecycleGeneration;
      assert.equal(typeof lifecycleGeneration, "string");

      const sessions = yield* provider.listSessions();
      assert.equal(
        sessions.filter((candidate) => candidate.threadId === session.threadId).length,
        1,
      );

      yield* provider.respondToRequest({
        threadId: session.threadId,
        requestId: asRequestId("req-1"),
        lifecycleGeneration,
        decision: "accept",
      });
      assert.deepEqual(routing.codex.respondToRequest.mock.calls, [
        [session.threadId, asRequestId("req-1"), "accept"],
      ]);

      yield* provider.respondToUserInput({
        threadId: session.threadId,
        requestId: asRequestId("req-user-input-1"),
        lifecycleGeneration,
        answers: {
          sandbox_mode: "workspace-write",
        },
      });
      assert.deepEqual(routing.codex.respondToUserInput.mock.calls, [
        [
          session.threadId,
          asRequestId("req-user-input-1"),
          {
            sandbox_mode: "workspace-write",
          },
        ],
      ]);

      yield* provider.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });
      assert.equal(routing.codex.sendTurn.mock.calls.length, 1);

      yield* provider.interruptTurn({ threadId: session.threadId });
      assert.deepEqual(routing.codex.interruptTurn.mock.calls, [
        [session.threadId, asTurnId("turn-thread-1"), undefined],
      ]);
      assert.deepEqual(routing.codex.stopSession.mock.calls, [[session.threadId]]);
      const fencedBinding = Option.getOrUndefined(yield* directory.getBinding(session.threadId));
      assert.equal(fencedBinding?.status, "stopped");
      assert.equal(
        asRuntimePayloadRecord(fencedBinding?.runtimePayload)
          .agentGatewayCredentialRotationRequired,
        true,
      );

      const startsBeforeRecovery = routing.codex.startSession.mock.calls.length;
      yield* provider.sendTurn({
        threadId: session.threadId,
        input: "continue after interrupt",
        attachments: [],
      });
      assert.equal(routing.codex.startSession.mock.calls.length, startsBeforeRecovery + 1);
      const resumedInput = routing.codex.startSession.mock.calls.at(-1)?.[0];
      assert.deepEqual(resumedInput?.resumeCursor, session.resumeCursor);
      const recoveredBinding = Option.getOrUndefined(yield* directory.getBinding(session.threadId));
      assert.equal(
        asRuntimePayloadRecord(recoveredBinding?.runtimePayload)
          .agentGatewayCredentialRotationRequired,
        false,
      );

      yield* provider.rollbackConversation({
        threadId: session.threadId,
        numTurns: 0,
      });

      yield* provider.stopSession({ threadId: session.threadId });
      const sendAfterStop = yield* Effect.result(
        provider.sendTurn({
          threadId: session.threadId,
          input: "after-stop",
          attachments: [],
        }),
      );
      assertFailure(
        sendAfterStop,
        new ProviderValidationError({
          operation: "ProviderService.sendTurn",
          issue: `Cannot route thread '${session.threadId}' because no persisted provider binding exists.`,
          reason: "runtime-unavailable",
        }),
      );
    }),
  );

  for (const mode of ["send", "steer"] as const) {
    for (const cancelled of [false, true]) {
      it.effect(
        `routes ${mode} compaction's local cancellation signal (cancelled=${cancelled})`,
        () =>
          Effect.gen(function* () {
            const provider = yield* ProviderService;
            const threadId = asThreadId(`thread-direct-compact-${mode}-${cancelled}`);
            yield* provider.startSession(threadId, {
              provider: "claudeAgent",
              threadId,
              runtimeMode: "full-access",
              modelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
            });
            const cancellation = yield* Deferred.make<void>();
            if (cancelled) yield* Deferred.succeed(cancellation, undefined);
            const dispatch = vi
              .spyOn(routing.claude.adapter, mode === "send" ? "sendTurn" : "steerTurn")
              .mockClear();
            const result = yield* provider[mode === "send" ? "sendTurn" : "steerTurn"](
              {
                threadId,
                input: "/compact Preserve project decisions",
                attachments: [],
                modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
              },
              { claudeCompactionCancellation: cancellation },
            ).pipe(Effect.result);
            assert.equal(result._tag, cancelled ? "Failure" : "Success");
            if (cancelled) assert.equal(dispatch.mock.calls.length, 0);
            else {
              assert.strictEqual(
                dispatch.mock.calls[0]?.[1]?.claudeCompactionCancellation,
                cancellation,
              );
              assert.notProperty(dispatch.mock.calls[0]?.[0], "claudeCompactionCancellation");
              const directory = yield* ProviderSessionDirectory;
              assert.deepEqual(
                asRuntimePayloadRecord(
                  Option.getOrUndefined(yield* directory.getBinding(threadId))?.runtimePayload,
                ).modelSelection,
                { provider: "claudeAgent", instanceId: "claudeAgent", model: "claude-opus-4-6" },
              );
            }
          }),
      );
    }
  }

  for (const target of ["parent", "child"] as const) {
    it.effect(
      `does not interrupt a replacement ${target} runtime with reused createdAt and turnId`,
      () =>
        Effect.gen(function* () {
          const provider = yield* ProviderService;
          const directory = yield* ProviderSessionDirectory;
          const threadId = asThreadId(`thread-conditional-interrupt-replacement-${target}`);
          const startInput = {
            provider: "codex" as const,
            threadId,
            runtimeMode: "full-access" as const,
          };
          yield* provider.startSession(threadId, startInput);
          yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
          routing.codex.updateSession(threadId, (session) => ({
            ...session,
            createdAt: "2026-02-27T00:00:00.000Z",
          }));
          const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
          const priorTurnId = asRuntimePayloadRecord(
            Option.getOrThrow(yield* directory.getBinding(threadId)).runtimePayload,
          ).activeTurnId;
          yield* provider.stopRuntimeSession!({ threadId });
          yield* provider.startSession(threadId, startInput);
          yield* provider.sendTurn({ threadId, input: "turn B", attachments: [] });
          routing.codex.updateSession(threadId, (session) => ({
            ...session,
            createdAt: observed.session!.createdAt,
          }));
          const replacement = yield* provider.getRuntimeSessionStopTarget!({ threadId });
          const before = Option.getOrThrow(yield* directory.getBinding(threadId));
          assert.equal(asRuntimePayloadRecord(before.runtimePayload).activeTurnId, priorTurnId);
          assert.equal(replacement.session!.createdAt, observed.session!.createdAt);
          assert.notEqual(replacement.lifecycleGeneration, observed.lifecycleGeneration);
          const interrupts = routing.codex.interruptTurn.mock.calls.length;
          const stops = routing.codex.stopSession.mock.calls.length;
          const result = yield* Effect.result(
            provider.interruptTurn({
              threadId,
              turnId:
                target === "child" ? asTurnId("child-reused-id") : asTurnId(String(priorTurnId)),
              ...(target === "child" ? { providerThreadId: "provider-child-reused" } : {}),
              expectedLifecycleGeneration: observed.lifecycleGeneration,
            }),
          );
          assert.equal(routing.codex.interruptTurn.mock.calls.length, interrupts);
          assert.equal(routing.codex.stopSession.mock.calls.length, stops);
          assert.equal(result._tag, "Failure");
          if (result._tag === "Failure") {
            assert.equal(result.failure._tag, "ProviderValidationError");
            if (result.failure._tag === "ProviderValidationError")
              assert.equal(result.failure.reason, "stale-interaction");
          }
          assert.isTrue(yield* routing.codex.hasSession(threadId));
          assert.deepEqual(Option.getOrThrow(yield* directory.getBinding(threadId)), before);
          yield* provider.stopSession({ threadId });
        }),
    );

    it.effect(`interrupts the observed ${target} runtime despite benign timestamp updates`, () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId(`thread-conditional-interrupt-current-${target}`);
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
        const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
        routing.codex.updateSession(threadId, (session) => ({
          ...session,
          updatedAt: "2099-02-27T00:00:00.000Z",
        }));
        const before = Option.getOrThrow(yield* directory.getBinding(threadId));
        const turnId =
          target === "child"
            ? asTurnId("child-current-id")
            : asTurnId(String(asRuntimePayloadRecord(before.runtimePayload).activeTurnId));
        const interrupts = routing.codex.interruptTurn.mock.calls.length;
        const stops = routing.codex.stopSession.mock.calls.length;
        yield* provider.interruptTurn({
          threadId,
          turnId,
          ...(target === "child" ? { providerThreadId: "provider-child-current" } : {}),
          expectedLifecycleGeneration: observed.lifecycleGeneration,
        });
        assert.equal(routing.codex.interruptTurn.mock.calls.length, interrupts + 1);
        assert.equal(
          routing.codex.stopSession.mock.calls.length,
          stops + (target === "parent" ? 1 : 0),
        );
        assert.equal(yield* routing.codex.hasSession(threadId), target === "child");
        assert.isTrue(
          asRuntimePayloadRecord(
            Option.getOrThrow(yield* directory.getBinding(threadId)).runtimePayload,
          ).agentGatewayCredentialRotationRequired === true,
        );
        yield* provider.stopSession({ threadId });
      }),
    );
  }

  for (const operation of ["interrupt", "retirement"] as const) {
    it.effect(`rejects a stale ${operation} control even after its binding was removed`, () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const threadId = asThreadId(`thread-stop-receipt-no-binding-${operation}`);
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
        yield* provider.stopSession({ threadId });
        const calls = routing.codex.stopSession.mock.calls.length;
        const input = {
          threadId,
          expectedLifecycleGeneration: observed.lifecycleGeneration,
          controlRequestId: `event:deleted-binding-${operation}`,
        };
        const result = yield* (
          operation === "interrupt"
            ? provider.interruptTurn(input)
            : provider.stopRuntimeSession!(input)
        ).pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") {
          assert.equal(result.failure._tag, "ProviderValidationError");
          if (result.failure._tag === "ProviderValidationError")
            assert.equal(result.failure.reason, "stale-interaction");
        }
        assert.equal(routing.codex.stopSession.mock.calls.length, calls);
      }),
    );
  }

  it.effect("records the same authoritative target that the adapter actually interrupts", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-stop-receipt-binding-refresh");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      const read = directory.getBinding;
      const spy = vi.spyOn(directory, "getBinding").mockImplementationOnce((id) =>
        read(id).pipe(
          Effect.tap(() =>
            directory
              .upsert({
                threadId,
                provider: "codex",
                runtimePayload: { activeTurnId: "turn-current-at-routing" },
              })
              .pipe(Effect.orDie),
          ),
        ),
      );
      const calls = routing.codex.interruptTurn.mock.calls.length;
      yield* provider
        .interruptTurn({
          threadId,
          expectedLifecycleGeneration: observed.lifecycleGeneration,
          controlRequestId: "event:binding-refresh-stop",
        })
        .pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())));
      const receipt = (yield* provider.getRuntimeSessionStopTarget!({ threadId }))
        .stopControlReceipt;
      assert.equal(routing.codex.interruptTurn.mock.calls.length, calls + 1);
      assert.equal(receipt?.turnId, "turn-current-at-routing");
      assert.equal(receipt?.turnId, routing.codex.interruptTurn.mock.calls.at(-1)?.[1]);
      yield* provider.stopSession({ threadId });
    }),
  );

  for (const failurePhase of ["before-adapter", "before-retirement", "after-retirement"] as const) {
    it.effect(
      failurePhase === "before-adapter"
        ? "rejects an unrecorded Stop before the adapter when its first target write fails"
        : `recovers the same durable Stop after a ${failurePhase} database write fails once`,
      () =>
        Effect.gen(function* () {
          const provider = yield* ProviderService;
          const directory = yield* ProviderSessionDirectory;
          const repository = yield* ProviderSessionRuntimeRepository;
          const threadId = asThreadId(`thread-stop-receipt-failure-${failurePhase}`);
          let controlRequestId = `event:stop-receipt-${failurePhase}`;
          yield* provider.startSession(threadId, {
            provider: "codex",
            threadId,
            runtimeMode: "full-access",
          });
          yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
          yield* directory.upsert({
            threadId,
            provider: "codex",
            runtimePayload: { providerOpaqueFixture: { native: "keep" } },
          });
          const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
          const cursor = observed.session?.resumeCursor;
          const interrupts = routing.codex.interruptTurn.mock.calls.length;
          const write = repository.upsert;
          let failed = false;
          const spy = vi.spyOn(repository, "upsert").mockImplementation((row) => {
            const receipt = asRuntimePayloadRecord(
              asRuntimePayloadRecord(row.runtimePayload).providerStopControlReceipt,
            );
            const afterInterrupt = routing.codex.interruptTurn.mock.calls.length > interrupts;
            const retired = receipt.retiredLifecycleGeneration !== undefined;
            const inject =
              failurePhase === "before-adapter"
                ? !afterInterrupt
                : failurePhase === "before-retirement"
                  ? afterInterrupt && !retired
                  : retired;
            if (
              !failed &&
              row.threadId === threadId &&
              receipt.controlRequestId === controlRequestId &&
              inject
            ) {
              failed = true;
              return Effect.fail(
                new PersistenceSqlError({
                  operation: "ProviderSessionRuntimeRepository.upsert",
                  detail: "injected database write failure once",
                }),
              );
            }
            return write(row);
          });
          const result = yield* provider
            .interruptTurn({
              threadId,
              expectedLifecycleGeneration: observed.lifecycleGeneration,
              controlRequestId,
            })
            .pipe(Effect.result, Effect.ensuring(Effect.sync(() => spy.mockRestore())));
          assert.isTrue(failed);
          assert.equal(result._tag, "Failure");
          assert.equal(
            routing.codex.interruptTurn.mock.calls.length,
            interrupts + (failurePhase === "before-adapter" ? 0 : 1),
          );
          const pending = yield* provider.getRuntimeSessionStopTarget!({ threadId });
          if (failurePhase === "before-adapter") {
            assert.isUndefined(pending.stopControlReceipt);
            if (result._tag === "Failure") {
              assert.equal(result.failure._tag, "ProviderValidationError");
              if (result.failure._tag === "ProviderValidationError") {
                assert.equal(result.failure.operation, "ProviderService.recordStopTarget");
                assert.equal(result.failure.reason, "runtime-unavailable");
              }
            }
            // This rejected delivery cannot retry automatically without a target.
            // A later explicit Stop has its own identity and observes current work.
            controlRequestId = `${controlRequestId}-manual-retry`;
            yield* provider.interruptTurn({
              threadId,
              expectedLifecycleGeneration: observed.lifecycleGeneration,
              controlRequestId,
            });
          } else {
            assert.equal(pending.stopControlReceipt?.controlRequestId, controlRequestId);
            assert.equal(
              pending.stopControlReceipt?.observedLifecycleGeneration,
              observed.lifecycleGeneration,
            );
            assert.isUndefined(pending.stopControlReceipt?.retiredLifecycleGeneration);
            // Complete the already accepted control without entering its failed interrupt fence again.
            yield* provider.stopRuntimeSession!({
              threadId,
              expectedLifecycleGeneration: observed.lifecycleGeneration,
              controlRequestId,
            });
          }
          const settled = yield* provider.getRuntimeSessionStopTarget!({ threadId });
          assert.isNull(settled.session);
          assert.equal(
            settled.stopControlReceipt?.retiredLifecycleGeneration,
            settled.lifecycleGeneration,
          );
          assert.equal(settled.stopControlReceipt?.controlRequestId, controlRequestId);
          assert.deepEqual(
            asRuntimePayloadRecord(
              Option.getOrThrow(yield* directory.getBinding(threadId)).runtimePayload,
            ).providerOpaqueFixture,
            { native: "keep" },
          );
          if (cursor !== undefined)
            assert.deepEqual(
              Option.getOrThrow(yield* directory.getBinding(threadId)).resumeCursor,
              cursor,
            );
          const stopped = routing.codex.stopSession.mock.calls.length;
          yield* provider.stopRuntimeSession!({
            threadId,
            expectedLifecycleGeneration: observed.lifecycleGeneration,
            controlRequestId,
          });
          assert.equal(routing.codex.stopSession.mock.calls.length, stopped);
          assert.equal(
            (yield* provider.getRuntimeSessionStopTarget!({ threadId })).lifecycleGeneration,
            settled.lifecycleGeneration,
          );
          yield* provider.stopSession({ threadId });
        }),
    );
  }

  it.effect(
    "rejects an unrecorded runtime Stop before teardown when its first target write fails",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const repository = yield* ProviderSessionRuntimeRepository;
        const threadId = asThreadId("thread-stop-first-retirement-write");
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
        const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
        const stops = routing.codex.stopSession.mock.calls.length;
        const interrupts = routing.codex.interruptTurn.mock.calls.length;
        const write = repository.upsert;
        const controlRequestId = "event:stop-first-retirement-write";
        const spy = vi.spyOn(repository, "upsert").mockImplementation((row) => {
          const receipt = asRuntimePayloadRecord(
            asRuntimePayloadRecord(row.runtimePayload).providerStopControlReceipt,
          );
          return row.threadId === threadId && receipt.controlRequestId === controlRequestId
            ? Effect.fail(
                new PersistenceSqlError({
                  operation: "ProviderSessionRuntimeRepository.upsert",
                  detail: "injected first target write failure",
                }),
              )
            : write(row);
        });
        const result = yield* provider.stopRuntimeSession!({
          threadId,
          expectedLifecycleGeneration: observed.lifecycleGeneration,
          controlRequestId,
        }).pipe(Effect.result, Effect.ensuring(Effect.sync(() => spy.mockRestore())));
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") {
          assert.equal(result.failure._tag, "ProviderValidationError");
          if (result.failure._tag === "ProviderValidationError") {
            assert.equal(result.failure.operation, "ProviderService.recordStopTarget");
            assert.equal(result.failure.reason, "runtime-unavailable");
          }
        }
        assert.equal(routing.codex.stopSession.mock.calls.length, stops);
        assert.equal(routing.codex.interruptTurn.mock.calls.length, interrupts);
        assert.isTrue(yield* routing.codex.hasSession(threadId));
        const current = yield* provider.getRuntimeSessionStopTarget!({ threadId });
        assert.isUndefined(current.stopControlReceipt);
        assert.equal(current.lifecycleGeneration, observed.lifecycleGeneration);
        yield* provider.stopSession({ threadId });
      }),
  );

  it.effect("rejects an exact Stop if a different turn owns the same runtime", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-exact-stop-replacement");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const replacement = yield* provider.sendTurn({
        threadId,
        input: "replacement turn",
        attachments: [],
      });
      routing.codex.updateSession(threadId, (session) => ({
        ...session,
        status: "running",
        activeTurnId: replacement.turnId,
      }));
      yield* directory.upsert({
        threadId,
        provider: "codex",
        runtimePayload: { activeTurnId: replacement.turnId },
      });
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      assert.isDefined(observed.session?.activeTurnId);
      const interrupts = routing.codex.interruptTurn.mock.calls.length;
      const stops = routing.codex.stopSession.mock.calls.length;

      const result = yield* provider
        .interruptTurn({
          threadId,
          turnId: asTurnId("settled-handoff"),
          exactTurnId: true,
          expectedLifecycleGeneration: observed.lifecycleGeneration,
          controlRequestId: "event:exact-stop-replacement",
        })
        .pipe(Effect.result);
      assert.strictEqual(result._tag, "Failure");
      assert.lengthOf(routing.codex.interruptTurn.mock.calls, interrupts);
      assert.lengthOf(routing.codex.stopSession.mock.calls, stops);
      assert.deepStrictEqual(yield* provider.getRuntimeSessionStopTarget!({ threadId }), observed);
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("does not transfer an accepted pending Stop to another turn in the same epoch", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const repository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-stop-receipt-same-epoch");
      const controlRequestId = "event:stop-receipt-original-turn";
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      const interrupts = routing.codex.interruptTurn.mock.calls.length;
      const write = repository.upsert;
      let failed = false;
      const spy = vi.spyOn(repository, "upsert").mockImplementation((row) => {
        if (
          !failed &&
          row.threadId === threadId &&
          routing.codex.interruptTurn.mock.calls.length > interrupts &&
          asRuntimePayloadRecord(row.runtimePayload).providerStopControlReceipt
        ) {
          failed = true;
          return Effect.fail(
            new PersistenceSqlError({
              operation: "ProviderSessionRuntimeRepository.upsert",
              detail: "injected after adapter accepted",
            }),
          );
        }
        return write(row);
      });
      yield* provider
        .interruptTurn({
          threadId,
          expectedLifecycleGeneration: observed.lifecycleGeneration,
          controlRequestId,
        })
        .pipe(Effect.result, Effect.ensuring(Effect.sync(() => spy.mockRestore())));
      assert.isTrue(failed);
      routing.codex.updateSession(threadId, (session) => ({
        ...session,
        status: "running",
        activeTurnId: asTurnId("turn-B-same-epoch"),
      }));
      yield* directory.upsert({
        threadId,
        provider: "codex",
        runtimePayload: { activeTurnId: "turn-B-same-epoch" },
      });
      const next = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      assert.equal(next.lifecycleGeneration, observed.lifecycleGeneration);
      assert.equal(next.stopControlReceipt?.controlRequestId, controlRequestId);
      const before = Option.getOrThrow(yield* directory.getBinding(threadId));
      const stops = routing.codex.stopSession.mock.calls.length;
      const result = yield* provider.stopRuntimeSession!({
        threadId,
        expectedLifecycleGeneration: next.lifecycleGeneration,
        controlRequestId,
      }).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.equal(routing.codex.stopSession.mock.calls.length, stops);
      assert.deepEqual(Option.getOrThrow(yield* directory.getBinding(threadId)), before);
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("pins a durable child Stop to its original provider thread and turn", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-stop-receipt-child-target");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "parent A", attachments: [] });
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      const request = {
        threadId,
        turnId: asTurnId("child-original"),
        providerThreadId: "provider-child-original",
        controlRequestId: "event:child-original-stop",
        expectedLifecycleGeneration: observed.lifecycleGeneration,
      };
      yield* provider.interruptTurn(request);
      const target = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      assert.equal(target.stopControlReceipt?.turnId, request.turnId);
      assert.equal(target.stopControlReceipt?.providerThreadId, request.providerThreadId);
      const calls = routing.codex.interruptTurn.mock.calls.length;
      yield* provider.interruptTurn(request);
      assert.equal(routing.codex.interruptTurn.mock.calls.length, calls);
      const changed = yield* provider
        .interruptTurn({
          ...request,
          turnId: asTurnId("child-replacement"),
          providerThreadId: "provider-child-replacement",
        })
        .pipe(Effect.result);
      assert.equal(changed._tag, "Failure");
      assert.equal(routing.codex.interruptTurn.mock.calls.length, calls);
      assert.isTrue(yield* routing.codex.hasSession(threadId));
      yield* provider.stopSession({ threadId });
    }),
  );

  for (const kind of ["codex", "claudeAgent"] as const) {
    it.effect(
      `recognizes a persisted ${kind} retirement after Service restart and preserves it through provider replacement`,
      () =>
        Effect.gen(function* () {
          const directory = yield* ProviderSessionDirectory;
          const settings = yield* ServerSettingsService;
          const threadId = asThreadId(`thread-stop-receipt-restart-${kind}`);
          const controlRequestId = `event:stop-receipt-restart-${kind}`;
          const layer = makeProviderServiceLive().pipe(
            Layer.provide(routing.providerAdapterLayer),
            Layer.provide(Layer.succeed(ProviderSessionDirectory, directory)),
            Layer.provide(Layer.succeed(ServerSettingsService, settings)),
          );
          const firstScope = yield* Scope.make("sequential");
          const firstServices = yield* Layer.buildWithScope(layer, firstScope);
          const first = yield* Effect.service(ProviderService).pipe(Effect.provide(firstServices));
          yield* first.startSession(threadId, {
            provider: kind,
            threadId,
            runtimeMode: "full-access",
          });
          yield* first.sendTurn({ threadId, input: "turn A", attachments: [] });
          const observed = yield* first.getRuntimeSessionStopTarget!({ threadId });
          yield* first.interruptTurn({
            threadId,
            expectedLifecycleGeneration: observed.lifecycleGeneration,
            controlRequestId,
          });
          const retired = yield* first.getRuntimeSessionStopTarget!({ threadId });
          yield* Scope.close(firstScope, Exit.void);
          const secondScope = yield* Scope.make("sequential");
          yield* Effect.gen(function* () {
            const secondServices = yield* Layer.buildWithScope(layer, secondScope);
            const second = yield* Effect.service(ProviderService).pipe(
              Effect.provide(secondServices),
            );
            const recovered = yield* second.getRuntimeSessionStopTarget!({ threadId });
            assert.deepEqual(recovered.stopControlReceipt, retired.stopControlReceipt);
            assert.equal(recovered.lifecycleGeneration, retired.lifecycleGeneration);
            const adapter = kind === "codex" ? routing.codex : routing.claude;
            const stops = adapter.stopSession.mock.calls.length;
            yield* second.stopRuntimeSession!({
              threadId,
              expectedLifecycleGeneration: observed.lifecycleGeneration,
              controlRequestId,
            });
            assert.equal(adapter.stopSession.mock.calls.length, stops);
            assert.equal(
              (yield* second.getRuntimeSessionStopTarget!({ threadId })).lifecycleGeneration,
              retired.lifecycleGeneration,
            );
            const nextKind = kind === "codex" ? "claudeAgent" : "codex";
            yield* second.startSessionWithOutcome!(
              threadId,
              { provider: nextKind, threadId, runtimeMode: "full-access" },
              { abandonOtherProviderContinuation: true },
            );
            yield* second.sendTurn({ threadId, input: "turn B", attachments: [] });
            const replacementAdapter = nextKind === "codex" ? routing.codex : routing.claude;
            replacementAdapter.updateSession(threadId, (session) => ({
              ...session,
              createdAt: observed.session!.createdAt,
            }));
            const replacement = yield* second.getRuntimeSessionStopTarget!({ threadId });
            assert.equal(replacement.session?.createdAt, observed.session!.createdAt);
            assert.equal(
              asRuntimePayloadRecord(
                Option.getOrThrow(yield* directory.getBinding(threadId)).runtimePayload,
              ).activeTurnId,
              observed.stopControlReceipt?.turnId ?? retired.stopControlReceipt?.turnId,
            );
            assert.notEqual(replacement.lifecycleGeneration, retired.lifecycleGeneration);
            assert.equal(replacement.stopControlReceipt?.controlRequestId, controlRequestId);
            const replacementStops = replacementAdapter.stopSession.mock.calls.length;
            const result = yield* second.stopRuntimeSession!({
              threadId,
              expectedLifecycleGeneration: replacement.lifecycleGeneration,
              controlRequestId,
            }).pipe(Effect.result);
            assert.equal(result._tag, "Failure");
            assert.equal(replacementAdapter.stopSession.mock.calls.length, replacementStops);
            assert.isTrue(yield* replacementAdapter.hasSession(threadId));
          }).pipe(Effect.ensuring(Scope.close(secondScope, Exit.void)));
        }),
    );
  }

  it.effect("identifies a running runtime with no exact active bound turn", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-running-without-bound-turn");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.updateSession(threadId, (session) => ({ ...session, status: "running" }));
      yield* directory.upsert({
        threadId,
        provider: "codex",
        runtimePayload: { activeTurnId: null },
      });
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      assert.equal(observed.session?.status, "running");
      assert.isUndefined(observed.session?.activeTurnId);
      const before = Option.getOrThrow(yield* directory.getBinding(threadId));
      const interrupts = routing.codex.interruptTurn.mock.calls.length;
      const stops = routing.codex.stopSession.mock.calls.length;
      const result = yield* provider
        .interruptTurn({ threadId, expectedLifecycleGeneration: observed.lifecycleGeneration })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.equal(result.failure._tag, "ProviderValidationError");
        if (result.failure._tag === "ProviderValidationError") {
          assert.equal(result.failure.operation, "ProviderService.interruptTurn");
          assert.equal(result.failure.reason, "active-turn-unavailable");
        }
      }
      assert.equal(routing.codex.interruptTurn.mock.calls.length, interrupts);
      assert.equal(routing.codex.stopSession.mock.calls.length, stops);
      assert.deepEqual(Option.getOrThrow(yield* directory.getBinding(threadId)), before);
      yield* provider.stopSession({ threadId });
    }),
  );

  for (const target of ["parent", "child", "retirement"] as const) {
    it.effect(
      `fails a conditional ${target} Stop on lock contention without bypassing or hanging`,
      () =>
        Effect.gen(function* () {
          const provider = yield* ProviderService;
          const directory = yield* ProviderSessionDirectory;
          const threadId = asThreadId(`thread-conditional-lock-contention-${target}`);
          yield* provider.startSession(threadId, {
            provider: "codex",
            threadId,
            runtimeMode: "full-access",
          });
          yield* provider.sendTurn({ threadId, input: "hold turn", attachments: [] });
          const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
          const before = Option.getOrThrow(yield* directory.getBinding(threadId));
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const respond = routing.codex.respondToRequest.getMockImplementation()!;
          routing.codex.respondToRequest.mockImplementationOnce((...args) =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(respond(...args)),
            ),
          );
          const holder = yield* provider
            .respondToRequest({
              threadId,
              requestId: asRequestId("request-contention"),
              lifecycleGeneration: observed.lifecycleGeneration!,
              decision: "accept",
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(started);
          const interrupts = routing.codex.interruptTurn.mock.calls.length;
          const stops = routing.codex.stopSession.mock.calls.length;
          const now = Date.now();
          const clock = vi
            .spyOn(Date, "now")
            .mockReturnValueOnce(now)
            .mockReturnValue(now + 6000);
          const conditional =
            target === "retirement"
              ? Effect.uninterruptible(
                  provider.stopRuntimeSession!({
                    threadId,
                    expectedLifecycleGeneration: observed.lifecycleGeneration,
                  }),
                )
              : provider.interruptTurn({
                  threadId,
                  expectedLifecycleGeneration: observed.lifecycleGeneration,
                  ...(target === "child"
                    ? {
                        providerThreadId: "provider-contention-child",
                        turnId: asTurnId("child-contention"),
                      }
                    : {}),
                });
          const stopped = yield* conditional.pipe(Effect.result, Effect.forkChild);
          const completedWhileLocked = yield* Effect.gen(function* () {
            yield* sleep(20);
            return stopped.pollUnsafe() !== undefined;
          }).pipe(
            Effect.ensuring(Effect.sync(() => clock.mockRestore())),
            Effect.ensuring(Deferred.succeed(release, undefined)),
          );
          yield* Fiber.join(holder);
          const result = yield* Fiber.join(stopped);
          assert.isTrue(
            completedWhileLocked,
            "conditional Stop must finish while its lock remains held",
          );
          assert.equal(result._tag, "Failure");
          if (result._tag === "Failure") {
            assert.equal(result.failure._tag, "ProviderValidationError");
            if (result.failure._tag === "ProviderValidationError")
              assert.equal(result.failure.reason, "stale-interaction");
          }
          assert.equal(routing.codex.interruptTurn.mock.calls.length, interrupts);
          assert.equal(routing.codex.stopSession.mock.calls.length, stops);
          assert.deepEqual(Option.getOrThrow(yield* directory.getBinding(threadId)), before);
          yield* provider.stopSession({ threadId });
        }),
    );
  }

  it.effect("uses the authoritative active turn when an interrupt carries stale UI state", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-exact-interrupt");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "hello", attachments: [] });
      routing.codex.interruptTurn.mockClear();

      yield* provider.interruptTurn({
        threadId,
        turnId: asTurnId("turn-stale"),
      });
      assert.deepEqual(routing.codex.interruptTurn.mock.calls, [
        [threadId, asTurnId("turn-thread-exact-interrupt"), undefined],
      ]);
    }),
  );

  it.effect("rotates the shared gateway credential after a targeted child interrupt", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-child-interrupt-credential-rotation");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
      const startsBeforeRotation = routing.codex.startSession.mock.calls.length;
      const stopsBeforeRotation = routing.codex.stopSession.mock.calls.length;

      yield* provider.interruptTurn({
        threadId,
        turnId: asTurnId("turn-child-A"),
        providerThreadId: "provider-child-A",
      });
      assert.deepEqual(routing.codex.interruptTurn.mock.calls.at(-1), [
        threadId,
        asTurnId("turn-child-A"),
        "provider-child-A",
      ]);
      assert.equal(routing.codex.stopSession.mock.calls.length, stopsBeforeRotation);
      const flaggedBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(
        asRuntimePayloadRecord(flaggedBinding?.runtimePayload)
          .agentGatewayCredentialRotationRequired,
        true,
      );

      yield* provider.sendTurn({ threadId, input: "turn B", attachments: [] });
      assert.equal(routing.codex.stopSession.mock.calls.length, stopsBeforeRotation + 1);
      assert.equal(routing.codex.startSession.mock.calls.length, startsBeforeRotation + 1);
      const recoveredBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(
        asRuntimePayloadRecord(recoveredBinding?.runtimePayload)
          .agentGatewayCredentialRotationRequired,
        false,
      );

      const interruptsAfterFirstStop = routing.codex.interruptTurn.mock.calls.length;
      const startsAfterRotation = routing.codex.startSession.mock.calls.length;
      const stopsAfterRotation = routing.codex.stopSession.mock.calls.length;
      yield* provider.interruptTurn({
        threadId,
        turnId: asTurnId("turn-child-A"),
        providerThreadId: "provider-child-A",
      });
      assert.equal(routing.codex.interruptTurn.mock.calls.length, interruptsAfterFirstStop);
      const duplicateBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(
        asRuntimePayloadRecord(duplicateBinding?.runtimePayload)
          .agentGatewayCredentialRotationRequired,
        false,
      );
      yield* provider.sendTurn({ threadId, input: "turn C", attachments: [] });
      assert.equal(routing.codex.startSession.mock.calls.length, startsAfterRotation);
      assert.equal(routing.codex.stopSession.mock.calls.length, stopsAfterRotation);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect.each([false, true])(
    "renews or replaces A before admitting B, after background tasks finish (reuse=%s)",
    (reuse) =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-terminal-gateway-credential-rotation");
        const turnA = asTurnId(`turn-${threadId}`);
        routing.codex.renewAgentGatewayCredential.mockImplementationOnce(() =>
          Effect.succeed(reuse),
        );
        const renewalsBefore = routing.codex.renewAgentGatewayCredential.mock.calls.length;

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        const initialBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        const lifecycleGeneration = initialBinding?.lifecycleGeneration;
        assert.equal(typeof lifecycleGeneration, "string");
        yield* routing.codex.waitForRuntimeSubscribers();
        yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
        routing.codex.emit({
          type: "task.started",
          eventId: asEventId("terminal-rotation-background-started"),
          provider: "codex",
          createdAt: "2026-07-23T12:00:00.000Z",
          threadId,
          lifecycleGeneration,
          payload: { taskId: "background-after-a" },
        });
        if (provider.hasLiveRuntimeTasks) {
          yield* waitUntilEffect(
            () => provider.hasLiveRuntimeTasks!({ threadId }),
            500,
            20,
            "background task ownership before terminal rotation",
          );
        }
        routing.codex.emit({
          type: "turn.completed",
          eventId: asEventId("terminal-rotation-turn-a-completed"),
          provider: "codex",
          createdAt: "2026-07-23T12:00:01.000Z",
          threadId,
          turnId: turnA,
          lifecycleGeneration,
          payload: { state: "completed" },
          raw: {
            source: "codex.app-server.notification",
            method: "turn/completed",
            payload: { [AGENT_GATEWAY_TURN_AUTHORITY_RETIRED]: true },
          },
        });
        yield* waitUntilEffect(
          () =>
            directory.getBinding(threadId).pipe(
              Effect.map(
                Option.match({
                  onNone: () => false,
                  onSome: (binding) =>
                    asRuntimePayloadRecord(binding.runtimePayload)
                      .agentGatewayCredentialRotationRequired === true,
                }),
              ),
            ),
          500,
          20,
          "terminal credential retirement persistence",
        );

        const startsBeforeB = routing.codex.startSession.mock.calls.length;
        const stopsBeforeB = routing.codex.stopSession.mock.calls.length;
        const sendsBeforeB = routing.codex.sendTurn.mock.calls.length;
        const turnB = yield* provider
          .sendTurn({ threadId, input: "turn B", attachments: [] })
          .pipe(Effect.forkChild);
        yield* sleep(25);
        assert.equal(routing.codex.stopSession.mock.calls.length, stopsBeforeB);
        assert.equal(routing.codex.startSession.mock.calls.length, startsBeforeB);
        assert.equal(routing.codex.sendTurn.mock.calls.length, sendsBeforeB);
        assert.equal(routing.codex.renewAgentGatewayCredential.mock.calls.length, renewalsBefore);

        routing.codex.emit({
          type: "task.updated",
          eventId: asEventId("terminal-rotation-background-completed"),
          provider: "codex",
          createdAt: "2026-07-23T12:00:02.000Z",
          threadId,
          lifecycleGeneration,
          payload: { taskId: "background-after-a", status: "completed" },
        });
        yield* Fiber.join(turnB);

        assert.equal(routing.codex.stopSession.mock.calls.length, stopsBeforeB + (reuse ? 0 : 1));
        assert.equal(routing.codex.startSession.mock.calls.length, startsBeforeB + (reuse ? 0 : 1));
        assert.equal(routing.codex.sendTurn.mock.calls.length, sendsBeforeB + 1);
        const recoveredBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        if (reuse) assert.equal(recoveredBinding?.lifecycleGeneration, lifecycleGeneration);
        assert.equal(
          asRuntimePayloadRecord(recoveredBinding?.runtimePayload)
            .agentGatewayCredentialRotationRequired,
          false,
        );

        yield* provider.stopSession({ threadId });
      }).pipe(Effect.timeout("2 seconds")),
  );

  it.effect.each([false, true])(
    "recovers a credential the adapter reports as retired when the persisted marker was dropped (reuse=%s)",
    (reuse) =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-adapter-reported-retired-credential");
        routing.codex.renewAgentGatewayCredential.mockImplementationOnce(() =>
          Effect.succeed(reuse),
        );

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        yield* routing.codex.waitForRuntimeSubscribers();

        // The terminal event carrying AGENT_GATEWAY_TURN_AUTHORITY_RETIRED was
        // dropped by the routing gates, so the durable marker was never
        // persisted even though the adapter already fenced the bearer.
        const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.notEqual(
          asRuntimePayloadRecord(binding?.runtimePayload).agentGatewayCredentialRotationRequired,
          true,
        );
        routing.codex.agentGatewayCredentialRetired.mockImplementation(() => Effect.succeed(true));

        const startsBefore = routing.codex.startSession.mock.calls.length;
        const stopsBefore = routing.codex.stopSession.mock.calls.length;
        const renewalsBefore = routing.codex.renewAgentGatewayCredential.mock.calls.length;

        yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });

        assert.equal(
          routing.codex.renewAgentGatewayCredential.mock.calls.length,
          renewalsBefore + 1,
        );
        assert.equal(routing.codex.stopSession.mock.calls.length, stopsBefore + (reuse ? 0 : 1));
        assert.equal(routing.codex.startSession.mock.calls.length, startsBefore + (reuse ? 0 : 1));

        yield* provider.stopSession({ threadId });
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            routing.codex.agentGatewayCredentialRetired.mockImplementation(() =>
              Effect.succeed(false),
            );
          }),
        ),
        Effect.timeout("2 seconds"),
      ),
  );

  it.effect.each(["completed", "aborted"] as const)(
    "rotates a %s turn's retired gateway session before the next turn is sent",
    (terminalState) =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-proactive-terminal-gateway-rotation");
        const turnA = asTurnId(`turn-${threadId}`);

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        const initialBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        const lifecycleGeneration = initialBinding?.lifecycleGeneration;
        assert.equal(typeof lifecycleGeneration, "string");
        yield* routing.codex.waitForRuntimeSubscribers();
        yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });

        const startsBeforeRotation = routing.codex.startSession.mock.calls.length;
        const stopsBeforeRotation = routing.codex.stopSession.mock.calls.length;
        routing.codex.emit({
          type: `turn.${terminalState}`,
          eventId: asEventId("proactive-terminal-rotation-turn-a-completed"),
          provider: "codex",
          createdAt: "2026-07-23T13:00:01.000Z",
          threadId,
          turnId: turnA,
          lifecycleGeneration,
          payload:
            terminalState === "completed"
              ? { state: "completed" }
              : { reason: "Codex stopped responding." },
          raw: {
            source: "codex.app-server.notification",
            method: `turn/${terminalState}`,
            payload: {
              [AGENT_GATEWAY_TURN_AUTHORITY_RETIRED]: true,
              ...(terminalState === "aborted" ? { abandonedBy: "turnIdleWatchdog" } : {}),
            },
          },
        });

        yield* waitUntilEffect(
          () =>
            directory.getBinding(threadId).pipe(
              Effect.map((binding) => {
                const current = Option.getOrUndefined(binding);
                return (
                  routing.codex.stopSession.mock.calls.length === stopsBeforeRotation + 1 &&
                  routing.codex.startSession.mock.calls.length === startsBeforeRotation + 1 &&
                  asRuntimePayloadRecord(current?.runtimePayload)
                    .agentGatewayCredentialRotationRequired === false
                );
              }),
            ),
          500,
          20,
          "proactive terminal credential rotation",
        );

        assert.deepEqual(
          routing.codex.startSession.mock.calls.at(-1)?.[0].resumeCursor,
          initialBinding?.resumeCursor,
        );

        const startsBeforeB = routing.codex.startSession.mock.calls.length;
        const stopsBeforeB = routing.codex.stopSession.mock.calls.length;
        const sendsBeforeB = routing.codex.sendTurn.mock.calls.length;
        yield* provider.sendTurn({ threadId, input: "turn B", attachments: [] });
        assert.equal(routing.codex.stopSession.mock.calls.length, stopsBeforeB);
        assert.equal(routing.codex.startSession.mock.calls.length, startsBeforeB);
        assert.equal(routing.codex.sendTurn.mock.calls.length, sendsBeforeB + 1);

        yield* provider.stopSession({ threadId });
      }).pipe(Effect.timeout("2 seconds")),
  );

  it.effect(
    "fences a next turn before a targeted child interrupt acquires lifecycle ownership",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-child-interrupt-preflight-fence");
        const responseStarted = yield* Deferred.make<void>();
        const releaseResponse = yield* Deferred.make<void>();
        const defaultRespond = routing.codex.respondToRequest.getMockImplementation();
        assert.isDefined(defaultRespond);
        routing.codex.respondToRequest.mockImplementationOnce((...args) =>
          Deferred.succeed(responseStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseResponse)),
            Effect.andThen(defaultRespond!(...args)),
          ),
        );

        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          cwd: "/tmp/project",
          runtimeMode: "full-access",
        });
        yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
        const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        assert.isDefined(binding?.lifecycleGeneration);
        const sendsBeforeB = routing.codex.sendTurn.mock.calls.length;

        const heldLifecycle = yield* provider
          .respondToRequest({
            threadId,
            requestId: asRequestId("request-holding-lifecycle"),
            lifecycleGeneration: binding!.lifecycleGeneration,
            decision: "accept",
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(responseStarted);
        const targetedInterrupt = yield* provider
          .interruptTurn({
            threadId,
            turnId: asTurnId("turn-child-A"),
            providerThreadId: "provider-child-A",
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        const nextTurn = yield* provider
          .sendTurn({ threadId, input: "turn B", attachments: [] })
          .pipe(Effect.forkChild);
        yield* sleep(10);
        assert.equal(routing.codex.sendTurn.mock.calls.length, sendsBeforeB);

        yield* Deferred.succeed(releaseResponse, undefined);
        yield* Fiber.join(heldLifecycle);
        yield* Fiber.join(targetedInterrupt);
        yield* Fiber.join(nextTurn);
        assert.equal(routing.codex.sendTurn.mock.calls.length, sendsBeforeB + 1);

        yield* provider.stopSession({ threadId });
      }),
  );

  it.effect("tombstones a targeted child stop even when its native interrupt fails", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-child-interrupt-uncertain-failure");
      routing.codex.interruptTurn.mockImplementationOnce(() =>
        Effect.fail(
          new ProviderAdapterSessionNotFoundError({
            provider: "codex",
            threadId,
          }),
        ),
      );

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
      const firstStop = yield* Effect.exit(
        provider.interruptTurn({
          threadId,
          turnId: asTurnId("turn-child-failed"),
          providerThreadId: "provider-child-failed",
        }),
      );
      assert.equal(Exit.isFailure(firstStop), true);
      const interruptCallsAfterFailure = routing.codex.interruptTurn.mock.calls.length;

      yield* provider.interruptTurn({
        threadId,
        turnId: asTurnId("turn-child-failed"),
        providerThreadId: "provider-child-failed",
      });
      assert.equal(routing.codex.interruptTurn.mock.calls.length, interruptCallsAfterFailure + 1);
      const interruptCallsAfterRetry = routing.codex.interruptTurn.mock.calls.length;

      yield* provider.sendTurn({ threadId, input: "turn B", attachments: [] });
      const startsAfterRotation = routing.codex.startSession.mock.calls.length;
      const stopsAfterRotation = routing.codex.stopSession.mock.calls.length;
      yield* provider.interruptTurn({
        threadId,
        turnId: asTurnId("turn-child-failed"),
        providerThreadId: "provider-child-failed",
      });
      assert.equal(routing.codex.interruptTurn.mock.calls.length, interruptCallsAfterRetry);

      yield* provider.sendTurn({ threadId, input: "turn C", attachments: [] });
      assert.equal(routing.codex.startSession.mock.calls.length, startsAfterRotation);
      assert.equal(routing.codex.stopSession.mock.calls.length, stopsAfterRotation);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("holds a concurrent next turn behind interrupted-runtime credential rotation", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-interrupt-credential-fence");
      const stopStarted = yield* Deferred.make<void>();
      const releaseStop = yield* Deferred.make<void>();
      const defaultStop = routing.codex.stopSession.getMockImplementation();
      assert.isDefined(defaultStop);
      routing.codex.stopSession.mockImplementationOnce((stoppedThreadId) =>
        Deferred.succeed(stopStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseStop)),
          Effect.andThen(defaultStop!(stoppedThreadId)),
        ),
      );

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
      const sendCallsBeforeB = routing.codex.sendTurn.mock.calls.length;

      const interrupted = yield* provider.interruptTurn({ threadId }).pipe(Effect.forkChild);
      yield* Deferred.await(stopStarted);
      const nextTurn = yield* provider
        .sendTurn({ threadId, input: "turn B", attachments: [] })
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      assert.equal(routing.codex.sendTurn.mock.calls.length, sendCallsBeforeB);

      yield* Deferred.succeed(releaseStop, undefined);
      yield* Fiber.join(interrupted);
      yield* Fiber.join(nextTurn);
      assert.equal(routing.codex.sendTurn.mock.calls.length, sendCallsBeforeB + 1);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("holds an explicit session replacement behind interrupted-runtime retirement", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-interrupt-start-fence");
      const stopStarted = yield* Deferred.make<void>();
      const releaseStop = yield* Deferred.make<void>();
      const defaultStop = routing.codex.stopSession.getMockImplementation();
      assert.isDefined(defaultStop);
      routing.codex.stopSession.mockImplementationOnce((stoppedThreadId) =>
        Deferred.succeed(stopStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseStop)),
          Effect.andThen(defaultStop!(stoppedThreadId)),
        ),
      );

      const startInput = {
        provider: "codex" as const,
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access" as const,
      };
      yield* provider.startSession(threadId, startInput);
      yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
      const startsBeforeReplacement = routing.codex.startSession.mock.calls.length;

      const interrupted = yield* provider.interruptTurn({ threadId }).pipe(Effect.forkChild);
      yield* Deferred.await(stopStarted);
      const replacement = yield* provider.startSession(threadId, startInput).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      assert.equal(routing.codex.startSession.mock.calls.length, startsBeforeReplacement);

      yield* Deferred.succeed(releaseStop, undefined);
      yield* Fiber.join(interrupted);
      yield* Fiber.join(replacement);
      assert.equal(routing.codex.startSession.mock.calls.length, startsBeforeReplacement + 1);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("settles the interruption fence when its caller is cancelled during teardown", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-interrupt-caller-cancelled");
      const stopStarted = yield* Deferred.make<void>();
      const releaseStop = yield* Deferred.make<void>();
      const defaultStop = routing.codex.stopSession.getMockImplementation();
      assert.isDefined(defaultStop);
      routing.codex.stopSession.mockImplementationOnce((stoppedThreadId) =>
        Deferred.succeed(stopStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseStop)),
          Effect.andThen(defaultStop!(stoppedThreadId)),
        ),
      );

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
      const sendsBeforeRecovery = routing.codex.sendTurn.mock.calls.length;

      const interrupted = yield* provider.interruptTurn({ threadId }).pipe(Effect.forkChild);
      yield* Deferred.await(stopStarted);
      const cancellation = yield* Fiber.interrupt(interrupted).pipe(Effect.forkChild);
      yield* Effect.yieldNow;

      yield* Deferred.succeed(releaseStop, undefined);
      yield* Fiber.join(cancellation);
      yield* provider.sendTurn({ threadId, input: "turn B", attachments: [] });
      assert.equal(routing.codex.sendTurn.mock.calls.length, sendsBeforeRecovery + 1);

      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("fails closed when the interrupted runtime cannot be retired", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-interrupt-retirement-failure");
      routing.codex.stopSession.mockImplementationOnce(() =>
        Effect.fail(
          new ProviderAdapterSessionNotFoundError({
            provider: "codex",
            threadId,
          }),
        ),
      );

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });
      assert.equal(Exit.isFailure(yield* Effect.exit(provider.interruptTurn({ threadId }))), true);

      const staleSecondInterrupt = yield* Effect.exit(
        provider.interruptTurn({ threadId, turnId: asTurnId("turn-stale-after-failure") }),
      );
      assert.equal(Exit.isFailure(staleSecondInterrupt), true);
      if (Exit.isFailure(staleSecondInterrupt)) {
        const failure = Cause.squash(staleSecondInterrupt.cause);
        assert.instanceOf(failure, ProviderValidationError);
        assert.match(failure.issue, /previous runtime could not be retired safely/);
      }

      const blocked = yield* Effect.exit(
        provider.sendTurn({ threadId, input: "turn B", attachments: [] }),
      );
      assert.equal(Exit.isFailure(blocked), true);
      if (Exit.isFailure(blocked)) {
        const failure = Cause.squash(blocked.cause);
        assert.instanceOf(failure, ProviderValidationError);
        assert.equal(failure.operation, "ProviderService.turnDispatch");
        assert.match(failure.issue, /could not be retired safely/);
      }

      // An explicit session replacement is the recovery authority after a
      // failed teardown and clears the fail-closed fence.
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("rejects provider and provider-instance driver mismatches", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      routing.codex.startSession.mockClear();
      routing.claude.startSession.mockClear();

      const result = yield* Effect.result(
        provider.startSession(asThreadId("thread-mismatch"), {
          provider: "codex",
          providerInstanceId: "claudeAgent",
          threadId: asThreadId("thread-mismatch"),
          runtimeMode: "full-access",
        }),
      );

      assertFailure(
        result,
        new ProviderValidationError({
          operation: "ProviderService.startSession",
          issue: "Unknown provider instance 'claudeAgent'.",
        }),
      );
      assert.equal(routing.codex.startSession.mock.calls.length, 0);
      assert.equal(routing.claude.startSession.mock.calls.length, 0);
    }),
  );

  it.effect("rejects send turns whose model selection targets another provider", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      routing.codex.sendTurn.mockClear();
      const session = yield* provider.startSession(asThreadId("thread-send-mismatch"), {
        provider: "codex",
        threadId: asThreadId("thread-send-mismatch"),
        runtimeMode: "full-access",
      });

      const result = yield* Effect.result(
        provider.sendTurn({
          threadId: session.threadId,
          input: "wrong route",
          attachments: [],
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-opus-4-6",
          },
        }),
      );

      assertFailure(
        result,
        new ProviderValidationError({
          operation: "ProviderService.sendTurn",
          issue:
            "Model selection instance 'claudeAgent' does not match routed provider instance 'codex'.",
        }),
      );
      assert.equal(routing.codex.sendTurn.mock.calls.length, 0);
    }),
  );

  it.effect(
    "canonicalizes stale provider metadata when the selected instance matches the route",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const serverSettings = yield* ServerSettingsService;
        routing.claude.sendTurn.mockClear();

        yield* serverSettings.updateSettings({
          providerInstances: {
            claude_work: {
              driver: "claudeAgent",
              enabled: true,
              config: { homePath: "/tmp/claude-work" },
            },
          },
        });
        const session = yield* provider.startSession(asThreadId("thread-stale-provider-instance"), {
          provider: "claudeAgent",
          providerInstanceId: "claude_work",
          threadId: asThreadId("thread-stale-provider-instance"),
          runtimeMode: "full-access",
        });

        yield* provider.sendTurn({
          threadId: session.threadId,
          input: "stale provider label, exact instance",
          attachments: [],
          modelSelection: {
            provider: "codex",
            instanceId: "claude_work",
            model: "custom-claude-model",
            options: { reasoningEffort: "high" },
          },
        });

        assert.equal(routing.claude.sendTurn.mock.calls.length, 1);
        assert.deepEqual(routing.claude.sendTurn.mock.calls[0]?.[0].modelSelection, {
          provider: "claudeAgent",
          instanceId: "claude_work",
          model: "custom-claude-model",
        });
      }),
  );

  it.effect(
    "routes early approval and user-input responses to live sessions before persistence",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-live-startup-prompt");

        routing.codex.respondToRequest.mockClear();
        routing.codex.respondToUserInput.mockClear();
        yield* routing.codex.adapter.startSession({
          provider: "codex",
          threadId,
          runtimeMode: "approval-required",
        });

        const bindingBeforeResponse = yield* directory.getBinding(threadId);
        assert.equal(Option.isNone(bindingBeforeResponse), true);

        yield* provider.respondToRequest({
          threadId,
          requestId: asRequestId("req-live-approval"),
          decision: "accept",
        });
        yield* provider.respondToUserInput({
          threadId,
          requestId: asRequestId("req-live-user-input"),
          answers: {
            answer: "continue",
          },
        });

        assert.deepEqual(routing.codex.respondToRequest.mock.calls, [
          [threadId, asRequestId("req-live-approval"), "accept"],
        ]);
        assert.deepEqual(routing.codex.respondToUserInput.mock.calls, [
          [
            threadId,
            asRequestId("req-live-user-input"),
            {
              answer: "continue",
            },
          ],
        ]);
      }),
  );

  it.effect("preserves provider instance id when adopting binding-less live sessions", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const serverSettings = yield* ServerSettingsService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-live-instance");

      yield* serverSettings.updateSettings({
        providerInstances: {
          codex_work: {
            driver: "codex",
            displayName: "Codex Work",
          },
        },
      });

      yield* routing.codex.adapter.startSession({
        provider: "codex",
        providerInstanceId: "codex_work",
        threadId,
        runtimeMode: "approval-required",
      });

      const bindingBeforeTurn = yield* directory.getBinding(threadId);
      assert.equal(Option.isNone(bindingBeforeTurn), true);

      yield* provider.sendTurn({
        threadId,
        input: "hello from work account",
        attachments: [],
      });

      const bindingAfterTurn = yield* directory.getBinding(threadId);
      assert.equal(Option.isSome(bindingAfterTurn), true);
      if (Option.isSome(bindingAfterTurn)) {
        assert.equal(bindingAfterTurn.value.provider, "codex");
        assert.equal(bindingAfterTurn.value.providerInstanceId, "codex_work");
      }
    }),
  );

  it.effect("does not adopt a live same-driver session from a different provider instance", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const serverSettings = yield* ServerSettingsService;
      const threadId = asThreadId("thread-cross-instance-recovery");
      const fixture = yield* Effect.promise(() =>
        makeSharedCodexContinuationFixture(["personal", "work"]),
      );

      yield* serverSettings.updateSettings({
        providerInstances: {
          codex_personal: {
            ...providerInstanceForSharedCodexFixture(fixture, "personal"),
            displayName: "Codex Personal",
            enabled: true,
          },
          codex_work: {
            ...providerInstanceForSharedCodexFixture(fixture, "work"),
            displayName: "Codex Work",
            enabled: true,
          },
        },
      });

      const initial = yield* provider.startSession(threadId, {
        provider: "codex",
        providerInstanceId: "codex_work",
        threadId,
        cwd: "/tmp/project-work",
        runtimeMode: "full-access",
      });
      yield* routing.codex.stopSession(threadId);
      yield* routing.codex.adapter.startSession({
        provider: "codex",
        providerInstanceId: "codex_personal",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.stopSession.mockClear();
      routing.codex.startSession.mockClear();
      routing.codex.sendTurn.mockClear();

      yield* provider.sendTurn({
        threadId,
        input: "continue on the work account",
        attachments: [],
      });

      assert.equal(routing.codex.stopSession.mock.calls.length, 1);
      assert.equal(routing.codex.startSession.mock.calls.length, 1);
      const resumedStartInput = routing.codex.startSession.mock.calls[0]?.[0];
      assert.equal(typeof resumedStartInput === "object" && resumedStartInput !== null, true);
      if (resumedStartInput && typeof resumedStartInput === "object") {
        assert.equal(resumedStartInput.providerInstanceId, "codex_work");
        assert.deepEqual(resumedStartInput.resumeCursor, initial.resumeCursor);
        assert.equal(
          resumedStartInput.expectedCodexContinuationGeneration,
          requireSharedCodexFixtureGeneration(fixture, "work"),
        );
      }
      assert.equal(routing.codex.sendTurn.mock.calls.length, 1);
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }),
  );

  it.effect("recovers stale persisted sessions for rollback by resuming thread identity", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const serverSettings = yield* ServerSettingsService;
      const threadId = asThreadId("thread-stale-codex-rollback");
      const fixture = yield* Effect.promise(() => makeSharedCodexContinuationFixture(["default"]));
      const providerInstanceId = asProviderInstanceId("codex_stale_rollback");
      yield* serverSettings.updateSettings({
        providerInstances: {
          codex_stale_rollback: providerInstanceForSharedCodexFixture(fixture, "default"),
        },
      });

      const initial = yield* provider.startSession(threadId, {
        provider: "codex",
        providerInstanceId,
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      yield* routing.codex.stopSession(initial.threadId);
      routing.codex.startSession.mockClear();
      routing.codex.rollbackThread.mockClear();

      yield* provider.rollbackConversation({
        threadId: initial.threadId,
        numTurns: 1,
      });

      assert.equal(routing.codex.startSession.mock.calls.length, 1);
      const resumedStartInput = routing.codex.startSession.mock.calls[0]?.[0];
      assert.equal(typeof resumedStartInput === "object" && resumedStartInput !== null, true);
      if (resumedStartInput && typeof resumedStartInput === "object") {
        const startPayload = resumedStartInput as {
          provider?: string;
          cwd?: string;
          expectedCodexContinuationGeneration?: string;
          resumeCursor?: unknown;
          threadId?: string;
        };
        assert.equal(startPayload.provider, "codex");
        assert.equal(startPayload.cwd, "/tmp/project");
        assert.deepEqual(startPayload.resumeCursor, initial.resumeCursor);
        assert.equal(startPayload.threadId, initial.threadId);
        assert.equal(
          startPayload.expectedCodexContinuationGeneration,
          requireSharedCodexFixtureGeneration(fixture, "default"),
        );
      }
      assert.equal(routing.codex.rollbackThread.mock.calls.length, 1);
      const rollbackCall = routing.codex.rollbackThread.mock.calls[0];
      assert.equal(rollbackCall?.[1], 1);
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }),
  );

  it.effect.each(["devin", "grok"] as const)(
    "retries a stale %s cursor once as a fresh start",
    (provider) =>
      Effect.gen(function* () {
        const threadId = asThreadId(`thread-${provider}-stale-cursor`);
        const staleCursor = { sessionId: `stale-${provider}-session` };
        const freshCursor = { sessionId: `fresh-${provider}-session` };
        const fake = makeFakeCodexAdapter(provider);
        let live = false;
        fake.hasSession.mockImplementation(() => Effect.succeed(live));
        fake.startSession.mockImplementation((input) => {
          if (input.resumeCursor !== undefined) {
            return Effect.fail(
              new ProviderAdapterProcessError({
                provider,
                threadId,
                detail: "Failed to load session data",
                reason: "resume-state-unavailable",
              }),
            );
          }
          live = true;
          const now = new Date().toISOString();
          return Effect.succeed({
            provider,
            status: "ready",
            runtimeMode: input.runtimeMode,
            threadId,
            resumeCursor: freshCursor,
            cwd: input.cwd ?? process.cwd(),
            createdAt: now,
            updatedAt: now,
          });
        });
        const { layer } = makeSingleAdapterServiceLayers([fake.adapter]);

        const { outcome, binding } = yield* Effect.gen(function* () {
          const service = yield* ProviderService;
          const outcome = yield* service.startSessionWithOutcome!(threadId, {
            provider,
            threadId,
            resumeCursor: staleCursor,
            cwd: `/tmp/${provider}-stale-project`,
            runtimeMode: "full-access",
          });
          const directory = yield* ProviderSessionDirectory;
          const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
          return { outcome, binding };
        }).pipe(Effect.provide(layer));

        assert.equal(fake.startSession.mock.calls.length, 2);
        assert.deepEqual(fake.startSession.mock.calls[0]?.[0].resumeCursor, staleCursor);
        assert.equal(fake.startSession.mock.calls[1]?.[0].resumeCursor, undefined);
        assert.equal(fake.hasSession.mock.calls.length, 1);
        assert.equal(fake.sendTurn.mock.calls.length, 0);
        assert.deepEqual(outcome.session.resumeCursor, freshCursor);
        assert.deepEqual(binding?.resumeCursor, freshCursor);
        assert.equal(outcome.nativeResumeAttempted, true);
        assert.equal(outcome.nativeResumeSucceeded, false);
        assert.equal(outcome.priorTranscriptBootstrapPending, true);
        assert.equal(
          (binding?.runtimePayload as Record<string, unknown> | undefined)
            ?.priorTranscriptBootstrapPending,
          true,
        );
        const { resumeCursor: _cursor, ...resumedInput } = fake.startSession.mock.calls[0]![0];
        assert.deepEqual(fake.startSession.mock.calls[1]![0], resumedInput);
      }),
  );

  it.effect("leaves stale binding unchanged when Devin fresh retry fails", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-devin-fresh-retry-fails");
      const staleCursor = { sessionId: "stale-retry-failure" };
      const freshFailure = new ProviderAdapterProcessError({
        provider: "devin",
        threadId,
        detail: "Failed to load session data",
        reason: "resume-state-unavailable",
      });
      const devin = makeFakeCodexAdapter("devin");
      let live = false;
      devin.hasSession.mockImplementation(() => Effect.succeed(live));
      devin.startSession.mockImplementation((input) =>
        input.resumeCursor !== undefined
          ? Effect.fail(
              new ProviderAdapterProcessError({
                provider: "devin",
                threadId,
                detail: "Failed to load session data",
                reason: "resume-state-unavailable",
              }),
            )
          : Effect.fail(freshFailure),
      );
      const { directoryLayer, layer } = makeSingleAdapterServiceLayers([devin.adapter]);

      yield* Effect.gen(function* () {
        const directory = yield* ProviderSessionDirectory;
        yield* directory.upsert({
          threadId,
          provider: "devin",
          runtimeMode: "full-access",
          status: "stopped",
          resumeCursor: staleCursor,
        });
      }).pipe(Effect.provide(directoryLayer));

      const { exit, binding } = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        const exit = yield* Effect.exit(
          provider.startSession(threadId, {
            provider: "devin",
            threadId,
            resumeCursor: staleCursor,
            runtimeMode: "full-access",
          }),
        );
        const directory = yield* ProviderSessionDirectory;
        const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        return { exit, binding };
      }).pipe(Effect.provide(layer));

      assert.equal(Exit.isFailure(exit), true);
      if (Exit.isFailure(exit)) {
        assert.equal(Cause.findErrorOption(exit.cause).pipe(Option.getOrUndefined), freshFailure);
      }
      assert.deepEqual(
        devin.startSession.mock.calls.map(([input]) => input.resumeCursor),
        [staleCursor, undefined],
      );
      assert.equal(devin.sendTurn.mock.calls.length, 0);
      assert.deepEqual(binding?.resumeCursor, staleCursor);
      assert.equal(live, false);
      assert.equal(yield* devin.hasSession(threadId), false);
    }),
  );

  it.effect("fails closed for non-stale Devin startup errors", () =>
    Effect.gen(function* () {
      const cases = [
        { provider: "devin" as const, detail: "Failed to load session data" },
        {
          provider: "devin" as const,
          detail: "Authentication failed: failed to load session data",
        },
        { provider: "devin" as const, detail: "Authentication failed while loading session" },
        { provider: "devin" as const, detail: "Session startup timed out" },
        { provider: "devin" as const, detail: "Failed to load user data" },
        { provider: "devin" as const, detail: "Transport validation rejected session data" },
        { provider: "codex" as const, detail: "Failed to load session data" },
      ];

      for (const [index, testCase] of cases.entries()) {
        const threadId = asThreadId(`thread-devin-fail-closed-${index}`);
        const adapter = makeFakeCodexAdapter(testCase.provider);
        const failure = new ProviderAdapterProcessError({
          provider: testCase.provider,
          threadId,
          detail: testCase.detail,
        });
        adapter.startSession.mockImplementation(() => Effect.fail(failure));
        const { serviceLayer: layer } = makeSingleAdapterServiceLayers([adapter.adapter]);

        const exit = yield* Effect.gen(function* () {
          const provider = yield* ProviderService;
          return yield* Effect.exit(
            provider.startSession(threadId, {
              provider: testCase.provider,
              threadId,
              resumeCursor: { sessionId: "stale" },
              runtimeMode: "full-access",
            }),
          );
        }).pipe(Effect.provide(layer));

        assert.equal(Exit.isFailure(exit), true);
        if (Exit.isFailure(exit)) {
          assert.equal(Cause.findErrorOption(exit.cause).pipe(Option.getOrUndefined), failure);
        }
        assert.equal(adapter.startSession.mock.calls.length, 1);
        assert.equal(adapter.hasSession.mock.calls.length, 0);
      }
    }),
  );

  it.effect("does not retry the exact stale text from another error class", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-devin-wrong-error-class");
      const devin = makeFakeCodexAdapter("devin");
      const failure = new ProviderAdapterRequestError({
        provider: "devin",
        method: "session.start",
        detail: "Failed to load session data",
      });
      devin.startSession.mockImplementation(() => Effect.fail(failure));
      const { serviceLayer: layer } = makeSingleAdapterServiceLayers([devin.adapter]);

      const exit = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        return yield* Effect.exit(
          provider.startSession(threadId, {
            provider: "devin",
            threadId,
            resumeCursor: { sessionId: "stale" },
            runtimeMode: "full-access",
          }),
        );
      }).pipe(Effect.provide(layer));

      assert.equal(Exit.isFailure(exit), true);
      if (Exit.isFailure(exit)) {
        assert.equal(Cause.findErrorOption(exit.cause).pipe(Option.getOrUndefined), failure);
      }
      assert.equal(devin.startSession.mock.calls.length, 1);
      assert.equal(devin.hasSession.mock.calls.length, 0);
    }),
  );

  it.effect("does not retry stale Devin load failure when startup left a live session", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-devin-stale-live");
      const devin = makeFakeCodexAdapter("devin");
      const failure = new ProviderAdapterProcessError({
        provider: "devin",
        threadId,
        detail: "Failed to load session data",
        reason: "resume-state-unavailable",
      });
      devin.startSession.mockImplementation(() => Effect.fail(failure));
      devin.hasSession.mockImplementation(() => Effect.succeed(true));
      const { serviceLayer: layer } = makeSingleAdapterServiceLayers([devin.adapter]);

      const exit = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        return yield* Effect.exit(
          provider.startSession(threadId, {
            provider: "devin",
            threadId,
            resumeCursor: { sessionId: "stale" },
            runtimeMode: "full-access",
          }),
        );
      }).pipe(Effect.provide(layer));

      assert.equal(Exit.isFailure(exit), true);
      if (Exit.isFailure(exit)) {
        assert.equal(Cause.findErrorOption(exit.cause).pipe(Option.getOrUndefined), failure);
      }
      assert.equal(devin.startSession.mock.calls.length, 1);
      assert.equal(devin.hasSession.mock.calls.length, 1);
    }),
  );

  it.effect("does not silently replace stale history during concurrent prompt dispatch", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-devin-stale-concurrent");
      const staleCursor = { sessionId: "stale-concurrent" };
      const freshCursor = { sessionId: "fresh-concurrent" };
      const staleStarted = yield* Deferred.make<void>();
      const releaseStale = yield* Deferred.make<void>();
      const devin = makeFakeCodexAdapter("devin");
      let live = false;
      const liveSession = makeSession(threadId, "devin", freshCursor);
      const adoptedSessions: ProviderSession[] = [];
      devin.hasSession.mockImplementation(() => Effect.succeed(live));
      devin.sendTurn.mockImplementation((input) =>
        live
          ? Effect.sync(() => {
              adoptedSessions.push(liveSession);
              return { threadId: input.threadId, turnId: asTurnId(`turn-${input.input}`) };
            })
          : Effect.fail(new ProviderAdapterSessionNotFoundError({ provider: "devin", threadId })),
      );
      devin.listSessions.mockImplementation(() => Effect.succeed(live ? [liveSession] : []));
      devin.startSession.mockImplementation((input) => {
        if (input.resumeCursor !== undefined) {
          return Deferred.succeed(staleStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseStale)),
            Effect.andThen(
              Effect.fail(
                new ProviderAdapterProcessError({
                  provider: "devin",
                  threadId,
                  detail: "Failed to load session data",
                  reason: "resume-state-unavailable",
                }),
              ),
            ),
          );
        }
        live = true;
        return Effect.succeed(liveSession);
      });
      const { directoryLayer, layer } = makeSingleAdapterServiceLayers([devin.adapter]);

      yield* Effect.gen(function* () {
        const directory = yield* ProviderSessionDirectory;
        yield* directory.upsert({
          threadId,
          provider: "devin",
          runtimeMode: "full-access",
          status: "stopped",
          resumeCursor: staleCursor,
          runtimePayload: { cwd: "/tmp/devin-concurrent" },
        });
      }).pipe(Effect.provide(directoryLayer));

      yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        const first = yield* provider
          .sendTurn({ threadId, input: "first", attachments: [] })
          .pipe(Effect.exit, Effect.forkChild);
        yield* Deferred.await(staleStarted);
        const second = yield* provider
          .sendTurn({ threadId, input: "second", attachments: [] })
          .pipe(Effect.exit, Effect.forkChild);
        assert.equal(devin.sendTurn.mock.calls.length, 0);
        yield* Deferred.succeed(releaseStale, undefined);
        assert.equal(Exit.isFailure(yield* Fiber.join(first)), true);
        assert.equal(Exit.isFailure(yield* Fiber.join(second)), true);
      }).pipe(Effect.provide(layer));
      const binding = yield* Effect.gen(function* () {
        const directory = yield* ProviderSessionDirectory;
        return Option.getOrUndefined(yield* directory.getBinding(threadId));
      }).pipe(Effect.provide(directoryLayer));

      assert.deepEqual(
        devin.startSession.mock.calls.map(([input]) => input.resumeCursor),
        [staleCursor, staleCursor],
      );
      assert.equal(devin.sendTurn.mock.calls.length, 0);
      assert.deepEqual(adoptedSessions, []);
      assert.deepEqual(binding?.resumeCursor, staleCursor);
    }),
  );

  it.effect("recovers stale claudeAgent sessions for sendTurn using persisted cwd", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;

      const initial = yield* provider.startSession(asThreadId("thread-claude-send-turn"), {
        provider: "claudeAgent",
        threadId: asThreadId("thread-claude-send-turn"),
        cwd: "/tmp/project-claude-send-turn",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          options: {
            effort: "max",
          },
        },
        runtimeMode: "full-access",
      });

      yield* routing.claude.stopAll();
      routing.claude.startSession.mockClear();
      routing.claude.sendTurn.mockClear();

      yield* provider.sendTurn({
        threadId: initial.threadId,
        input: "resume with claude",
        attachments: [],
      });

      assert.equal(routing.claude.startSession.mock.calls.length, 1);
      const resumedStartInput = routing.claude.startSession.mock.calls[0]?.[0];
      assert.equal(typeof resumedStartInput === "object" && resumedStartInput !== null, true);
      if (resumedStartInput && typeof resumedStartInput === "object") {
        const startPayload = resumedStartInput as {
          provider?: string;
          cwd?: string;
          modelSelection?: unknown;
          resumeCursor?: unknown;
          threadId?: string;
        };
        assert.equal(startPayload.provider, "claudeAgent");
        assert.equal(startPayload.cwd, "/tmp/project-claude-send-turn");
        assert.deepEqual(startPayload.modelSelection, {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          model: "claude-opus-4-6",
          options: {
            effort: "max",
          },
        });
        assert.deepEqual(startPayload.resumeCursor, initial.resumeCursor);
        assert.equal(startPayload.threadId, initial.threadId);
      }
      assert.equal(routing.claude.sendTurn.mock.calls.length, 1);
    }),
  );

  it.effect("classifies a lost Claude question runtime without silently recovering it", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("lost-question-runtime");
      yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        runtimeMode: "full-access",
      });
      const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
      yield* routing.claude.stopAll();
      const starts = routing.claude.startSession.mock.calls.length;
      const responses = routing.claude.respondToUserInput.mock.calls.length;
      const result = yield* Effect.result(
        provider.respondToUserInput({
          threadId,
          requestId: asRequestId("lost-question"),
          lifecycleGeneration: binding.lifecycleGeneration,
          answers: { Q: "Answer" },
        }),
      );
      assertFailure(
        result,
        new ProviderValidationError({
          operation: "ProviderService.respondToUserInput",
          issue:
            "Cannot respond to request 'lost-question' because the provider runtime is not active.",
          reason: "runtime-unavailable",
        }),
      );
      assert.equal(routing.claude.startSession.mock.calls.length, starts);
      assert.equal(routing.claude.respondToUserInput.mock.calls.length, responses);
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("lists no sessions after adapter runtime clears", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const firstThreadId = asThreadId("thread-list-cleared-1");
      const secondThreadId = asThreadId("thread-list-cleared-2");

      yield* provider.startSession(firstThreadId, {
        provider: "codex",
        threadId: firstThreadId,
        runtimeMode: "full-access",
      });
      yield* provider.startSession(secondThreadId, {
        provider: "codex",
        threadId: secondThreadId,
        runtimeMode: "full-access",
      });

      yield* routing.codex.stopAll();
      yield* routing.claude.stopAll();

      const remaining = yield* provider.listSessions();
      assert.equal(remaining.length, 0);
    }),
  );

  it.effect("persists runtime status transitions in provider_session_runtime", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-runtime-status-transitions");

      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      const runningRuntime = yield* runtimeRepository.getByThreadId({
        threadId: session.threadId,
      });
      assert.equal(Option.isSome(runningRuntime), true);
      if (Option.isSome(runningRuntime)) {
        assert.equal(runningRuntime.value.status, "running");
        assert.deepEqual(runningRuntime.value.resumeCursor, session.resumeCursor);
        const payload = runningRuntime.value.runtimePayload;
        assert.equal(payload !== null && typeof payload === "object", true);
        if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
          const runtimePayload = payload as {
            cwd: string;
            model: string | null;
            activeTurnId: string | null;
            lastError: string | null;
            lastRuntimeEvent: string | null;
          };
          assert.equal(runtimePayload.cwd, process.cwd());
          assert.equal(runtimePayload.model, null);
          assert.equal(runtimePayload.activeTurnId, `turn-${String(session.threadId)}`);
          assert.equal(runtimePayload.lastError, null);
          assert.equal(runtimePayload.lastRuntimeEvent, "provider.sendTurn");
        }
      }
    }),
  );

  it.effect("clears persisted active turn metadata when a runtime turn completes", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;

      const session = yield* provider.startSession(asThreadId("thread-runtime-complete"), {
        provider: "codex",
        threadId: asThreadId("thread-runtime-complete"),
        runtimeMode: "full-access",
      });
      const turn = yield* provider.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
        modelSelection: {
          provider: "codex",
          model: "gpt-5-codex",
        },
      });
      yield* sleep(50);

      routing.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-complete-event"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId: session.threadId,
        turnId: turn.turnId,
        payload: { state: "completed" },
      });
      yield* sleep(50);

      const runtime = yield* runtimeRepository.getByThreadId({
        threadId: session.threadId,
      });
      assert.equal(Option.isSome(runtime), true);
      if (Option.isSome(runtime)) {
        assert.equal(runtime.value.status, "stopped");
        const payload = runtime.value.runtimePayload;
        assert.equal(payload !== null && typeof payload === "object", true);
        if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
          const runtimePayload = payload as {
            activeTurnId: string | null;
            lastRuntimeEvent: string | null;
            modelSelection?: unknown;
          };
          assert.equal(runtimePayload.activeTurnId, null);
          assert.equal(runtimePayload.lastRuntimeEvent, "turn.completed");
          assert.deepEqual(runtimePayload.modelSelection, {
            provider: "codex",
            instanceId: "codex",
            model: "gpt-5-codex",
          });
        }
      }
    }),
  );

  it.effect("keeps a newer binding active when an overlapping older turn completes late", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-overlapping-stale-terminal");
      const olderTurnId = asTurnId("turn-overlapping-older");
      const newerTurnId = asTurnId("turn-overlapping-newer");
      const olderResumeCursor = { cursor: "older-resume" };
      const newerResumeCursor = { cursor: "newer-resume" };
      const olderModelSelection = {
        provider: "codex" as const,
        instanceId: "codex",
        model: "gpt-5.1-codex-mini",
      };
      const newerModelSelection = {
        provider: "codex" as const,
        instanceId: "codex",
        model: "gpt-5.4",
      };
      let olderDispatchStarted = false;
      let releaseOlderDispatch: ((result: ProviderTurnStartResult) => void) | undefined;

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.sendTurn
        .mockImplementationOnce(() =>
          Effect.promise(
            () =>
              new Promise<ProviderTurnStartResult>((resolve) => {
                olderDispatchStarted = true;
                releaseOlderDispatch = resolve;
              }),
          ),
        )
        .mockImplementationOnce((input) =>
          Effect.succeed({
            threadId: input.threadId,
            turnId: newerTurnId,
            resumeCursor: newerResumeCursor,
          }),
        );

      const olderSendFiber = yield* provider
        .sendTurn({
          threadId,
          input: "older",
          attachments: [],
          modelSelection: olderModelSelection,
        })
        .pipe(Effect.forkChild);
      yield* waitUntil(() => olderDispatchStarted, 500, 20, "older turn dispatch");
      yield* provider.sendTurn({
        threadId,
        input: "newer",
        attachments: [],
        modelSelection: newerModelSelection,
      });

      yield* routing.codex.waitForRuntimeSubscribers();
      routing.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-overlapping-older-completed"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        turnId: olderTurnId,
        payload: { state: "completed" },
      });
      yield* sleep(50);

      const release = releaseOlderDispatch;
      if (!release) {
        assert.fail("Expected delayed older dispatch release callback");
      }
      release({ threadId, turnId: olderTurnId, resumeCursor: olderResumeCursor });
      yield* Fiber.join(olderSendFiber);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const runtimePayload = asRuntimePayloadRecord(binding?.runtimePayload);
      assert.equal(binding?.status, "running");
      assert.deepEqual(binding?.resumeCursor, newerResumeCursor);
      assert.equal(runtimePayload.activeTurnId, newerTurnId);
      assert.equal(runtimePayload.lastRuntimeEvent, "provider.sendTurn");
      assert.deepEqual(runtimePayload.modelSelection, newerModelSelection);
    }),
  );

  it.effect("promotes an older successful dispatch when the newer invocation fails", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-promote-older-success");
      const olderTurnId = asTurnId("turn-promoted-older");
      const olderCursor = { cursor: "promoted-older" };
      const olderModelSelection = {
        provider: "codex" as const,
        instanceId: "codex",
        model: "gpt-5-codex",
      };
      const newerFailure = new ProviderAdapterSessionNotFoundError({
        provider: "codex",
        threadId,
      });
      let releaseOlder: ((result: ProviderTurnStartResult) => void) | undefined;
      let failNewer: (() => void) | undefined;

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.sendTurn
        .mockImplementationOnce(() =>
          Effect.promise(
            () =>
              new Promise<ProviderTurnStartResult>((resolve) => {
                releaseOlder = resolve;
              }),
          ),
        )
        .mockImplementationOnce(() =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                failNewer = resolve;
              }),
          ).pipe(Effect.andThen(Effect.fail(newerFailure))),
        );

      const olderFiber = yield* provider
        .sendTurn({
          threadId,
          input: "older",
          attachments: [],
          modelSelection: olderModelSelection,
        })
        .pipe(Effect.forkChild);
      yield* waitUntil(() => releaseOlder !== undefined, 500, 20, "older dispatch start");
      const newerFiber = yield* provider
        .sendTurn({ threadId, input: "newer", attachments: [] })
        .pipe(Effect.forkChild);
      yield* waitUntil(() => failNewer !== undefined, 500, 20, "newer dispatch start");

      releaseOlder?.({ threadId, turnId: olderTurnId, resumeCursor: olderCursor });
      yield* Fiber.join(olderFiber);
      const beforeNewerFailure = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const beforeFailurePayload = beforeNewerFailure?.runtimePayload as
        | Record<string, unknown>
        | undefined;
      assert.notEqual(beforeFailurePayload?.activeTurnId, olderTurnId);

      failNewer?.();
      const failedResult = yield* Effect.result(Fiber.join(newerFiber));
      assertFailure(failedResult, newerFailure);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const payload = binding?.runtimePayload as Record<string, unknown>;
      assert.equal(binding?.status, "running");
      assert.equal(payload.activeTurnId, olderTurnId);
      assert.deepEqual(binding?.resumeCursor, olderCursor);
      assert.deepEqual(payload.modelSelection, olderModelSelection);
    }),
  );

  it.effect("rolls back turn bookkeeping when started-turn persistence fails", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-started-persistence-failure");
      const failedTurnId = asTurnId("turn-persistence-failed");
      const nextTurnId = asTurnId("turn-after-persistence-failure");
      const persistenceFailure = new ProviderSessionDirectoryPersistenceError({
        operation: "test",
        detail: "injected started-turn persistence failure",
      });

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.sendTurn
        .mockImplementationOnce((input) =>
          Effect.succeed({ threadId: input.threadId, turnId: failedTurnId }),
        )
        .mockImplementationOnce((input) =>
          Effect.succeed({ threadId: input.threadId, turnId: nextTurnId }),
        );
      const upsertSpy = vi
        .spyOn(directory, "upsert")
        .mockImplementationOnce(() => Effect.fail(persistenceFailure));

      const failedResult = yield* Effect.result(
        provider.sendTurn({ threadId, input: "fails to persist", attachments: [] }),
      );
      assertFailure(failedResult, persistenceFailure);
      upsertSpy.mockRestore();

      yield* provider.sendTurn({ threadId, input: "next turn", attachments: [] });
      yield* routing.codex.waitForRuntimeSubscribers();
      routing.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-unscoped-after-persistence-failure"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });
      yield* sleep(50);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const payload = binding?.runtimePayload as Record<string, unknown>;
      assert.equal(binding?.status, "stopped");
      assert.equal(payload.activeTurnId, null);
      assert.equal(payload.lastRuntimeEvent, "turn.completed");
    }),
  );

  it.effect("ignores subagent-scoped runtime events for the parent binding", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-subagent-scoped-events");
      const turnId = asTurnId("turn-parent-live");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.sendTurn.mockImplementationOnce((input) =>
        Effect.succeed({ threadId: input.threadId, turnId }),
      );
      yield* provider.sendTurn({ threadId, input: "spawn a subagent", attachments: [] });
      yield* routing.codex.waitForRuntimeSubscribers();

      // A stopped subagent completes its child turn and flips its child session
      // to ready — both events ride the parent thread id with the child
      // identity in providerRefs. Neither may clear the parent's active turn.
      const subagentRefs = {
        providerThreadId: "toolu_subagent_1",
        providerParentThreadId: String(threadId),
      };
      routing.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-subagent-turn-completed"),
        provider: "codex",
        createdAt: "2026-02-27T00:05:00.000Z",
        threadId,
        turnId: asTurnId("turn-subagent-child"),
        payload: { state: "interrupted" },
        providerRefs: subagentRefs,
      });
      routing.codex.emit({
        type: "session.state.changed",
        eventId: asEventId("runtime-subagent-session-ready"),
        provider: "codex",
        createdAt: "2026-02-27T00:05:00.100Z",
        threadId,
        payload: { state: "ready", reason: "task:killed" },
        providerRefs: subagentRefs,
      });
      yield* sleep(50);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const runtimePayload = asRuntimePayloadRecord(binding?.runtimePayload);
      assert.equal(binding?.status, "running");
      assert.equal(runtimePayload.activeTurnId, turnId);
    }),
  );

  it.effect("persists steer turn lifecycle, cursor, and model metadata", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-steer-persistence");
      const turnId = asTurnId("turn-steer-persistence");
      const resumeCursor = { cursor: "steer-resume" };
      const modelSelection = {
        provider: "codex" as const,
        instanceId: "codex",
        model: "gpt-5.4",
      };

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      routing.codex.steerTurn.mockImplementationOnce((input) =>
        Effect.succeed({ threadId: input.threadId, turnId, resumeCursor }),
      );

      yield* provider.steerTurn({
        threadId,
        input: "steer toward this",
        attachments: [],
        modelSelection,
      });

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const runtimePayload = asRuntimePayloadRecord(binding?.runtimePayload);
      assert.equal(binding?.status, "running");
      assert.deepEqual(binding?.resumeCursor, resumeCursor);
      assert.equal(runtimePayload.activeTurnId, turnId);
      assert.equal(runtimePayload.lastRuntimeEvent, "provider.steerTurn");
      assert.deepEqual(runtimePayload.modelSelection, modelSelection);
    }),
  );

  it.effect("keeps a newer review binding when an older steer returns late", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-review-newer-generation");
      const staleSteerTurnId = asTurnId("turn-stale-steer");
      const reviewTurnId = asTurnId("turn-newer-review");
      const staleSteerCursor = { cursor: "stale-steer-resume" };
      const reviewCursor = { cursor: "newer-review-resume" };
      const initialModelSelection = {
        provider: "codex" as const,
        instanceId: "codex",
        model: "gpt-5-codex",
      };
      const staleSteerModelSelection = {
        provider: "codex" as const,
        instanceId: "codex",
        model: "gpt-5.4",
      };
      let steerStarted = false;
      let releaseSteer: ((result: ProviderTurnStartResult) => void) | undefined;

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
        modelSelection: initialModelSelection,
      });
      routing.codex.steerTurn.mockImplementationOnce(() =>
        Effect.promise(
          () =>
            new Promise<ProviderTurnStartResult>((resolve) => {
              steerStarted = true;
              releaseSteer = resolve;
            }),
        ),
      );
      routing.codex.startReview.mockImplementationOnce((input) =>
        Effect.succeed({
          threadId: input.threadId,
          turnId: reviewTurnId,
          resumeCursor: reviewCursor,
        }),
      );

      const steerFiber = yield* provider
        .steerTurn({
          threadId,
          input: "older steer",
          attachments: [],
          modelSelection: staleSteerModelSelection,
        })
        .pipe(Effect.forkChild);
      yield* waitUntil(() => steerStarted, 500, 20, "delayed steer dispatch");

      yield* provider.startReview({
        threadId,
        target: { type: "uncommittedChanges" },
      });

      const release = releaseSteer;
      if (!release) {
        assert.fail("Expected delayed steer release callback");
      }
      release({ threadId, turnId: staleSteerTurnId, resumeCursor: staleSteerCursor });
      yield* Fiber.join(steerFiber);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const runtimePayload = asRuntimePayloadRecord(binding?.runtimePayload);
      assert.equal(binding?.status, "running");
      assert.deepEqual(binding?.resumeCursor, reviewCursor);
      assert.equal(runtimePayload.activeTurnId, reviewTurnId);
      assert.equal(runtimePayload.lastRuntimeEvent, "provider.startReview");
      assert.deepEqual(runtimePayload.modelSelection, initialModelSelection);
    }),
  );

  it.effect("refreshes persisted resume cursor immediately on model reroutes", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;

      const session = yield* provider.startSession(asThreadId("thread-runtime-resume-refresh"), {
        provider: "claudeAgent",
        threadId: asThreadId("thread-runtime-resume-refresh"),
        runtimeMode: "full-access",
      });
      const updatedResumeCursor = {
        threadId: session.threadId,
        resume: "550e8400-e29b-41d4-a716-446655440000",
        resumeSessionAt: "assistant-message-refresh",
        turnCount: 2,
        rerouteOriginalApiModelId: "claude-fable-5",
        rerouteFallbackApiModelId: "claude-opus-4-8",
      };

      routing.claude.updateSession(session.threadId, (existing) => ({
        ...existing,
        resumeCursor: updatedResumeCursor,
      }));
      routing.claude.emit({
        type: "model.rerouted",
        eventId: asEventId("runtime-model-rerouted-refresh"),
        provider: "claudeAgent",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId: session.threadId,
        payload: {
          fromModel: "claude-fable-5",
          toModel: "claude-opus-4-8",
          reason: "Model safeguards rerouted this request.",
        },
      });
      yield* sleep(50);

      const runtime = yield* runtimeRepository.getByThreadId({
        threadId: session.threadId,
      });
      assert.equal(Option.isSome(runtime), true);
      if (Option.isSome(runtime)) {
        assert.deepEqual(runtime.value.resumeCursor, updatedResumeCursor);
      }
    }),
  );

  it.effect("persists task-list resume state before the active turn completes", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;

      const session = yield* provider.startSession(asThreadId("thread-task-resume-refresh"), {
        provider: "claudeAgent",
        threadId: asThreadId("thread-task-resume-refresh"),
        runtimeMode: "full-access",
      });
      const turn = yield* provider.sendTurn({
        threadId: session.threadId,
        input: "continue the work",
        attachments: [],
      });
      const updatedResumeCursor = {
        threadId: session.threadId,
        resume: "550e8400-e29b-41d4-a716-446655440000",
        turnCount: 1,
        trackedTasks: [
          {
            id: "task-1",
            subject: "Patch UI",
            status: "in_progress",
            blockedBy: [],
          },
        ],
      };

      routing.claude.updateSession(session.threadId, (existing) => ({
        ...existing,
        resumeCursor: updatedResumeCursor,
      }));
      routing.claude.emit({
        type: "turn.tasks.updated",
        eventId: asEventId("runtime-task-resume-refresh"),
        provider: "claudeAgent",
        createdAt: "2026-02-27T00:04:30.000Z",
        threadId: session.threadId,
        turnId: turn.turnId,
        payload: {
          tasks: [{ task: "Patching UI", status: "inProgress" }],
        },
      });

      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId: session.threadId }).pipe(
            Effect.map(
              Option.exists((runtime) => {
                const cursor = runtime.resumeCursor;
                return cursor !== null && typeof cursor === "object" && "trackedTasks" in cursor;
              }),
            ),
          ),
        500,
        20,
        "task resume cursor persistence",
      );

      const runtime = yield* runtimeRepository.getByThreadId({
        threadId: session.threadId,
      });
      assert.equal(Option.isSome(runtime), true);
      if (Option.isSome(runtime)) {
        assert.deepEqual(runtime.value.resumeCursor, updatedResumeCursor);
        assert.equal(runtime.value.status, "running");
      }
    }),
  );

  it.effect("marks persisted runtime bindings errored on runtime errors", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;

      const session = yield* provider.startSession(asThreadId("thread-runtime-error"), {
        provider: "codex",
        threadId: asThreadId("thread-runtime-error"),
        runtimeMode: "full-access",
      });
      const turn = yield* provider.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      routing.codex.emit({
        type: "runtime.error",
        eventId: asEventId("runtime-error-event"),
        provider: "codex",
        createdAt: "2026-02-27T00:05:00.000Z",
        threadId: session.threadId,
        turnId: turn.turnId,
        payload: { message: "Provider crashed", class: "provider_error" },
      });
      yield* sleep(50);

      const runtime = yield* runtimeRepository.getByThreadId({
        threadId: session.threadId,
      });
      assert.equal(Option.isSome(runtime), true);
      if (Option.isSome(runtime)) {
        assert.equal(runtime.value.status, "error");
        const payload = runtime.value.runtimePayload;
        assert.equal(payload !== null && typeof payload === "object", true);
        if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
          const runtimePayload = payload as {
            activeTurnId: string | null;
            lastError: string | null;
            lastRuntimeEvent: string | null;
          };
          assert.equal(runtimePayload.activeTurnId, null);
          assert.equal(runtimePayload.lastError, "Provider crashed");
          assert.equal(runtimePayload.lastRuntimeEvent, "runtime.error");
        }
      }
    }),
  );

  it.effect("marks terminal thread state changes stopped or errored", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;

      const session = yield* provider.startSession(asThreadId("thread-runtime-state-error"), {
        provider: "codex",
        threadId: asThreadId("thread-runtime-state-error"),
        runtimeMode: "full-access",
      });

      routing.codex.emit({
        type: "thread.state.changed",
        eventId: asEventId("runtime-thread-state-error"),
        provider: "codex",
        createdAt: "2026-02-27T00:05:00.000Z",
        threadId: session.threadId,
        payload: { state: "error" },
      });
      yield* sleep(50);

      const runtime = yield* runtimeRepository.getByThreadId({
        threadId: session.threadId,
      });
      assert.equal(Option.isSome(runtime), true);
      if (Option.isSome(runtime)) {
        assert.equal(runtime.value.status, "error");
        const payload = runtime.value.runtimePayload;
        assert.equal(payload !== null && typeof payload === "object", true);
        if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
          assert.equal((payload as Record<string, unknown>).activeTurnId, null);
          assert.equal(
            (payload as Record<string, unknown>).lastRuntimeEvent,
            "thread.state.changed",
          );
        }
      }
    }),
  );

  it.effect("preserves active turns across compacted thread state boundaries", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;

      const session = yield* provider.startSession(asThreadId("thread-runtime-compact-boundary"), {
        provider: "codex",
        threadId: asThreadId("thread-runtime-compact-boundary"),
        runtimeMode: "full-access",
      });
      const turn = yield* provider.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      routing.codex.emit({
        type: "thread.state.changed",
        eventId: asEventId("runtime-thread-compact-boundary"),
        provider: "codex",
        createdAt: "2026-02-27T00:05:00.000Z",
        threadId: session.threadId,
        payload: { state: "compacted" },
      });
      yield* sleep(50);

      const runtime = yield* runtimeRepository.getByThreadId({
        threadId: session.threadId,
      });
      assert.equal(Option.isSome(runtime), true);
      if (Option.isSome(runtime)) {
        assert.equal(runtime.value.status, "running");
        const payload = runtime.value.runtimePayload;
        assert.equal(payload !== null && typeof payload === "object", true);
        if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
          assert.equal((payload as Record<string, unknown>).activeTurnId, turn.turnId);
          assert.equal(
            (payload as Record<string, unknown>).lastRuntimeEvent,
            "thread.state.changed",
          );
        }
      }
    }),
  );

  it.effect("reuses persisted resume cursor when startSession is called after a restart", () =>
    Effect.gen(function* () {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-service-start-"));
      const dbPath = path.join(tempDir, "orchestration.sqlite");
      const persistenceLayer = makeSqlitePersistenceLive(dbPath);
      const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
        Layer.provide(persistenceLayer),
      );

      const firstClaude = makeFakeCodexAdapter("claudeAgent");
      const firstProviderLayer = makeSingleAdapterServiceLayers([firstClaude.adapter], {
        directoryLayer: ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer)),
      }).serviceLayer;

      const initial = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        return yield* provider.startSession(asThreadId("thread-claude-start"), {
          provider: "claudeAgent",
          threadId: asThreadId("thread-claude-start"),
          cwd: "/tmp/project-claude-start",
          runtimeMode: "full-access",
        });
      }).pipe(Effect.provide(firstProviderLayer));

      yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        yield* provider.listSessions();
      }).pipe(Effect.provide(firstProviderLayer));

      const secondClaude = makeFakeCodexAdapter("claudeAgent");
      const secondProviderLayer = makeSingleAdapterServiceLayers([secondClaude.adapter], {
        directoryLayer: ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer)),
      }).serviceLayer;

      secondClaude.startSession.mockClear();

      yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        yield* provider.startSession(initial.threadId, {
          provider: "claudeAgent",
          threadId: initial.threadId,
          cwd: "/tmp/project-claude-start",
          runtimeMode: "full-access",
        });
      }).pipe(Effect.provide(secondProviderLayer));

      assert.equal(secondClaude.startSession.mock.calls.length, 1);
      const resumedStartInput = secondClaude.startSession.mock.calls[0]?.[0];
      assert.equal(typeof resumedStartInput === "object" && resumedStartInput !== null, true);
      if (resumedStartInput && typeof resumedStartInput === "object") {
        const startPayload = resumedStartInput as {
          provider?: string;
          cwd?: string;
          resumeCursor?: unknown;
          threadId?: string;
        };
        assert.equal(startPayload.provider, "claudeAgent");
        assert.equal(startPayload.cwd, "/tmp/project-claude-start");
        assert.deepEqual(startPayload.resumeCursor, initial.resumeCursor);
        assert.equal(startPayload.threadId, initial.threadId);
      }

      fs.rmSync(tempDir, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("clears stale resume cursor while preserving provider options for fresh restart", () =>
    Effect.gen(function* () {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-provider-service-clear-"));
      const dbPath = path.join(tempDir, "orchestration.sqlite");
      const persistenceLayer = makeSqlitePersistenceLive(dbPath);
      const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
        Layer.provide(persistenceLayer),
      );
      const providerOptions = {
        codex: {
          homePath: "/tmp/custom-codex-home",
          binaryPath: "/usr/local/bin/codex",
        },
      };

      const firstCodex = makeFakeCodexAdapter("codex");
      const firstProviderLayer = makeSingleAdapterServiceLayers([firstCodex.adapter], {
        directoryLayer: ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer)),
      }).serviceLayer;

      const initial = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        const session = yield* provider.startSession(asThreadId("thread-clear-resume"), {
          provider: "codex",
          threadId: asThreadId("thread-clear-resume"),
          cwd: "/tmp/project-clear-resume",
          providerOptions,
          runtimeMode: "full-access",
        });
        assert.equal(typeof provider.clearSessionResumeCursor, "function");
        if (provider.clearSessionResumeCursor) {
          yield* provider.clearSessionResumeCursor({ threadId: session.threadId });
        }
        return session;
      }).pipe(Effect.provide(firstProviderLayer));

      const secondCodex = makeFakeCodexAdapter("codex");
      const secondProviderLayer = makeSingleAdapterServiceLayers([secondCodex.adapter], {
        directoryLayer: ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer)),
      }).serviceLayer;

      yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        yield* provider.startSession(initial.threadId, {
          provider: "codex",
          threadId: initial.threadId,
          cwd: "/tmp/project-clear-resume",
          runtimeMode: "full-access",
        });
      }).pipe(Effect.provide(secondProviderLayer));

      assert.equal(secondCodex.startSession.mock.calls.length, 1);
      const restartedInput = secondCodex.startSession.mock.calls[0]?.[0];
      assert.equal(typeof restartedInput === "object" && restartedInput !== null, true);
      if (restartedInput && typeof restartedInput === "object") {
        const startPayload = restartedInput as {
          providerOptions?: unknown;
          resumeCursor?: unknown;
        };
        assert.deepEqual(startPayload.providerOptions, providerOptions);
        assert.equal(startPayload.resumeCursor, null);
      }

      fs.rmSync(tempDir, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects stopped Claude continuation after credentials change at the same home", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const serverSettings = yield* ServerSettingsService;
      const threadId = asThreadId("thread-claude-stopped-credential-boundary");
      const providerInstanceId = asProviderInstanceId("claude_credential_boundary");
      const settingsForKey = (value: string) => ({
        providerInstances: {
          claude_credential_boundary: {
            driver: "claudeAgent",
            enabled: true,
            environment: [{ name: "ANTHROPIC_API_KEY", value, sensitive: true }],
            config: { homePath: "/tmp/claude-credential-boundary" },
          },
        },
      });

      yield* serverSettings.updateSettings(settingsForKey("credential-v1"));
      const initial = yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        providerInstanceId,
        threadId,
        runtimeMode: "full-access",
      });
      assert.ok(initial.resumeCursor);
      assert.equal(typeof provider.stopRuntimeSession, "function");
      if (!provider.stopRuntimeSession) return;
      yield* provider.stopRuntimeSession({ threadId });
      routing.claude.startSession.mockClear();

      yield* serverSettings.updateSettings(settingsForKey("credential-v2"));
      const result = yield* Effect.result(
        provider.startSession(threadId, {
          provider: "claudeAgent",
          providerInstanceId,
          threadId,
          runtimeMode: "full-access",
        }),
      );

      assert.equal(result._tag, "Failure");
      assert.equal(routing.claude.startSession.mock.calls.length, 0);
    }),
  );

  it.effect("rejects stopped Claude continuation on another instance at the same home", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const serverSettings = yield* ServerSettingsService;
      const threadId = asThreadId("thread-claude-stopped-instance-boundary");
      yield* serverSettings.updateSettings({
        providerInstances: {
          claude_personal: {
            driver: "claudeAgent",
            enabled: true,
            config: { homePath: "/tmp/claude-shared-home" },
          },
          claude_work: {
            driver: "claudeAgent",
            enabled: true,
            config: { homePath: "/tmp/claude-shared-home" },
          },
        },
      });
      const initial = yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        providerInstanceId: asProviderInstanceId("claude_personal"),
        threadId,
        runtimeMode: "full-access",
      });
      assert.ok(initial.resumeCursor);
      assert.equal(typeof provider.stopRuntimeSession, "function");
      if (!provider.stopRuntimeSession) return;
      yield* provider.stopRuntimeSession({ threadId });
      routing.claude.startSession.mockClear();

      const result = yield* Effect.result(
        provider.startSession(threadId, {
          provider: "claudeAgent",
          providerInstanceId: asProviderInstanceId("claude_work"),
          threadId,
          runtimeMode: "full-access",
        }),
      );

      assert.equal(result._tag, "Failure");
      assert.equal(routing.claude.startSession.mock.calls.length, 0);
    }),
  );

  it.effect("rejects stale Claude recovery after credentials change at the same home", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const serverSettings = yield* ServerSettingsService;
      const threadId = asThreadId("thread-claude-recovery-credential-boundary");
      const providerInstanceId = asProviderInstanceId("claude_recovery_boundary");
      const settingsForKey = (value: string) => ({
        providerInstances: {
          claude_recovery_boundary: {
            driver: "claudeAgent",
            enabled: true,
            environment: [{ name: "ANTHROPIC_API_KEY", value, sensitive: true }],
            config: { homePath: "/tmp/claude-recovery-boundary" },
          },
        },
      });

      yield* serverSettings.updateSettings(settingsForKey("credential-v1"));
      const initial = yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        providerInstanceId,
        threadId,
        runtimeMode: "full-access",
      });
      assert.ok(initial.resumeCursor);
      yield* routing.claude.stopAll();
      routing.claude.startSession.mockClear();
      routing.claude.sendTurn.mockClear();

      yield* serverSettings.updateSettings(settingsForKey("credential-v2"));
      const result = yield* Effect.result(
        provider.sendTurn({
          threadId,
          input: "do not recover with changed credentials",
          attachments: [],
        }),
      );

      assert.equal(result._tag, "Failure");
      assert.equal(routing.claude.startSession.mock.calls.length, 0);
      assert.equal(routing.claude.sendTurn.mock.calls.length, 0);
    }),
  );

  it.effect("rejects stopped Claude continuation when launch options are removed", () =>
    Effect.gen(function* () {
      const tempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "synara-provider-service-stop-runtime-"),
      );
      const dbPath = path.join(tempDir, "orchestration.sqlite");
      const persistenceLayer = makeSqlitePersistenceLive(dbPath);
      const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
        Layer.provide(persistenceLayer),
      );
      const providerOptions = {
        claudeAgent: {
          binaryPath: "/usr/local/bin/claude",
          permissionMode: "acceptEdits",
        },
      };
      const savedSelection: ModelSelection = {
        provider: "claudeAgent",
        model: "claude-opus-4-6",
        options: { effort: "high" },
      };

      const firstClaude = makeFakeCodexAdapter("claudeAgent");
      const firstProviderLayer = makeSingleAdapterServiceLayers([firstClaude.adapter], {
        directoryLayer: ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer)),
      }).serviceLayer;

      const initial = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        const session = yield* provider.startSession(asThreadId("thread-stop-runtime"), {
          provider: "claudeAgent",
          threadId: asThreadId("thread-stop-runtime"),
          cwd: "/tmp/project-stop-runtime",
          providerOptions,
          modelSelection: savedSelection,
          enableComputerControl: true,
          runtimeMode: "full-access",
        });
        assert.equal(typeof provider.stopRuntimeSession, "function");
        if (provider.stopRuntimeSession) {
          yield* provider.stopRuntimeSession({ threadId: session.threadId });
        }
        return session;
      }).pipe(Effect.provide(firstProviderLayer));

      assert.equal(firstClaude.stopSession.mock.calls.length, 1);

      const secondClaude = makeFakeCodexAdapter("claudeAgent");
      const secondProviderLayer = makeSingleAdapterServiceLayers([secondClaude.adapter], {
        directoryLayer: ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer)),
      }).serviceLayer;

      const savedProfile = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        return yield* provider.getPersistedSessionProfile(initial.threadId);
      }).pipe(Effect.provide(secondProviderLayer));
      assert.deepEqual(savedProfile, {
        provider: "claudeAgent",
        modelSelection: { ...savedSelection, instanceId: "claudeAgent" },
        runtimeMode: "full-access",
        enableComputerControl: true,
      });

      const result = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        return yield* Effect.result(
          provider.startSession(initial.threadId, {
            provider: "claudeAgent",
            threadId: initial.threadId,
            cwd: "/tmp/project-stop-runtime",
            providerOptions: {},
            runtimeMode: "full-access",
          }),
        );
      }).pipe(Effect.provide(secondProviderLayer));

      assert.equal(result._tag, "Failure");
      assert.equal(secondClaude.startSession.mock.calls.length, 0);

      fs.rmSync(tempDir, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("recovers provider-instance sessions from current settings after options clear", () =>
    Effect.gen(function* () {
      const tempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "synara-provider-service-instance-clear-"),
      );
      const dbPath = path.join(tempDir, "orchestration.sqlite");
      const threadId = asThreadId("thread-instance-options-clear");
      const fixture = yield* Effect.promise(() =>
        makeSharedCodexContinuationFixture(["work", "codex_work"]),
      );
      const persistenceLayer = makeSqlitePersistenceLive(dbPath);
      const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
        Layer.provide(persistenceLayer),
      );
      const firstSettings: Partial<ServerSettings> = {
        providerInstances: {
          codex_work: {
            driver: "codex",
            enabled: true,
            config: {
              homePath: fixture.homePath,
              shadowHomePath: fixture.shadowHomePath("work"),
              accountId: "work",
            },
            environment: fixture.instanceEnvironment,
          },
        },
      };
      const secondSettings: Partial<ServerSettings> = {
        providerInstances: {
          codex_work: {
            driver: "codex",
            enabled: true,
            config: { homePath: fixture.homePath },
            environment: fixture.instanceEnvironment,
          },
        },
      };

      const firstCodex = makeFakeCodexAdapter("codex");
      const firstProviderLayer = makeSingleAdapterServiceLayers([firstCodex.adapter], {
        directoryLayer: ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer)),
        settingsLayer: ServerSettingsService.layerTest(firstSettings),
      }).serviceLayer;

      const initial = yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        return yield* provider.startSession(threadId, {
          provider: "codex",
          providerInstanceId: "codex_work",
          threadId,
          cwd: "/tmp/project-instance-options-clear",
          runtimeMode: "full-access",
        });
      }).pipe(Effect.provide(firstProviderLayer));

      const secondCodex = makeFakeCodexAdapter("codex");
      const secondProviderLayer = makeSingleAdapterServiceLayers([secondCodex.adapter], {
        directoryLayer: ProviderSessionDirectoryLive.pipe(Layer.provide(runtimeRepositoryLayer)),
        settingsLayer: ServerSettingsService.layerTest(secondSettings),
      }).serviceLayer;

      yield* Effect.gen(function* () {
        const provider = yield* ProviderService;
        yield* provider.sendTurn({
          threadId: initial.threadId,
          input: "continue after account fields cleared",
          attachments: [],
        });
      }).pipe(Effect.provide(secondProviderLayer));

      assert.equal(secondCodex.startSession.mock.calls.length, 1);
      const recoveredInput = secondCodex.startSession.mock.calls[0]?.[0];
      assert.equal(typeof recoveredInput === "object" && recoveredInput !== null, true);
      if (recoveredInput && typeof recoveredInput === "object") {
        const startPayload = recoveredInput as {
          providerOptions?: unknown;
          resumeCursor?: unknown;
          providerInstanceId?: string;
        };
        assert.equal(startPayload.providerInstanceId, "codex_work");
        assert.deepEqual(startPayload.providerOptions, {
          codex: {
            homePath: fixture.homePath,
            accountId: "codex_work",
            environment: fixture.environment,
          },
        });
        assert.deepEqual(startPayload.resumeCursor, initial.resumeCursor);
      }

      fs.rmSync(tempDir, { recursive: true, force: true });
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

rotationRetry.layer("ProviderServiceLive credential rotation event durability", (it) => {
  it.effect("retries task settlement durably before rotating the provider generation", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-terminal-rotation-persistence-retry");
      const turnId = asTurnId(`turn-${threadId}`);
      const settlementEventId = asEventId(ROTATION_RETRY_FAILURE_EVENT_ID);
      rotationRetryPersistAttempts.clear();

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const lifecycleGeneration = binding?.lifecycleGeneration;
      assert.equal(typeof lifecycleGeneration, "string");
      yield* rotationRetry.codex.waitForRuntimeSubscribers();
      yield* provider.sendTurn({ threadId, input: "turn A", attachments: [] });

      rotationRetry.codex.emit({
        type: "task.started",
        eventId: asEventId("terminal-rotation-retry-task-started"),
        provider: "codex",
        createdAt: "2026-07-24T10:00:00.000Z",
        threadId,
        lifecycleGeneration,
        payload: { taskId: "background-retry" },
      });
      if (provider.hasLiveRuntimeTasks) {
        yield* waitUntilEffect(
          () => provider.hasLiveRuntimeTasks!({ threadId }),
          500,
          20,
          "background task registration before persistence retry",
        );
      }

      rotationRetry.codex.emit({
        type: "turn.completed",
        eventId: asEventId("terminal-rotation-retry-turn-completed"),
        provider: "codex",
        createdAt: "2026-07-24T10:00:01.000Z",
        threadId,
        turnId,
        lifecycleGeneration,
        payload: { state: "completed" },
        raw: {
          source: "codex.app-server.notification",
          method: "turn/completed",
          payload: { [AGENT_GATEWAY_TURN_AUTHORITY_RETIRED]: true },
        },
      });
      yield* waitUntilEffect(
        () =>
          directory.getBinding(threadId).pipe(
            Effect.map(
              Option.match({
                onNone: () => false,
                onSome: (current) =>
                  asRuntimePayloadRecord(current.runtimePayload)
                    .agentGatewayCredentialRotationRequired === true,
              }),
            ),
          ),
        500,
        20,
        "credential rotation flag before persistence retry",
      );

      const receivedEventIds: string[] = [];
      const settlementConsumer = yield* provider.streamEvents.pipe(
        Stream.filter((event) => event.eventId === settlementEventId),
        Stream.take(1),
        Stream.runForEach((event) =>
          Effect.sync(() => {
            receivedEventIds.push(String(event.eventId));
          }),
        ),
        Effect.forkChild,
      );
      yield* sleep(20);

      const startsBeforeB = rotationRetry.codex.startSession.mock.calls.length;
      const stopsBeforeB = rotationRetry.codex.stopSession.mock.calls.length;
      const turnB = yield* provider
        .sendTurn({ threadId, input: "turn B", attachments: [] })
        .pipe(Effect.forkChild);
      rotationRetry.codex.emit({
        type: "task.updated",
        eventId: settlementEventId,
        provider: "codex",
        createdAt: "2026-07-24T10:00:02.000Z",
        threadId,
        lifecycleGeneration,
        payload: { taskId: "background-retry", status: "completed" },
      });

      yield* waitUntilEffect(
        () =>
          provider.getRuntimeEventPumpHealth
            ? provider
                .getRuntimeEventPumpHealth()
                .pipe(
                  Effect.map(
                    (health) =>
                      health.find((entry) => entry.provider === "codex")?.status === "recovering",
                  ),
                )
            : Effect.succeed(false),
        1_000,
        20,
        "runtime event pump persistence retry scheduling",
      );
      yield* TestClock.adjust("2 millis");
      yield* waitUntil(
        () => rotationRetryPersistAttempts.get(String(settlementEventId)) === 2,
        1_000,
        20,
        "task settlement persistence retry",
      );
      yield* waitUntil(
        () => receivedEventIds.length === 1,
        1_000,
        20,
        "task settlement fanout after persistence retry",
      );
      yield* waitUntil(
        () =>
          rotationRetry.codex.stopSession.mock.calls.length === stopsBeforeB + 1 &&
          rotationRetry.codex.startSession.mock.calls.length === startsBeforeB + 1,
        1_000,
        20,
        "credential rotation after durable task settlement",
      );
      yield* Fiber.join(settlementConsumer);
      yield* Fiber.join(turnB);

      assert.equal(rotationRetryPersistAttempts.get(String(settlementEventId)), 2);
      assert.deepEqual(receivedEventIds, [String(settlementEventId)]);
      assert.equal(rotationRetry.codex.stopSession.mock.calls.length, stopsBeforeB + 1);
      assert.equal(rotationRetry.codex.startSession.mock.calls.length, startsBeforeB + 1);

      yield* provider.stopSession({ threadId });
    }),
  );
});

restartRollbackRouting.layer("ProviderServiceLive restart-based rollback", (it) => {
  it.effect("clears Droid's native cursor instead of reporting a fake rewind", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-droid-restart-rollback");
      const session = yield* provider.startSession(threadId, {
        provider: "droid",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });

      yield* provider.rollbackConversation({ threadId, numTurns: 1 });

      assert.equal(restartRollbackRouting.droid.rollbackThread.mock.calls.length, 0);
      assert.deepEqual(restartRollbackRouting.droid.stopSession.mock.calls, [[session.threadId]]);
      const binding = yield* directory.getBinding(threadId);
      assert.equal(Option.isSome(binding), true);
      if (Option.isSome(binding)) {
        assert.equal(binding.value.status, "stopped");
        assert.equal(binding.value.resumeCursor, null);
        assert.equal(
          (binding.value.runtimePayload as Record<string, unknown> | null)
            ?.priorTranscriptBootstrapPending,
          true,
        );
      }

      const restarted = yield* provider.startSessionWithOutcome!(threadId, {
        provider: "droid",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });
      assert.equal(restarted.priorTranscriptBootstrapPending, true);

      yield* provider.completePriorTranscriptBootstrap!({ threadId });
      const bindingAfterComplete = yield* directory.getBinding(threadId);
      assert.equal(Option.isSome(bindingAfterComplete), true);
      if (Option.isSome(bindingAfterComplete)) {
        assert.equal(
          (bindingAfterComplete.value.runtimePayload as Record<string, unknown> | null)
            ?.priorTranscriptBootstrapPending,
          false,
        );
      }

      yield* provider.stopSession({ threadId });
    }),
  );
});

for (const [type, payload, tagged, retry] of [
  ["task.started", { taskId: "retired-task" }, true, false],
  ["task.started", { taskId: "retired-task" }, false, false],
  ["task.started", { taskId: "retired-task" }, false, true],
  ["session.exited", { reason: "stopped", recoverable: false }, false, false],
  ["thread.state.changed", { state: "closed" }, false, false],
  ["session.exited", { reason: "stopped", recoverable: false }, true, false],
  ["turn.completed", { state: "completed" }, true, false],
] as const) {
  it.effect(
    `protects replacement work during a delayed ${tagged ? "tagged" : "untagged"} ${type} write${retry ? " with retry" : ""}`,
    () => {
      const entered = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      let attempts = 0;
      const runtime = makeProviderServiceLayer({
        persistRuntimeEvent: (event) =>
          Effect.gen(function* () {
            attempts += 1;
            if (attempts === 1) {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
              if (retry) return yield* Effect.fail(new Error("retry"));
            }
            return { sequence: attempts, event };
          }),
        runtimeEventRetryBaseDelayMs: 1,
        runtimeEventRetryMaxDelayMs: 1,
      });

      return Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("task-journal-rotation");
        const start = provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        yield* runtime.codex.waitForRuntimeSubscribers();
        yield* start;
        const first = yield* provider.sendTurn({ threadId, input: "first", attachments: [] });
        const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
        const published = yield* Stream.runHead(provider.streamEvents).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        runtime.codex.emit({
          eventId: asEventId("delayed-event"),
          provider: "codex",
          threadId,
          createdAt: "2026-07-14T14:00:00.000Z",
          ...(tagged ? { lifecycleGeneration: binding.lifecycleGeneration } : {}),
          turnId: first.turnId,
          type,
          payload,
        });
        yield* Deferred.await(entered);
        yield* provider.stopRuntimeSession!({ threadId });
        yield* start;
        const replacement = yield* provider.sendTurn({
          threadId,
          input: "new work",
          attachments: [],
        });
        assert.equal(replacement.turnId, first.turnId, "the replacement reused the turn ID");
        yield* Deferred.succeed(release, undefined);
        if (retry) yield* TestClock.adjust("1 millis");
        assert.equal(Option.getOrThrow(yield* Fiber.join(published)).eventId, "delayed-event");
        assert.equal(attempts, retry ? 2 : 1);
        const live = yield* provider.hasLiveRuntimeTasks!({ threadId });
        const current = Option.getOrThrow(yield* directory.getBinding(threadId));
        yield* provider.stopRuntimeSession!({ threadId });
        assert.isFalse(live);
        assert.equal(
          asRuntimePayloadRecord(current.runtimePayload).activeTurnId,
          replacement.turnId,
        );
      }).pipe(
        Effect.ensuring(Deferred.succeed(release, undefined)),
        Effect.provide(runtime.rawLayer),
      );
    },
  );
}

const idleCleanup = makeProviderServiceLayer({ runtimeIdleStopMs: 100 });
idleCleanup.layer("ProviderServiceLive idle cleanup", (it) => {
  it.effect(
    "persists completed retirement when late task ownership displaces the idle generation",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-reaper-late-terminal-retirement");
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        yield* idleCleanup.codex.waitForRuntimeSubscribers();
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const originalStop = idleCleanup.codex.stopSession.getMockImplementation()!;
        idleCleanup.codex.stopSession.mockImplementationOnce((id) =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(originalStop(id)),
          ),
        );
        const stopping = yield* provider.stopRuntimeSession!({
          threadId,
          onlyIfIdleSince: new Date(Date.now() + 60_000).toISOString(),
        }).pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const drainedCursor = { resume: "cursor-drained-during-stop" };
        idleCleanup.codex.updateSession(threadId, (session) => ({
          ...session,
          resumeCursor: drainedCursor,
        }));
        idleCleanup.codex.emit({
          type: "turn.tasks.updated",
          eventId: asEventId("reaper-drained-cursor"),
          provider: "codex",
          createdAt: new Date().toISOString(),
          threadId,
          payload: { tasks: [] },
        });
        yield* waitUntilEffect(
          () =>
            directory
              .getBinding(threadId)
              .pipe(
                Effect.map(
                  (binding) =>
                    Option.isSome(binding) &&
                    JSON.stringify(binding.value.resumeCursor) === JSON.stringify(drainedCursor),
                ),
              ),
          500,
          10,
          "drained cursor persisted before teardown completes",
        );
        idleCleanup.codex.emit({
          type: "task.started",
          eventId: asEventId("reaper-late-task"),
          provider: "codex",
          createdAt: new Date().toISOString(),
          threadId,
          payload: {
            taskId: RuntimeTaskId.makeUnsafe("late-task"),
            taskType: "agent",
            status: "running",
          },
        });
        yield* waitUntilEffect(
          () => provider.hasLiveRuntimeTasks!({ threadId }),
          500,
          10,
          "late task ownership observed during retirement",
        );
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(stopping);
        assert.isFalse(yield* idleCleanup.codex.adapter.hasSession(threadId));
        const retired = Option.getOrThrow(yield* directory.getBinding(threadId));
        assert.equal(retired.status, "stopped");
        assert.deepEqual(retired.resumeCursor, drainedCursor);
      }),
  );

  it.effect("keeps a newer live cursor over an event cursor persisted before the live probe", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-reaper-live-cursor-after-event");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      const earlierCursor = { resume: "earlier-event-cursor" };
      const latestCursor = { resume: "newer-live-cursor" };
      const hasSession = idleCleanup.codex.hasSession.getMockImplementation()!;
      idleCleanup.codex.hasSession.mockImplementationOnce((id) =>
        Effect.gen(function* () {
          idleCleanup.codex.updateSession(threadId, (session) => ({
            ...session,
            resumeCursor: earlierCursor,
          }));
          idleCleanup.codex.emit({
            type: "turn.tasks.updated",
            eventId: asEventId("reaper-pre-probe-cursor"),
            provider: "codex",
            createdAt: new Date().toISOString(),
            threadId,
            payload: { tasks: [] },
          });
          yield* waitUntilEffect(
            () =>
              directory
                .getBinding(threadId)
                .pipe(
                  Effect.map(
                    (binding) =>
                      Option.isSome(binding) &&
                      JSON.stringify(binding.value.resumeCursor) === JSON.stringify(earlierCursor),
                  ),
                ),
            500,
            10,
            "older cursor persisted before the live read",
          );
          idleCleanup.codex.updateSession(threadId, (session) => ({
            ...session,
            resumeCursor: latestCursor,
          }));
          return yield* hasSession(id);
        }).pipe(Effect.orDie),
      );
      yield* provider.stopRuntimeSession!({
        threadId,
        onlyIfIdleSince: new Date(Date.now() + 60_000).toISOString(),
      });
      assert.deepEqual(
        Option.getOrThrow(yield* directory.getBinding(threadId)).resumeCursor,
        latestCursor,
      );
    }),
  );

  it.effect("restores the normal idle timeout after a stale reaper stop is rejected", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-reaper-rejected-idle-timer");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      const cutoff = new Date(Date.now() - 60_000).toISOString();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("reaper-rejected-terminal"),
        provider: "codex",
        createdAt: new Date().toISOString(),
        threadId,
        payload: { state: "completed" },
      });
      yield* waitUntilEffect(
        () =>
          directory
            .getBinding(threadId)
            .pipe(
              Effect.map(
                (binding) =>
                  Option.isSome(binding) &&
                  Date.parse(binding.value.lastSeenAt ?? "") > Date.parse(cutoff),
              ),
            ),
        500,
        10,
        "terminal event persisted",
      );
      // Let the terminal event also arm the service's normal 100ms idle timer.
      yield* sleep(20);
      const stops = idleCleanup.codex.stopSession.mock.calls.length;
      yield* provider.stopRuntimeSession!({ threadId, onlyIfIdleSince: cutoff });
      assert.equal(idleCleanup.codex.stopSession.mock.calls.length, stops);
      yield* waitUntil(
        () => idleCleanup.codex.stopSession.mock.calls.length > stops,
        1000,
        10,
        "normal idle cleanup after rejected reaper",
      );
      assert.equal(Option.getOrThrow(yield* directory.getBinding(threadId)).status, "stopped");
    }),
  );

  it.effect("retries failed idle teardown after a delayed session exit notification", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-idle-cleanup-retry");
      const originalStop = idleCleanup.codex.stopSession.getMockImplementation()!;
      idleCleanup.codex.stopSession.mockClear();
      idleCleanup.codex.stopSession.mockImplementationOnce((id) =>
        originalStop(id).pipe(
          Effect.andThen(
            Effect.fail(
              new ProviderAdapterProcessError({
                provider: "codex",
                threadId: id,
                detail: "Descendant still alive",
              }),
            ),
          ),
        ),
      );
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("idle-retry-completed"),
        provider: "codex",
        threadId,
        createdAt: new Date().toISOString(),
        payload: { state: "completed" },
      });
      yield* waitUntil(() => idleCleanup.codex.stopSession.mock.calls.length === 1);
      yield* sleep(30);
      idleCleanup.codex.emit({
        type: "session.exited",
        eventId: asEventId("runtime-idle-delayed-exit"),
        provider: "codex",
        threadId,
        createdAt: new Date().toISOString(),
        payload: { reason: "stopped" },
      });
      yield* waitUntilEffect(() =>
        directory
          .getBinding(threadId)
          .pipe(
            Effect.map(
              (binding) =>
                asRuntimePayloadRecord(Option.getOrUndefined(binding)?.runtimePayload)
                  .lastRuntimeEvent === "session.exited",
            ),
          ),
      );
      assert.isFalse(yield* idleCleanup.codex.adapter.hasSession(threadId));
      yield* waitUntil(() => idleCleanup.codex.stopSession.mock.calls.length === 2, 2_000);
      yield* waitUntilEffect(() =>
        directory
          .getBinding(threadId)
          .pipe(
            Effect.map(
              (binding) =>
                asRuntimePayloadRecord(Option.getOrUndefined(binding)?.runtimePayload)
                  .lastRuntimeEvent === "provider.stopRuntimeSession",
            ),
          ),
      );
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("cancels a pending idle cleanup retry when new user work starts", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-idle-retry-new-work");
      idleCleanup.codex.stopSession.mockClear();
      idleCleanup.codex.stopSession.mockReturnValueOnce(
        Effect.fail(
          new ProviderAdapterProcessError({
            provider: "codex",
            threadId,
            detail: "Temporary cleanup failure",
          }),
        ),
      );
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("idle-retry-new-work-completed"),
        provider: "codex",
        threadId,
        createdAt: new Date().toISOString(),
        payload: { state: "completed" },
      });
      yield* waitUntil(() => idleCleanup.codex.stopSession.mock.calls.length === 1);
      yield* sleep(30);
      yield* provider.sendTurn({ threadId, input: "new work" });
      yield* sleep(1_100);
      assert.equal(idleCleanup.codex.stopSession.mock.calls.length, 1);
      assert.isTrue(yield* idleCleanup.codex.adapter.hasSession(threadId));
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("does not schedule idle cleanup for a stale terminal event", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-idle-stale-terminal");
      const olderTurnId = asTurnId("turn-idle-stale-older");
      const newerTurnId = asTurnId("turn-idle-stale-newer");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.sendTurn
        .mockImplementationOnce((input) =>
          Effect.succeed({ threadId: input.threadId, turnId: olderTurnId }),
        )
        .mockImplementationOnce((input) =>
          Effect.succeed({ threadId: input.threadId, turnId: newerTurnId }),
        );
      yield* provider.sendTurn({ threadId, input: "older", attachments: [] });
      yield* provider.sendTurn({ threadId, input: "newer", attachments: [] });

      idleCleanup.codex.stopSession.mockClear();
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.aborted",
        eventId: asEventId("runtime-idle-stale-older-aborted"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        turnId: olderTurnId,
        payload: { state: "interrupted" },
      });
      yield* sleep(150);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const runtimePayload = asRuntimePayloadRecord(binding?.runtimePayload);
      assert.equal(binding?.status, "running");
      assert.equal(runtimePayload.activeTurnId, newerTurnId);
      assert.equal(idleCleanup.codex.stopSession.mock.calls.length, 0);

      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-newer-completed"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:01.000Z",
        threadId,
        turnId: newerTurnId,
        payload: { state: "completed" },
      });
      yield* waitUntil(
        () => idleCleanup.codex.stopSession.mock.calls.length > 0,
        500,
        20,
        "matching terminal idle cleanup",
      );
      assert.deepEqual(idleCleanup.codex.stopSession.mock.calls[0]?.[0], threadId);
      yield* waitUntilEffect(
        () =>
          directory.getBinding(threadId).pipe(
            Effect.map((current) => {
              const currentBinding = Option.getOrUndefined(current);
              const payload = asRuntimePayloadRecord(currentBinding?.runtimePayload);
              return payload.lastRuntimeEvent === "provider.stopRuntimeSession";
            }),
          ),
        500,
        20,
        "matching terminal idle cleanup persistence",
      );
      idleCleanup.codex.stopSession.mockClear();
    }),
  );

  it.effect("ignores an unscoped terminal event while overlapping turns are outstanding", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-idle-ambiguous-terminal");
      const firstTurnId = asTurnId("turn-ambiguous-first");
      const secondTurnId = asTurnId("turn-ambiguous-second");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.sendTurn
        .mockImplementationOnce((input) =>
          Effect.succeed({ threadId: input.threadId, turnId: firstTurnId }),
        )
        .mockImplementationOnce((input) =>
          Effect.succeed({ threadId: input.threadId, turnId: secondTurnId }),
        );
      yield* provider.sendTurn({ threadId, input: "first", attachments: [] });
      yield* provider.sendTurn({ threadId, input: "second", attachments: [] });

      idleCleanup.codex.stopSession.mockClear();
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.aborted",
        eventId: asEventId("runtime-ambiguous-terminal"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "interrupted" },
      });
      yield* sleep(150);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const payload = binding?.runtimePayload as Record<string, unknown>;
      assert.equal(binding?.status, "running");
      assert.equal(payload.activeTurnId, secondTurnId);
      assert.equal(idleCleanup.codex.stopSession.mock.calls.length, 0);
    }),
  );

  it.effect(
    "stops idle ready runtime using the persisted cursor when the live snapshot omits it",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const runtimeRepository = yield* ProviderSessionRuntimeRepository;

        const session = yield* provider.startSession(asThreadId("thread-idle-persisted-cursor"), {
          provider: "codex",
          threadId: asThreadId("thread-idle-persisted-cursor"),
          runtimeMode: "full-access",
        });

        const persistedBefore = yield* runtimeRepository.getByThreadId({
          threadId: session.threadId,
        });
        assert.equal(Option.isSome(persistedBefore), true);
        if (Option.isSome(persistedBefore)) {
          assert.deepEqual(persistedBefore.value.resumeCursor, session.resumeCursor);
        }

        idleCleanup.codex.updateSession(session.threadId, withoutResumeCursor);
        yield* idleCleanup.codex.waitForRuntimeSubscribers();
        idleCleanup.codex.emit({
          type: "turn.completed",
          eventId: asEventId("runtime-idle-persisted-cursor-complete"),
          provider: "codex",
          createdAt: "2026-02-27T00:04:00.000Z",
          threadId: session.threadId,
          payload: { state: "completed" },
        });

        yield* waitUntil(
          () => idleCleanup.codex.stopSession.mock.calls.length > 0,
          500,
          20,
          "idle runtime stop",
        );

        assert.equal(idleCleanup.codex.stopSession.mock.calls.length, 1);
        assert.deepEqual(idleCleanup.codex.stopSession.mock.calls[0]?.[0], session.threadId);

        const persistedAfter = yield* runtimeRepository.getByThreadId({
          threadId: session.threadId,
        });
        assert.equal(Option.isSome(persistedAfter), true);
        if (Option.isSome(persistedAfter)) {
          assert.equal(persistedAfter.value.status, "stopped");
          assert.deepEqual(persistedAfter.value.resumeCursor, session.resumeCursor);
        }
      }),
  );

  it.effect("clears a pending idle stop before dispatching new turn work", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-idle-new-turn");

      idleCleanup.codex.stopSession.mockClear();
      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.updateSession(threadId, withoutResumeCursor);
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-before-new-turn"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });

      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              const payload = runtime.value.runtimePayload;
              return (
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Record<string, unknown>).lastRuntimeEvent === "turn.completed"
              );
            }),
          ),
        500,
        20,
        "runtime completion persistence",
      );

      yield* provider.sendTurn({
        threadId: session.threadId,
        input: "new turn before idle stop",
        attachments: [],
      });
      yield* sleep(150);

      assert.equal(idleCleanup.codex.stopSession.mock.calls.length, 0);
    }),
  );

  it.effect("clears a pending idle stop when a runtime turn starts", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-idle-runtime-turn-start");

      idleCleanup.codex.stopSession.mockClear();
      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.updateSession(threadId, withoutResumeCursor);
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-before-runtime-turn-start"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });

      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              const payload = runtime.value.runtimePayload;
              return (
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Record<string, unknown>).lastRuntimeEvent === "turn.completed"
              );
            }),
          ),
        500,
        20,
        "runtime completion persistence",
      );

      idleCleanup.codex.emit({
        type: "turn.started",
        eventId: asEventId("runtime-turn-start-clears-idle"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:01.000Z",
        threadId: session.threadId,
        turnId: asTurnId("turn-runtime-clears-idle"),
        payload: { state: "running" },
      });
      yield* sleep(150);

      assert.equal(idleCleanup.codex.stopSession.mock.calls.length, 0);
    }),
  );

  it.effect("keeps the runtime alive until background tasks settle", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-idle-background-task");

      idleCleanup.claude.stopSession.mockClear();
      const session = yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        runtimeMode: "full-access",
      });
      yield* idleCleanup.claude.waitForRuntimeSubscribers();
      idleCleanup.claude.emit({
        type: "task.started",
        eventId: asEventId("runtime-background-task-started"),
        provider: "claudeAgent",
        createdAt: "2026-07-16T20:00:00.000Z",
        threadId,
        payload: { taskId: "background-task-1" },
      });
      idleCleanup.claude.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-background-parent-completed"),
        provider: "claudeAgent",
        createdAt: "2026-07-16T20:00:01.000Z",
        threadId,
        payload: { state: "completed" },
      });

      yield* sleep(150);
      assert.equal(idleCleanup.claude.stopSession.mock.calls.length, 0);

      idleCleanup.claude.emit({
        type: "task.updated",
        eventId: asEventId("runtime-background-task-completed"),
        provider: "claudeAgent",
        createdAt: "2026-07-16T20:00:02.000Z",
        threadId,
        payload: { taskId: "background-task-1", status: "completed" },
      });

      yield* waitUntil(
        () => idleCleanup.claude.stopSession.mock.calls.length > 0,
        500,
        20,
        "idle runtime stop after background task settlement",
      );
      assert.deepEqual(idleCleanup.claude.stopSession.mock.calls[0]?.[0], session.threadId);
    }),
  );

  it.effect("keeps routing runtime events after a superseded idle stop no-ops", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-idle-superseded-generation");

      idleCleanup.codex.stopSession.mockClear();
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(typeof binding?.lifecycleGeneration, "string");
      const lifecycleGeneration = String(binding?.lifecycleGeneration);

      // Park the idle stop inside its lifecycle run, right where it re-checks
      // whether new work displaced it.
      const defaultHasSession = idleCleanup.codex.hasSession.getMockImplementation();
      if (!defaultHasSession) assert.fail("Expected the fake adapter hasSession implementation");
      let releaseIdleStop: () => void = () => undefined;
      const parkedIdleStop = new Promise<void>((resolve) => {
        releaseIdleStop = resolve;
      });
      let idleStopParked = false;
      idleCleanup.codex.hasSession.mockImplementationOnce((probedThreadId) =>
        Effect.suspend(() => {
          idleStopParked = true;
          return Effect.promise(() => parkedIdleStop).pipe(
            Effect.andThen(defaultHasSession(probedThreadId)),
          );
        }),
      );

      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-superseded-complete"),
        provider: "codex",
        createdAt: "2026-07-21T09:00:00.000Z",
        threadId,
        lifecycleGeneration,
        payload: { state: "completed" },
      });

      yield* waitUntil(() => idleStopParked, 2000, 10, "idle stop reaching the session probe");

      // New runtime work displaces the idle stop while it is parked, so the
      // stop must abandon itself without touching the still-live session.
      idleCleanup.codex.emit({
        type: "task.started",
        eventId: asEventId("runtime-idle-superseded-task"),
        provider: "codex",
        createdAt: "2026-07-21T09:00:01.000Z",
        threadId,
        payload: { taskId: "task-superseding-idle-stop" },
      });
      assert.equal(typeof provider.hasLiveRuntimeTasks, "function");
      yield* waitUntilEffect(
        () => provider.hasLiveRuntimeTasks!({ threadId }),
        500,
        10,
        "live runtime task registration",
      );

      releaseIdleStop();
      yield* sleep(50);
      assert.equal(idleCleanup.codex.stopSession.mock.calls.length, 0);
      assert.equal(yield* idleCleanup.codex.hasSession(threadId), true);

      // The abandoned stop must leave the live runtime's generation intact:
      // otherwise every later event from that runtime is silently dropped.
      const turnId = asTurnId("turn-after-superseded-idle-stop");
      idleCleanup.codex.emit({
        type: "turn.started",
        eventId: asEventId("runtime-idle-superseded-turn-started"),
        provider: "codex",
        createdAt: "2026-07-21T09:00:02.000Z",
        threadId,
        turnId,
        lifecycleGeneration,
        payload: { state: "running" },
      });

      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              return (
                asRuntimePayloadRecord(runtime.value.runtimePayload).activeTurnId === String(turnId)
              );
            }),
          ),
        500,
        20,
        "runtime turn routed after the superseded idle stop",
      );
    }),
  );

  it.effect("clears a stale cursor without stopping a runtime that owns live tasks", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-clear-resume-live-task");

      idleCleanup.claude.stopSession.mockClear();
      const session = yield* provider.startSession(threadId, {
        provider: "claudeAgent",
        threadId,
        runtimeMode: "full-access",
      });
      yield* idleCleanup.claude.waitForRuntimeSubscribers();
      idleCleanup.claude.emit({
        type: "task.started",
        eventId: asEventId("runtime-clear-resume-live-task-started"),
        provider: "claudeAgent",
        createdAt: "2026-07-17T12:00:00.000Z",
        threadId,
        payload: { taskId: "background-task-clear-resume" },
      });

      assert.equal(typeof provider.hasLiveRuntimeTasks, "function");
      if (provider.hasLiveRuntimeTasks) {
        yield* waitUntilEffect(
          () => provider.hasLiveRuntimeTasks!({ threadId }),
          500,
          20,
          "live runtime task registration",
        );
      }
      assert.equal(typeof provider.clearSessionResumeCursor, "function");
      if (provider.clearSessionResumeCursor) {
        yield* provider.clearSessionResumeCursor({
          threadId,
          preserveActiveRuntime: true,
        });
      }

      assert.equal(idleCleanup.claude.stopSession.mock.calls.length, 0);
      assert.equal(yield* idleCleanup.claude.hasSession(threadId), true);
      const runtime = yield* runtimeRepository.getByThreadId({ threadId });
      assert.equal(Option.isSome(runtime), true);
      if (Option.isSome(runtime)) {
        assert.equal(runtime.value.resumeCursor, null);
      }
      assert.equal(
        (yield* provider.listSessions()).some((entry) => entry.threadId === session.threadId),
        true,
      );
    }),
  );

  it.effect("keeps lifecycle ownership on the first of two conflicting turn starts", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-conflicting-runtime-starts");
      const firstTurnId = asTurnId("turn-conflicting-start-first");
      const secondTurnId = asTurnId("turn-conflicting-start-second");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.started",
        eventId: asEventId("runtime-conflicting-start-first"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:01.000Z",
        threadId,
        turnId: firstTurnId,
        payload: { state: "running" },
      });
      yield* waitUntilEffect(
        () =>
          directory.getBinding(threadId).pipe(
            Effect.map((current) => {
              const binding = Option.getOrUndefined(current);
              const payload = binding?.runtimePayload as Record<string, unknown> | undefined;
              return payload?.activeTurnId === firstTurnId;
            }),
          ),
        500,
        20,
        "first runtime turn start persistence",
      );

      idleCleanup.codex.emit({
        type: "turn.started",
        eventId: asEventId("runtime-conflicting-start-second"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:02.000Z",
        threadId,
        turnId: secondTurnId,
        payload: { state: "running" },
      });
      yield* sleep(50);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const payload = binding?.runtimePayload as Record<string, unknown>;
      assert.equal(binding?.status, "running");
      assert.equal(payload.activeTurnId, firstTurnId);
      assert.equal(payload.lastRuntimeEvent, "turn.started");
    }),
  );

  it.effect("serializes a fired idle stop before starting new turn work", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const serverSettings = yield* ServerSettingsService;
      const threadId = asThreadId("thread-idle-fired-new-turn");
      const fixture = yield* Effect.promise(() => makeSharedCodexContinuationFixture(["default"]));
      const providerInstanceId = asProviderInstanceId("codex_idle_fired");
      yield* serverSettings.updateSettings({
        providerInstances: {
          codex_idle_fired: providerInstanceForSharedCodexFixture(fixture, "default"),
        },
      });
      let listSessionsStarted = false;
      let releaseListSessions: ReleaseListSessions | undefined;

      idleCleanup.codex.stopSession.mockClear();
      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        providerInstanceId,
        threadId,
        runtimeMode: "full-access",
      });
      const { resumeCursor: _omittedResumeCursor, ...staleReadySession } = session;
      idleCleanup.codex.startSession.mockClear();

      idleCleanup.codex.listSessions
        .mockImplementationOnce(() => Effect.succeed([session]))
        .mockImplementationOnce(() =>
          Effect.promise(
            () =>
              new Promise<ReadonlyArray<ProviderSession>>((resolve) => {
                listSessionsStarted = true;
                releaseListSessions = resolve;
              }),
          ),
        );

      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-fired-before-new-turn"),
        provider: "codex",
        providerInstanceId,
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });

      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              const payload = runtime.value.runtimePayload;
              return (
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Record<string, unknown>).lastRuntimeEvent === "turn.completed"
              );
            }),
          ),
        500,
        20,
        "runtime completion persistence",
      );
      yield* waitUntil(() => listSessionsStarted, 500, 20, "idle listSessions start");

      const sendTurnFiber = yield* provider
        .sendTurn({
          threadId,
          input: "new turn after idle timeout fired",
          attachments: [],
        })
        .pipe(Effect.forkChild);

      const release = releaseListSessions;
      requireReleaseListSessions(release)([staleReadySession]);
      yield* Fiber.join(sendTurnFiber);
      yield* sleep(100);

      assert.equal(idleCleanup.codex.stopSession.mock.calls.length, 1);
      assert.equal(idleCleanup.codex.startSession.mock.calls.length, 1);
      assert.equal(
        idleCleanup.codex.startSession.mock.calls[0]?.[0].expectedCodexContinuationGeneration,
        requireSharedCodexFixtureGeneration(fixture, "default"),
      );
      const persistedAfter = yield* runtimeRepository.getByThreadId({ threadId });
      assert.equal(Option.isSome(persistedAfter), true);
      if (Option.isSome(persistedAfter)) {
        assert.equal(persistedAfter.value.status, "running");
        const payload = persistedAfter.value.runtimePayload;
        assert.equal(
          payload !== null &&
            typeof payload === "object" &&
            !Array.isArray(payload) &&
            (payload as Record<string, unknown>).activeTurnId === `turn-${String(threadId)}`,
          true,
        );
      }
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }),
  );

  it.effect("restores idle cleanup when new turn dispatch is interrupted", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-idle-interrupted-dispatch");

      idleCleanup.codex.stopSession.mockClear();
      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.updateSession(threadId, withoutResumeCursor);
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-before-interrupted-dispatch"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });

      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              const payload = runtime.value.runtimePayload;
              return (
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Record<string, unknown>).lastRuntimeEvent === "turn.completed"
              );
            }),
          ),
        500,
        20,
        "runtime completion persistence",
      );

      idleCleanup.codex.sendTurn.mockImplementationOnce(() => Effect.interrupt);
      yield* Effect.exit(
        provider.sendTurn({
          threadId: session.threadId,
          input: "new turn interrupted before runtime events",
          attachments: [],
        }),
      );

      yield* waitUntil(
        () => idleCleanup.codex.stopSession.mock.calls.length > 0,
        500,
        20,
        "idle runtime stop after interrupted dispatch",
      );
      assert.deepEqual(idleCleanup.codex.stopSession.mock.calls[0]?.[0], threadId);
    }),
  );

  it.effect("reschedules idle cleanup after successful rollback work", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-idle-rollback-success");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.updateSession(threadId, withoutResumeCursor);
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-before-rollback"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });

      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              const payload = runtime.value.runtimePayload;
              return (
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Record<string, unknown>).lastRuntimeEvent === "turn.completed"
              );
            }),
          ),
        500,
        20,
        "runtime completion persistence",
      );

      idleCleanup.codex.stopSession.mockClear();
      yield* provider.rollbackConversation({
        threadId,
        numTurns: 1,
      });

      yield* waitUntil(
        () => idleCleanup.codex.stopSession.mock.calls.length > 0,
        500,
        20,
        "idle runtime stop after successful rollback",
      );
      assert.deepEqual(idleCleanup.codex.stopSession.mock.calls[0]?.[0], threadId);
    }),
  );

  it.effect("waits for fired idle cleanup before removing an explicit stop binding", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-idle-stop-remove-race");
      let listSessionsStarted = false;
      let releaseListSessions: ReleaseListSessions | undefined;

      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const { resumeCursor: _omittedResumeCursor, ...staleReadySession } = session;
      idleCleanup.codex.listSessions
        .mockImplementationOnce(() => Effect.succeed([session]))
        .mockImplementationOnce(() =>
          Effect.promise(
            () =>
              new Promise<ReadonlyArray<ProviderSession>>((resolve) => {
                listSessionsStarted = true;
                releaseListSessions = resolve;
              }),
          ),
        );

      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-before-explicit-stop"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });
      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              const payload = runtime.value.runtimePayload;
              return (
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Record<string, unknown>).lastRuntimeEvent === "turn.completed"
              );
            }),
          ),
        500,
        20,
        "runtime completion persistence",
      );
      yield* waitUntil(() => listSessionsStarted, 500, 20, "idle listSessions start");

      const stopFiber = yield* provider.stopSession({ threadId }).pipe(Effect.forkChild);
      const release = releaseListSessions;
      requireReleaseListSessions(release)([staleReadySession]);
      yield* Fiber.join(stopFiber);

      const binding = yield* directory.getBinding(threadId);
      assert.equal(Option.isNone(binding), true);
    }),
  );

  it.effect("waits for fired idle cleanup before explicit runtime stop", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-idle-runtime-stop-race");
      let listSessionsStarted = false;
      let releaseListSessions: ReleaseListSessions | undefined;

      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const { resumeCursor: _omittedResumeCursor, ...staleReadySession } = session;
      idleCleanup.codex.stopSession.mockClear();
      idleCleanup.codex.listSessions
        .mockImplementationOnce(() => Effect.succeed([session]))
        .mockImplementationOnce(() =>
          Effect.promise(
            () =>
              new Promise<ReadonlyArray<ProviderSession>>((resolve) => {
                listSessionsStarted = true;
                releaseListSessions = resolve;
              }),
          ),
        );

      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-before-runtime-stop"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });
      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              const payload = runtime.value.runtimePayload;
              return (
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Record<string, unknown>).lastRuntimeEvent === "turn.completed"
              );
            }),
          ),
        500,
        20,
        "runtime completion persistence",
      );
      yield* waitUntil(() => listSessionsStarted, 500, 20, "idle listSessions start");

      assert.equal(typeof provider.stopRuntimeSession, "function");
      if (!provider.stopRuntimeSession) {
        assert.fail("stopRuntimeSession unavailable");
      }
      const stopFiber = yield* provider.stopRuntimeSession({ threadId }).pipe(Effect.forkChild);
      const release = releaseListSessions;
      requireReleaseListSessions(release)([staleReadySession]);
      yield* Fiber.join(stopFiber);

      // The explicit stop also crosses the idempotent cleanup barrier after
      // the idle stop settles, even though the session is no longer routable.
      assert.equal(idleCleanup.codex.stopSession.mock.calls.length, 2);
      assert.deepEqual(idleCleanup.codex.stopSession.mock.calls[0]?.[0], threadId);
    }),
  );

  it.effect("reschedules idle cleanup after successful compact work", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-idle-compact-success");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.updateSession(threadId, withoutResumeCursor);
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-before-compact-success"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });

      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              const payload = runtime.value.runtimePayload;
              return (
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Record<string, unknown>).lastRuntimeEvent === "turn.completed"
              );
            }),
          ),
        500,
        20,
        "runtime completion persistence",
      );

      idleCleanup.codex.stopSession.mockClear();
      idleCleanup.codex.compactThread.mockImplementationOnce((inputThreadId) =>
        Effect.sync(() => {
          idleCleanup.codex.updateSession(inputThreadId, (existing) => ({
            ...existing,
            status: "running",
            activeTurnId: undefined,
          }));
        }),
      );
      yield* provider.compactThread({ threadId });

      yield* waitUntil(
        () => idleCleanup.codex.stopSession.mock.calls.length > 0,
        500,
        20,
        "idle runtime stop after successful compact",
      );
      assert.deepEqual(idleCleanup.codex.stopSession.mock.calls[0]?.[0], threadId);
    }),
  );

  it.effect("schedules idle cleanup for closed thread state changes", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-idle-closed-state");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.stopSession.mockClear();
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "thread.state.changed",
        eventId: asEventId("runtime-idle-closed-state"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "closed" },
      });

      yield* waitUntil(
        () => idleCleanup.codex.stopSession.mock.calls.length > 0,
        500,
        20,
        "idle runtime stop after closed thread state",
      );
      assert.deepEqual(idleCleanup.codex.stopSession.mock.calls[0]?.[0], threadId);
    }),
  );

  it.effect("stops a compacted runtime that remains running without an active turn", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-idle-compact-running");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.stopSession.mockClear();
      idleCleanup.codex.updateSession(threadId, (existing) => ({
        ...existing,
        status: "running",
        activeTurnId: undefined,
      }));
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "thread.state.changed",
        eventId: asEventId("runtime-idle-compact-completed"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "compacted" },
      });

      yield* waitUntil(
        () => idleCleanup.codex.stopSession.mock.calls.length > 0,
        500,
        20,
        "idle runtime stop after compact",
      );
      assert.deepEqual(idleCleanup.codex.stopSession.mock.calls[0]?.[0], threadId);
    }),
  );

  for (const failure of ["replacement", "retired dispatch"] as const) {
    it.effect(`preserves the idle timer after a failed ${failure}`, () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const threadId = asThreadId(`idle-failed-${failure.replace(" ", "-")}`);
        const start = provider.startSession(threadId, {
          threadId,
          provider: "codex",
          runtimeMode: "full-access",
        });
        const error = new ProviderAdapterProcessError({
          provider: "codex",
          threadId,
          detail: "failed",
        });
        yield* start;
        yield* idleCleanup.codex.waitForRuntimeSubscribers();
        const call = holdAdapterCall();
        const beginDelayedSend = Effect.gen(function* () {
          idleCleanup.codex.sendTurn.mockReturnValueOnce(
            call.block.pipe(Effect.andThen(Effect.fail(error))),
          );
          const fiber = yield* provider
            .sendTurn({ threadId, input: "old" })
            .pipe(Effect.result, Effect.forkChild);
          yield* call.started;
          yield* start;
          return fiber;
        });
        const old = failure === "retired dispatch" ? yield* beginDelayedSend : undefined;
        const published = yield* Stream.runHead(provider.streamEvents).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        idleCleanup.codex.emit({
          type: "turn.completed",
          eventId: asEventId(`idle-${threadId}`),
          threadId,
          provider: "codex",
          createdAt: new Date().toISOString(),
          payload: { state: "completed" },
        });
        yield* Fiber.join(published);
        if (old) {
          yield* call.resume;
          assertFailure(yield* Fiber.join(old), error);
        } else {
          idleCleanup.codex.startSession.mockReturnValueOnce(Effect.fail(error));
          assertFailure(yield* Effect.result(start), error);
        }
        yield* waitUntilEffect(() =>
          idleCleanup.codex.hasSession(threadId).pipe(Effect.map((has) => !has)),
        );
      }),
    );
  }

  it.effect("restores idle cleanup when new turn dispatch fails before runtime events", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-idle-failed-dispatch");
      const dispatchFailure = new ProviderAdapterSessionNotFoundError({
        provider: "codex",
        threadId,
      });

      idleCleanup.codex.stopSession.mockClear();
      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      idleCleanup.codex.updateSession(threadId, withoutResumeCursor);
      yield* idleCleanup.codex.waitForRuntimeSubscribers();
      idleCleanup.codex.emit({
        type: "turn.completed",
        eventId: asEventId("runtime-idle-before-failed-dispatch"),
        provider: "codex",
        createdAt: "2026-02-27T00:04:00.000Z",
        threadId,
        payload: { state: "completed" },
      });

      yield* waitUntilEffect(
        () =>
          runtimeRepository.getByThreadId({ threadId }).pipe(
            Effect.map((runtime) => {
              if (Option.isNone(runtime)) {
                return false;
              }
              const payload = runtime.value.runtimePayload;
              return (
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Record<string, unknown>).lastRuntimeEvent === "turn.completed"
              );
            }),
          ),
        500,
        20,
        "runtime completion persistence",
      );

      idleCleanup.codex.sendTurn.mockImplementationOnce(() => Effect.fail(dispatchFailure));
      const failedTurn = yield* Effect.result(
        provider.sendTurn({
          threadId: session.threadId,
          input: "new turn that fails before runtime events",
          attachments: [],
        }),
      );
      assertFailure(failedTurn, dispatchFailure);

      yield* waitUntil(
        () => idleCleanup.codex.stopSession.mock.calls.length > 0,
        500,
        20,
        "idle runtime stop after failed dispatch",
      );
      assert.deepEqual(idleCleanup.codex.stopSession.mock.calls[0]?.[0], threadId);
    }),
  );
});

const fanout = makeProviderServiceLayer();
fanout.layer("ProviderServiceLive fanout", (it) => {
  it.effect("keeps subscriber delivery ordered and isolates failing subscribers", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-ordered-subscriber-delivery");
      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });

      const receivedByHealthy: string[] = [];
      const expectedEventIds = new Set<string>(["evt-ordered-1", "evt-ordered-2", "evt-ordered-3"]);
      const healthyFiber = yield* Stream.take(provider.streamEvents, 3).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            receivedByHealthy.push(event.eventId);
          }),
        ),
        Effect.forkChild,
      );
      const failingFiber = yield* Stream.take(provider.streamEvents, 1).pipe(
        Stream.runForEach(() => Effect.fail("listener crash")),
        Effect.forkChild,
      );
      yield* sleep(50);

      const events: ReadonlyArray<LegacyProviderRuntimeEvent> = [
        {
          type: "tool.completed",
          eventId: asEventId("evt-ordered-1"),
          provider: "codex",
          createdAt: new Date().toISOString(),
          threadId: session.threadId,
          turnId: asTurnId("turn-1"),
          toolKind: "command",
          title: "Ran command",
          detail: "echo one",
        },
        {
          type: "message.delta",
          eventId: asEventId("evt-ordered-2"),
          provider: "codex",
          createdAt: new Date().toISOString(),
          threadId: session.threadId,
          turnId: asTurnId("turn-1"),
          delta: "hello",
        },
        {
          type: "turn.completed",
          eventId: asEventId("evt-ordered-3"),
          provider: "codex",
          createdAt: new Date().toISOString(),
          threadId: session.threadId,
          turnId: asTurnId("turn-1"),
          status: "completed",
        },
      ];

      for (const event of events) {
        fanout.codex.emit(event);
      }
      const failingResult = yield* Effect.result(Fiber.join(failingFiber));
      assert.equal(failingResult._tag, "Failure");
      yield* Fiber.join(healthyFiber);

      assert.deepEqual(
        receivedByHealthy.filter((eventId) => expectedEventIds.has(eventId)).slice(0, 3),
        ["evt-ordered-1", "evt-ordered-2", "evt-ordered-3"],
      );
    }),
  );

  it.effect("clears persisted active turn when provider session reports ready", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-ready");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* provider.sendTurn({ threadId, input: "hello" });
      yield* sleep(50);

      fanout.codex.emit({
        type: "session.state.changed",
        eventId: asEventId("evt-ready"),
        provider: "codex",
        createdAt: new Date().toISOString(),
        threadId,
        payload: {
          state: "ready",
        },
      });
      yield* sleep(50);

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      const runtimePayload = asRuntimePayloadRecord(binding?.runtimePayload);
      assert.equal(runtimePayload.activeTurnId, null);
    }),
  );
});

let persistedFanoutSequence = 0;
const persistedFanout = makeProviderServiceLayer({
  persistRuntimeEvent: (event) =>
    Effect.sync(() => ({
      sequence: ++persistedFanoutSequence,
      event,
    })),
});
persistedFanout.layer("ProviderServiceLive durable fanout", (it) => {
  it.effect("reuses the durable journal result without changing the canonical event stream", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-persisted-fanout");
      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      assert.notEqual(provider.streamPersistedEvents, undefined);

      const canonicalEvents = yield* Ref.make<Array<ProviderRuntimeEvent>>([]);
      const persistedEvents = yield* Ref.make<
        Array<{ readonly sequence: number; readonly event: ProviderRuntimeEvent }>
      >([]);
      const canonicalEventFiber = yield* Stream.runForEach(provider.streamEvents, (event) =>
        Ref.update(canonicalEvents, (current) => [...current, event]),
      ).pipe(Effect.forkChild);
      const persistedEventFiber = yield* Stream.runForEach(
        provider.streamPersistedEvents!,
        (event) => Ref.update(persistedEvents, (current) => [...current, event]),
      ).pipe(Effect.forkChild);
      yield* sleep(50);

      const completedEvent: LegacyProviderRuntimeEvent = {
        type: "turn.completed",
        eventId: asEventId("evt-persisted-fanout"),
        provider: "codex",
        createdAt: new Date().toISOString(),
        threadId: session.threadId,
        turnId: asTurnId("turn-persisted-fanout"),
        status: "completed",
      };
      persistedFanout.codex.emit(completedEvent);
      yield* sleep(100);

      const canonicalEvent = (yield* Ref.get(canonicalEvents))[0];
      const persistedEvent = (yield* Ref.get(persistedEvents))[0];
      yield* Fiber.interrupt(canonicalEventFiber);
      yield* Fiber.interrupt(persistedEventFiber);
      assert.notEqual(canonicalEvent, undefined);
      assert.notEqual(persistedEvent, undefined);
      if (canonicalEvent === undefined || persistedEvent === undefined) {
        assert.fail("Expected both canonical and persisted runtime events");
      }
      assert.equal(canonicalEvent.eventId, completedEvent.eventId);
      assert.equal(persistedEvent.event.eventId, completedEvent.eventId);
      assert.equal(persistedEvent.sequence > 0, true);
    }),
  );
});

const batchFanoutEvents: ProviderRuntimeEvent[] = [];
let batchFanoutRelease = Effect.void;
const batchFanout = makeProviderServiceLayer(
  {
    persistRuntimeEvent: (event) =>
      Effect.sync(() => {
        batchFanoutEvents.push(event);
      }).pipe(
        Effect.andThen(Effect.suspend(() => batchFanoutRelease)),
        Effect.map(() => ({ sequence: batchFanoutEvents.length, event })),
      ),
  },
  { freshRuntimeEventDelivery: true },
);
batchFanout.layer("ProviderServiceLive durable text batches", (it) => {
  it.effect(
    "publishes a shared combined journal row to consumers only after durable acceptance",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const threadId = asThreadId("thread-batch-fanout");
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        const release = yield* Deferred.make<void>();

        batchFanoutEvents.length = 0;
        const canonical: ProviderRuntimeEvent[] = [];
        const persisted: Array<{ sequence: number; event: ProviderRuntimeEvent }> = [];
        yield* provider.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              canonical.push(event);
            }),
          ),
          Effect.forkChild,
        );
        yield* provider.streamPersistedEvents!.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              persisted.push(event);
            }),
          ),
          Effect.forkChild,
        );
        yield* sleep(20);
        const turnId = asTurnId("turn-batch-fanout");
        const first: ProviderRuntimeEvent = {
          type: "content.delta",
          eventId: asEventId("batch-fanout-first"),
          provider: "codex",
          createdAt: "2026-10-10T00:00:00.000Z",
          threadId,
          turnId,
          itemId: RuntimeItemId.makeUnsafe("batch-fanout-item"),
          payload: { streamKind: "assistant_text", delta: "A" },
        };
        batchFanout.codex.emit({ ...first, eventId: asEventId("leading") });
        yield* waitUntil(() => canonical.length === 1 && persisted.length === 1);
        batchFanoutRelease = Deferred.await(release);
        batchFanout.codex.emit(first);
        batchFanout.codex.emit({
          ...first,
          eventId: asEventId("batch-fanout-second"),
          payload: { streamKind: "assistant_text", delta: "B" },
        });
        batchFanout.codex.emit({
          ...first,
          type: "turn.completed",
          eventId: asEventId("batch-fanout-terminal"),
          payload: { state: "completed" },
        });
        yield* waitUntil(() => batchFanoutEvents.length === 2);
        const acceptedPayload = batchFanoutEvents[1]?.payload;
        assert.equal(canonical.length, 1);
        assert.equal(persisted.length, 1);
        yield* Deferred.succeed(release, undefined);
        batchFanoutRelease = Effect.void;
        assert.deepEqual(acceptedPayload, { streamKind: "assistant_text", delta: "AB" });
        yield* waitUntil(() => persisted.length === 3);
        assert.deepEqual(
          canonical,
          persisted.map((row) => row.event),
        );
        assert.deepEqual(
          persisted.map((row) => row.sequence),
          [1, 2, 3],
        );
      }),
  );
});

for (const stop of ["interrupt", "session", "dispose"] as const) {
  const stopEvents: ProviderRuntimeEvent[] = [];
  const stopBatch = makeProviderServiceLayer(
    {
      persistRuntimeEvent: (event) =>
        Effect.sync(() => {
          stopEvents.push(event);
          return { sequence: stopEvents.length, event };
        }),
    },
    { freshRuntimeEventDelivery: true },
  );
  stopBatch.layer(`ProviderServiceLive text flush on ${stop}`, (it) => {
    it.effect(
      "accepts admitted text before generation retirement without advancing the batch timer",
      () =>
        Effect.gen(function* () {
          const provider = yield* ProviderService;
          const directory = yield* ProviderSessionDirectory;
          const threadId = asThreadId(`thread-batch-${stop}`);
          yield* provider.startSession(threadId, {
            provider: "codex",
            threadId,
            runtimeMode: "full-access",
          });
          const sent = yield* provider.sendTurn({ threadId, input: "brief" });
          yield* stopBatch.codex.waitForRuntimeSubscribers();
          const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
          const event: ProviderRuntimeEvent = {
            type: "content.delta",
            eventId: asEventId(`batch-${stop}-text`),
            provider: "codex",
            createdAt: "2026-10-10T00:00:00.000Z",
            threadId,
            turnId: sent.turnId,
            lifecycleGeneration: binding.lifecycleGeneration,
            payload: { streamKind: "assistant_text", delta: "Preserve this text." },
          };
          stopBatch.codex.emit({ ...event, eventId: asEventId("leading") });
          yield* waitUntil(() => stopEvents.length === 1);
          stopBatch.codex.emit(event);
          yield* sleep(20);
          assert.lengthOf(stopEvents, 1);
          if (stop === "interrupt")
            yield* provider.interruptTurn({ threadId, turnId: sent.turnId });
          else if (stop === "session") yield* provider.stopSession({ threadId });
          else yield* provider.closeRuntimeEvents;
          assert.equal(
            stopEvents.find((accepted) => accepted.eventId === event.eventId)?.payload,
            event.payload,
          );
        }),
    );
  });
}

let stopRetryAttempts = 0;
const stopRetryAccepted: ProviderRuntimeEvent[] = [];
const stopRetry = makeProviderServiceLayer(
  {
    persistRuntimeEvent: (event) =>
      Effect.suspend(() => {
        if (
          event.type === "content.delta" &&
          event.eventId !== "leading" &&
          ++stopRetryAttempts === 1
        )
          return Effect.fail(new Error("sqlite busy"));
        stopRetryAccepted.push(event);
        return Effect.succeed({ sequence: stopRetryAccepted.length, event });
      }),
    runtimeEventRetryBaseDelayMs: 1,
    runtimeEventRetryMaxDelayMs: 1,
  },
  { freshRuntimeEventDelivery: true },
);
stopRetry.layer("ProviderServiceLive urgent Stop with text persistence retry", (it) => {
  it.effect("starts native interruption before waiting for a failed text append", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-stop-text-retry");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      const sent = yield* provider.sendTurn({ threadId, input: "brief" });
      yield* stopRetry.codex.waitForRuntimeSubscribers();
      const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
      const event: ProviderRuntimeEvent = {
        type: "content.delta",
        eventId: asEventId("urgent-stop-text"),
        provider: "codex",
        createdAt: "2026-10-10T00:00:00.000Z",
        threadId,
        turnId: sent.turnId,
        lifecycleGeneration: binding.lifecycleGeneration,
        payload: { streamKind: "assistant_text", delta: "Preserved through Stop." },
      };
      stopRetry.codex.emit({ ...event, eventId: asEventId("leading") });
      yield* waitUntil(() => stopRetryAccepted.length === 1);
      stopRetry.codex.emit(event);
      yield* sleep(20);
      const interrupted = yield* provider
        .interruptTurn({ threadId, turnId: sent.turnId })
        .pipe(Effect.forkChild);
      yield* waitUntil(() => stopRetryAttempts === 1);
      const nativeStartedBeforeRetry = stopRetry.codex.interruptTurn.mock.calls.length === 1;
      yield* TestClock.adjust("1 millis");
      yield* Fiber.join(interrupted);
      assert.equal(nativeStartedBeforeRetry, true);
      assert.equal(stopRetryAttempts, 2);
      assert.deepEqual(
        stopRetryAccepted
          .filter((event) => event.type === "content.delta" && event.eventId !== "leading")
          .map((event) => event.payload),
        [{ streamKind: "assistant_text", delta: "Preserved through Stop." }],
      );
    }),
  );
});

for (const stopKind of ["stopSession", "stopRuntimeSession"] as const) {
  for (const stopFails of [false, true]) {
    let appendAttempts = 0;
    let acceptedText = Effect.void;
    const acceptedEvents: ProviderRuntimeEvent[] = [];
    const batchStop = makeProviderServiceLayer(
      {
        persistRuntimeEvent: (event) =>
          Effect.suspend(() => {
            if (
              event.type === "content.delta" &&
              event.eventId !== "leading" &&
              ++appendAttempts === 1
            )
              return Effect.fail(new Error("sqlite busy during session stop"));
            acceptedEvents.push(event);
            return (
              event.type === "content.delta" && event.eventId !== "leading"
                ? acceptedText
                : Effect.void
            ).pipe(Effect.map(() => ({ sequence: acceptedEvents.length, event })));
          }),
        runtimeEventRetryBaseDelayMs: 1,
        runtimeEventRetryMaxDelayMs: 1,
      },
      { freshRuntimeEventDelivery: true },
    );
    batchStop.layer(`ProviderServiceLive durable ${stopKind} (stopFails=${stopFails})`, (it) => {
      it.effect(
        "starts physical session stop before retry and drains under the old generation",
        () =>
          Effect.gen(function* () {
            const provider = yield* ProviderService;
            const directory = yield* ProviderSessionDirectory;
            const threadId = asThreadId(`thread-durable-${stopKind}-${stopFails}`);
            yield* provider.startSession(threadId, {
              provider: "codex",
              threadId,
              runtimeMode: "full-access",
            });
            const sent = yield* provider.sendTurn({ threadId, input: "brief" });
            yield* batchStop.codex.waitForRuntimeSubscribers();
            const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
            const textDrained = yield* Deferred.make<void>();
            acceptedText = Deferred.succeed(textDrained, undefined).pipe(Effect.asVoid);
            let physicalStopStarted = false;
            const originalStop = batchStop.codex.stopSession.getMockImplementation()!;
            const stopError = new ProviderAdapterProcessError({
              provider: "codex",
              threadId,
              detail: "session teardown could not prove exit",
            });
            batchStop.codex.stopSession.mockImplementation((stoppedThreadId) =>
              Effect.gen(function* () {
                physicalStopStarted = true;
                if (stopFails) return yield* Effect.fail(stopError);
                // A teardown may await its runtime consumer. Serially awaiting
                // the adapter before flushing would strand this drain too.
                yield* Deferred.await(textDrained);
                yield* originalStop(stoppedThreadId);
              }),
            );
            const first: ProviderRuntimeEvent = {
              type: "content.delta",
              eventId: asEventId(`durable-${stopKind}-${stopFails}-first`),
              provider: "codex",
              providerInstanceId: binding.providerInstanceId,
              threadId,
              turnId: sent.turnId,
              lifecycleGeneration: binding.lifecycleGeneration,
              createdAt: "2026-10-10T00:00:00.000Z",
              payload: { streamKind: "assistant_text", delta: "A" },
            };
            const leading = { ...first, eventId: asEventId("leading") };
            batchStop.codex.emit(leading);
            yield* waitUntil(() => acceptedEvents.length === 1);
            batchStop.codex.emit(first);
            batchStop.codex.emit({
              ...first,
              eventId: asEventId(`durable-${stopKind}-${stopFails}-second`),
              payload: { streamKind: "assistant_text", delta: "B" },
            });
            yield* sleep(20);
            assert.deepEqual(acceptedEvents, [leading]);
            const stop = provider[stopKind];
            if (stop === undefined) assert.fail(`Expected ${stopKind} implementation`);
            const stopping = yield* stop({ threadId }).pipe(Effect.exit, Effect.forkChild);
            yield* waitUntil(() => appendAttempts === 1);
            const physicalStopStartedBeforeRetry = physicalStopStarted;
            const bindingDuringRetry = Option.getOrThrow(yield* directory.getBinding(threadId));
            yield* TestClock.adjust("1 millis");
            const stopExit = yield* Fiber.join(stopping);
            assert.equal(physicalStopStartedBeforeRetry, true);
            assert.equal(bindingDuringRetry.lifecycleGeneration, binding.lifecycleGeneration);
            assert.equal(appendAttempts, 2);
            assert.deepEqual(acceptedEvents, [
              leading,
              { ...first, payload: { streamKind: "assistant_text", delta: "AB" } },
            ]);
            const finalBinding = yield* directory.getBinding(threadId);
            if (stopFails) {
              assert.equal(Exit.isFailure(stopExit), true);
              if (Exit.isFailure(stopExit))
                assert.match(Cause.pretty(stopExit.cause), /could not prove exit/);
              assert.equal(
                Option.getOrThrow(finalBinding).lifecycleGeneration,
                binding.lifecycleGeneration,
              );
              assert.equal(Option.getOrThrow(finalBinding).status, binding.status);
            } else {
              assert.equal(Exit.isSuccess(stopExit), true);
              if (stopKind === "stopSession") assert.equal(Option.isNone(finalBinding), true);
              else {
                const stoppedBinding = Option.getOrThrow(finalBinding);
                assert.equal(stoppedBinding.status, "stopped");
                assert.notEqual(stoppedBinding.lifecycleGeneration, binding.lifecycleGeneration);
              }
            }
          }),
      );
    });
  }
}

const originalIdEvents: ProviderRuntimeEvent[] = [];
const originalIdFanout = makeProviderServiceLayer({
  persistRuntimeEvent: (event) =>
    Effect.sync(() => {
      originalIdEvents.push(event);
      return { sequence: originalIdEvents.length, event };
    }),
});
originalIdFanout.layer("ProviderServiceLive original delta identities", (it) => {
  it.effect("keeps every original delta for an adapter without fresh-ids-once capability", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-original-ids");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* originalIdFanout.codex.waitForRuntimeSubscribers();
      originalIdEvents.length = 0;
      const first: ProviderRuntimeEvent = {
        type: "content.delta",
        eventId: asEventId("original-first"),
        provider: "codex",
        createdAt: "2026-10-10T00:00:00.000Z",
        threadId,
        turnId: asTurnId("turn-original-ids"),
        payload: { streamKind: "assistant_text", delta: "A" },
      };
      originalIdFanout.codex.emit(first);
      originalIdFanout.codex.emit({
        ...first,
        eventId: asEventId("original-second"),
        payload: { streamKind: "assistant_text", delta: "B" },
      });
      yield* waitUntil(() => originalIdEvents.length === 2);
      assert.deepEqual(
        originalIdEvents.map((event) => event.eventId),
        ["original-first", "original-second"],
      );
      assert.deepEqual(
        originalIdEvents.map((event) => event.payload),
        [
          { streamKind: "assistant_text", delta: "A" },
          { streamKind: "assistant_text", delta: "B" },
        ],
      );
    }),
  );
});

const instanceEventFanout = makeProviderServiceLayer(undefined, {
  providerInstances: {
    codex_a: { driver: "codex", enabled: true },
    codex_b: { driver: "codex", enabled: true },
  },
});

instanceEventFanout.layer("ProviderServiceLive runtime event instance correlation", (it) => {
  it.effect("preserves B identity on startup events emitted before binding persistence", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-instance-startup-b");
      const providerInstanceId = asProviderInstanceId("codex_b");
      const startupEventId = asEventId("evt-instance-startup-b");
      const receivedRef = yield* Ref.make<Array<ProviderRuntimeEvent>>([]);
      const consumer = yield* Stream.take(
        Stream.filter(provider.streamEvents, (event) => event.eventId === startupEventId),
        1,
      ).pipe(
        Stream.runForEach((event) => Ref.update(receivedRef, (current) => [...current, event])),
        Effect.forkChild,
      );
      yield* sleep(20);

      instanceEventFanout.codex.startSession.mockImplementationOnce(
        (input: ProviderSessionStartInput) =>
          Effect.gen(function* () {
            const now = new Date().toISOString();
            instanceEventFanout.codex.emit({
              type: "session.started",
              eventId: startupEventId,
              provider: "codex",
              providerInstanceId: input.providerInstanceId,
              createdAt: now,
              threadId: input.threadId,
              payload: {},
            });
            yield* waitUntilEffect(
              () =>
                Ref.get(receivedRef).pipe(
                  Effect.map((events) => events.some((event) => event.eventId === startupEventId)),
                ),
              500,
              20,
              "startup event delivery before binding persistence",
            );
            const bindingBeforePersistence = yield* directory
              .getBinding(input.threadId)
              .pipe(Effect.orElseSucceed(() => Option.none()));
            assert.equal(Option.isNone(bindingBeforePersistence), true);
            return {
              provider: "codex",
              ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
              status: "ready",
              runtimeMode: input.runtimeMode,
              threadId: input.threadId,
              cwd: input.cwd ?? process.cwd(),
              createdAt: now,
              updatedAt: now,
            } satisfies ProviderSession;
          }),
      );

      const session = yield* provider.startSession(threadId, {
        provider: "codex",
        providerInstanceId,
        threadId,
        runtimeMode: "full-access",
      });
      yield* Fiber.join(consumer);

      const received = yield* Ref.get(receivedRef);
      assert.equal(received.length, 1);
      assert.equal(received[0]?.providerInstanceId, providerInstanceId);
      assert.equal(session.providerInstanceId, providerInstanceId);
      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(binding?.providerInstanceId, providerInstanceId);
    }),
  );

  it.effect("drops delayed A events after the binding switches to B", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-instance-delayed-a");
      const instanceA = asProviderInstanceId("codex_a");
      const instanceB = asProviderInstanceId("codex_b");
      const staleEventId = asEventId("evt-instance-delayed-a");
      const currentEventId = asEventId("evt-instance-current-b");

      yield* directory.upsert({
        threadId,
        provider: "codex",
        providerInstanceId: instanceA,
        runtimeMode: "full-access",
        status: "running",
      });
      yield* directory.upsert({
        threadId,
        provider: "codex",
        providerInstanceId: instanceB,
        runtimeMode: "full-access",
        status: "running",
      });

      const receivedRef = yield* Ref.make<Array<ProviderRuntimeEvent>>([]);
      const eventIds = new Set<string>([staleEventId, currentEventId]);
      const consumer = yield* Stream.take(
        Stream.filter(provider.streamEvents, (event) => eventIds.has(event.eventId)),
        1,
      ).pipe(
        Stream.runForEach((event) => Ref.update(receivedRef, (current) => [...current, event])),
        Effect.forkChild,
      );
      yield* sleep(20);

      instanceEventFanout.codex.emit({
        type: "session.state.changed",
        eventId: staleEventId,
        provider: "codex",
        providerInstanceId: instanceA,
        createdAt: "2026-07-11T10:00:00.000Z",
        threadId,
        payload: { state: "ready" },
      });
      instanceEventFanout.codex.emit({
        type: "session.state.changed",
        eventId: currentEventId,
        provider: "codex",
        providerInstanceId: instanceB,
        createdAt: "2026-07-11T10:00:01.000Z",
        threadId,
        payload: { state: "ready" },
      });

      yield* Fiber.join(consumer);
      const received = yield* Ref.get(receivedRef);
      assert.deepEqual(
        received.map((event) => [event.eventId, event.providerInstanceId]),
        [[currentEventId, instanceB]],
      );
    }),
  );
});

const validation = makeProviderServiceLayer();
validation.layer("ProviderServiceLive validation", (it) => {
  it.effect("returns ProviderValidationError for invalid input payloads", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;

      const failure = yield* Effect.result(
        provider.startSession(asThreadId("thread-validation"), {
          threadId: asThreadId("thread-validation"),
          provider: "invalid-provider",
          runtimeMode: "full-access",
        } as never),
      );

      assert.equal(failure._tag, "Failure");
      if (failure._tag !== "Failure") {
        return;
      }
      assert.equal(failure.failure._tag, "ProviderValidationError");
      if (failure.failure._tag !== "ProviderValidationError") {
        return;
      }
      assert.equal(failure.failure.operation, "ProviderService.startSession");
      assert.equal(failure.failure.issue.includes("invalid-provider"), true);
    }),
  );

  it.effect("fails closed when startSession has no provider source", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-no-provider");

      const failure = yield* Effect.result(
        provider.startSession(threadId, {
          threadId,
          runtimeMode: "full-access",
        }),
      );

      assert.equal(failure._tag, "Failure");
      if (failure._tag !== "Failure") return;
      assert.equal(failure.failure._tag, "ProviderValidationError");
      if (failure.failure._tag !== "ProviderValidationError") return;
      assert.equal(failure.failure.operation, "provider.session.start");
    }),
  );

  it.effect("does not recover a persisted profile for a custom provider driver", () =>
    Effect.gen(function* () {
      const directory = yield* ProviderSessionDirectory;
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-custom-driver-profile");

      yield* directory.upsert({
        threadId,
        provider: "customFork",
        providerInstanceId: "customFork",
        runtimeMode: "full-access",
        status: "stopped",
        resumeCursor: { resume: "custom-driver-cursor" },
      });
      const profile = yield* provider.getPersistedSessionProfile(threadId);
      assert.equal(profile, undefined);
    }),
  );

  it.effect("derives an omitted provider from modelSelection", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-model-provider");

      const session = yield* provider.startSession(threadId, {
        threadId,
        runtimeMode: "full-access",
        modelSelection: { provider: "claudeAgent", model: "claude-sonnet-5" },
      });

      assert.equal(session.provider, "claudeAgent");
    }),
  );

  it.effect("fails loudly when the adapter does not support stopping or backgrounding a task", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-task-control-unsupported");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });

      const cases = [
        {
          result: yield* Effect.result(provider.stopTask({ threadId, taskId: "task-1" })),
          operation: "ProviderService.stopTask",
          issue: "does not support stopping",
        },
        {
          result: yield* Effect.result(provider.backgroundTask({ threadId, toolUseId: "tool-1" })),
          operation: "ProviderService.backgroundTask",
          issue: "does not support backgrounding",
        },
      ];
      for (const { result, operation, issue } of cases) {
        assert.equal(result._tag, "Failure");
        if (result._tag !== "Failure") return;
        assert.equal(result.failure._tag, "ProviderValidationError");
        if (result.failure._tag !== "ProviderValidationError") return;
        assert.equal(result.failure.operation, operation);
        assert.equal(result.failure.issue.includes(issue), true);
      }
    }),
  );

  it.effect("accepts startSession when adapter has not emitted provider thread id yet", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runtimeRepository = yield* ProviderSessionRuntimeRepository;

      validation.codex.startSession.mockImplementationOnce((input: ProviderSessionStartInput) =>
        Effect.sync(() => {
          const now = new Date().toISOString();
          return {
            provider: "codex",
            status: "ready",
            threadId: input.threadId,
            runtimeMode: input.runtimeMode,
            cwd: input.cwd ?? process.cwd(),
            createdAt: now,
            updatedAt: now,
          } satisfies ProviderSession;
        }),
      );

      const session = yield* provider.startSession(asThreadId("thread-missing"), {
        provider: "codex",
        threadId: asThreadId("thread-missing"),
        cwd: "/tmp/project",
        runtimeMode: "full-access",
      });

      assert.equal(session.threadId, asThreadId("thread-missing"));

      const runtime = yield* runtimeRepository.getByThreadId({
        threadId: session.threadId,
      });
      assert.equal(Option.isSome(runtime), true);
      if (Option.isSome(runtime)) {
        assert.equal(runtime.value.threadId, session.threadId);
      }
    }),
  );
});

const disabledProviderStart = makeProviderServiceLayer({
  providerIsEnabled: (provider) => Effect.succeed(provider !== "codex"),
});
disabledProviderStart.layer("ProviderServiceLive enablement", (it) => {
  it.effect("rejects native imports for disabled providers before touching the source", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const result = yield* Effect.result(
        provider.importExternalThread!({
          threadId: asThreadId("disabled-import"),
          provider: "codex",
          externalThreadId: "source",
          sourceCwd: "/repo/source",
          modelSelection: { provider: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
        }),
      );
      assert.equal(result._tag, "Failure");
      assert.equal(disabledProviderStart.codex.forkThread.mock.calls.length, 0);
    }),
  );
  it.effect("rejects session starts for disabled providers before reaching the adapter", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const failure = yield* Effect.result(
        provider.startSession(asThreadId("thread-disabled-provider"), {
          provider: "codex",
          threadId: asThreadId("thread-disabled-provider"),
          runtimeMode: "full-access",
        }),
      );

      assert.equal(failure._tag, "Failure");
      if (failure._tag !== "Failure") return;
      assert.equal(failure.failure._tag, "ProviderValidationError");
      assert.equal(failure.failure.message.includes("disabled"), true);
      assert.equal(disabledProviderStart.codex.startSession.mock.calls.length, 0);
    }),
  );

  it.effect("rejects recovery-triggered provider starts while disabled", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-disabled-provider-recovery");
      disabledProviderStart.codex.startSession.mockClear();
      disabledProviderStart.codex.compactThread.mockClear();
      yield* directory.upsert({
        threadId,
        provider: "codex",
        status: "stopped",
        resumeCursor: { opaque: "resume-disabled-provider" },
        runtimeMode: "full-access",
      });

      const failure = yield* Effect.result(provider.compactThread({ threadId }));

      assert.equal(failure._tag, "Failure");
      if (failure._tag !== "Failure") return;
      assert.equal(failure.failure._tag, "ProviderValidationError");
      assert.equal(failure.failure.message.includes("disabled"), true);
      assert.equal(disabledProviderStart.codex.startSession.mock.calls.length, 0);
      assert.equal(disabledProviderStart.codex.compactThread.mock.calls.length, 0);
    }),
  );
});

let providerEnabledDuringStart = true;
const providerDisabledAfterInitialCheck = makeProviderServiceLayer({
  providerIsEnabled: () =>
    Effect.sync(() => {
      const enabled = providerEnabledDuringStart;
      providerEnabledDuringStart = false;
      return enabled;
    }),
});
providerDisabledAfterInitialCheck.layer("ProviderServiceLive enablement race", (it) => {
  it.effect("rechecks provider enablement immediately before adapter startup", () =>
    Effect.gen(function* () {
      providerEnabledDuringStart = true;
      providerDisabledAfterInitialCheck.codex.startSession.mockClear();
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-disabled-during-start");

      const failure = yield* Effect.result(
        provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        }),
      );

      assert.equal(failure._tag, "Failure");
      if (failure._tag !== "Failure") return;
      assert.equal(failure.failure._tag, "ProviderValidationError");
      assert.equal(failure.failure.message.includes("disabled"), true);
      assert.equal(providerDisabledAfterInitialCheck.codex.startSession.mock.calls.length, 0);
    }),
  );
});

it.live("ProviderServiceLive cancels a startup registered after the shutdown snapshot", () =>
  Effect.gen(function* () {
    const shutdown = makeProviderServiceLayer();
    const scope = yield* Scope.make("sequential");
    const services = yield* Layer.buildWithScope(shutdown.rawLayer, scope);
    const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
    const directory = yield* Effect.service(ProviderSessionDirectory).pipe(
      Effect.provide(services),
    );
    // There are no admitted sessions yet. Keep this empty directory lookup
    // synchronous so the two schedulers own every shutdown handoff in the test.
    const directoryLookup = vi.spyOn(directory, "listBindings").mockReturnValue(Effect.succeed([]));
    shutdown.codex.startSession.mockImplementation(() => Effect.never);
    const startTasks: Array<() => void> = [];
    const closeTasks: Array<() => void> = [];
    let pausedBeforeRegistration = false;
    const startupScheduler: Scheduler.Scheduler = {
      executionMode: "async",
      scheduleTask: (task) => startTasks.push(task),
      shouldYield: () => {
        if (pausedBeforeRegistration || startTasks.length === 0) return false;
        pausedBeforeRegistration = true;
        return true;
      },
    };
    const closingScheduler: Scheduler.Scheduler = {
      executionMode: "async",
      scheduleTask: (task) => closeTasks.push(task),
      shouldYield: () => false,
    };
    const flush = () =>
      Effect.sync(() => {
        for (
          let remaining = 1_000;
          remaining > 0 && (startTasks.length || closeTasks.length);
          remaining--
        ) {
          closeTasks.shift()?.();
          startTasks.shift()?.();
        }
        assert.equal(
          startTasks.length + closeTasks.length,
          0,
          "The controlled schedulers must drain",
        );
      });
    const threadId = asThreadId("shutdown-before-child-registration");
    const startup = yield* provider
      .startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      })
      .pipe(
        Effect.provideService(Scheduler.Scheduler, startupScheduler),
        Effect.forkChild({ startImmediately: true }),
      );
    yield* Effect.gen(function* () {
      assert.equal(pausedBeforeRegistration, true);
      const closing = yield* provider.closeRuntimeEvents.pipe(
        Effect.provideService(Scheduler.Scheduler, closingScheduler),
        Effect.forkChild({ startImmediately: true }),
      );
      // Finish the first stop pass while the startup child is still absent
      // from the cancellation snapshot. The directory and adapters are empty.
      for (let remaining = 1_000; remaining > 0 && closeTasks.length; remaining--)
        closeTasks.shift()!();
      assert.equal(closeTasks.length, 0);
      assert.equal(closing.pollUnsafe(), undefined);
      for (let round = 0; round < 20; round++) {
        yield* flush();
        yield* Effect.yieldNow;
      }
      assert.notEqual(
        closing.pollUnsafe(),
        undefined,
        "Shutdown must cancel late-registered startup work",
      );
      assert.notEqual(startup.pollUnsafe(), undefined);
      assert.equal(Exit.isFailure(startup.pollUnsafe()!), true);
      assert.equal(yield* shutdown.codex.adapter.hasSession(threadId), false);
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          const interruption = yield* Fiber.interrupt(startup).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* flush();
          yield* Fiber.join(interruption);
          yield* Scope.close(scope, Exit.void);
          directoryLookup.mockRestore();
        }),
      ),
    );
  }),
);

for (const operation of ["compact", "rollback"] as const) {
  it.effect(`ProviderServiceLive rejects recovery-capable ${operation} after shutdown`, () =>
    Effect.gen(function* () {
      const shutdown = makeProviderServiceLayer();
      const scope = yield* Scope.make("sequential");
      yield* Effect.gen(function* () {
        const services = yield* Layer.buildWithScope(shutdown.rawLayer, scope);
        const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
        const threadId = asThreadId(`shutdown-admission-${operation}`);
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        yield* provider.closeRuntimeEvents;
        shutdown.codex.startSession.mockClear();
        shutdown.codex.compactThread.mockClear();
        shutdown.codex.rollbackThread.mockClear();

        const result = yield* Effect.result(
          operation === "compact"
            ? provider.compactThread({ threadId })
            : provider.rollbackConversation({ threadId, numTurns: 1 }),
        );

        assert.deepEqual(
          {
            starts: shutdown.codex.startSession.mock.calls.length,
            compactions: shutdown.codex.compactThread.mock.calls.length,
            rollbacks: shutdown.codex.rollbackThread.mock.calls.length,
            hasSession: yield* shutdown.codex.adapter.hasSession(threadId),
          },
          { starts: 0, compactions: 0, rollbacks: 0, hasSession: false },
          "No recovery-capable operation may reopen or reuse a runtime after shutdown",
        );
        assert.equal(result._tag, "Failure");
        if (result._tag !== "Failure") return;
        assert.equal(result.failure._tag, "ProviderValidationError");
        assert.equal(result.failure.message.includes("closing"), true);
      }).pipe(Effect.ensuring(Scope.close(scope, Exit.void)));
    }),
  );
}

for (const operation of ["compact", "rollback"] as const) {
  it.effect(`ProviderServiceLive cancels admitted ${operation} before closing runtime events`, () =>
    Effect.gen(function* () {
      const shutdown = makeProviderServiceLayer();
      const scope = yield* Scope.make("sequential");
      yield* Effect.gen(function* () {
        const services = yield* Layer.buildWithScope(shutdown.rawLayer, scope);
        const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
        const threadId = asThreadId(`shutdown-inflight-${operation}`);
        const entered = yield* Deferred.make<void>();
        const cancelled = yield* Deferred.make<void>();
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        const pending = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(cancelled, undefined)),
        );
        if (operation === "compact") {
          shutdown.codex.compactThread.mockImplementation(() => pending);
        } else {
          shutdown.codex.rollbackThread.mockImplementation(() => pending);
        }
        const operationFiber = yield* (
          operation === "compact"
            ? provider.compactThread({ threadId })
            : provider.rollbackConversation({ threadId, numTurns: 1 })
        ).pipe(Effect.forkChild);
        yield* Effect.gen(function* () {
          yield* Deferred.await(entered);
          yield* provider.closeRuntimeEvents;
          assert.equal(yield* Deferred.isDone(cancelled), true);
          assert.equal(yield* shutdown.codex.adapter.hasSession(threadId), false);
        }).pipe(Effect.ensuring(Fiber.interrupt(operationFiber)));
      }).pipe(Effect.ensuring(Scope.close(scope, Exit.void)));
    }),
  );
}

it.live("ProviderServiceLive cancels admitted work holding an adapter teardown lock", () =>
  Effect.gen(function* () {
    const shutdown = makeProviderServiceLayer();
    const scope = yield* Scope.make("sequential");
    const threadId = asThreadId("shutdown-dispatch-lock");
    const dispatchLock = makeKeyedLock<ThreadId>();
    const sending = yield* Deferred.make<void>();
    const cancelled = yield* Deferred.make<void>();
    const releaseSend = yield* Deferred.make<void>();
    const stopQueued = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const services = yield* Layer.buildWithScope(shutdown.rawLayer, scope);
      const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      shutdown.codex.sendTurn.mockImplementation(() =>
        dispatchLock.withLock(
          threadId,
          Deferred.succeed(sending, undefined).pipe(
            Effect.andThen(Deferred.await(releaseSend)),
            Effect.as({ threadId, turnId: asTurnId("shutdown-dispatch-turn") }),
            Effect.onInterrupt(() => Deferred.succeed(cancelled, undefined)),
          ),
        ),
      );
      shutdown.codex.stopAll.mockImplementation(() =>
        dispatchLock.withLockQueued(threadId, shutdown.codex.stopSession(threadId), stopQueued),
      );
      const send = yield* provider.sendTurn({ threadId, input: "hello" }).pipe(Effect.forkChild);
      yield* Deferred.await(sending);
      const closing = yield* provider.closeRuntimeEvents.pipe(Effect.forkChild);
      yield* Deferred.await(stopQueued);
      const cancelledBeforeStop = yield* Deferred.await(cancelled).pipe(
        Effect.timeoutOption("500 millis"),
      );
      yield* Deferred.succeed(releaseSend, undefined);
      yield* Fiber.join(closing);
      assert.isTrue(
        Option.isSome(cancelledBeforeStop),
        "Shutdown must cancel the send that holds the adapter's teardown lock",
      );
      const sendExit = yield* Fiber.await(send);
      assert.isTrue(Exit.isFailure(sendExit) && Cause.hasInterruptsOnly(sendExit.cause));
      assert.isFalse(yield* shutdown.codex.adapter.hasSession(threadId));
    }).pipe(
      Effect.ensuring(Deferred.succeed(releaseSend, undefined)),
      Effect.ensuring(Scope.close(scope, Exit.void)),
    );
  }),
);

const boundedFanout = makeProviderServiceLayer({ runtimeEventBufferCapacity: 1 });
it.effect.each(["matching exit", "missing parent exit"] as const)(
  "ProviderServiceLive drains queued active-session events at shutdown (%s)",
  (exitOutcome) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make("sequential");
      const writing = yield* Deferred.make<void>();
      const releaseWrite = yield* Deferred.make<void>();
      const exitQueued = yield* Deferred.make<void>();
      const threadId = asThreadId("thread-shutdown-terminal-event");
      const firstId = asEventId("shutdown-in-flight-event");
      const completedId = asEventId("shutdown-queued-completion");
      const exitId = asEventId("shutdown-queued-exit");
      const childExitId = asEventId("shutdown-child-exit");
      const accepted: ProviderRuntimeEvent[] = [];
      const shutdown = makeProviderServiceLayer({
        persistRuntimeEvent: (event) =>
          (event.eventId === firstId
            ? Deferred.succeed(writing, undefined).pipe(
                Effect.andThen(Deferred.await(releaseWrite)),
              )
            : Effect.void
          ).pipe(
            Effect.andThen(
              Effect.sync(() => {
                accepted.push(event);
                return { sequence: accepted.length, event };
              }),
            ),
          ),
      });

      yield* Effect.gen(function* () {
        const services = yield* Layer.buildWithScope(shutdown.rawLayer, scope);
        const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
        const directory = yield* Effect.service(ProviderSessionDirectory).pipe(
          Effect.provide(services),
        );
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        const sent = yield* provider.sendTurn({ threadId, input: "continue the work" });
        // The native provider has already finished and reports ready, but
        // the blocked journal still makes its projection look active.
        shutdown.codex.updateSession(threadId, (session) => ({ ...session, status: "ready" }));
        yield* shutdown.codex.waitForRuntimeSubscribers();
        const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
        const event = {
          eventId: firstId,
          provider: "codex" as const,
          createdAt: new Date().toISOString(),
          threadId,
          lifecycleGeneration: binding.lifecycleGeneration,
        };
        shutdown.codex.emit({ ...event, type: "turn.started", turnId: sent.turnId });
        yield* Deferred.await(writing);
        if (exitOutcome === "matching exit") {
          shutdown.codex.emit({
            ...event,
            eventId: completedId,
            type: "turn.completed",
            turnId: sent.turnId,
            payload: { state: "completed" },
          });
        }
        shutdown.codex.stopAll.mockImplementationOnce(() =>
          shutdown.codex.stopSession(threadId).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                const terminal = {
                  ...event,
                  type: "session.exited" as const,
                  payload: { reason: "Session stopped", exitKind: "graceful" as const },
                };
                shutdown.codex.emit({
                  ...terminal,
                  eventId: asEventId("shutdown-stale-exit"),
                  lifecycleGeneration: "retired-provider-generation",
                });
                if (exitOutcome === "matching exit") {
                  shutdown.codex.emit({ ...terminal, eventId: exitId });
                } else {
                  shutdown.codex.emit({
                    ...terminal,
                    eventId: childExitId,
                    providerRefs: {
                      providerThreadId: "native-child",
                      providerParentThreadId: "native-parent",
                    },
                  });
                }
              }),
            ),
            Effect.andThen(Deferred.succeed(exitQueued, undefined)),
            Effect.asVoid,
          ),
        );
        const closing = yield* provider.closeRuntimeEvents.pipe(Effect.forkChild);
        yield* Deferred.await(exitQueued);
        yield* waitUntilEffect(() =>
          directory
            .getBinding(threadId)
            .pipe(Effect.map((row) => Option.isSome(row) && row.value.status === "stopped")),
        );
        // Teardown is complete; the journal still owns its blocked first event.
        yield* sleep(20);
        yield* Deferred.succeed(releaseWrite, undefined);
        if (exitOutcome === "missing parent exit") {
          yield* waitUntil(() => accepted.length === 2);
          yield* sleep(20);
          assert.isUndefined(closing.pollUnsafe());
        }
        const closedWithinBudget = yield* Effect.raceFirst(
          Fiber.join(closing).pipe(Effect.as(true)),
          sleep(1_500).pipe(Effect.as(false)),
        );
        assert.isTrue(closedWithinBudget);
        assert.deepEqual(
          accepted.map((event) => event.eventId),
          exitOutcome === "matching exit" ? [firstId, completedId, exitId] : [firstId, childExitId],
        );
      }).pipe(
        Effect.ensuring(Deferred.succeed(releaseWrite, undefined).pipe(Effect.asVoid)),
        Effect.ensuring(Scope.close(scope, Exit.void)),
      );
    }),
);

it.effect("ProviderServiceLive releases Antigravity teardown when the journal stays full", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make("sequential");
    const journalFailure = yield* Deferred.make<void>();
    const threadId = asThreadId("thread-agy-shutdown-disk-full");
    const diskFull = new PersistenceSqlError({
      operation: "append provider event",
      detail: "database or disk is full",
    });
    let writable = false;
    const shutdown = makeProviderServiceLayer(
      {
        persistRuntimeEvent: (event) =>
          Deferred.succeed(journalFailure, undefined).pipe(
            Effect.andThen(
              Effect.suspend(() =>
                writable ? Effect.succeed({ sequence: 1, event }) : Effect.fail(diskFull),
              ),
            ),
          ),
        runtimeEventRetryBaseDelayMs: 25,
        runtimeEventRetryMaxDelayMs: 25,
      },
      { antigravityEventCapacity: 1 },
    );

    yield* Effect.gen(function* () {
      const services = yield* Layer.buildWithScope(shutdown.rawLayer, scope);
      const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
      const agy = shutdown.antigravity;
      yield* provider.startSession(threadId, {
        provider: "antigravity",
        threadId,
        runtimeMode: "full-access",
      });
      yield* agy.waitForRuntimeSubscribers();
      const event = {
        provider: "antigravity" as const,
        threadId,
        createdAt: new Date().toISOString(),
      };
      const ready = {
        ...event,
        type: "session.state.changed" as const,
        payload: { state: "ready" as const },
      };
      yield* agy.publish({ ...ready, eventId: asEventId("agy-disk-full") });
      yield* Deferred.await(journalFailure);
      yield* agy.publish({ ...ready, eventId: asEventId("agy-buffer-full") });
      // Like the real adapter, teardown publishes its terminal event to the bounded queue.
      agy.stopAll.mockImplementationOnce(() =>
        agy.stopSession(threadId).pipe(
          Effect.andThen(
            agy.publish({
              ...event,
              eventId: asEventId("agy-exit-after-disk-full"),
              type: "session.exited",
              payload: { exitKind: "graceful" },
            }),
          ),
          Effect.asVoid,
        ),
      );
      const closing = yield* provider.closeRuntimeEvents.pipe(Effect.forkChild);
      const closed = yield* Effect.raceFirst(
        Fiber.join(closing).pipe(Effect.as(true)),
        sleep(3_500).pipe(Effect.as(false)),
      );
      // Unblock the baseline after observing the timeout so its finalizers can finish.
      writable = true;
      yield* Fiber.join(closing);
      assert.isTrue(closed, "shutdown must finish while the SQLite journal is still full");
      assert.isFalse(yield* agy.adapter.hasSession(threadId));
    }).pipe(Effect.ensuring(Scope.close(scope, Exit.void)));
  }).pipe(Effect.provideService(Clock.Clock, Clock.Clock.defaultValue())),
);

it.effect("ProviderServiceLive starts independent provider teardown concurrently", () =>
  Effect.gen(function* () {
    const shutdown = makeProviderServiceLayer();
    const scope = yield* Scope.make("sequential");
    const releaseStops = yield* Deferred.make<void>();
    const startedProviders = new Set<ProviderKind>();

    for (const adapter of [shutdown.codex, shutdown.claude, shutdown.antigravity]) {
      adapter.stopAll.mockImplementation(() =>
        Effect.sync(() => {
          startedProviders.add(adapter.adapter.provider);
        }).pipe(Effect.andThen(Deferred.await(releaseStops))),
      );
    }

    yield* Layer.buildWithScope(shutdown.rawLayer, scope);
    const closing = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);

    yield* waitUntil(
      () => startedProviders.size === 3,
      500,
      20,
      "all provider teardown operations to start",
    ).pipe(Effect.ensuring(Deferred.succeed(releaseStops, undefined)));
    yield* Fiber.join(closing);
  }),
);

it.effect("ProviderServiceLive starts adapter teardown when a queued session refresh fails", () =>
  Effect.gen(function* () {
    const shutdown = makeProviderServiceLayer();
    const scope = yield* Scope.make("sequential");
    const services = yield* Layer.buildWithScope(shutdown.rawLayer, scope);
    const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
    const threadId = asThreadId("thread-stopall-refresh-failure");
    const teardownStarted = yield* Deferred.make<void>();

    yield* provider.startSession(threadId, {
      provider: "codex",
      threadId,
      runtimeMode: "full-access",
    });

    const listSessions = shutdown.codex.listSessions.getMockImplementation();
    assert.ok(listSessions);
    let shutdownListCalls = 0;
    shutdown.codex.listSessions.mockImplementation(() => {
      shutdownListCalls += 1;
      return shutdownListCalls === 2
        ? Effect.die(new Error("injected queued listSessions failure"))
        : listSessions();
    });
    shutdown.codex.stopAll.mockImplementation(() =>
      Deferred.succeed(teardownStarted, undefined).pipe(Effect.asVoid),
    );

    const closing = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
    yield* Deferred.await(teardownStarted);
    yield* Fiber.join(closing);
  }),
);

it.effect("ProviderServiceLive backpressures slow subscribers and completes fanout shutdown", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make("sequential");
    const releaseSlowConsumer = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const services = yield* Layer.buildWithScope(boundedFanout.rawLayer, scope);
      const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
      const threadId = asThreadId("thread-bounded-fanout");
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* boundedFanout.codex.waitForRuntimeSubscribers();

      const slowConsumerStarted = yield* Deferred.make<void>();
      const slowConsumer = yield* Stream.runForEach(provider.streamEvents, () =>
        Deferred.succeed(slowConsumerStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseSlowConsumer)),
        ),
      ).pipe(Effect.forkChild);

      const receivedByHealthy = yield* Ref.make<Array<string>>([]);
      const healthyConsumer = yield* Stream.take(provider.streamEvents, 3).pipe(
        Stream.runForEach((event) =>
          Ref.update(receivedByHealthy, (current) => [...current, event.eventId]),
        ),
        Effect.forkChild,
      );
      yield* sleep(20);

      for (const index of [1, 2, 3]) {
        boundedFanout.codex.emit({
          type: "message.delta",
          eventId: asEventId(`evt-bounded-${index}`),
          provider: "codex",
          createdAt: new Date().toISOString(),
          threadId,
          turnId: asTurnId("turn-bounded"),
          delta: String(index),
        });
      }

      yield* Deferred.await(slowConsumerStarted);
      yield* sleep(30);
      const receivedBeforeRelease = yield* Ref.get(receivedByHealthy);
      yield* Deferred.succeed(releaseSlowConsumer, undefined);
      assert.equal(receivedBeforeRelease.length < 3, true);
      yield* Fiber.join(healthyConsumer);
      assert.deepEqual(yield* Ref.get(receivedByHealthy), [
        asEventId("evt-bounded-1"),
        asEventId("evt-bounded-2"),
        asEventId("evt-bounded-3"),
      ]);

      yield* provider.closeRuntimeEvents;
      yield* provider.closeRuntimeEvents;
      yield* Fiber.interrupt(slowConsumer);
    }).pipe(
      Effect.ensuring(Deferred.succeed(releaseSlowConsumer, undefined).pipe(Effect.asVoid)),
      Effect.ensuring(Scope.close(scope, Exit.void)),
    );
  }),
);

it.effect.each([2, 3])(
  "ProviderServiceLive closes stalled fanout with %s journaled events",
  (eventCount) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make("sequential");
      const releaseConsumer = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const journalServices = yield* Layer.buildWithScope(
          ProviderRuntimeEventRepositoryLive.pipe(Layer.provide(SqlitePersistenceMemory)),
          scope,
        );
        const journal = yield* Effect.service(ProviderRuntimeEventRepository).pipe(
          Effect.provide(journalServices),
        );
        const accepted: string[] = [];
        const shutdown = makeProviderServiceLayer({
          runtimeEventBufferCapacity: 1,
          persistRuntimeEvent: (event) =>
            journal
              .append(event)
              .pipe(Effect.tap(() => Effect.sync(() => accepted.push(event.eventId)))),
        });
        const services = yield* Layer.buildWithScope(shutdown.rawLayer, scope);
        const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
        const threadId = asThreadId("shutdown-stalled-fanout");
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        yield* shutdown.codex.waitForRuntimeSubscribers();
        const consumerStarted = yield* Deferred.make<void>();
        const stalled = yield* Stream.runForEach(provider.streamEvents, () =>
          Deferred.succeed(consumerStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseConsumer)),
          ),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        const ids = Array.from({ length: eventCount }, (_, index) =>
          asEventId(`shutdown-stalled-fanout-${index}`),
        );
        const emit = (eventId: EventId) =>
          shutdown.codex.emit({
            type: "content.delta",
            eventId,
            provider: "codex",
            createdAt: new Date().toISOString(),
            threadId,
            turnId: asTurnId("shutdown-stalled-turn"),
            itemId: RuntimeItemId.makeUnsafe("shutdown-stalled-item"),
            payload: { streamKind: "assistant_text", delta: "text" },
          });

        emit(ids[0]!);
        yield* Deferred.await(consumerStarted);
        const healthy = yield* Stream.runHead(provider.streamEvents).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        emit(ids[1]!);
        const second = Option.getOrThrow(yield* Fiber.join(healthy));
        assert.equal(second.eventId, ids[1]);
        if (ids[2]) {
          emit(ids[2]);
          yield* waitUntil(() => accepted.length === eventCount);
        }
        // There is no adapter exit to wait for. Only the reader holds fanout open.
        yield* shutdown.codex.stopSession(threadId);

        const closing = yield* provider.closeRuntimeEvents.pipe(Effect.forkChild);
        const completed = yield* Effect.raceFirst(
          Fiber.join(closing).pipe(Effect.as(true)),
          sleep(1_500).pipe(Effect.as(false)),
        );
        if (!completed) {
          yield* Deferred.succeed(releaseConsumer, undefined);
          yield* Fiber.join(closing);
        }
        assert.isTrue(completed, "A parked subscriber must not prevent runtime shutdown");
        assert.isFalse(yield* Deferred.isDone(releaseConsumer));
        assert.deepEqual(accepted, ids);
        const rows = yield* journal.readAfter({
          sequenceExclusive: 0,
          throughSequenceInclusive: eventCount,
          limit: eventCount,
        });
        assert.deepEqual(
          rows.map((row) => row.event.eventId),
          ids,
        );
        yield* Fiber.interrupt(stalled);
      }).pipe(
        Effect.ensuring(Deferred.succeed(releaseConsumer, undefined)),
        Effect.ensuring(Scope.close(scope, Exit.void)),
      );
    }),
);

it.effect.each([
  { readerState: "stalled" as const, adapterCapacity: 1 },
  { readerState: "stalled" as const, adapterCapacity: 16 },
  { readerState: "draining" as const, adapterCapacity: 1 },
])(
  "ProviderServiceLive closes an active adapter (queue=$adapterCapacity) with a $readerState reader",
  ({ readerState, adapterCapacity }) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make("sequential");
      const releaseReader = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const journalServices = yield* Layer.buildWithScope(
          ProviderRuntimeEventRepositoryLive.pipe(Layer.provide(SqlitePersistenceMemory)),
          scope,
        );
        const journal = yield* Effect.service(ProviderRuntimeEventRepository).pipe(
          Effect.provide(journalServices),
        );
        const thirdJournaled = yield* Deferred.make<void>();
        const firstId = asEventId("shutdown-double-queue-1");
        const secondId = asEventId("shutdown-double-queue-2");
        const thirdId = asEventId("shutdown-double-queue-3");
        const fourthId = asEventId("shutdown-double-queue-4");
        const exitId = asEventId("shutdown-double-queue-exit");
        const shutdown = makeProviderServiceLayer(
          {
            runtimeEventBufferCapacity: 1,
            persistRuntimeEvent: (event) =>
              journal
                .append(event)
                .pipe(
                  Effect.tap(() =>
                    event.eventId === thirdId
                      ? Deferred.succeed(thirdJournaled, undefined)
                      : Effect.void,
                  ),
                ),
          },
          { antigravityEventCapacity: adapterCapacity },
        );
        const services = yield* Layer.buildWithScope(shutdown.rawLayer, scope);
        const provider = yield* Effect.service(ProviderService).pipe(Effect.provide(services));
        const directory = yield* Effect.service(ProviderSessionDirectory).pipe(
          Effect.provide(services),
        );
        const adapter = shutdown.antigravity;
        const threadId = asThreadId("shutdown-double-fanout");
        yield* provider.startSession(threadId, {
          provider: "antigravity",
          threadId,
          runtimeMode: "full-access",
        });
        const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
        yield* adapter.waitForRuntimeSubscribers();

        const readerStarted = yield* Deferred.make<void>();
        const reader = yield* Stream.runForEach(provider.streamEvents, () =>
          Deferred.succeed(readerStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseReader)),
          ),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        const event = {
          provider: "antigravity" as const,
          createdAt: new Date().toISOString(),
          threadId,
          lifecycleGeneration: binding.lifecycleGeneration,
        };
        const publishText = (eventId: EventId) =>
          adapter.publish({
            ...event,
            type: "content.delta",
            eventId,
            turnId: asTurnId("double-queue-turn"),
            itemId: RuntimeItemId.makeUnsafe("double-queue-item"),
            payload: { streamKind: "assistant_text", delta: "fixture text" },
          });
        yield* publishText(firstId);
        yield* Deferred.await(readerStarted);
        const healthy = yield* Stream.runHead(provider.streamEvents).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* publishText(secondId);
        assert.equal(Option.getOrThrow(yield* Fiber.join(healthy)).eventId, secondId);
        yield* publishText(thirdId);
        yield* Deferred.await(thirdJournaled);
        // Event 2 occupies live fanout, event 3 blocks the pump, and event 4
        // takes the adapter queue's only slot before stop tries to emit exit.
        yield* publishText(fourthId);
        assert.isTrue(yield* adapter.adapter.hasSession(threadId));
        const stopped = yield* Deferred.make<void>();
        const exitQueued = yield* Deferred.make<void>();
        adapter.stopAll.mockImplementationOnce(() =>
          adapter.stopSession(threadId).pipe(
            Effect.andThen(Deferred.succeed(stopped, undefined)),
            Effect.andThen(
              adapter.publish({
                ...event,
                type: "session.exited",
                eventId: exitId,
                payload: { reason: "Fixture teardown", exitKind: "graceful" },
              }),
            ),
            Effect.andThen(Deferred.succeed(exitQueued, undefined)),
            Effect.asVoid,
          ),
        );

        const closing = yield* provider.closeRuntimeEvents.pipe(Effect.forkChild);
        yield* Deferred.await(stopped);
        const remainingLiveEvents =
          readerState === "draining"
            ? yield* Stream.take(provider.streamEvents, 3).pipe(
                Stream.runCollect,
                Effect.forkChild({ startImmediately: true }),
              )
            : undefined;
        if (remainingLiveEvents) yield* Deferred.succeed(releaseReader, undefined);
        const completed = yield* Effect.raceFirst(
          Fiber.join(closing).pipe(Effect.as(true)),
          sleep(2_500).pipe(Effect.as(false)),
        );
        if (!completed) {
          yield* Deferred.succeed(releaseReader, undefined);
          yield* Fiber.join(closing);
        }
        assert.isTrue(completed, "Full adapter queues must not prevent shutdown");
        assert.equal(yield* Deferred.isDone(releaseReader), readerState === "draining");
        assert.isTrue(yield* Deferred.isDone(exitQueued));
        assert.isFalse(yield* adapter.adapter.hasSession(threadId));
        if (remainingLiveEvents) {
          const events = yield* Fiber.join(remainingLiveEvents);
          assert.deepEqual(
            events.map(({ eventId }) => eventId),
            [thirdId, fourthId, exitId],
          );
        }
        const rows = yield* journal.readAfter({
          sequenceExclusive: 0,
          throughSequenceInclusive: 5,
          limit: 5,
        });
        assert.deepEqual(
          rows.map(({ event }) => event.eventId),
          [firstId, secondId, thirdId, fourthId, exitId],
        );
        assert.equal(rows.at(-1)?.event.type, "session.exited");
        yield* Fiber.interrupt(reader);
      }).pipe(
        Effect.ensuring(Deferred.succeed(releaseReader, undefined)),
        Effect.ensuring(Scope.close(scope, Exit.void)),
      );
    }),
);

const liveFallback = makeProviderServiceLayer();
liveFallback.layer("ProviderServiceLive live-fallback settled turns", (it) => {
  it.effect("persists the first binding row as stopped when the turn settles pre-write", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-live-fallback-settled");
      const turnId = asTurnId("turn-live-fallback-settled");

      // The adapter owns a live session but startSession has not persisted a
      // binding row yet (the startup window resolveRoutableSession allows).
      yield* liveFallback.codex.startSession({
        provider: "codex",
        providerInstanceId: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      liveFallback.codex.sendTurn.mockImplementationOnce((input: ProviderSendTurnInput) =>
        Effect.gen(function* () {
          // The terminal runtime event is fully processed before sendTurn
          // returns, so the post-dispatch write takes the settled-turn branch.
          liveFallback.codex.emit({
            type: "turn.completed",
            eventId: asEventId("evt-live-fallback-settled"),
            provider: "codex",
            createdAt: new Date().toISOString(),
            threadId: input.threadId,
            turnId,
            payload: { state: "cancelled" },
          });
          yield* sleep(100);
          return { threadId: input.threadId, turnId };
        }),
      );
      yield* liveFallback.codex.waitForRuntimeSubscribers();

      yield* provider.sendTurn({ threadId, input: "hello" });

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(binding?.status, "stopped");
    }),
  );

  it.effect("retains settlement markers for more than eight overlapping dispatches", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-live-fallback-many-settled");
      let sequence = 0;

      yield* liveFallback.codex.startSession({
        provider: "codex",
        providerInstanceId: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      liveFallback.codex.sendTurn.mockImplementation((input: ProviderSendTurnInput) =>
        Effect.gen(function* () {
          sequence += 1;
          const turnId = asTurnId(`turn-many-settled-${sequence}`);
          liveFallback.codex.emit({
            type: "turn.completed",
            eventId: asEventId(`evt-many-settled-${sequence}`),
            provider: "codex",
            createdAt: new Date().toISOString(),
            threadId: input.threadId,
            turnId,
            payload: { state: "cancelled" },
          });
          yield* sleep(50);
          return { threadId: input.threadId, turnId };
        }),
      );
      yield* liveFallback.codex.waitForRuntimeSubscribers();

      yield* Effect.all(
        Array.from({ length: 12 }, (_, index) =>
          provider.sendTurn({ threadId, input: `turn ${index}` }),
        ),
        { concurrency: "unbounded" },
      );

      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      assert.equal(binding?.status, "stopped");
      const payload = binding?.runtimePayload as Record<string, unknown> | undefined;
      assert.notEqual(payload?.activeTurnId, asTurnId("turn-many-settled-1"));
    }),
  );
});

const targetedChildStop = makeProviderServiceLayer();
targetedChildStop.layer("targeted child transport ownership", (it) => {
  it.effect("stopping a task preserves the shared runtime binding", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("targeted-stop-preserves-runtime");
      Object.assign(targetedChildStop.codex.adapter, { stopTask: () => Effect.void });
      yield* provider.startSession(threadId, {
        threadId,
        provider: "codex",
        runtimeMode: "full-access",
      });
      const before = Option.getOrThrow(yield* directory.getBinding(threadId));
      yield* provider.stopTask({ threadId, taskId: "child" });
      const after = Option.getOrThrow(yield* directory.getBinding(threadId));
      assert.equal(after.lifecycleGeneration, before.lifecycleGeneration);
      assert.notEqual(
        asRuntimePayloadRecord(after.runtimePayload).agentGatewayCredentialRotationRequired,
        true,
      );
      const stops = targetedChildStop.codex.stopSession.mock.calls.length;
      yield* provider.sendTurn({ threadId, input: "continue", attachments: [] });
      assert.equal(targetedChildStop.codex.stopSession.mock.calls.length, stops);
    }),
  );
});

unboundStoppedOpenCodeRouting.layer(
  "ProviderServiceLive unbound OpenCode stopped retention",
  (it) => {
    it.effect("does not route an unbound stopped context through the live-startup fallback", () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const threadId = asThreadId("thread-opencode-stopped-unbound");
        yield* unboundStoppedOpenCodeRouting.openCode.startSession({
          provider: "opencode",
          threadId,
          runtimeMode: "full-access",
        });
        unboundStoppedOpenCodeRouting.openCode.retainStopped(threadId);
        unboundStoppedOpenCodeRouting.openCode.startSession.mockClear();
        unboundStoppedOpenCodeRouting.openCode.sendTurn.mockClear();

        const result = yield* Effect.result(provider.sendTurn({ threadId, input: "recover" }));
        assertFailure(
          result,
          new ProviderValidationError({
            operation: "ProviderService.sendTurn",
            issue: `Cannot route thread '${threadId}' because no persisted provider binding exists.`,
            reason: "runtime-unavailable",
          }),
        );
        assert.equal(unboundStoppedOpenCodeRouting.openCode.startSession.mock.calls.length, 0);
        assert.equal(unboundStoppedOpenCodeRouting.openCode.sendTurn.mock.calls.length, 0);
      }),
    );
  },
);

stoppedOpenCodeRouting.layer("ProviderServiceLive OpenCode stopped retention", (it) => {
  it.effect("PR1160 TASK-06 recovers a stopped-retained OpenCode session for sendTurn", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-opencode-stopped-retained");

      const initial = yield* provider.startSession(threadId, {
        provider: "opencode",
        threadId,
        cwd: "/tmp/opencode-stopped-retained",
        runtimeMode: "full-access",
      });
      stoppedOpenCodeRouting.openCode.retainStopped(threadId);
      stoppedOpenCodeRouting.openCode.startSession.mockClear();
      stoppedOpenCodeRouting.openCode.sendTurn.mockClear();

      yield* provider.sendTurn({ threadId, input: "recover", attachments: [] });

      assert.equal(stoppedOpenCodeRouting.openCode.startSession.mock.calls.length, 1);
      const resumeInput = stoppedOpenCodeRouting.openCode.startSession.mock.calls[0]?.[0];
      assert.deepEqual(resumeInput?.resumeCursor, initial.resumeCursor);
      assert.equal(stoppedOpenCodeRouting.openCode.sendTurn.mock.calls.length, 1);
      assert.equal(yield* stoppedOpenCodeRouting.openCode.hasSession(threadId), true);
    }),
  );

  it.effect(
    "PR1160 TASK-06 fails explicitly when a stopped-retained OpenCode session has no resume state",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-opencode-stopped-no-resume");

        yield* stoppedOpenCodeRouting.openCode.startSession({
          provider: "opencode",
          threadId,
          runtimeMode: "full-access",
        });
        stoppedOpenCodeRouting.openCode.retainStopped(threadId);
        yield* directory.upsert({ threadId, provider: "opencode" });
        stoppedOpenCodeRouting.openCode.startSession.mockClear();
        stoppedOpenCodeRouting.openCode.sendTurn.mockClear();

        const result = yield* Effect.result(
          provider.sendTurn({ threadId, input: "recover", attachments: [] }),
        );
        assertFailure(
          result,
          new ProviderValidationError({
            operation: "ProviderService.sendTurn",
            issue: `Cannot recover thread '${threadId}' because no provider resume state is persisted.`,
          }),
        );
        assert.equal(stoppedOpenCodeRouting.openCode.startSession.mock.calls.length, 0);
        assert.equal(stoppedOpenCodeRouting.openCode.sendTurn.mock.calls.length, 0);
      }),
  );

  it.effect(
    "PR1160 TASK-07 rejects inactive control-plane calls for a stopped-retained OpenCode session",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const threadId = asThreadId("thread-opencode-stopped-control-plane");

        yield* provider.startSession(threadId, {
          provider: "opencode",
          threadId,
          runtimeMode: "full-access",
        });
        stoppedOpenCodeRouting.openCode.retainStopped(threadId);

        const interruptResult = yield* Effect.result(provider.interruptTurn({ threadId }));
        assertFailure(
          interruptResult,
          new ProviderValidationError({
            operation: "ProviderService.interruptTurn",
            issue: `Cannot interrupt thread '${threadId}' because its provider runtime is not active.`,
          }),
        );

        const approvalResult = yield* Effect.result(
          provider.respondToRequest({
            threadId,
            requestId: asRequestId("opencode-stopped-approval"),
            decision: "accept",
          }),
        );
        assertFailure(
          approvalResult,
          new ProviderValidationError({
            operation: "ProviderService.respondToRequest",
            issue:
              "Cannot respond to request 'opencode-stopped-approval' because the provider runtime is not active.",
            reason: "runtime-unavailable",
          }),
        );
        assert.equal(stoppedOpenCodeRouting.openCode.interruptTurn.mock.calls.length, 0);
        assert.equal(stoppedOpenCodeRouting.openCode.respondToRequest.mock.calls.length, 0);
      }),
  );
});

stoppedOpenCodeDisabledRouting.layer("ProviderServiceLive OpenCode disabled provider", (it) => {
  it.effect(
    "PR1160 TASK-06 rejects recovery of a stopped-retained OpenCode session while disabled",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const directory = yield* ProviderSessionDirectory;
        const threadId = asThreadId("thread-opencode-stopped-disabled");

        yield* stoppedOpenCodeDisabledRouting.openCode.startSession({
          provider: "opencode",
          threadId,
          runtimeMode: "full-access",
        });
        stoppedOpenCodeDisabledRouting.openCode.retainStopped(threadId);
        yield* directory.upsert({
          threadId,
          provider: "opencode",
          resumeCursor: { opaque: "resume-disabled-opencode" },
          runtimeMode: "full-access",
        });
        stoppedOpenCodeDisabledRouting.openCode.startSession.mockClear();
        stoppedOpenCodeDisabledRouting.openCode.sendTurn.mockClear();

        const result = yield* Effect.result(
          provider.sendTurn({ threadId, input: "recover", attachments: [] }),
        );
        assert.equal(result._tag, "Failure");
        if (result._tag !== "Failure") return;
        assert.equal(result.failure._tag, "ProviderValidationError");
        assert.equal(result.failure.message.includes("disabled"), true);
        assert.equal(stoppedOpenCodeDisabledRouting.openCode.startSession.mock.calls.length, 0);
        assert.equal(stoppedOpenCodeDisabledRouting.openCode.sendTurn.mock.calls.length, 0);
      }),
  );
});

const claudeIdleStopFence = makeProviderServiceLayer();
claudeIdleStopFence.layer("ProviderServiceLive conditional Claude idle Stop fence", (it) => {
  it.effect("holds a new send through idle teardown and durable Stop retirement", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const repository = yield* ProviderSessionRuntimeRepository;
      const threadId = asThreadId("thread-claude-idle-stop-fence-send");
      const controlRequestId = "event:claude-idle-stop-fence-send";
      const teardownEntered = yield* Deferred.make<void>();
      const releaseTeardown = yield* Deferred.make<void>();
      const retirementEntered = yield* Deferred.make<void>();
      const releaseRetirement = yield* Deferred.make<void>();
      const sendAttempted = yield* Deferred.make<void>();
      const claude = claudeIdleStopFence.claude;
      yield* provider.startSession(threadId, {
        threadId,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      const before = Option.getOrThrow(yield* directory.getBinding(threadId));
      assert.equal(observed.session?.status, "ready");
      assert.isUndefined(observed.session?.activeTurnId);
      assert.isNull(asRuntimePayloadRecord(before.runtimePayload).activeTurnId);
      const starts = claude.startSession.mock.calls.length;
      const sends = claude.sendTurn.mock.calls.length;
      const stop = claude.stopSession.getMockImplementation()!;
      claude.stopSession.mockImplementationOnce((id) =>
        Deferred.succeed(teardownEntered, undefined).pipe(
          Effect.andThen(Deferred.await(releaseTeardown)),
          Effect.andThen(stop(id)),
        ),
      );
      let retirementCommitted = false;
      const write = repository.upsert;
      const writeSpy = vi.spyOn(repository, "upsert").mockImplementation((row) => {
        const receipt = asRuntimePayloadRecord(
          asRuntimePayloadRecord(row.runtimePayload).providerStopControlReceipt,
        );
        if (
          row.threadId === threadId &&
          receipt.controlRequestId === controlRequestId &&
          receipt.retiredLifecycleGeneration !== undefined
        ) {
          return Deferred.succeed(retirementEntered, undefined).pipe(
            Effect.andThen(Deferred.await(releaseRetirement)),
            Effect.andThen(write(row)),
            Effect.tap(() =>
              Effect.sync(() => {
                retirementCommitted = true;
              }),
            ),
          );
        }
        return write(row);
      });
      const send = claude.sendTurn.getMockImplementation()!;
      claude.sendTurn.mockImplementationOnce((input) =>
        Effect.gen(function* () {
          assert.isTrue(retirementCommitted, "new dispatch requires persisted retirement");
          return yield* send(input);
        }),
      );
      yield* Effect.gen(function* () {
        const stopping = yield* provider.stopRuntimeSession!({
          threadId,
          onlyIfNoActiveTurn: true,
          expectedLifecycleGeneration: observed.lifecycleGeneration,
          controlRequestId,
        }).pipe(Effect.forkChild);
        yield* Deferred.await(teardownEntered);
        const next = yield* Deferred.succeed(sendAttempted, undefined).pipe(
          Effect.andThen(provider.sendTurn({ threadId, input: "turn B", attachments: [] })),
          Effect.forkChild,
        );
        yield* Deferred.await(sendAttempted);
        yield* Effect.yieldNow;
        assert.isUndefined(next.pollUnsafe());
        assert.equal(claude.sendTurn.mock.calls.length, sends);
        assert.equal(claude.startSession.mock.calls.length, starts);
        const pending = asRuntimePayloadRecord(
          asRuntimePayloadRecord(
            Option.getOrThrow(yield* directory.getBinding(threadId)).runtimePayload,
          ).providerStopControlReceipt,
        );
        assert.equal(pending.controlRequestId, controlRequestId);
        assert.isUndefined(pending.retiredLifecycleGeneration);

        yield* Deferred.succeed(releaseTeardown, undefined);
        yield* Deferred.await(retirementEntered);
        yield* Effect.yieldNow;
        assert.isFalse(yield* claude.hasSession(threadId));
        assert.isUndefined(next.pollUnsafe());
        assert.equal(claude.sendTurn.mock.calls.length, sends);
        assert.equal(claude.startSession.mock.calls.length, starts);
        assert.isFalse(retirementCommitted);

        yield* Deferred.succeed(releaseRetirement, undefined);
        yield* Fiber.join(stopping);
        const sent = yield* Fiber.join(next);
        assert.isTrue(retirementCommitted);
        assert.equal(claude.startSession.mock.calls.length, starts + 1);
        assert.equal(claude.sendTurn.mock.calls.length, sends + 1);
        assert.deepEqual(
          claude.startSession.mock.calls.at(-1)?.[0].resumeCursor,
          before.resumeCursor,
        );
        assert.isTrue(yield* claude.hasSession(threadId));
        const current = Option.getOrThrow(yield* directory.getBinding(threadId));
        assert.notEqual(current.lifecycleGeneration, observed.lifecycleGeneration);
        assert.equal(asRuntimePayloadRecord(current.runtimePayload).activeTurnId, sent.turnId);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* Deferred.succeed(releaseTeardown, undefined);
            yield* Deferred.succeed(releaseRetirement, undefined);
            writeSpy.mockRestore();
          }),
        ),
      );
      yield* provider.stopSession({ threadId });
    }),
  );

  it.effect("rejects idle Stop while a send is in flight but the adapter still reports ready", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const directory = yield* ProviderSessionDirectory;
      const threadId = asThreadId("thread-claude-idle-stop-inflight-send");
      const controlRequestId = "event:claude-idle-stop-inflight-send";
      const dispatchEntered = yield* Deferred.make<void>();
      const releaseDispatch = yield* Deferred.make<void>();
      const claude = claudeIdleStopFence.claude;
      yield* provider.startSession(threadId, {
        threadId,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      const observed = yield* provider.getRuntimeSessionStopTarget!({ threadId });
      const send = claude.sendTurn.getMockImplementation()!;
      claude.sendTurn.mockImplementationOnce((input) =>
        Deferred.succeed(dispatchEntered, undefined).pipe(
          Effect.andThen(Deferred.await(releaseDispatch)),
          Effect.andThen(send(input)),
        ),
      );
      yield* Effect.gen(function* () {
        const sending = yield* provider
          .sendTurn({ threadId, input: "turn B", attachments: [] })
          .pipe(Effect.forkChild);
        yield* Deferred.await(dispatchEntered);
        const before = Option.getOrThrow(yield* directory.getBinding(threadId));
        const current = yield* provider.getRuntimeSessionStopTarget!({ threadId });
        assert.equal(current.lifecycleGeneration, observed.lifecycleGeneration);
        assert.equal(current.session?.status, "ready");
        assert.isUndefined(current.session?.activeTurnId);
        assert.isNull(asRuntimePayloadRecord(before.runtimePayload).activeTurnId);
        assert.isUndefined(current.stopControlReceipt);
        const stops = claude.stopSession.mock.calls.length;
        const starts = claude.startSession.mock.calls.length;
        const stopped = yield* provider.stopRuntimeSession!({
          threadId,
          onlyIfNoActiveTurn: true,
          expectedLifecycleGeneration: observed.lifecycleGeneration,
          controlRequestId,
        }).pipe(Effect.result);
        assert.equal(stopped._tag, "Failure");
        if (stopped._tag === "Failure") {
          assert.equal(stopped.failure._tag, "ProviderValidationError");
          if (stopped.failure._tag === "ProviderValidationError") {
            assert.equal(stopped.failure.operation, "ProviderService.stopRuntimeSession");
            assert.equal(stopped.failure.reason, "stale-interaction");
          }
        }
        assert.equal(claude.stopSession.mock.calls.length, stops);
        assert.deepEqual(Option.getOrThrow(yield* directory.getBinding(threadId)), before);
        assert.isUndefined(
          (yield* provider.getRuntimeSessionStopTarget!({ threadId })).stopControlReceipt,
        );
        assert.isTrue(yield* claude.hasSession(threadId));
        assert.isUndefined(sending.pollUnsafe());
        yield* Deferred.succeed(releaseDispatch, undefined);
        const sent = yield* Fiber.join(sending);
        const settled = Option.getOrThrow(yield* directory.getBinding(threadId));
        assert.equal(settled.lifecycleGeneration, observed.lifecycleGeneration);
        assert.equal(asRuntimePayloadRecord(settled.runtimePayload).activeTurnId, sent.turnId);
        assert.equal(claude.startSession.mock.calls.length, starts);
        assert.equal(claude.stopSession.mock.calls.length, stops);
        assert.isTrue(yield* claude.hasSession(threadId));
        assert.isUndefined(
          (yield* provider.getRuntimeSessionStopTarget!({ threadId })).stopControlReceipt,
        );
      }).pipe(Effect.ensuring(Deferred.succeed(releaseDispatch, undefined)));
      yield* provider.stopSession({ threadId });
    }),
  );
});

const idleLruCap = makeProviderServiceLayer({
  runtimeIdleStopMs: 60_000,
  maxIdleRuntimes: 2,
});
idleLruCap.layer("ProviderServiceLive idle LRU runtime cap", (it) => {
  it.effect(
    "hibernates oldest idle resumable provider runtimes beyond cap and seamlessly resumes on next turn",
    () =>
      Effect.gen(function* () {
        const provider = yield* ProviderService;
        const oldestThread = asThreadId("thread-lru-1");
        const middleThread = asThreadId("thread-lru-2");
        const newestThread = asThreadId("thread-lru-3");

        for (const threadId of [oldestThread, middleThread, newestThread]) {
          yield* provider.startSession(threadId, {
            provider: "codex",
            threadId,
            runtimeMode: "full-access",
          });
          yield* idleLruCap.codex.waitForRuntimeSubscribers();
          idleLruCap.codex.updateSession(threadId, (session) => ({
            ...session,
            resumeCursor: { resume: `cursor-${threadId}` },
          }));
          idleLruCap.codex.emit({
            type: "turn.completed",
            eventId: asEventId(`lru-complete-${threadId}`),
            provider: "codex",
            createdAt: new Date().toISOString(),
            threadId,
            turnId: asTurnId(`turn-${threadId}`),
            payload: { state: "completed" },
          });
        }

        // Stop the oldest idle session promptly and leave the two newer sessions warm.
        yield* waitUntilEffect(
          () => idleLruCap.codex.adapter.hasSession(oldestThread).pipe(Effect.map((has) => !has)),
          1_000,
          10,
          "oldest idle provider runtime hibernated",
        );
        assert.isTrue(yield* idleLruCap.codex.adapter.hasSession(middleThread));
        assert.isTrue(yield* idleLruCap.codex.adapter.hasSession(newestThread));

        // Sending a turn to the hibernated thread transparently recovers it.
        const resumed = yield* provider.sendTurn({
          threadId: oldestThread,
          input: "resume after hibernate",
          attachments: [],
        });
        assert.isDefined(resumed.turnId);
        assert.isTrue(yield* idleLruCap.codex.adapter.hasSession(oldestThread));

        for (const threadId of [oldestThread, middleThread, newestThread]) {
          yield* provider.stopSession({ threadId }).pipe(Effect.ignore);
        }
      }),
  );

  it.effect("never evicts a running background thread when other threads become idle", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const runningThread = asThreadId("thread-lru-running");
      const idleA = asThreadId("thread-lru-idle-a");
      const idleB = asThreadId("thread-lru-idle-b");
      const idleC = asThreadId("thread-lru-idle-c");

      yield* provider.startSession(runningThread, {
        provider: "codex",
        threadId: runningThread,
        runtimeMode: "full-access",
      });
      yield* idleLruCap.codex.waitForRuntimeSubscribers();
      const activeTurn = yield* provider.sendTurn({
        threadId: runningThread,
        input: "keep running",
        attachments: [],
      });
      idleLruCap.codex.emit({
        type: "turn.started",
        eventId: asEventId("lru-running-started"),
        provider: "codex",
        createdAt: new Date().toISOString(),
        threadId: runningThread,
        turnId: activeTurn.turnId,
        payload: {},
      });

      for (const threadId of [idleA, idleB, idleC]) {
        yield* provider.startSession(threadId, {
          provider: "codex",
          threadId,
          runtimeMode: "full-access",
        });
        idleLruCap.codex.updateSession(threadId, (session) => ({
          ...session,
          resumeCursor: { resume: `cursor-${threadId}` },
        }));
        idleLruCap.codex.emit({
          type: "turn.completed",
          eventId: asEventId(`lru-bg-complete-${threadId}`),
          provider: "codex",
          createdAt: new Date().toISOString(),
          threadId,
          turnId: asTurnId(`turn-${threadId}`),
          payload: { state: "completed" },
        });
      }

      // idleA is hibernated by LRU, while the running background thread stays live.
      yield* waitUntilEffect(
        () => idleLruCap.codex.adapter.hasSession(idleA).pipe(Effect.map((has) => !has)),
        1_000,
        10,
        "idleA hibernated while running thread untouched",
      );
      assert.isTrue(yield* idleLruCap.codex.adapter.hasSession(runningThread));

      for (const threadId of [runningThread, idleA, idleB, idleC]) {
        yield* provider.stopSession({ threadId }).pipe(Effect.ignore);
      }
    }),
  );
});

const idleLruStartupGrace = makeProviderServiceLayer({
  runtimeIdleStopMs: 60_000,
  maxIdleRuntimes: 2,
  runtimeIdleStartupGraceMs: 1_000,
});
idleLruStartupGrace.layer("ProviderServiceLive idle LRU startup grace", (it) => {
  const startFresh = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* idleLruStartupGrace.codex.waitForRuntimeSubscribers();
      idleLruStartupGrace.codex.updateSession(threadId, (session) => ({
        ...session,
        resumeCursor: { resume: `cursor-${threadId}` },
      }));
      idleLruStartupGrace.codex.emit({
        type: "session.started",
        eventId: asEventId(`grace-started-${threadId}`),
        provider: "codex",
        createdAt: new Date().toISOString(),
        threadId,
        payload: {},
      });
    });

  it.effect("keeps freshly started runtimes warm until their first turn arrives", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      // A coordinator creates three threads at once: each runtime starts
      // idle-ready a moment before its first turn is sent.
      const threads = ["thread-grace-1", "thread-grace-2", "thread-grace-3"].map(asThreadId);
      for (const threadId of threads) yield* startFresh(threadId);

      yield* sleep(250);
      for (const threadId of threads) {
        assert.isTrue(yield* idleLruStartupGrace.codex.adapter.hasSession(threadId));
      }

      for (const threadId of threads) {
        yield* provider.stopSession({ threadId }).pipe(Effect.ignore);
      }
    }),
  );

  it.effect("still enforces the cap once the startup grace expires", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threads = ["thread-grace-a", "thread-grace-b", "thread-grace-c"].map(asThreadId);
      for (const threadId of threads) yield* startFresh(threadId);

      yield* waitUntilEffect(
        () =>
          idleLruStartupGrace.codex.adapter.hasSession(threads[0]!).pipe(Effect.map((has) => !has)),
        3_000,
        10,
        "oldest fresh runtime hibernated after the startup grace",
      );
      assert.isTrue(yield* idleLruStartupGrace.codex.adapter.hasSession(threads[1]!));
      assert.isTrue(yield* idleLruStartupGrace.codex.adapter.hasSession(threads[2]!));

      for (const threadId of threads) {
        yield* provider.stopSession({ threadId }).pipe(Effect.ignore);
      }
    }),
  );

  it.effect("evicts an idle runtime that already ran a turn before a fresh one", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const usedThread = asThreadId("thread-grace-used");
      yield* startFresh(usedThread);
      idleLruStartupGrace.codex.emit({
        type: "turn.completed",
        eventId: asEventId("grace-used-complete"),
        provider: "codex",
        createdAt: new Date().toISOString(),
        threadId: usedThread,
        turnId: asTurnId("turn-grace-used"),
        payload: { state: "completed" },
      });
      const freshThreads = ["thread-grace-x", "thread-grace-y"].map(asThreadId);
      for (const threadId of freshThreads) yield* startFresh(threadId);

      yield* waitUntilEffect(
        () =>
          idleLruStartupGrace.codex.adapter.hasSession(usedThread).pipe(Effect.map((has) => !has)),
        500,
        10,
        "used idle runtime hibernated before the startup grace expires",
      );
      for (const threadId of freshThreads) {
        assert.isTrue(yield* idleLruStartupGrace.codex.adapter.hasSession(threadId));
      }

      for (const threadId of [usedThread, ...freshThreads]) {
        yield* provider.stopSession({ threadId }).pipe(Effect.ignore);
      }
    }),
  );
});

const idleLruZero = makeProviderServiceLayer({
  runtimeIdleStopMs: 60_000,
  maxIdleRuntimes: 0,
});
idleLruZero.layer("ProviderServiceLive idle LRU cap zero", (it) => {
  it.effect("immediately hibernates a newly idle resumable runtime when maxIdleRuntimes is 0", () =>
    Effect.gen(function* () {
      const provider = yield* ProviderService;
      const threadId = asThreadId("thread-lru-zero");

      yield* provider.startSession(threadId, {
        provider: "codex",
        threadId,
        runtimeMode: "full-access",
      });
      yield* idleLruZero.codex.waitForRuntimeSubscribers();
      idleLruZero.codex.updateSession(threadId, (session) => ({
        ...session,
        resumeCursor: { resume: "cursor-zero" },
      }));
      idleLruZero.codex.emit({
        type: "turn.completed",
        eventId: asEventId("lru-zero-complete"),
        provider: "codex",
        createdAt: new Date().toISOString(),
        threadId,
        turnId: asTurnId("turn-zero"),
        payload: { state: "completed" },
      });

      yield* waitUntilEffect(
        () => idleLruZero.codex.adapter.hasSession(threadId).pipe(Effect.map((has) => !has)),
        1_000,
        10,
        "newly idle runtime hibernated when maxIdleRuntimes is 0",
      );
      yield* provider.stopSession({ threadId }).pipe(Effect.ignore);
    }),
  );
});
