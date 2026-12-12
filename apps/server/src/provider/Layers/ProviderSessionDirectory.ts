import {
  ProviderDriverKind,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
  type ThreadId,
} from "@synara/contracts";
import { Effect, Layer, Option, Schema } from "effect";

import {
  ProviderSessionRuntimeRepository,
  type ProviderSessionRuntime,
} from "../../persistence/Services/ProviderSessionRuntime.ts";
import { ProviderSessionDirectoryPersistenceError, ProviderValidationError } from "../Errors.ts";
import {
  PROVIDER_RESTORE_PROFILE_FINGERPRINT,
  PROVIDER_BINDING_RESTORED_WHILE_ACTIVE,
  ProviderSessionDirectory,
  type ProviderRuntimeBinding,
  type ProviderSessionDirectoryShape,
} from "../Services/ProviderSessionDirectory.ts";

function toPersistenceError(operation: string) {
  return (cause: unknown) =>
    new ProviderSessionDirectoryPersistenceError({
      operation,
      detail: `Failed to execute ${operation}.`,
      cause,
    });
}

function decodeProviderDriverKind(
  providerName: string,
  operation: string,
): Effect.Effect<ProviderDriverKind, ProviderSessionDirectoryPersistenceError> {
  if (Schema.is(ProviderDriverKind)(providerName)) {
    return Effect.succeed(providerName);
  }
  return Effect.fail(
    new ProviderSessionDirectoryPersistenceError({
      operation,
      detail: `Invalid persisted provider driver '${providerName}'.`,
    }),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const CLEARABLE_RUNTIME_PAYLOAD_KEYS = new Set([
  "continuationIdentity",
  "continuationResetRequested",
  "providerOptions",
  "providerOptionsCredentialsFingerprint",
]);

function mergeRuntimePayload(
  existing: unknown | null,
  next: unknown | null | undefined,
): unknown | null {
  if (next === undefined) {
    return existing ?? null;
  }
  if (isRecord(existing) && isRecord(next)) {
    const merged: Record<string, unknown> = { ...existing };
    for (const [key, value] of Object.entries(next)) {
      if (value === null && CLEARABLE_RUNTIME_PAYLOAD_KEYS.has(key)) {
        delete merged[key];
        continue;
      }
      merged[key] = value;
    }
    return merged;
  }
  return next;
}

function readProviderInstanceId(
  provider: ProviderDriverKind,
  runtimePayload: unknown | null | undefined,
): ProviderInstanceId {
  if (!isRecord(runtimePayload)) {
    return provider;
  }
  const rawProviderInstanceId =
    "providerInstanceId" in runtimePayload ? runtimePayload.providerInstanceId : undefined;
  if (Schema.is(ProviderInstanceId)(rawProviderInstanceId)) {
    return rawProviderInstanceId;
  }
  const rawModelSelection =
    "modelSelection" in runtimePayload ? runtimePayload.modelSelection : undefined;
  if (isRecord(rawModelSelection) && Schema.is(ProviderInstanceId)(rawModelSelection.instanceId)) {
    return rawModelSelection.instanceId;
  }
  return defaultInstanceIdForDriver(provider);
}

const makeProviderSessionDirectory = Effect.gen(function* () {
  const repository = yield* ProviderSessionRuntimeRepository;
  const committedActiveBindings = new Map<ThreadId, ProviderSessionRuntime>();

  const getBinding = (threadId: ThreadId) =>
    repository.getByThreadId({ threadId }).pipe(
      Effect.mapError(toPersistenceError("ProviderSessionDirectory.getBinding:getByThreadId")),
      Effect.flatMap((runtime) =>
        Option.match(runtime, {
          onNone: () => Effect.succeed(Option.none<ProviderRuntimeBinding>()),
          onSome: (value) =>
            decodeProviderDriverKind(
              value.providerName,
              "ProviderSessionDirectory.getBinding",
            ).pipe(
              Effect.map((provider) =>
                Option.some({
                  threadId: value.threadId,
                  provider,
                  providerInstanceId:
                    value.providerInstanceId ??
                    readProviderInstanceId(provider, value.runtimePayload),
                  adapterKey: value.adapterKey,
                  runtimeMode: value.runtimeMode,
                  status: value.status,
                  lifecycleGeneration: value.lifecycleGeneration,
                  lastSeenAt: value.lastSeenAt,
                  resumeCursor: value.resumeCursor,
                  runtimePayload: value.runtimePayload,
                }),
              ),
              // A binding for a provider that no longer exists behaves like no
              // binding at all: the thread starts a fresh session instead of the
              // whole lookup failing.
              Effect.catchTag("ProviderSessionDirectoryPersistenceError", (error) =>
                Effect.logDebug("provider session directory ignored unknown persisted provider", {
                  threadId: value.threadId,
                  providerName: value.providerName,
                  detail: error.detail,
                }).pipe(Effect.as(Option.none<ProviderRuntimeBinding>())),
              ),
            ),
        }),
      ),
    );

  const upsert: ProviderSessionDirectoryShape["upsert"] = Effect.fn(function* (binding) {
    committedActiveBindings.delete(binding.threadId);
    const existing = yield* repository
      .getByThreadId({ threadId: binding.threadId })
      .pipe(Effect.mapError(toPersistenceError("ProviderSessionDirectory.upsert:getByThreadId")));

    const existingRuntime = Option.getOrUndefined(existing);
    const resolvedThreadId = binding.threadId ?? existingRuntime?.threadId;
    if (!resolvedThreadId) {
      return yield* new ProviderValidationError({
        operation: "ProviderSessionDirectory.upsert",
        issue: "threadId must be a non-empty string.",
      });
    }

    const now = new Date().toISOString();
    const providerChanged =
      existingRuntime !== undefined && existingRuntime.providerName !== binding.provider;
    const compatibleRuntime = providerChanged ? undefined : existingRuntime;
    const previousProviderInstanceId =
      compatibleRuntime?.providerInstanceId ??
      readProviderInstanceId(binding.provider, compatibleRuntime?.runtimePayload);
    const providerInstanceId = binding.providerInstanceId ?? previousProviderInstanceId;
    const providerInstanceChanged =
      compatibleRuntime !== undefined && previousProviderInstanceId !== providerInstanceId;
    const runtime: ProviderSessionRuntime = {
      threadId: resolvedThreadId,
      providerName: binding.provider,
      providerInstanceId,
      adapterKey:
        binding.adapterKey ??
        (providerChanged ? binding.provider : (existingRuntime?.adapterKey ?? binding.provider)),
      runtimeMode: binding.runtimeMode ?? existingRuntime?.runtimeMode ?? "full-access",
      status: binding.status ?? compatibleRuntime?.status ?? "running",
      lifecycleGeneration:
        binding.lifecycleGeneration ?? compatibleRuntime?.lifecycleGeneration ?? "legacy",
      lastSeenAt: now,
      resumeCursor:
        binding.resumeCursor !== undefined
          ? binding.resumeCursor
          : providerInstanceChanged
            ? null
            : (compatibleRuntime?.resumeCursor ?? null),
      runtimePayload: mergeRuntimePayload(
        compatibleRuntime?.runtimePayload ??
          (isRecord(existingRuntime?.runtimePayload) &&
          existingRuntime.runtimePayload.providerStopControlReceipt !== undefined
            ? {
                providerStopControlReceipt:
                  existingRuntime.runtimePayload.providerStopControlReceipt,
              }
            : null),
        mergeRuntimePayload(binding.runtimePayload ?? null, { providerInstanceId }),
      ),
    };
    yield* repository
      .upsert(runtime)
      .pipe(Effect.mapError(toPersistenceError("ProviderSessionDirectory.upsert:upsert")));
    if (
      runtime.status === "running" &&
      runtime.lifecycleGeneration !== "legacy" &&
      isRecord(runtime.runtimePayload) &&
      typeof runtime.runtimePayload[PROVIDER_RESTORE_PROFILE_FINGERPRINT] === "string" &&
      typeof runtime.runtimePayload.activeTurnId === "string" &&
      runtime.runtimePayload.activeTurnId.trim() !== ""
    ) {
      // Retain the committed durable form, independently of mutable adapter objects.
      const committed = JSON.parse(JSON.stringify(runtime)) as ProviderSessionRuntime;
      committedActiveBindings.set(runtime.threadId, committed);
    }
  });

  const restoreMissingActiveBinding: NonNullable<
    ProviderSessionDirectoryShape["restoreMissingActiveBinding"]
  > = (owner) =>
    Effect.suspend(() => {
      const runtime = committedActiveBindings.get(owner.threadId);
      if (
        !runtime ||
        runtime.providerName !== owner.provider ||
        runtime.providerInstanceId !== owner.providerInstanceId ||
        runtime.runtimeMode !== owner.runtimeMode ||
        runtime.lifecycleGeneration !== owner.lifecycleGeneration ||
        !isRecord(runtime.runtimePayload) ||
        runtime.runtimePayload[PROVIDER_RESTORE_PROFILE_FINGERPRINT] !== owner.profileFingerprint ||
        runtime.runtimePayload.activeTurnId !== owner.turnId
      ) {
        return Effect.succeed(false);
      }
      return (
        repository
          .restoreIfAbsent?.({
            ...runtime,
            runtimePayload: {
              ...runtime.runtimePayload,
              [PROVIDER_BINDING_RESTORED_WHILE_ACTIVE]: true,
            },
          })
          .pipe(
            Effect.mapError(
              toPersistenceError("ProviderSessionDirectory.restoreMissingActiveBinding"),
            ),
          ) ?? Effect.succeed(false)
      );
    });

  const getProvider: ProviderSessionDirectoryShape["getProvider"] = (threadId) =>
    getBinding(threadId).pipe(
      Effect.flatMap((binding) =>
        Option.match(binding, {
          onSome: (value) => Effect.succeed(value.provider),
          onNone: () =>
            Effect.fail(
              new ProviderSessionDirectoryPersistenceError({
                operation: "ProviderSessionDirectory.getProvider",
                detail: `No persisted provider binding found for thread '${threadId}'.`,
              }),
            ),
        }),
      ),
    );

  const remove: ProviderSessionDirectoryShape["remove"] = (threadId) =>
    Effect.sync(() => committedActiveBindings.delete(threadId)).pipe(
      Effect.andThen(repository.deleteByThreadId({ threadId })),
      Effect.mapError(toPersistenceError("ProviderSessionDirectory.remove:deleteByThreadId")),
    );

  const listThreadIds: ProviderSessionDirectoryShape["listThreadIds"] = () =>
    repository.list().pipe(
      Effect.mapError(toPersistenceError("ProviderSessionDirectory.listThreadIds:list")),
      Effect.map((rows) => rows.map((row) => row.threadId)),
    );

  const listBindings: ProviderSessionDirectoryShape["listBindings"] = () =>
    repository.list().pipe(
      Effect.mapError(toPersistenceError("ProviderSessionDirectory.listBindings:list")),
      Effect.flatMap(
        Effect.forEach((row) =>
          decodeProviderDriverKind(row.providerName, "ProviderSessionDirectory.listBindings").pipe(
            Effect.map((provider) =>
              Option.some({
                threadId: row.threadId,
                provider,
                providerInstanceId:
                  row.providerInstanceId ?? readProviderInstanceId(provider, row.runtimePayload),
                adapterKey: row.adapterKey,
                runtimeMode: row.runtimeMode,
                status: row.status,
                lifecycleGeneration: row.lifecycleGeneration,
                lastSeenAt: row.lastSeenAt,
                resumeCursor: row.resumeCursor,
                runtimePayload: row.runtimePayload,
              }),
            ),
            Effect.catchTag("ProviderSessionDirectoryPersistenceError", (error) =>
              Effect.logDebug(
                "provider session directory skipped invalid persisted provider driver",
                {
                  threadId: row.threadId,
                  providerName: row.providerName,
                  detail: error.detail,
                },
              ).pipe(Effect.as(Option.none<ProviderRuntimeBinding>())),
            ),
          ),
        ),
      ),
      Effect.map((bindings) => bindings.filter(Option.isSome).map((binding) => binding.value)),
    );

  return {
    upsert,
    getProvider,
    getBinding,
    restoreMissingActiveBinding,
    remove,
    listThreadIds,
    listBindings,
  } satisfies ProviderSessionDirectoryShape;
});

export const ProviderSessionDirectoryLive = Layer.effect(
  ProviderSessionDirectory,
  makeProviderSessionDirectory,
);
