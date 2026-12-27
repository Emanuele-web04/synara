import {
  defaultInstanceIdForDriver,
  EventId,
  ProviderCompactThreadInput,
  ProviderForkThreadInput,
  ModelSelection,
  RuntimeMode,
  TrimmedNonEmptyString,
  NonNegativeInt,
  ThreadId,
  ProviderInterruptTurnInput,
  ProviderStopTaskInput,
  ProviderBackgroundTaskInput,
  ProviderSteerSubagentInput,
  ProviderRespondToRequestInput,
  ProviderRespondToUserInputInput,
  ProviderSendTurnInput,
  ProviderStartReviewInput,
  ProviderSteerTurnInput,
  ProviderSessionStartInput,
  ProviderStopSessionInput,
  ProviderStartOptions,
  ProviderKind,
  TurnId,
  ProviderInstanceId,
  type ProviderRuntimeEvent,
  type ProviderSession,
} from "@synara/contracts";
import { reportReliabilityIssue } from "../../reliability";
import {
  mergeProviderStartOptions,
  providerStartOptionsFromInstance,
  type ResolvedProviderInstance,
  resolveModelSelectionInstanceId,
  resolveProviderInstance,
} from "@synara/shared/providerInstances";
import {
  providerSupportsAutoRuntimeMode,
  unsupportedAutoRuntimeModeMessage,
} from "@synara/shared/runtimeMode";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  PubSub,
  Schema,
  SchemaIssue,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { nonEmptyTrimmed } from "@synara/shared/text";
import { computerApprovalGate } from "../../computer/ComputerApprovalGate.ts";

import {
  type ProviderAdapterError,
  type ProviderServiceError,
  ProviderAdapterProcessError,
  ProviderUnsupportedError,
  ProviderValidationError,
} from "../Errors.ts";
import type {
  ProviderAdapterShape,
  ProviderInteractiveChat,
  ProviderTurnDispatchOptions,
} from "../Services/ProviderAdapter.ts";
import { ProviderAdapterRegistry } from "../Services/ProviderAdapterRegistry.ts";
import {
  ProviderService,
  type ProviderServiceShape,
  type ProviderRuntimeStopControlReceipt,
  type ProviderRuntimeSessionStopTarget,
} from "../Services/ProviderService.ts";
import {
  ProviderSessionDirectory,
  type ProviderRuntimeBinding,
  type ProviderSessionDirectoryWriteError,
} from "../Services/ProviderSessionDirectory.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "./EventNdjsonLogger.ts";
import { PersistenceDecodeError } from "../../persistence/Errors.ts";
import {
  ProviderRuntimeEventRepository,
  type PersistedProviderRuntimeEvent,
} from "../../persistence/Services/ProviderRuntimeEvents.ts";
import {
  classifyTerminalTurnApplicability,
  isStartedTurnApplicable,
} from "../terminalTurnApplicability.ts";
import { makeProviderLifecycleCoordinator } from "../providerLifecycleCoordinator.ts";
import { makeKeyedLock } from "../keyedLock.ts";
import { carryProviderAttachmentPaths } from "../providerAttachmentPaths.ts";
import {
  observeProviderStartup,
  ProviderStartupLifecycle,
  startupPhaseDurations,
} from "../providerStartupLifecycle.ts";
import { settleConcurrentTeardowns } from "../settleConcurrentTeardowns.ts";
import {
  makeProviderRuntimeEventPumpHealthRegistry,
  runProviderRuntimeEventPump,
} from "../providerRuntimeEventPump.ts";
import {
  AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED,
  AGENT_GATEWAY_TURN_AUTHORITY_RETIRED,
} from "../../agentGateway/sessionLease.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ServerSecretStore } from "../../auth/Services/ServerSecretStore.ts";
import {
  codexSharedContinuationGeneration,
  codexSharedContinuationIdentityIsSafeMigration,
  parseCodexSharedContinuationIdentity,
  prepareProviderContinuationIdentity,
  prepareProviderContinuationIdentityForExplicitResume,
  prepareProviderContinuationIdentityForImport,
  providerContinuationIdentity,
} from "../continuationIdentity.ts";
import { parseDevinResumeCursor } from "../devinResumeCursor.ts";

// Devin and Grok report a cursor they cannot reload faithfully (missing native
// state, or created for other process-start model flags) as resume-state-unavailable.
const isStaleNativeSessionLoadError = (
  provider: ProviderKind,
  error: ProviderAdapterError,
): error is ProviderAdapterProcessError =>
  (provider === "devin" || provider === "grok") &&
  error instanceof ProviderAdapterProcessError &&
  error.reason === "resume-state-unavailable";

export interface ProviderServiceLiveOptions {
  readonly codexImportHome?: string;
  readonly isMateCoordinator?: (threadId: ThreadId) => Effect.Effect<boolean, unknown>;
  readonly canonicalEventLogPath?: string;
  readonly canonicalEventLogger?: EventNdjsonLogger;
  readonly runtimeIdleStopMs?: number;
  readonly maxIdleRuntimes?: number;
  readonly runtimeIdleStartupGraceMs?: number;
  readonly runtimeEventBufferCapacity?: number;
  readonly persistRuntimeEvent?: (
    event: ProviderRuntimeEvent,
  ) => Effect.Effect<PersistedProviderRuntimeEvent, unknown>;
  readonly quarantineRuntimeEvent?: (
    event: ProviderRuntimeEvent,
    cause: string,
  ) => Effect.Effect<void, unknown>;
  readonly runtimeEventRetryBaseDelayMs?: number;
  readonly runtimeEventRetryMaxDelayMs?: number;
  readonly providerIsEnabled?: (
    provider: ProviderKind,
  ) => Effect.Effect<boolean, ProviderValidationError>;
}

const DEFAULT_PROVIDER_RUNTIME_IDLE_STOP_MS = 5 * 60 * 1000;
const DEFAULT_MAX_IDLE_PROVIDER_RUNTIMES = 2;
// An idle-ready runtime evicted before its first turn restarts, and a restart racing that turn can kill it.
const DEFAULT_PROVIDER_RUNTIME_IDLE_STARTUP_GRACE_MS = 30_000;
export const PROVIDER_RUNTIME_EVENT_BUFFER_CAPACITY = 2_048;
export const PROVIDER_RUNTIME_QUARANTINE_CAUSE_MAX_BYTES = 16 * 1024;
const configuredProviderRuntimeIdleStopMs = process.env.SYNARA_PROVIDER_RUNTIME_IDLE_STOP_MS;
const PROVIDER_RUNTIME_IDLE_STOP_MS = Number.isFinite(Number(configuredProviderRuntimeIdleStopMs))
  ? Math.max(0, Number(configuredProviderRuntimeIdleStopMs))
  : DEFAULT_PROVIDER_RUNTIME_IDLE_STOP_MS;
const configuredMaxIdleProviderRuntimes = process.env.SYNARA_MAX_IDLE_PROVIDER_RUNTIMES;
const MAX_IDLE_PROVIDER_RUNTIMES =
  configuredMaxIdleProviderRuntimes !== undefined &&
  configuredMaxIdleProviderRuntimes.trim() !== "" &&
  Number.isFinite(Number(configuredMaxIdleProviderRuntimes))
    ? Math.max(0, Math.floor(Number(configuredMaxIdleProviderRuntimes)))
    : DEFAULT_MAX_IDLE_PROVIDER_RUNTIMES;
const MAX_TARGETED_CHILD_INTERRUPT_TOMBSTONES = 16_384;
const PROVIDER_OPTIONS_FINGERPRINT_HMAC_SECRET = "provider-options-fingerprint-hmac-key";

function validateAutoRuntimeMode(
  operation: string,
  provider: ProviderSession["provider"],
  runtimeMode: ProviderSession["runtimeMode"],
) {
  return runtimeMode !== "auto" ||
    (Schema.is(ProviderKind)(provider) && providerSupportsAutoRuntimeMode(provider))
    ? Effect.void
    : Effect.fail(
        new ProviderValidationError({
          operation,
          issue: Schema.is(ProviderKind)(provider)
            ? unsupportedAutoRuntimeModeMessage(provider)
            : `Provider '${provider}' does not support Auto mode.`,
        }),
      );
}

export function summarizeProviderRuntimeQuarantineCause(cause: string): {
  readonly cause: string;
  readonly causeTruncated?: true;
  readonly causeOriginalBytes?: number;
  readonly causeSha256?: string;
} {
  const encoded = Buffer.from(cause, "utf8");
  if (encoded.byteLength <= PROVIDER_RUNTIME_QUARANTINE_CAUSE_MAX_BYTES) {
    return { cause };
  }
  let prefixEnd = PROVIDER_RUNTIME_QUARANTINE_CAUSE_MAX_BYTES;
  while (prefixEnd > 0 && ((encoded[prefixEnd] ?? 0) & 0xc0) === 0x80) {
    prefixEnd -= 1;
  }
  return {
    cause: encoded.subarray(0, prefixEnd).toString("utf8"),
    causeTruncated: true,
    causeOriginalBytes: encoded.byteLength,
    causeSha256: createHash("sha256").update(encoded).digest("hex"),
  };
}

const ProviderRollbackConversationInput = Schema.Struct({
  threadId: ThreadId,
  numTurns: NonNegativeInt,
});

const ClearSessionResumeCursorInput = Schema.Struct({
  threadId: ThreadId,
  preserveActiveRuntime: Schema.optional(Schema.Boolean),
  priorTranscriptBootstrapPending: Schema.optional(Schema.Boolean),
});

const CompletePriorTranscriptBootstrapInput = Schema.Struct({
  threadId: ThreadId,
  expectedLifecycleGeneration: Schema.optional(TrimmedNonEmptyString),
});

const ImportExternalThreadInput = Schema.Struct({
  threadId: ThreadId,
  provider: Schema.Literals(["codex", "claudeAgent"]),
  externalThreadId: TrimmedNonEmptyString,
  sourceCwd: TrimmedNonEmptyString,
  cwd: Schema.optional(TrimmedNonEmptyString),
  modelSelection: ModelSelection,
  providerOptions: Schema.optional(ProviderStartOptions),
  runtimeMode: RuntimeMode,
  sourceProviderInstanceId: Schema.optional(ProviderInstanceId),
  codexImportSource: Schema.optional(
    Schema.Struct({ home: Schema.String, rolloutPath: Schema.String }),
  ),
});

type StopRuntimeSession = NonNullable<ProviderServiceShape["stopRuntimeSession"]>;
type StopRuntimeSessionInput = Parameters<StopRuntimeSession>[0];
type StopRuntimeSessionEffect = ReturnType<StopRuntimeSession>;
type ProviderInterruptionFence = {
  readonly settled: Promise<void>;
  readonly resolve: () => void;
  failure: string | null;
};
type TargetedChildInterruptTombstone = {
  readonly lifecycleGeneration: string | undefined;
  readonly state: "uncertain" | "confirmed";
};
type InteractionResponse =
  | { readonly kind: "approval"; readonly input: ProviderRespondToRequestInput }
  | { readonly kind: "userInput"; readonly input: ProviderRespondToUserInputInput };

const PROVIDER_START_SESSION_TIMEOUT = Duration.seconds(60);
const PROVIDER_STOP_SESSION_TIMEOUT = Duration.seconds(10);
const PROVIDER_SHUTDOWN_EXIT_DRAIN_TIMEOUT = Duration.seconds(1);
const PROVIDER_SHUTDOWN_FANOUT_STALL_TIMEOUT = Duration.millis(500);
const PRIOR_TRANSCRIPT_BOOTSTRAP_PENDING = "priorTranscriptBootstrapPending";

function toValidationError(
  operation: string,
  issue: string,
  cause?: unknown,
): ProviderValidationError {
  return new ProviderValidationError({
    operation,
    issue,
    ...(cause !== undefined ? { cause } : {}),
  });
}

const decodeInputOrValidationError = <S extends Schema.Top>(input: {
  readonly operation: string;
  readonly schema: S;
  readonly payload: unknown;
}) =>
  Schema.decodeUnknownEffect(input.schema)(input.payload).pipe(
    Effect.mapError(
      (schemaError) =>
        new ProviderValidationError({
          operation: input.operation,
          issue: SchemaIssue.makeFormatterDefault()(schemaError.issue),
          cause: schemaError,
        }),
    ),
  );

function toRuntimeStatus(session: ProviderSession): "starting" | "running" | "stopped" | "error" {
  if (session.status === "connecting") return "starting";
  if (session.status === "closed") return "stopped";
  return session.status === "error" ? "error" : "running";
}

function toRuntimePayloadFromSession(
  session: ProviderSession,
  credentialsFingerprintKey: Uint8Array,
  extra?: {
    readonly modelSelection?: unknown;
    readonly providerOptions?: unknown;
    readonly codexImportHome?: string;
    readonly enableComputerControl?: boolean;
    readonly autoApproveSynaraTools?: boolean;
    readonly additionalDirectories?: ReadonlyArray<string>;
    readonly providerInstanceId?: string;
    readonly lastRuntimeEvent?: string;
    readonly lastRuntimeEventAt?: string;
    readonly lifecycleGeneration?: string;
    /** With no providerOptions, clear the previous binding's options, or recovery restarts with a home/credentials override the user removed. */
    readonly launchOptionsAuthoritative?: boolean;
  },
): Record<string, unknown> {
  const persistedProviderOptions =
    extra?.providerOptions !== undefined
      ? redactProviderOptionsForPersistence(extra.providerOptions)
      : undefined;
  const hasPersistableProviderOptions = Schema.is(ProviderStartOptions)(extra?.providerOptions);
  const credentialsFingerprint =
    hasPersistableProviderOptions && Schema.is(ProviderKind)(session.provider)
      ? credentialsFingerprintForProvider(
          session.provider,
          extra.providerOptions,
          credentialsFingerprintKey,
        )
      : undefined;
  const continuationIdentity =
    Schema.is(ProviderKind)(session.provider) &&
    (extra?.launchOptionsAuthoritative === true || extra?.providerOptions !== undefined)
      ? providerContinuationIdentity(
          session.provider,
          Schema.is(ProviderStartOptions)(extra?.providerOptions)
            ? extra.providerOptions
            : undefined,
          extra?.codexImportHome,
        )
      : undefined;
  return {
    cwd: session.cwd ?? null,
    model: session.model ?? null,
    providerInstanceId: session.providerInstanceId ?? extra?.providerInstanceId ?? session.provider,
    activeTurnId: nonEmptyTrimmed(session.activeTurnId) ?? null,
    lastError: nonEmptyTrimmed(session.lastError) ?? null,
    ...(extra?.modelSelection !== undefined ? { modelSelection: extra.modelSelection } : {}),
    ...(persistedProviderOptions !== undefined
      ? { providerOptions: persistedProviderOptions }
      : extra?.launchOptionsAuthoritative
        ? { providerOptions: null }
        : {}),
    ...(hasPersistableProviderOptions
      ? { providerOptionsCredentialsFingerprint: credentialsFingerprint ?? null }
      : extra?.launchOptionsAuthoritative
        ? { providerOptionsCredentialsFingerprint: null }
        : {}),
    ...(continuationIdentity !== undefined
      ? { continuationIdentity }
      : extra?.launchOptionsAuthoritative
        ? { continuationIdentity: null }
        : {}),
    ...(extra?.launchOptionsAuthoritative ? { continuationResetRequested: null } : {}),
    ...(extra?.enableComputerControl !== undefined
      ? { enableComputerControl: extra.enableComputerControl }
      : {}),
    ...(extra?.autoApproveSynaraTools !== undefined
      ? { autoApproveSynaraTools: extra.autoApproveSynaraTools }
      : {}),
    ...(extra?.additionalDirectories !== undefined
      ? { additionalDirectories: [...extra.additionalDirectories] }
      : extra?.launchOptionsAuthoritative
        ? { additionalDirectories: null }
        : {}),
    ...(extra?.lastRuntimeEvent !== undefined ? { lastRuntimeEvent: extra.lastRuntimeEvent } : {}),
    ...(extra?.lastRuntimeEventAt !== undefined
      ? { lastRuntimeEventAt: extra.lastRuntimeEventAt }
      : {}),
    ...(extra?.lifecycleGeneration !== undefined
      ? { lifecycleGeneration: extra.lifecycleGeneration }
      : {}),
  };
}

function redactProviderOptionsForPersistence(value: unknown): unknown {
  if (!Schema.is(ProviderStartOptions)(value)) {
    return value;
  }
  return {
    ...value,
    ...(value.codex ? { codex: redactRuntimeEnvironment(value.codex) } : {}),
    ...(value.claudeAgent ? { claudeAgent: redactRuntimeEnvironment(value.claudeAgent) } : {}),
    ...(value.cursor ? { cursor: redactRuntimeEnvironment(value.cursor) } : {}),
    ...(value.devin ? { devin: redactRuntimeEnvironment(value.devin) } : {}),
    ...(value.antigravity ? { antigravity: redactRuntimeEnvironment(value.antigravity) } : {}),
    ...(value.grok ? { grok: redactRuntimeEnvironment(value.grok) } : {}),
    ...(value.droid ? { droid: redactRuntimeEnvironment(value.droid) } : {}),
    ...(value.opencode
      ? { opencode: withoutServerPassword(redactRuntimeEnvironment(value.opencode)) }
      : {}),
    ...(value.pi ? { pi: redactRuntimeEnvironment(value.pi) } : {}),
    ...(value.omp ? { omp: redactRuntimeEnvironment(value.omp) } : {}),
  } satisfies ProviderStartOptions;
}

function redactRuntimeEnvironment<T extends { readonly environment?: unknown }>(
  value: T,
): Omit<T, "environment"> & { readonly environment?: Record<string, never> } {
  if (!Object.hasOwn(value, "environment")) {
    return value as Omit<T, "environment"> & { readonly environment?: Record<string, never> };
  }
  return { ...value, environment: {} };
}

function withoutServerPassword<T extends { readonly serverPassword?: string | undefined }>(
  value: T,
): Omit<T, "serverPassword"> {
  const { serverPassword: _serverPassword, ...rest } = value;
  return rest;
}

function readPersistedModelSelection(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): ModelSelection | undefined {
  const raw = runtimePayloadRecord(runtimePayload).modelSelection;
  return Option.getOrUndefined(Schema.decodeUnknownOption(ModelSelection)(raw));
}

function readPersistedProviderOptions(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): ProviderStartOptions | undefined {
  const raw = runtimePayloadRecord(runtimePayload).providerOptions;
  return Option.getOrUndefined(Schema.decodeUnknownOption(ProviderStartOptions)(raw));
}

function readPersistedComputerControl(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): boolean {
  return runtimePayloadRecord(runtimePayload).enableComputerControl === true;
}

function readPersistedAutoApproveSynaraTools(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): boolean {
  return runtimePayloadRecord(runtimePayload).autoApproveSynaraTools === true;
}

function readPersistedAdditionalDirectories(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): ReadonlyArray<string> {
  const raw = runtimePayloadRecord(runtimePayload).additionalDirectories;
  return Array.isArray(raw)
    ? raw.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    : [];
}

export function credentialsFingerprintForProvider(
  provider: ProviderKind,
  options: ProviderStartOptions | undefined,
  key: Uint8Array,
): string | undefined {
  const providerOptions = options?.[provider];
  if (!providerOptions || typeof providerOptions !== "object") {
    return undefined;
  }
  const environment = "environment" in providerOptions ? providerOptions.environment : undefined;
  const serverPassword =
    "serverPassword" in providerOptions ? providerOptions.serverPassword : undefined;
  const environmentEntries =
    environment && typeof environment === "object" && !Array.isArray(environment)
      ? Object.entries(environment as Record<string, unknown>).toSorted(([left], [right]) =>
          left.localeCompare(right),
        )
      : [];
  const password = typeof serverPassword === "string" && serverPassword ? serverPassword : null;
  if (environmentEntries.length === 0 && password === null) {
    return undefined;
  }
  return createHmac("sha256", key)
    .update(JSON.stringify({ environment: environmentEntries, serverPassword: password }))
    .digest("hex");
}

function readPersistedCredentialsFingerprint(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): string | undefined {
  if (!runtimePayload || typeof runtimePayload !== "object" || Array.isArray(runtimePayload)) {
    return undefined;
  }
  const raw =
    "providerOptionsCredentialsFingerprint" in runtimePayload
      ? runtimePayload.providerOptionsCredentialsFingerprint
      : undefined;
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function readPersistedContinuationIdentity(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): string | undefined {
  const raw = runtimePayloadRecord(runtimePayload).continuationIdentity;
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function readPersistedContinuationResetRequested(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): boolean {
  return runtimePayloadRecord(runtimePayload).continuationResetRequested === true;
}

function continuationOwningProviderOptions(
  provider: ProviderKind,
  options: ProviderStartOptions | undefined,
  pinnedDevinAgentType: boolean,
): unknown {
  if (provider === "devin" && pinnedDevinAgentType && options?.devin !== undefined) {
    const { agentType: _agentType, ...owning } = options.devin;
    return Object.keys(owning).length > 0 ? owning : undefined;
  }
  if (provider === "pi" && options?.pi !== undefined) {
    const { binaryPath: _binaryPath, ...owning } = options.pi;
    return Object.keys(owning).length > 0 ? owning : undefined;
  }
  if (provider !== "claudeAgent" || options?.claudeAgent === undefined) {
    return options?.[provider];
  }
  const {
    enableArtifacts: _enableArtifacts,
    maxThinkingTokens: _maxThinkingTokens,
    permissionMode: _permissionMode,
    binaryPath,
    ...rest
  } = options.claudeAgent;
  // No executable launches the default `claude`, so naming it is the same launch.
  // Imports saved before they carried the app-wide options have none.
  const owning =
    binaryPath === undefined || binaryPath.trim() === "claude" ? rest : { ...rest, binaryPath };
  return Object.keys(owning).length > 0 ? owning : undefined;
}

function providerUsesProtectedNativeContinuation(provider: string): boolean {
  return provider === "codex" || provider === "claudeAgent";
}

function persistedLaunchMatches(input: {
  readonly binding: ProviderRuntimeBinding;
  readonly provider: ProviderKind;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerOptions: ProviderStartOptions | undefined;
  readonly credentialsFingerprintKey: Uint8Array;
  readonly reusingResumeCursor?: boolean;
}): boolean {
  const { binding, provider, providerOptions, credentialsFingerprintKey } = input;
  if (
    binding.provider !== provider ||
    providerInstanceIdFromBinding(binding) !== input.providerInstanceId
  ) {
    return false;
  }
  const persistedOptions = redactProviderOptionsForPersistence(
    readPersistedProviderOptions(binding.runtimePayload),
  ) as ProviderStartOptions | undefined;
  const currentOptions = redactProviderOptionsForPersistence(providerOptions) as
    | ProviderStartOptions
    | undefined;
  // The cursor supplies the actual local launch type, so the instance default
  // can change without transferring ownership of a native session.
  const pinnedDevinAgentType =
    input.reusingResumeCursor === true &&
    provider === "devin" &&
    persistedOptions?.devin?.execution !== "cloud" &&
    currentOptions?.devin?.execution !== "cloud" &&
    parseDevinResumeCursor(binding.resumeCursor)?.agentType !== undefined;
  return (
    isDeepStrictEqual(
      continuationOwningProviderOptions(provider, persistedOptions, pinnedDevinAgentType),
      continuationOwningProviderOptions(provider, currentOptions, pinnedDevinAgentType),
    ) &&
    readPersistedCredentialsFingerprint(binding.runtimePayload) ===
      credentialsFingerprintForProvider(provider, providerOptions, credentialsFingerprintKey)
  );
}

function persistedContinuationMatchesLaunch(input: {
  readonly binding: ProviderRuntimeBinding;
  readonly provider: ProviderKind;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerOptions: ProviderStartOptions | undefined;
  readonly credentialsFingerprintKey: Uint8Array;
  readonly currentIdentity: string | undefined;
}): boolean {
  if (input.binding.provider !== input.provider) {
    return false;
  }
  const persistedIdentity = readPersistedContinuationIdentity(input.binding.runtimePayload);
  if (persistedIdentity !== undefined) {
    if (persistedIdentity === input.currentIdentity) {
      return input.provider !== "claudeAgent" || persistedLaunchMatches(input);
    }
    return (
      input.provider === "codex" &&
      codexSharedContinuationIdentityIsSafeMigration({
        persistedIdentity,
        currentIdentity: input.currentIdentity,
      })
    );
  }
  if (
    input.provider === "codex" &&
    parseCodexSharedContinuationIdentity(input.currentIdentity) !== undefined
  ) {
    return false;
  }
  return persistedLaunchMatches({ ...input, reusingResumeCursor: true });
}

function prepareContinuationIdentityForCompatibility(input: {
  readonly operation: string;
  readonly provider: ProviderKind;
  readonly providerOptions: ProviderStartOptions | undefined;
  readonly persistedIdentity: string | undefined;
  readonly explicitResume?: boolean;
  readonly codexImportHome?: string;
}) {
  return Effect.tryPromise({
    try: () =>
      input.explicitResume && !input.codexImportHome
        ? prepareProviderContinuationIdentityForExplicitResume(
            input.provider,
            input.providerOptions,
          )
        : prepareProviderContinuationIdentity(
            input.provider,
            input.providerOptions,
            input.persistedIdentity,
            input.codexImportHome,
          ),
    catch: (cause) =>
      toValidationError(
        input.operation,
        cause instanceof Error
          ? cause.message
          : "Provider continuation storage could not be prepared safely.",
        cause,
      ),
  });
}

function incompatibleContinuationMessage(input: {
  readonly threadId: ThreadId;
  readonly previousProvider: string;
  readonly previousInstanceId: string;
  readonly nextProvider: ProviderKind;
  readonly nextInstanceId: string;
}): string {
  return `Cannot continue thread '${input.threadId}' from provider instance '${input.previousInstanceId}' (${input.previousProvider}) with '${input.nextInstanceId}' (${input.nextProvider}) because their native session storage is incompatible. Start a new thread or restore the original provider home.`;
}

function readPersistedProviderInstanceId(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): string | undefined {
  if (!runtimePayload || typeof runtimePayload !== "object" || Array.isArray(runtimePayload)) {
    return undefined;
  }
  const raw =
    "providerInstanceId" in runtimePayload ? runtimePayload.providerInstanceId : undefined;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

// getBinding puts the default instance id on legacy rows, so only a non-default id proves an explicit instance binding.
function bindingHasExplicitProviderInstance(input: {
  readonly binding: ProviderRuntimeBinding;
  readonly persistedPayloadProviderInstanceId: string | undefined;
  readonly persistedModelSelection: ModelSelection | undefined;
}): boolean {
  const defaultId = defaultInstanceIdForDriver(input.binding.provider);
  return (
    (input.binding.providerInstanceId !== undefined &&
      input.binding.providerInstanceId !== defaultId) ||
    (input.persistedPayloadProviderInstanceId !== undefined &&
      input.persistedPayloadProviderInstanceId !== defaultId) ||
    (input.persistedModelSelection !== undefined &&
      resolveModelSelectionInstanceId(input.persistedModelSelection) !== input.binding.provider)
  );
}

function providerInstanceIdFromBinding(binding: ProviderRuntimeBinding): ProviderInstanceId {
  const persistedModelSelection = readPersistedModelSelection(binding.runtimePayload);
  return (
    binding.providerInstanceId ??
    readPersistedProviderInstanceId(binding.runtimePayload) ??
    (persistedModelSelection
      ? resolveModelSelectionInstanceId(persistedModelSelection)
      : binding.provider)
  );
}

function readPersistedCwd(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): string | undefined {
  const rawCwd = runtimePayloadRecord(runtimePayload).cwd;
  if (typeof rawCwd !== "string") return undefined;
  const trimmed = rawCwd.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function modelSelectionForInstance(
  modelSelection: ModelSelection | undefined,
  instance: ResolvedProviderInstance,
): ModelSelection | undefined {
  return modelSelectionForRoute(modelSelection, instance.driver, instance.instanceId);
}

function modelSelectionForRoute(
  modelSelection: ModelSelection | undefined,
  provider: ProviderKind,
  providerInstanceId: string,
): ModelSelection | undefined {
  if (modelSelection === undefined) {
    return undefined;
  }
  const shouldPreserveOptions = modelSelection.provider === provider;
  const { options: _options, ...modelSelectionWithoutOptions } = modelSelection;
  return {
    ...(shouldPreserveOptions ? modelSelection : modelSelectionWithoutOptions),
    provider,
    instanceId: providerInstanceId,
  } as ModelSelection;
}

function sessionMatchesProviderInstance(
  session: ProviderSession,
  providerInstanceId: string,
  persistedProviderInstanceId?: string | undefined,
): boolean {
  const sessionProviderInstanceId = session.providerInstanceId ?? persistedProviderInstanceId;
  return (
    sessionProviderInstanceId === providerInstanceId ||
    (sessionProviderInstanceId === undefined && providerInstanceId === session.provider)
  );
}

function providerKindConstraint(provider: string): {
  readonly provider?: ProviderKind | undefined;
} {
  return Schema.is(ProviderKind)(provider) ? { provider } : {};
}

function validateModelSelectionMatchesRoute(input: {
  readonly operation: string;
  readonly modelSelection?: ModelSelection | undefined;
  readonly provider: ProviderKind;
  readonly providerInstanceId: string;
}): ProviderValidationError | undefined {
  const selection = input.modelSelection;
  if (!selection) {
    return undefined;
  }
  if (selection.instanceId !== undefined) {
    if (selection.instanceId !== input.providerInstanceId) {
      return toValidationError(
        input.operation,
        `Model selection instance '${selection.instanceId}' does not match routed provider instance '${input.providerInstanceId}'.`,
      );
    }
    return undefined;
  }
  if (selection.provider !== input.provider) {
    return toValidationError(
      input.operation,
      `Model selection provider '${selection.provider}' does not match routed provider '${input.provider}'.`,
    );
  }
  return undefined;
}

function runtimePayloadRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function runtimeEventRetiredGatewayTurnAuthority(event: ProviderRuntimeEvent): boolean {
  return runtimePayloadRecord(event.raw?.payload)[AGENT_GATEWAY_TURN_AUTHORITY_RETIRED] === true;
}

/** The persisted rotation marker rides a terminal event that gates can drop after the bearer is fenced, so also ask the adapter. */
function adapterReportsRetiredGatewayCredential<TError>(
  adapter: ProviderAdapterShape<TError>,
  threadId: ThreadId,
): Effect.Effect<boolean> {
  return adapter.agentGatewayCredentialRetired === undefined
    ? Effect.succeed(false)
    : adapter
        .agentGatewayCredentialRetired(threadId)
        .pipe(Effect.catch(() => Effect.succeed(false)));
}

function runtimeStopControlReceipt(value: unknown): ProviderRuntimeStopControlReceipt | undefined {
  const raw = runtimePayloadRecord(runtimePayloadRecord(value).providerStopControlReceipt);
  if (
    typeof raw.controlRequestId !== "string" ||
    raw.controlRequestId.length === 0 ||
    !(
      raw.observedLifecycleGeneration === null ||
      typeof raw.observedLifecycleGeneration === "string"
    ) ||
    !(raw.turnId === null || typeof raw.turnId === "string") ||
    !(raw.providerThreadId === undefined || typeof raw.providerThreadId === "string") ||
    !(
      raw.retiredLifecycleGeneration === undefined ||
      typeof raw.retiredLifecycleGeneration === "string"
    )
  )
    return undefined;
  return {
    controlRequestId: raw.controlRequestId,
    observedLifecycleGeneration: raw.observedLifecycleGeneration,
    turnId: raw.turnId === null ? null : TurnId.makeUnsafe(raw.turnId),
    ...(raw.providerThreadId !== undefined ? { providerThreadId: raw.providerThreadId } : {}),
    ...(raw.retiredLifecycleGeneration !== undefined
      ? { retiredLifecycleGeneration: raw.retiredLifecycleGeneration }
      : {}),
  };
}

function runtimeActiveTurnId(value: unknown): string | undefined {
  const activeTurnId = runtimePayloadRecord(value).activeTurnId;
  return typeof activeTurnId === "string" ? activeTurnId : undefined;
}

function hasResumeCursor(value: unknown): boolean {
  return value !== null && value !== undefined;
}

/** Terminal events are the only stale-generation events processed; it also drives runtimeStatusForEvent, so keep interaction resolutions out. */
function isTerminalRuntimeEvent(event: ProviderRuntimeEvent): boolean {
  return (
    event.type === "turn.completed" ||
    event.type === "turn.aborted" ||
    event.type === "session.exited" ||
    event.type === "runtime.error"
  );
}

function isInteractionResolutionRuntimeEvent(event: ProviderRuntimeEvent): boolean {
  return event.type === "user-input.resolved" || event.type === "request.resolved";
}

function isStaleSettlingRuntimeEvent(event: ProviderRuntimeEvent): boolean {
  return isTerminalRuntimeEvent(event) || isInteractionResolutionRuntimeEvent(event);
}

function isSubagentChildRuntimeEvent(event: ProviderRuntimeEvent): boolean {
  const providerThreadId = event.providerRefs?.providerThreadId;
  const providerParentThreadId = event.providerRefs?.providerParentThreadId;
  return (
    providerThreadId !== undefined &&
    providerParentThreadId !== undefined &&
    providerThreadId !== providerParentThreadId
  );
}

function runtimeStatusForEvent(
  event: ProviderRuntimeEvent,
  activeTurnId?: unknown,
): "running" | "stopped" | "error" {
  switch (event.type) {
    case "session.state.changed":
      if (event.payload.state === "stopped") return "stopped";
      return event.payload.state === "error" ? "error" : "running";
    case "thread.state.changed":
      if (event.payload.state === "error") return "error";
      if (event.payload.state === "archived" || event.payload.state === "closed") return "stopped";
      return event.payload.state === "compacted" &&
        event.turnId === undefined &&
        activeTurnId == null
        ? "stopped"
        : "running";
    case "session.exited":
    case "turn.completed":
    case "turn.aborted":
      // A completed turn can still carry a resume cursor, but it must not keep
      // the desktop app treating the provider process as active after restart.
      return "stopped";
    case "runtime.error":
      return "error";
    default:
      return "running";
  }
}

function shouldRefreshResumeCursorForEvent(event: ProviderRuntimeEvent): boolean {
  return (
    event.type === "thread.started" ||
    event.type === "model.rerouted" ||
    (event.type === "thread.state.changed" &&
      event.payload.state === "compacted" &&
      event.turnId === undefined) ||
    event.type === "turn.tasks.updated" ||
    event.type === "turn.completed" ||
    event.type === "turn.aborted"
  );
}

function runtimeLastErrorForEvent(event: ProviderRuntimeEvent): string | null | undefined {
  // A blank message must not become null, which means "clear the error" and would erase the failure being reported.
  if (event.type === "runtime.error")
    return nonEmptyTrimmed(event.payload.message) ?? "Provider runtime reported an error.";
  if (event.type === "session.state.changed")
    return event.payload.state === "error"
      ? (nonEmptyTrimmed(event.payload.reason) ?? "Session error")
      : null;
  if (event.type === "thread.state.changed")
    return event.payload.state === "error" ? "Thread error" : null;
  return event.type === "turn.started" ||
    event.type === "turn.completed" ||
    event.type === "turn.aborted" ||
    event.type === "session.exited"
    ? null
    : undefined;
}

const makeProviderService = (options?: ProviderServiceLiveOptions) =>
  Effect.gen(function* () {
    const canonicalEventLogger =
      options?.canonicalEventLogger ??
      (options?.canonicalEventLogPath !== undefined
        ? yield* makeEventNdjsonLogger(options.canonicalEventLogPath, {
            stream: "canonical",
          })
        : undefined);

    const registry = yield* ProviderAdapterRegistry;
    const directory = yield* ProviderSessionDirectory;
    const serverSettings = yield* ServerSettingsService;
    const secretStore = yield* ServerSecretStore;
    const credentialsFingerprintKey = yield* secretStore.getOrCreateRandom(
      PROVIDER_OPTIONS_FINGERPRINT_HMAC_SECRET,
      32,
    );
    const getAdapterForInstance = (
      instance: ResolvedProviderInstance,
      options?: { readonly allowDisabled?: boolean },
    ) =>
      registry.getByInstance
        ? registry.getByInstance(instance.instanceId, options)
        : registry.getByProvider(instance.driver);
    const getAdapterForBinding = (
      binding: ProviderRuntimeBinding,
      options?: { readonly allowDisabled?: boolean },
    ) => {
      const provider = Schema.is(ProviderKind)(binding.provider) ? binding.provider : undefined;
      if (registry.getByInstance) {
        return registry.getByInstance(providerInstanceIdFromBinding(binding), options).pipe(
          Effect.flatMap((adapter) =>
            provider && adapter.provider !== provider
              ? registry.getByProvider(provider)
              : Effect.succeed(adapter),
          ),
          Effect.catch(() =>
            provider
              ? registry.getByProvider(provider)
              : Effect.fail(new ProviderUnsupportedError({ provider: binding.provider })),
          ),
        );
      }
      return provider
        ? registry.getByProvider(provider)
        : Effect.fail(new ProviderUnsupportedError({ provider: binding.provider }));
    };
    const sessionWithPersistedProviderInstance = (
      session: ProviderSession,
    ): Effect.Effect<ProviderSession> =>
      Effect.gen(function* () {
        if (session.providerInstanceId !== undefined) return session;
        const binding = Option.getOrUndefined(
          yield* directory
            .getBinding(session.threadId)
            .pipe(Effect.orElseSucceed(() => Option.none<ProviderRuntimeBinding>())),
        );
        return {
          ...session,
          providerInstanceId:
            binding?.provider === session.provider
              ? providerInstanceIdFromBinding(binding)
              : session.provider,
        };
      });
    type ResolvedProviderSessionStartInput = ProviderSessionStartInput & {
      readonly provider: ProviderKind;
    };
    const startAdapterWithStaleSessionFallback = (
      adapter: ProviderAdapterShape<ProviderAdapterError>,
      startInput: ResolvedProviderSessionStartInput,
      startSession = adapter.startSession,
    ) =>
      startSession(startInput).pipe(
        Effect.map((session) => ({ session, staleSessionFallbackOccurred: false })),
        Effect.catchIf(
          (error) =>
            hasResumeCursor(startInput.resumeCursor) &&
            isStaleNativeSessionLoadError(startInput.provider, error),
          (error) =>
            adapter.hasSession(startInput.threadId).pipe(
              Effect.flatMap((hasLiveSession) => {
                if (hasLiveSession) {
                  return Effect.fail(error);
                }
                const { resumeCursor: _staleResumeCursor, ...freshStartInput } = startInput;
                return adapter
                  .startSession(freshStartInput)
                  .pipe(Effect.map((session) => ({ session, staleSessionFallbackOccurred: true })));
              }),
            ),
        ),
      );
    // Storage comes from the persisted server binding, never from a resume request.
    const codexImportHomeForBinding = (binding: ProviderRuntimeBinding | undefined) => {
      if (binding?.provider !== "codex") return undefined;
      const identity = parseCodexSharedContinuationIdentity(
        readPersistedContinuationIdentity(binding.runtimePayload),
      );
      return identity?.version === 2 && identity.privateImport
        ? options?.codexImportHome
        : undefined;
    };
    const isMateCoordinator = (threadId: ThreadId, operation: string) =>
      options?.isMateCoordinator
        ? options
            .isMateCoordinator(threadId)
            .pipe(
              Effect.mapError((cause) =>
                toValidationError(
                  operation,
                  "Could not verify Mate conversation ownership.",
                  cause,
                ),
              ),
            )
        : Effect.succeed(false);
    const ensureProviderEnabled = (provider: ProviderKind, operation: string) =>
      options?.providerIsEnabled
        ? options.providerIsEnabled(provider).pipe(
            Effect.flatMap((enabled) =>
              enabled
                ? Effect.void
                : Effect.fail(
                    new ProviderValidationError({
                      operation,
                      issue: `${provider} is disabled in Settings > Providers.`,
                    }),
                  ),
            ),
          )
        : Effect.void;
    const textBatchFlushers = new Map<ProviderKind, (threadId?: ThreadId) => Effect.Effect<void>>();
    const flushRuntimeText = (threadId?: ThreadId) =>
      Effect.suspend(() =>
        Effect.forEach(Array.from(textBatchFlushers.values()), (flush) => flush(threadId), {
          discard: true,
        }),
      );
    const inheritedRuntimeGenerations = new Map<ThreadId, string>();
    const lifecycleCoordinator = makeProviderLifecycleCoordinator();
    const lifecycle: typeof lifecycleCoordinator = {
      ...lifecycleCoordinator,
      run: (threadId, operation, prepare, onLockTimeout) =>
        lifecycleCoordinator.run(
          threadId,
          operation,
          Effect.sync(() => inheritedRuntimeGenerations.delete(threadId)).pipe(
            Effect.andThen(prepare ?? Effect.void),
            Effect.andThen(flushRuntimeText(threadId)),
          ),
          onLockTimeout,
        ),
    };
    for (const binding of yield* directory.listBindings()) {
      if (binding.lifecycleGeneration !== undefined) {
        lifecycle.adoptCurrent(binding.threadId, binding.lifecycleGeneration);
        inheritedRuntimeGenerations.set(binding.threadId, binding.lifecycleGeneration);
      }
    }
    const runtimeEventBufferCapacity = Math.max(
      1,
      Math.floor(options?.runtimeEventBufferCapacity ?? PROVIDER_RUNTIME_EVENT_BUFFER_CAPACITY),
    );
    type PublishedRuntimeEvent = {
      readonly event: ProviderRuntimeEvent;
      readonly persisted?: PersistedProviderRuntimeEvent;
    };
    const runtimeEventPubSub = yield* PubSub.bounded<PublishedRuntimeEvent>(
      runtimeEventBufferCapacity,
    );
    let runtimeEventPublicationVersion = 0;
    let runtimeEventFanoutJournalOnly = false;
    const runtimeEventProducerScope = yield* Scope.make("sequential");
    const runtimeIdleTimers = new Map<ThreadId, ReturnType<typeof setTimeout>>();
    const liveRuntimeTaskIds = new Map<ThreadId, Set<string>>();
    const runtimeTaskSettlementWaiters = new Map<ThreadId, Set<() => void>>();
    // Fired idle callbacks outlive their timer map entry, so use generations to
    // invalidate async stop work when new user work starts in that gap.
    const runtimeIdleGenerations = new Map<ThreadId, symbol>();
    const runtimeIdleCleanupGenerations = new Map<ThreadId, symbol>();
    const runtimeIdleStopsInFlight = new Map<ThreadId, Promise<void>>();
    const providerInterruptionFences = new Map<ThreadId, ProviderInterruptionFence>();
    const targetedChildInterruptTombstones = new Map<string, TargetedChildInterruptTombstone>();
    const runtimeIdleStopMs = Math.max(
      0,
      options?.runtimeIdleStopMs ?? PROVIDER_RUNTIME_IDLE_STOP_MS,
    );
    const maxIdleProviderRuntimes = Math.max(
      0,
      Math.floor(options?.maxIdleRuntimes ?? MAX_IDLE_PROVIDER_RUNTIMES),
    );
    const runtimeIdleStartupGraceMs = Math.max(
      0,
      options?.runtimeIdleStartupGraceMs ?? DEFAULT_PROVIDER_RUNTIME_IDLE_STARTUP_GRACE_MS,
    );
    const idleReadyRuntimeOrder = new Map<ThreadId, symbol>();
    const idleStartupArmedAt = new Map<ThreadId, number>();
    let idleEvictionRecheckTimer: ReturnType<typeof setTimeout> | undefined;
    let idleEvictionRecheckAt: number | undefined;
    let stopIdleRuntimeSession:
      | ((threadId: ThreadId, generation: symbol, cleanupStarted?: boolean) => void)
      | null = null;

    const invalidateRuntimeIdleGeneration = (threadId: ThreadId): symbol => {
      const generation = Symbol(String(threadId));
      runtimeIdleCleanupGenerations.delete(threadId);
      idleReadyRuntimeOrder.delete(threadId);
      idleStartupArmedAt.delete(threadId);
      runtimeIdleGenerations.set(threadId, generation);
      return generation;
    };

    const isRuntimeIdleGenerationCurrent = (threadId: ThreadId, generation: symbol): boolean =>
      runtimeIdleGenerations.get(threadId) === generation;

    const retireRuntimeIdleGeneration = (threadId: ThreadId, generation?: symbol): void => {
      if (generation === undefined || isRuntimeIdleGenerationCurrent(threadId, generation)) {
        runtimeIdleGenerations.delete(threadId);
        runtimeIdleCleanupGenerations.delete(threadId);
        idleReadyRuntimeOrder.delete(threadId);
        idleStartupArmedAt.delete(threadId);
      }
    };

    const clearRuntimeIdleTimer = (threadId: ThreadId) => {
      invalidateRuntimeIdleGeneration(threadId);
      const timer = runtimeIdleTimers.get(threadId);
      if (!timer) {
        return;
      }
      clearTimeout(timer);
      runtimeIdleTimers.delete(threadId);
    };

    const scheduleIdleEvictionRecheck = (at: number) => {
      if (idleEvictionRecheckAt !== undefined && idleEvictionRecheckAt <= at) return;
      if (idleEvictionRecheckTimer) clearTimeout(idleEvictionRecheckTimer);
      idleEvictionRecheckAt = at;
      idleEvictionRecheckTimer = setTimeout(
        () => {
          idleEvictionRecheckTimer = undefined;
          idleEvictionRecheckAt = undefined;
          evictExcessIdleRuntimes();
        },
        Math.max(0, at - Date.now()),
      );
      idleEvictionRecheckTimer.unref();
    };

    const evictExcessIdleRuntimes = (excludeThreadId?: ThreadId) => {
      if (runtimeIdleStopMs <= 0 || idleReadyRuntimeOrder.size <= maxIdleProviderRuntimes) {
        return;
      }
      const now = Date.now();
      let graceEndsAt: number | undefined;
      for (const [candidateThreadId, candidateGeneration] of [...idleReadyRuntimeOrder.entries()]) {
        if (idleReadyRuntimeOrder.size <= maxIdleProviderRuntimes) {
          break;
        }
        if (candidateThreadId === excludeThreadId) {
          continue;
        }
        const startupArmedAt = idleStartupArmedAt.get(candidateThreadId);
        if (startupArmedAt !== undefined && now - startupArmedAt < runtimeIdleStartupGraceMs) {
          const endsAt = startupArmedAt + runtimeIdleStartupGraceMs;
          graceEndsAt = graceEndsAt === undefined ? endsAt : Math.min(graceEndsAt, endsAt);
          continue;
        }
        idleReadyRuntimeOrder.delete(candidateThreadId);
        idleStartupArmedAt.delete(candidateThreadId);
        const timer = runtimeIdleTimers.get(candidateThreadId);
        if (timer) {
          clearTimeout(timer);
          runtimeIdleTimers.delete(candidateThreadId);
        }
        stopIdleRuntimeSession?.(candidateThreadId, candidateGeneration);
      }
      if (graceEndsAt !== undefined && idleReadyRuntimeOrder.size > maxIdleProviderRuntimes) {
        scheduleIdleEvictionRecheck(graceEndsAt);
      }
    };

    const scheduleRuntimeIdleStop = (
      threadId: ThreadId,
      options?: { readonly startup?: boolean },
    ) => {
      const startupArmedAt = idleStartupArmedAt.get(threadId);
      clearRuntimeIdleTimer(threadId);
      if ((liveRuntimeTaskIds.get(threadId)?.size ?? 0) > 0) {
        return;
      }
      if (runtimeIdleStopMs <= 0) {
        retireRuntimeIdleGeneration(threadId);
        return;
      }

      const generation = invalidateRuntimeIdleGeneration(threadId);
      idleReadyRuntimeOrder.set(threadId, generation);
      if (options?.startup === true) {
        idleStartupArmedAt.set(threadId, startupArmedAt ?? Date.now());
      }
      const timer = setTimeout(() => {
        runtimeIdleTimers.delete(threadId);
        idleReadyRuntimeOrder.delete(threadId);
        idleStartupArmedAt.delete(threadId);
        stopIdleRuntimeSession?.(threadId, generation);
      }, runtimeIdleStopMs);
      timer.unref();
      runtimeIdleTimers.set(threadId, timer);
      evictExcessIdleRuntimes(maxIdleProviderRuntimes > 0 ? threadId : undefined);
    };

    const markRuntimeTaskLive = (threadId: ThreadId, taskId: string): void => {
      const taskIds = liveRuntimeTaskIds.get(threadId) ?? new Set<string>();
      taskIds.add(taskId);
      liveRuntimeTaskIds.set(threadId, taskIds);
      clearRuntimeIdleTimer(threadId);
    };

    const resolveRuntimeTaskSettlementWaiters = (threadId: ThreadId): void => {
      const waiters = runtimeTaskSettlementWaiters.get(threadId);
      runtimeTaskSettlementWaiters.delete(threadId);
      for (const resolve of waiters ?? []) resolve();
    };

    const clearLiveRuntimeTasks = (threadId: ThreadId): void => {
      liveRuntimeTaskIds.delete(threadId);
      resolveRuntimeTaskSettlementWaiters(threadId);
    };

    const waitForLiveRuntimeTasksToSettle = (threadId: ThreadId): Effect.Effect<void> =>
      Effect.suspend(() => {
        if ((liveRuntimeTaskIds.get(threadId)?.size ?? 0) === 0) return Effect.void;
        let resolveWaiter!: () => void;
        const settled = new Promise<void>((resolve) => {
          resolveWaiter = resolve;
        });
        const waiters = runtimeTaskSettlementWaiters.get(threadId) ?? new Set<() => void>();
        waiters.add(resolveWaiter);
        runtimeTaskSettlementWaiters.set(threadId, waiters);
        return Effect.promise(() => settled).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              const current = runtimeTaskSettlementWaiters.get(threadId);
              current?.delete(resolveWaiter);
              if (current?.size === 0) runtimeTaskSettlementWaiters.delete(threadId);
            }),
          ),
          Effect.andThen(waitForLiveRuntimeTasksToSettle(threadId)),
        );
      });

    const markRuntimeTaskSettled = (threadId: ThreadId, taskId: string): void => {
      const taskIds = liveRuntimeTaskIds.get(threadId);
      taskIds?.delete(taskId);
      if (taskIds && taskIds.size > 0) {
        return;
      }
      clearLiveRuntimeTasks(threadId);
      scheduleRuntimeIdleStop(threadId);
    };

    const waitForRuntimeIdleStop = (threadId: ThreadId): Effect.Effect<void> =>
      Effect.promise(() => runtimeIdleStopsInFlight.get(threadId) ?? Promise.resolve());

    const acquireRuntimeIdleStopFence = (threadId: ThreadId): (() => void) => {
      let release!: () => void;
      const fence = new Promise<void>((resolve) => {
        release = resolve;
      });
      runtimeIdleStopsInFlight.set(threadId, fence);
      return () => {
        if (runtimeIdleStopsInFlight.get(threadId) === fence) {
          runtimeIdleStopsInFlight.delete(threadId);
        }
        release();
      };
    };

    const targetedChildInterruptKey = (
      threadId: ThreadId,
      turnId: TurnId,
      providerThreadId: string,
    ): string => JSON.stringify([threadId, turnId, providerThreadId]);

    const rememberTargetedChildInterrupt = (
      key: string,
      tombstone: TargetedChildInterruptTombstone,
    ): void => {
      const existing = targetedChildInterruptTombstones.get(key);
      if (existing?.state === "confirmed" && tombstone.state === "uncertain") return;
      targetedChildInterruptTombstones.delete(key);
      targetedChildInterruptTombstones.set(key, tombstone);
      while (targetedChildInterruptTombstones.size > MAX_TARGETED_CHILD_INTERRUPT_TOMBSTONES) {
        const oldest = targetedChildInterruptTombstones.keys().next().value;
        if (oldest === undefined) break;
        targetedChildInterruptTombstones.delete(oldest);
      }
    };

    const waitForCurrentInterruptionFence = (
      threadId: ThreadId,
    ): Effect.Effect<ProviderInterruptionFence | undefined> =>
      Effect.suspend(() => {
        const fence = providerInterruptionFences.get(threadId);
        if (!fence) return Effect.succeed(undefined);
        return Effect.promise(() => fence.settled).pipe(
          Effect.flatMap(() =>
            providerInterruptionFences.get(threadId) === fence
              ? Effect.succeed(fence)
              : waitForCurrentInterruptionFence(threadId),
          ),
        );
      });

    const acquireProviderInterruptionFence = (
      threadId: ThreadId,
    ): Effect.Effect<ProviderInterruptionFence, ProviderValidationError> =>
      Effect.suspend(() => {
        const existing = providerInterruptionFences.get(threadId);
        if (!existing) {
          let resolveFence!: () => void;
          const fence: ProviderInterruptionFence = {
            settled: new Promise<void>((resolve) => {
              resolveFence = resolve;
            }),
            resolve: () => resolveFence(),
            failure: null,
          };
          providerInterruptionFences.set(threadId, fence);
          return Effect.succeed(fence);
        }
        return Effect.promise(() => existing.settled).pipe(
          Effect.flatMap(() => {
            if (providerInterruptionFences.get(threadId) !== existing) {
              return acquireProviderInterruptionFence(threadId);
            }
            return Effect.fail(
              toValidationError(
                "ProviderService.interruptTurn",
                existing.failure
                  ? `Cannot interrupt thread '${threadId}' because its previous runtime could not be retired safely: ${existing.failure}`
                  : `Cannot interrupt thread '${threadId}' because its previous interruption did not reconcile safely.`,
              ),
            );
          }),
        );
      });

    const resolveLaunchProviderInstance = (input: {
      readonly operation: string;
      readonly provider?: ProviderSessionStartInput["provider"];
      readonly providerInstanceId?: string | undefined;
      readonly modelSelection?: ModelSelection | undefined;
      readonly providerOptions?: ProviderStartOptions | undefined;
      readonly providerOptionsPrecedence?: "instance" | "caller";
      readonly allowDisabled?: boolean;
    }) =>
      Effect.gen(function* () {
        const explicitProvider = input.provider !== undefined;
        const provider = input.provider ?? input.modelSelection?.provider ?? "codex";
        const requestedInstanceId =
          input.providerInstanceId ??
          (input.modelSelection ? resolveModelSelectionInstanceId(input.modelSelection) : provider);
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) =>
            toValidationError(input.operation, "Failed to load provider instance settings.", cause),
          ),
        );
        const instance = resolveProviderInstance(settings, {
          instanceId: requestedInstanceId,
          ...providerKindConstraint(explicitProvider ? provider : ""),
        });
        if (!instance) {
          return yield* toValidationError(
            input.operation,
            `Unknown provider instance '${requestedInstanceId}'.`,
          );
        }
        if (explicitProvider && provider !== instance.driver) {
          return yield* toValidationError(
            input.operation,
            `Requested provider '${provider}' does not match provider instance '${instance.instanceId}' driver '${instance.driver}'.`,
          );
        }
        if (!instance.enabled && input.allowDisabled !== true) {
          return yield* toValidationError(
            input.operation,
            `Provider instance '${instance.displayName}' is disabled in Settings > Providers.`,
          );
        }
        const selectionHasExplicitInstance = input.modelSelection?.instanceId !== undefined;
        if (
          input.modelSelection &&
          input.modelSelection.provider !== instance.driver &&
          !selectionHasExplicitInstance
        ) {
          return yield* toValidationError(
            input.operation,
            `Model selection provider '${input.modelSelection.provider}' does not match provider instance '${instance.instanceId}' driver '${instance.driver}'.`,
          );
        }
        const configuredOptions = providerStartOptionsFromInstance(instance);
        return {
          instance,
          compactionOptions:
            settings.backgroundCompactionEnabled &&
            (instance.driver === "codex" || instance.driver === "claudeAgent")
              ? { backgroundCompactionEnabled: true }
              : {},
          modelSelection: modelSelectionForInstance(input.modelSelection, instance),
          // Pi loads an SDK in-process. Session input, including old bindings, cannot select it.
          providerOptions:
            instance.driver === "pi"
              ? configuredOptions
              : input.providerOptionsPrecedence === "caller"
                ? mergeProviderStartOptions(configuredOptions, input.providerOptions)
                : mergeProviderStartOptions(input.providerOptions, configuredOptions),
        } as const;
      });

    const runIdleSensitiveProviderWork = <A, E, R>(
      threadId: ThreadId,
      effect: Effect.Effect<A, E, R>,
      options?: { readonly scheduleIdleStopOnSuccess?: boolean },
    ): Effect.Effect<A, E | ProviderValidationError, R> =>
      Effect.suspend(() => {
        inheritedRuntimeGenerations.delete(threadId);
        const waitForInterruptionFence = waitForCurrentInterruptionFence(threadId).pipe(
          Effect.flatMap((interruptionFence) =>
            interruptionFence?.failure
              ? Effect.fail(
                  toValidationError(
                    "ProviderService.turnDispatch",
                    `Cannot start a new provider turn because the interrupted runtime could not be retired safely: ${interruptionFence.failure}`,
                  ),
                )
              : Effect.void,
          ),
        );
        const existingIdleStop = runtimeIdleStopsInFlight.get(threadId);
        const displacedIdleStop = existingIdleStop !== undefined || runtimeIdleTimers.has(threadId);
        const claimIdleWork: Effect.Effect<void> = Effect.suspend(() => {
          const stop = runtimeIdleStopsInFlight.get(threadId);
          return stop
            ? Effect.promise(() => stop).pipe(Effect.andThen(claimIdleWork))
            : Effect.sync(() => clearRuntimeIdleTimer(threadId));
        });
        return waitForInterruptionFence.pipe(
          Effect.andThen(claimIdleWork),
          Effect.flatMap(() => effect),
          Effect.onExit((exit) =>
            Exit.isSuccess(exit)
              ? options?.scheduleIdleStopOnSuccess === true
                ? Effect.sync(() => scheduleRuntimeIdleStop(threadId))
                : Effect.void
              : displacedIdleStop
                ? Effect.sync(() => scheduleRuntimeIdleStop(threadId))
                : Effect.sync(() => retireRuntimeIdleGeneration(threadId)),
          ),
        );
      });

    const reconcileRuntimeIdleTimer = (event: ProviderRuntimeEvent) => {
      switch (event.type) {
        case "turn.started":
          clearRuntimeIdleTimer(event.threadId);
          return;
        case "task.started":
        case "task.progress":
          markRuntimeTaskLive(event.threadId, event.payload.taskId);
          return;
        case "task.updated":
          if (
            event.payload.status === "completed" ||
            event.payload.status === "failed" ||
            event.payload.status === "killed" ||
            event.payload.status === "paused"
          ) {
            markRuntimeTaskSettled(event.threadId, event.payload.taskId);
          } else {
            markRuntimeTaskLive(event.threadId, event.payload.taskId);
          }
          return;
        case "task.completed":
          markRuntimeTaskSettled(event.threadId, event.payload.taskId);
          return;
        case "session.started":
        case "thread.started":
          scheduleRuntimeIdleStop(event.threadId, { startup: true });
          return;
        case "turn.completed":
        case "turn.aborted":
          scheduleRuntimeIdleStop(event.threadId);
          return;
        case "thread.state.changed":
          if (
            event.payload.state === "compacted" ||
            event.payload.state === "archived" ||
            event.payload.state === "closed"
          ) {
            if (event.payload.state === "archived" || event.payload.state === "closed") {
              clearLiveRuntimeTasks(event.threadId);
            }
            scheduleRuntimeIdleStop(event.threadId);
          }
          return;
        case "session.exited":
          clearLiveRuntimeTasks(event.threadId);
          if (runtimeIdleCleanupGenerations.has(event.threadId)) {
            return;
          }
          clearRuntimeIdleTimer(event.threadId);
          retireRuntimeIdleGeneration(event.threadId);
          return;
      }
    };

    const correlateRuntimeEvent = (
      event: ProviderRuntimeEvent,
    ): Effect.Effect<ProviderRuntimeEvent | null> =>
      directory.getBinding(event.threadId).pipe(
        Effect.flatMap((bindingOption) => {
          const binding = Option.getOrUndefined(bindingOption);
          if (!binding) {
            return Effect.succeed(event);
          }
          if (binding.provider !== event.provider) {
            if (event.type === "task.completed") {
              return Effect.succeed(event);
            }
            return Effect.logWarning("dropping provider event from stale provider binding", {
              threadId: event.threadId,
              eventProvider: event.provider,
              bindingProvider: binding.provider,
              eventType: event.type,
            }).pipe(Effect.as(null));
          }
          const bindingInstanceId =
            binding.providerInstanceId ?? readPersistedProviderInstanceId(binding.runtimePayload);
          if (
            event.providerInstanceId !== undefined &&
            bindingInstanceId !== undefined &&
            event.providerInstanceId !== bindingInstanceId
          ) {
            if (event.type === "task.completed") {
              return Effect.succeed(event);
            }
            return Effect.logWarning("dropping provider event from stale provider instance", {
              threadId: event.threadId,
              provider: event.provider,
              eventInstanceId: event.providerInstanceId,
              bindingInstanceId,
              eventType: event.type,
            }).pipe(Effect.as(null));
          }
          if (event.providerInstanceId === undefined && bindingInstanceId !== undefined) {
            if (event.provider === "codex" && bindingInstanceId !== event.provider) {
              return Effect.logWarning("dropping untagged Codex event for non-default binding", {
                threadId: event.threadId,
                bindingInstanceId,
                eventType: event.type,
              }).pipe(Effect.as(null));
            }
            return Effect.succeed({ ...event, providerInstanceId: bindingInstanceId });
          }
          return Effect.succeed(event);
        }),
        Effect.catch((error) =>
          Effect.logWarning("failed to read provider runtime binding for event correlation", {
            threadId: event.threadId,
            provider: event.provider,
            error,
          }).pipe(Effect.as(event)),
        ),
      );

    const persistCanonicalRuntimeEvent = (
      event: ProviderRuntimeEvent,
    ): Effect.Effect<PersistedProviderRuntimeEvent | undefined, unknown> => {
      const persistence: Effect.Effect<PersistedProviderRuntimeEvent | undefined, unknown> =
        options?.persistRuntimeEvent
          ? options.persistRuntimeEvent(event)
          : Effect.succeed(undefined);

      return Effect.uninterruptible(
        persistence.pipe(
          Effect.tap(() =>
            canonicalEventLogger ? canonicalEventLogger.write(event, null) : Effect.void,
          ),
        ),
      );
    };

    const publishRuntimeEvent = (
      event: ProviderRuntimeEvent,
      persisted: PersistedProviderRuntimeEvent | undefined,
    ): Effect.Effect<void> =>
      PubSub.publish(runtimeEventPubSub, {
        event,
        ...(persisted === undefined ? {} : { persisted }),
      }).pipe(
        Effect.map((published) => {
          if (published) runtimeEventPublicationVersion += 1;
        }),
        Effect.catchCauseIf(
          (cause) =>
            persisted !== undefined &&
            runtimeEventFanoutJournalOnly &&
            PubSub.isShutdownUnsafe(runtimeEventPubSub) &&
            Cause.hasInterruptsOnly(cause),
          () => Effect.void,
        ),
      );

    const upsertSessionBinding = (
      session: ProviderSession,
      threadId: ThreadId,
      extra?: {
        readonly lifecycleGeneration?: string;
        readonly modelSelection?: unknown;
        readonly providerOptions?: unknown;
        readonly codexImportHome?: string;
        readonly enableComputerControl?: boolean;
        readonly autoApproveSynaraTools?: boolean;
        readonly additionalDirectories?: ReadonlyArray<string>;
        readonly providerInstanceId?: string;
        readonly lastRuntimeEvent?: string;
        readonly lastRuntimeEventAt?: string;
        readonly runtimePayload?: Record<string, unknown>;
        readonly launchOptionsAuthoritative?: boolean;
      },
    ) =>
      directory.upsert({
        threadId,
        provider: session.provider,
        providerInstanceId:
          session.providerInstanceId ?? extra?.providerInstanceId ?? session.provider,
        runtimeMode: session.runtimeMode,
        status: toRuntimeStatus(session),
        ...(extra?.lifecycleGeneration !== undefined
          ? { lifecycleGeneration: extra.lifecycleGeneration }
          : {}),
        ...(session.resumeCursor !== undefined ? { resumeCursor: session.resumeCursor } : {}),
        runtimePayload: {
          ...toRuntimePayloadFromSession(session, credentialsFingerprintKey, extra),
          ...extra?.runtimePayload,
        },
      });

    const markThreadStopped = (
      threadId: ThreadId,
      stoppedAt: string,
      session?: ProviderSession,
    ): Effect.Effect<void, ProviderSessionDirectoryWriteError> =>
      session
        ? sessionWithPersistedProviderInstance(session).pipe(
            Effect.flatMap((hydratedSession) =>
              directory.upsert({
                threadId,
                provider: hydratedSession.provider,
                providerInstanceId: hydratedSession.providerInstanceId ?? hydratedSession.provider,
                runtimeMode: hydratedSession.runtimeMode,
                status: "stopped",
                ...(hydratedSession.resumeCursor !== undefined
                  ? { resumeCursor: hydratedSession.resumeCursor }
                  : {}),
                runtimePayload: {
                  ...toRuntimePayloadFromSession(hydratedSession, credentialsFingerprintKey, {
                    lastRuntimeEvent: "provider.stopAll",
                    lastRuntimeEventAt: stoppedAt,
                  }),
                  activeTurnId: null,
                },
              }),
            ),
          )
        : directory.getBinding(threadId).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(
                    new ProviderValidationError({
                      operation: "ProviderService.markThreadStopped",
                      issue: `No persisted provider binding found for thread '${threadId}'.`,
                    }),
                  ),
                onSome: (binding) =>
                  directory.upsert({
                    threadId,
                    provider: binding.provider,
                    providerInstanceId: binding.providerInstanceId,
                    ...(binding.adapterKey !== undefined ? { adapterKey: binding.adapterKey } : {}),
                    ...(binding.runtimeMode !== undefined
                      ? { runtimeMode: binding.runtimeMode }
                      : {}),
                    status: "stopped",
                    runtimePayload: {
                      activeTurnId: null,
                      lastRuntimeEvent: "provider.stopAll",
                      lastRuntimeEventAt: stoppedAt,
                    },
                  }),
              }),
            ),
          );

    let runtimeCursorWriteVersion = 0;
    let shutdownStartedAt: string | undefined;
    let acceptingProviderWork = true;
    let activeProviderWork = 0;
    const activeProviderFibers = new Set<Fiber.Fiber<unknown, unknown>>();
    const providerWorkDrained = yield* Deferred.make<void>();
    const withProviderWork = <A, E, R>(
      operation: string,
      work: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | ProviderValidationError, R> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.suspend<A, E | ProviderValidationError, R>(() => {
          if (!acceptingProviderWork)
            return Effect.fail(toValidationError(operation, "Provider runtime is closing"));
          activeProviderWork += 1;
          return Effect.gen(function* () {
            const fiber = yield* work.pipe(Effect.interruptible, Effect.forkChild);
            activeProviderFibers.add(fiber);
            if (!acceptingProviderWork) yield* Fiber.interrupt(fiber);
            return yield* restore(Fiber.join(fiber)).pipe(
              Effect.ensuring(Fiber.interrupt(fiber)),
              Effect.ensuring(Effect.sync(() => activeProviderFibers.delete(fiber))),
            );
          }).pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                activeProviderWork -= 1;
                if (!acceptingProviderWork && activeProviderWork === 0)
                  yield* Deferred.succeed(providerWorkDrained, undefined);
              }),
            ),
          );
        }),
      );
    let shutdownRetryDeadline: number | undefined;
    let shutdownSessionExits:
      | {
          readonly pending: Map<
            ThreadId,
            {
              readonly provider: ProviderSession["provider"];
              readonly generation: string | undefined;
            }
          >;
          readonly drained: Deferred.Deferred<void>;
        }
      | undefined;
    const recordShutdownSessionExit = (event: ProviderRuntimeEvent): Effect.Effect<void> =>
      Effect.sync(() => {
        if (
          event.type !== "session.exited" ||
          isSubagentChildRuntimeEvent(event) ||
          !shutdownSessionExits
        )
          return;
        const expected = shutdownSessionExits.pending.get(event.threadId);
        if (
          !expected ||
          expected.provider !== event.provider ||
          expected.generation !== event.lifecycleGeneration
        ) {
          return;
        }
        shutdownSessionExits.pending.delete(event.threadId);
        if (shutdownSessionExits.pending.size === 0) {
          Deferred.doneUnsafe(shutdownSessionExits.drained, Effect.void);
        }
      });
    const latestRuntimeCursorWriteByThread = new Map<
      ThreadId,
      { readonly version: number; readonly resumeCursor: unknown }
    >();

    const captureResumeCursorFromActiveSession = (
      event: ProviderRuntimeEvent,
    ): Effect.Effect<unknown | null | undefined> => {
      if (!shouldRefreshResumeCursorForEvent(event)) {
        return Effect.succeed(undefined);
      }

      return Effect.gen(function* () {
        if (!Schema.is(ProviderKind)(event.provider)) {
          return undefined;
        }
        const adapter = yield* registry.getByProvider(event.provider);
        const sessions = yield* adapter.listSessions();
        const activeSession = sessions.find(
          (session) =>
            session.threadId === event.threadId &&
            (event.providerInstanceId === undefined ||
              sessionMatchesProviderInstance(session, event.providerInstanceId)),
        );
        return activeSession?.resumeCursor;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("provider.session.resume_cursor_refresh_failed", {
            threadId: event.threadId,
            provider: event.provider,
            eventType: event.type,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(undefined)),
        ),
      );
    };

    // A turn that settles before sendTurn's running upsert must not be re-marked running; sends overlap, so keep a set per thread.
    const recentlyCompletedTurnsByThread = new Map<ThreadId, Set<string>>();
    const recordRecentlyCompletedTurn = (threadId: ThreadId, turnId: string): void => {
      let turns = recentlyCompletedTurnsByThread.get(threadId);
      if (turns === undefined) {
        turns = new Set();
        recentlyCompletedTurnsByThread.set(threadId, turns);
      }
      turns.delete(turnId);
      turns.add(turnId);
    };
    const consumeRecentlyCompletedTurn = (threadId: ThreadId, turnId: string): boolean => {
      const turns = recentlyCompletedTurnsByThread.get(threadId);
      if (turns === undefined || !turns.has(turnId)) {
        return false;
      }
      turns.delete(turnId);
      if (turns.size === 0) {
        recentlyCompletedTurnsByThread.delete(threadId);
      }
      return true;
    };

    // Serializes binding writes so a terminal event cannot land between sendTurn's settled check and its running upsert.
    const bindingWriteLock = makeKeyedLock<ThreadId>();
    const withBindingWriteLock = bindingWriteLock.withLock;

    interface StartedTurnPersistenceInput {
      readonly threadId: ThreadId;
      readonly provider: ProviderRuntimeBinding["provider"];
      readonly providerInstanceId?: ProviderRuntimeBinding["providerInstanceId"];
      readonly turnId: string;
      readonly generation: number;
      readonly lifecycleGeneration?: string;
      readonly resumeCursor?: unknown;
      readonly modelSelection?: unknown;
      readonly lastRuntimeEvent: string;
    }
    interface ThreadDispatchState {
      nextGeneration: number;
      latestGeneration: number;
      ownerGeneration: number;
      readonly inFlightGenerations: Set<number>;
      readonly outstandingTurnIds: Set<string>;
      readonly successfulResults: Map<number, StartedTurnPersistenceInput>;
    }
    const dispatchStateByThread = new Map<ThreadId, ThreadDispatchState>();
    const getDispatchState = (threadId: ThreadId): ThreadDispatchState => {
      let state = dispatchStateByThread.get(threadId);
      if (!state) {
        state = {
          nextGeneration: 0,
          latestGeneration: 0,
          ownerGeneration: 0,
          inFlightGenerations: new Set(),
          outstandingTurnIds: new Set(),
          successfulResults: new Map(),
        };
        dispatchStateByThread.set(threadId, state);
      }
      return state;
    };
    const beginTurnDispatch = (threadId: ThreadId): number => {
      const state = getDispatchState(threadId);
      const generation = state.nextGeneration + 1;
      state.nextGeneration = generation;
      state.latestGeneration = generation;
      state.inFlightGenerations.add(generation);
      return generation;
    };
    const cleanupDispatchState = (threadId: ThreadId): void => {
      const state = dispatchStateByThread.get(threadId);
      if (
        state &&
        state.inFlightGenerations.size === 0 &&
        state.outstandingTurnIds.size === 0 &&
        state.successfulResults.size === 0
      ) {
        dispatchStateByThread.delete(threadId);
      }
    };
    const rememberSuccessfulTurnDispatch = (input: StartedTurnPersistenceInput): void => {
      const state = getDispatchState(input.threadId);
      state.outstandingTurnIds.add(input.turnId);
      state.successfulResults.set(input.generation, input);
    };
    const hasAmbiguousTerminalTurn = (threadId: ThreadId): boolean => {
      const state = dispatchStateByThread.get(threadId);
      return (
        state !== undefined &&
        (state.outstandingTurnIds.size > 1 ||
          state.inFlightGenerations.size > 1 ||
          (state.outstandingTurnIds.size > 0 && state.inFlightGenerations.size > 0))
      );
    };

    const persistStartedTurn = (input: StartedTurnPersistenceInput) => {
      let persistenceAttempted = false;
      const rollbackFailedPersistence = Effect.sync(() => {
        if (!persistenceAttempted) return;
        const state = dispatchStateByThread.get(input.threadId);
        state?.successfulResults.delete(input.generation);
        state?.outstandingTurnIds.delete(input.turnId);
        cleanupDispatchState(input.threadId);
      });
      const markPersistenceSucceeded = (ownsLifecycle: boolean): void => {
        const state = getDispatchState(input.threadId);
        if (ownsLifecycle) state.ownerGeneration = input.generation;
        for (const generation of state.successfulResults.keys()) {
          if (generation <= input.generation) state.successfulResults.delete(generation);
        }
      };

      return withBindingWriteLock(
        input.threadId,
        Effect.gen(function* () {
          if (getDispatchState(input.threadId).latestGeneration !== input.generation) {
            return;
          }
          const existingBinding = yield* directory.getBinding(input.threadId);
          const enableComputerControl =
            Option.isSome(existingBinding) &&
            readPersistedComputerControl(existingBinding.value.runtimePayload);
          // Persist only a generation that is still current, so a delayed older dispatch never regresses the row.
          const dispatchLifecycleGeneration =
            input.lifecycleGeneration !== undefined &&
            lifecycle.currentGeneration(input.threadId) === input.lifecycleGeneration
              ? input.lifecycleGeneration
              : undefined;
          const completedBeforePersistence = consumeRecentlyCompletedTurn(
            input.threadId,
            input.turnId,
          );
          if (completedBeforePersistence) {
            getDispatchState(input.threadId).outstandingTurnIds.delete(input.turnId);
          }
          persistenceAttempted = true;
          if (completedBeforePersistence) {
            if (Option.isSome(existingBinding)) {
              markPersistenceSucceeded(false);
              return;
            }
            yield* directory.upsert({
              threadId: input.threadId,
              provider: input.provider,
              ...(input.providerInstanceId !== undefined
                ? { providerInstanceId: input.providerInstanceId }
                : {}),
              status: "stopped",
              ...(dispatchLifecycleGeneration !== undefined
                ? { lifecycleGeneration: dispatchLifecycleGeneration }
                : {}),
              ...(input.resumeCursor !== undefined ? { resumeCursor: input.resumeCursor } : {}),
              ...(input.modelSelection !== undefined || enableComputerControl
                ? {
                    runtimePayload: {
                      ...(input.modelSelection !== undefined
                        ? { modelSelection: input.modelSelection }
                        : {}),
                      ...(enableComputerControl ? { enableComputerControl: true } : {}),
                    },
                  }
                : {}),
            });
            markPersistenceSucceeded(false);
            return;
          }

          clearRuntimeIdleTimer(input.threadId);
          yield* directory.upsert({
            threadId: input.threadId,
            provider: input.provider,
            ...(input.providerInstanceId !== undefined
              ? { providerInstanceId: input.providerInstanceId }
              : {}),
            status: "running",
            ...(dispatchLifecycleGeneration !== undefined
              ? { lifecycleGeneration: dispatchLifecycleGeneration }
              : {}),
            ...(input.resumeCursor !== undefined ? { resumeCursor: input.resumeCursor } : {}),
            runtimePayload: {
              ...(input.modelSelection !== undefined
                ? { modelSelection: input.modelSelection }
                : {}),
              ...(enableComputerControl ? { enableComputerControl: true } : {}),
              activeTurnId: input.turnId,
              lastRuntimeEvent: input.lastRuntimeEvent,
              lastRuntimeEventAt: new Date().toISOString(),
            },
          });
          markPersistenceSucceeded(true);
        }),
      ).pipe(Effect.onError(() => rollbackFailedPersistence));
    };

    const finishTurnDispatch = (
      threadId: ThreadId,
      generation: number,
    ): Effect.Effect<void, ProviderSessionDirectoryWriteError> =>
      Effect.gen(function* () {
        const candidate = yield* Effect.sync(() => {
          const state = getDispatchState(threadId);
          state.inFlightGenerations.delete(generation);
          if (state.latestGeneration === generation && !state.successfulResults.has(generation)) {
            state.latestGeneration = Math.max(
              state.ownerGeneration,
              ...state.inFlightGenerations,
              ...state.successfulResults.keys(),
            );
          }
          return state.successfulResults.get(state.latestGeneration);
        });
        if (candidate !== undefined) {
          yield* persistStartedTurn(candidate);
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            const state = dispatchStateByThread.get(threadId);
            if (state?.inFlightGenerations.size === 0) {
              recentlyCompletedTurnsByThread.delete(threadId);
            }
            cleanupDispatchState(threadId);
          }),
        ),
      );

    const runTurnDispatch = <A, E, R>(
      threadId: ThreadId,
      dispatch: (generation: number) => Effect.Effect<A, E, R>,
    ) =>
      runIdleSensitiveProviderWork(
        threadId,
        Effect.suspend(() => {
          const generation = beginTurnDispatch(threadId);
          return dispatch(generation).pipe(
            Effect.ensuring(finishTurnDispatch(threadId, generation).pipe(Effect.ignore)),
          );
        }),
      );

    const updateSessionBindingFromRuntimeEvent = (
      event: ProviderRuntimeEvent,
    ): Effect.Effect<void> => {
      // A subagent's tasks run in the launching thread's runtime and must count as live work, or idle teardown stops that runtime.
      if (event.providerRefs?.providerParentThreadId !== undefined) {
        if (
          event.type === "task.started" ||
          event.type === "task.progress" ||
          event.type === "task.updated" ||
          event.type === "task.completed"
        ) {
          reconcileRuntimeIdleTimer(event);
        }
        return Effect.void;
      }
      switch (event.type) {
        case "session.started":
        case "session.state.changed":
        case "thread.started":
        case "thread.state.changed":
        case "turn.started":
        case "turn.tasks.updated":
        case "model.rerouted":
        case "turn.completed":
        case "turn.aborted":
        case "session.exited":
        case "runtime.error":
          break;
        default:
          return Effect.sync(() => reconcileRuntimeIdleTimer(event));
      }

      return Effect.gen(function* () {
        const liveResumeCursor = yield* captureResumeCursorFromActiveSession(event);
        yield* withBindingWriteLock(
          event.threadId,
          Effect.gen(function* () {
            if (event.type === "turn.started" && event.turnId !== undefined) {
              getDispatchState(event.threadId).outstandingTurnIds.add(String(event.turnId));
            }
            if (
              (event.type === "turn.completed" || event.type === "turn.aborted") &&
              event.turnId !== undefined &&
              (dispatchStateByThread.get(event.threadId)?.inFlightGenerations.size ?? 0) > 0
            ) {
              recordRecentlyCompletedTurn(event.threadId, String(event.turnId));
            }
            const binding = Option.getOrUndefined(yield* directory.getBinding(event.threadId));
            if (!binding) {
              reconcileRuntimeIdleTimer(event);
              return;
            }
            if (binding.provider !== event.provider) {
              return;
            }
            if (
              event.lifecycleGeneration !== undefined &&
              binding.lifecycleGeneration !== event.lifecycleGeneration
            ) {
              // Mirror the pump gate's acceptance here, or the accepted event is published but the binding keeps the dead lifecycle state.
              const boundActiveTurnId = runtimeActiveTurnId(binding.runtimePayload);
              const staleTerminalSettlesThread =
                isTerminalRuntimeEvent(event) &&
                (lifecycle.currentGeneration(event.threadId) === undefined ||
                  binding.lifecycleGeneration === event.lifecycleGeneration ||
                  (event.turnId !== undefined && boundActiveTurnId === String(event.turnId)));
              if (!staleTerminalSettlesThread) {
                return;
              }
            }

            const currentActiveTurnId = runtimeActiveTurnId(binding.runtimePayload);
            if (
              event.type === "turn.started" &&
              !isStartedTurnApplicable({
                activeTurnId: currentActiveTurnId,
                eventTurnId: event.turnId === undefined ? undefined : String(event.turnId),
                reviewContinuationOf: event.payload.reviewContinuationOf,
              })
            ) {
              return;
            }
            if (event.type === "turn.started" && event.payload.reviewContinuationOf) {
              const previous = event.payload.reviewContinuationOf;
              const dispatch = dispatchStateByThread.get(event.threadId);
              dispatch?.outstandingTurnIds.delete(previous);
              if (dispatch?.inFlightGenerations.size)
                recordRecentlyCompletedTurn(event.threadId, previous);
            }
            if (event.type === "turn.completed" || event.type === "turn.aborted") {
              const applicability = classifyTerminalTurnApplicability({
                activeTurnId: currentActiveTurnId,
                eventTurnId: event.turnId === undefined ? undefined : String(event.turnId),
                hasAmbiguousTurns: hasAmbiguousTerminalTurn(event.threadId),
              });
              if (!applicability.applicable) {
                if (event.turnId !== undefined) {
                  dispatchStateByThread
                    .get(event.threadId)
                    ?.outstandingTurnIds.delete(String(event.turnId));
                  cleanupDispatchState(event.threadId);
                }
                if (applicability.reason === "ambiguous-missing-turn-id") {
                  yield* Effect.logWarning("provider.session.ambiguous_terminal_event_ignored", {
                    threadId: event.threadId,
                    eventType: event.type,
                  });
                }
                return;
              }
              if (event.turnId === undefined && applicability.resolvedTurnId !== undefined) {
                recordRecentlyCompletedTurn(event.threadId, applicability.resolvedTurnId);
              }
              if (applicability.resolvedTurnId !== undefined) {
                dispatchStateByThread
                  .get(event.threadId)
                  ?.outstandingTurnIds.delete(applicability.resolvedTurnId);
                cleanupDispatchState(event.threadId);
              }
            }
            const activeTurnId =
              event.type === "turn.started"
                ? (event.turnId ?? null)
                : event.type === "thread.state.changed" && event.payload.state === "compacted"
                  ? (event.turnId ?? currentActiveTurnId)
                  : event.type === "turn.completed" ||
                      event.type === "turn.aborted" ||
                      (event.type === "thread.state.changed" &&
                        (event.payload.state === "archived" ||
                          event.payload.state === "closed" ||
                          event.payload.state === "error")) ||
                      event.type === "session.exited" ||
                      event.type === "runtime.error" ||
                      (event.type === "session.state.changed" &&
                        (event.payload.state === "ready" ||
                          event.payload.state === "stopped" ||
                          event.payload.state === "error"))
                    ? null
                    : currentActiveTurnId;
            const lastError = runtimeLastErrorForEvent(event);
            const resumeCursor = liveResumeCursor ?? binding.resumeCursor;
            const eventStatus = runtimeStatusForEvent(event, activeTurnId);
            const preserveShutdownStop =
              shutdownStartedAt !== undefined && eventStatus === "running";

            yield* directory.upsert({
              threadId: event.threadId,
              provider: binding.provider,
              providerInstanceId: binding.providerInstanceId,
              ...(binding.adapterKey !== undefined ? { adapterKey: binding.adapterKey } : {}),
              ...(binding.runtimeMode !== undefined ? { runtimeMode: binding.runtimeMode } : {}),
              status: preserveShutdownStop ? "stopped" : eventStatus,
              ...(resumeCursor !== undefined ? { resumeCursor } : {}),
              runtimePayload: {
                ...(readPersistedComputerControl(binding.runtimePayload)
                  ? { enableComputerControl: true }
                  : {}),
                activeTurnId: preserveShutdownStop ? null : activeTurnId,
                lastRuntimeEvent: preserveShutdownStop ? "provider.stopAll" : event.type,
                lastRuntimeEventAt: preserveShutdownStop ? shutdownStartedAt : event.createdAt,
                ...(lastError !== undefined ? { lastError } : {}),
                ...(runtimeEventRetiredGatewayTurnAuthority(event)
                  ? { [AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED]: true }
                  : {}),
              },
            });
            if (liveResumeCursor !== undefined && liveResumeCursor !== null) {
              runtimeCursorWriteVersion += 1;
              latestRuntimeCursorWriteByThread.set(event.threadId, {
                version: runtimeCursorWriteVersion,
                resumeCursor: liveResumeCursor,
              });
            }
            if (event.type === "session.exited") {
              const dispatchState = dispatchStateByThread.get(event.threadId);
              if (dispatchState) {
                dispatchState.latestGeneration = dispatchState.nextGeneration + 1;
                dispatchState.nextGeneration = dispatchState.latestGeneration;
                dispatchState.outstandingTurnIds.clear();
                dispatchState.successfulResults.clear();
              }
              recentlyCompletedTurnsByThread.delete(event.threadId);
              cleanupDispatchState(event.threadId);
            }
            reconcileRuntimeIdleTimer(event);
          }),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("provider.session.runtime_binding_update_failed", {
            threadId: event.threadId,
            eventType: event.type,
            cause: Cause.pretty(cause),
          }),
        ),
      );
    };

    const providers = yield* registry.listProviders();
    const adapters = yield* Effect.forEach(providers, (provider) =>
      registry.getByProvider(provider),
    );
    const runtimeEventPumpHealth = makeProviderRuntimeEventPumpHealthRegistry(providers);
    let scheduleRetiredGatewaySessionRecovery = (
      _event: ProviderRuntimeEvent,
    ): Effect.Effect<void> => Effect.void;
    const processRuntimeEvent = (event: ProviderRuntimeEvent): Effect.Effect<void, unknown> =>
      Effect.uninterruptible(
        Effect.suspend(() => {
          const journalAndPublish = (acceptedEvent: ProviderRuntimeEvent) =>
            correlateRuntimeEvent(acceptedEvent).pipe(
              Effect.flatMap((canonicalEvent) => {
                if (canonicalEvent === null) {
                  return Effect.void;
                }
                return persistCanonicalRuntimeEvent(canonicalEvent).pipe(
                  Effect.flatMap((persisted) =>
                    Effect.sync(() => {
                      if (canonicalEvent.type === "turn.started") {
                        reconcileRuntimeIdleTimer(canonicalEvent);
                      }
                    }).pipe(
                      Effect.andThen(updateSessionBindingFromRuntimeEvent(canonicalEvent)),
                      Effect.andThen(publishRuntimeEvent(canonicalEvent, persisted)),
                      Effect.andThen(recordShutdownSessionExit(canonicalEvent)),
                      Effect.andThen(scheduleRetiredGatewaySessionRecovery(canonicalEvent)),
                    ),
                  ),
                );
              }),
            );
          const canonicalEvent = event;
          if (
            event.lifecycleGeneration !== undefined &&
            lifecycle.currentGeneration(event.threadId) !== event.lifecycleGeneration
          ) {
            const currentGeneration = lifecycle.currentGeneration(event.threadId);
            // Stale-generation settling events (terminals, interaction resolutions) must pass, or dead runtimes leave threads working and rows pending.
            const staleEventIsSettling =
              (isStaleSettlingRuntimeEvent(event) || event.type === "item.completed") &&
              (currentGeneration === undefined ||
                event.turnId !== undefined ||
                (isTerminalRuntimeEvent(event) && !isSubagentChildRuntimeEvent(event)));
            if (event.type === "task.completed") {
              return Effect.logInfo("provider.session.stale_generation_terminal_event_accepted", {
                threadId: event.threadId,
                provider: event.provider,
                eventType: event.type,
                eventLifecycleGeneration: event.lifecycleGeneration,
                currentLifecycleGeneration: currentGeneration,
              }).pipe(Effect.andThen(() => journalAndPublish(canonicalEvent)));
            }
            if (
              currentGeneration !== undefined &&
              isSubagentChildRuntimeEvent(event) &&
              staleEventIsSettling
            ) {
              return Effect.logInfo("provider.session.stale_generation_terminal_event_accepted", {
                threadId: event.threadId,
                provider: event.provider,
                eventType: event.type,
                eventLifecycleGeneration: event.lifecycleGeneration,
                currentLifecycleGeneration: currentGeneration,
              }).pipe(Effect.andThen(() => journalAndPublish(canonicalEvent)));
            }
            if (!staleEventIsSettling) {
              // Warn, not debug: a persistent generation mismatch silently drops every runtime event for the thread.
              return Effect.logWarning("provider.session.stale_generation_event_ignored", {
                threadId: event.threadId,
                provider: event.provider,
                eventType: event.type,
                eventLifecycleGeneration: event.lifecycleGeneration,
                currentLifecycleGeneration: currentGeneration,
              });
            }
            if (currentGeneration !== undefined) {
              return directory.getBinding(event.threadId).pipe(
                Effect.flatMap((maybeBinding) => {
                  const binding = Option.getOrUndefined(maybeBinding);
                  const boundActiveTurnId = binding
                    ? runtimeActiveTurnId(binding.runtimePayload)
                    : undefined;
                  const canSettleBinding =
                    binding !== undefined &&
                    ((isTerminalRuntimeEvent(event) &&
                      binding.lifecycleGeneration === event.lifecycleGeneration) ||
                      (event.turnId !== undefined && boundActiveTurnId === String(event.turnId)));
                  if (!canSettleBinding) {
                    return Effect.logWarning("provider.session.stale_generation_event_ignored", {
                      threadId: event.threadId,
                      provider: event.provider,
                      eventType: event.type,
                      eventLifecycleGeneration: event.lifecycleGeneration,
                      currentLifecycleGeneration: currentGeneration,
                    });
                  }
                  return Effect.logInfo(
                    "provider.session.stale_generation_terminal_event_accepted",
                    {
                      threadId: event.threadId,
                      provider: event.provider,
                      eventType: event.type,
                      eventLifecycleGeneration: event.lifecycleGeneration,
                      currentLifecycleGeneration: currentGeneration,
                    },
                  ).pipe(Effect.andThen(() => journalAndPublish(canonicalEvent)));
                }),
              );
            }
          }
          return journalAndPublish(canonicalEvent);
        }),
      );

    const recoverSessionForThread = (input: {
      readonly binding: ProviderRuntimeBinding;
      readonly operation: string;
      readonly interactiveChat?: ProviderInteractiveChat;
    }) =>
      Effect.gen(function* () {
        const threadId = input.binding.threadId;
        const getCurrentBinding = () =>
          directory.getBinding(threadId).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(
                    toValidationError(
                      input.operation,
                      `Cannot recover thread '${threadId}' because its provider binding was removed.`,
                    ),
                  ),
                onSome: Effect.succeed,
              }),
            ),
          );

        // Keep the retiring runtime's generation current until its background work settles, or its terminal task event is rejected as stale.
        const renewedAdapter = yield* lifecycle.runCurrent(threadId, () =>
          Effect.gen(function* () {
            let binding = yield* getCurrentBinding();
            let adapter = yield* getAdapterForBinding(binding);
            const requiresCredentialRotation =
              runtimePayloadRecord(binding.runtimePayload)[
                AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED
              ] === true || (yield* adapterReportsRetiredGatewayCredential(adapter, threadId));
            if (!requiresCredentialRotation) {
              return;
            }

            if (!(yield* adapter.hasSession(threadId))) {
              return;
            }

            yield* waitForLiveRuntimeTasksToSettle(threadId);

            binding = yield* getCurrentBinding();
            adapter = yield* getAdapterForBinding(binding);
            if (
              runtimePayloadRecord(binding.runtimePayload)[
                AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED
              ] !== true &&
              !(yield* adapterReportsRetiredGatewayCredential(adapter, threadId))
            ) {
              return;
            }
            if (!(yield* adapter.hasSession(threadId))) {
              return;
            }

            const activeSession = (yield* adapter.listSessions()).find(
              (session) => session.threadId === threadId,
            );
            if (activeSession?.resumeCursor !== undefined) {
              yield* withBindingWriteLock(
                threadId,
                directory.upsert({
                  threadId,
                  provider: binding.provider,
                  providerInstanceId: binding.providerInstanceId,
                  resumeCursor: activeSession.resumeCursor,
                }),
              );
            }
            inheritedRuntimeGenerations.delete(threadId);
            if (
              adapter.renewAgentGatewayCredential &&
              (yield* adapter.renewAgentGatewayCredential(threadId))
            ) {
              yield* withBindingWriteLock(
                threadId,
                directory.upsert({
                  threadId,
                  provider: binding.provider,
                  providerInstanceId: binding.providerInstanceId,
                  runtimePayload: { [AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED]: false },
                }),
              );
              return adapter;
            }
            yield* adapter.stopSession(threadId);
          }),
        );

        if (renewedAdapter) return renewedAdapter;

        return yield* lifecycle.run(threadId, (lease) =>
          Effect.gen(function* () {
            const binding = yield* getCurrentBinding();
            const hasPersistedResumeCursor = hasResumeCursor(binding.resumeCursor);
            const persistedCwd = readPersistedCwd(binding.runtimePayload);
            const persistedModelSelection = readPersistedModelSelection(binding.runtimePayload);
            const persistedProviderOptions = readPersistedProviderOptions(binding.runtimePayload);
            const persistedPayloadProviderInstanceId = readPersistedProviderInstanceId(
              binding.runtimePayload,
            );
            const persistedProviderInstanceId = providerInstanceIdFromBinding(binding);
            const hasProviderInstanceBinding = bindingHasExplicitProviderInstance({
              binding,
              persistedPayloadProviderInstanceId,
              persistedModelSelection,
            });
            const resolved = yield* resolveLaunchProviderInstance({
              operation: input.operation,
              ...providerKindConstraint(binding.provider),
              providerInstanceId: persistedProviderInstanceId,
              ...(persistedModelSelection ? { modelSelection: persistedModelSelection } : {}),
              ...(!hasProviderInstanceBinding && persistedProviderOptions
                ? {
                    providerOptions: persistedProviderOptions,
                    providerOptionsPrecedence: "caller" as const,
                  }
                : {}),
            });
            const codexImportHome = codexImportHomeForBinding(binding);
            if (
              binding.provider === "codex" &&
              !codexImportHome &&
              (yield* isMateCoordinator(threadId, input.operation))
            ) {
              return yield* toValidationError(
                input.operation,
                "Start the Mate chat before resuming it privately.",
              );
            }
            const currentContinuationIdentity =
              hasPersistedResumeCursor && binding.provider === resolved.instance.driver
                ? yield* prepareContinuationIdentityForCompatibility({
                    operation: input.operation,
                    provider: resolved.instance.driver,
                    providerOptions: resolved.providerOptions,
                    persistedIdentity: readPersistedContinuationIdentity(binding.runtimePayload),
                    ...(codexImportHome ? { codexImportHome } : {}),
                  })
                : undefined;
            const canReusePersistedResumeCursor =
              hasPersistedResumeCursor &&
              persistedContinuationMatchesLaunch({
                binding,
                provider: resolved.instance.driver,
                providerInstanceId: resolved.instance.instanceId,
                providerOptions: resolved.providerOptions,
                credentialsFingerprintKey,
                currentIdentity: currentContinuationIdentity,
              });
            const expectedCodexContinuationGeneration = canReusePersistedResumeCursor
              ? codexSharedContinuationGeneration(currentContinuationIdentity)
              : undefined;
            if (
              canReusePersistedResumeCursor &&
              resolved.instance.driver === "codex" &&
              expectedCodexContinuationGeneration === undefined
            ) {
              return yield* toValidationError(
                input.operation,
                "Cannot recover a Codex native thread because the persisted continuation source has no verified generation.",
              );
            }
            if (
              hasPersistedResumeCursor &&
              providerUsesProtectedNativeContinuation(resolved.instance.driver) &&
              !canReusePersistedResumeCursor
            ) {
              return yield* toValidationError(
                input.operation,
                incompatibleContinuationMessage({
                  threadId: binding.threadId,
                  previousProvider: binding.provider,
                  previousInstanceId: providerInstanceIdFromBinding(binding),
                  nextProvider: resolved.instance.driver,
                  nextInstanceId: resolved.instance.instanceId,
                }),
              );
            }
            const adapter = yield* getAdapterForInstance(resolved.instance);
            const providerAdapter = yield* registry.getByProvider(resolved.instance.driver);
            const requiresCredentialRotation =
              runtimePayloadRecord(binding.runtimePayload)[
                AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED
              ] === true;
            const activeSession = (yield* providerAdapter.listSessions()).find(
              (session) => session.threadId === threadId,
            );
            const hasLiveSession =
              activeSession !== undefined && (yield* providerAdapter.hasSession(threadId));
            const sameProviderInstance =
              activeSession !== undefined &&
              sessionMatchesProviderInstance(
                activeSession,
                resolved.instance.instanceId,
                persistedProviderInstanceId,
              );

            // A concurrent recovery may have won between the drain and restart
            // phases. Adopt its fresh runtime instead of replacing it again.
            if (hasLiveSession && sameProviderInstance && !requiresCredentialRotation) {
              lease.adopt(binding.lifecycleGeneration ?? "legacy");
              return adapter;
            }

            const devinResumeId =
              providerAdapter.provider === "devin" &&
              !hasLiveSession &&
              sameProviderInstance &&
              canReusePersistedResumeCursor &&
              !requiresCredentialRotation
                ? parseDevinResumeCursor(binding.resumeCursor)?.sessionId
                : undefined;
            // Devin's startSession carries pending tasks across a same-session
            // resume. Stopping the retained context here would discard them first.
            const keepDevinForResume =
              devinResumeId !== undefined &&
              devinResumeId === parseDevinResumeCursor(activeSession?.resumeCursor)?.sessionId &&
              !(yield* adapterReportsRetiredGatewayCredential(providerAdapter, threadId));
            if (activeSession && !keepDevinForResume) {
              yield* providerAdapter.stopSession(threadId).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("provider.session.stop-stale-failed", {
                    threadId,
                    provider: providerAdapter.provider,
                    providerInstanceId: activeSession.providerInstanceId,
                    cause: Cause.pretty(cause),
                  }),
                ),
              );
            }

            if (
              activeSession &&
              requiresCredentialRotation &&
              (yield* providerAdapter.hasSession(threadId))
            ) {
              return yield* toValidationError(
                input.operation,
                `Cannot recover thread '${threadId}' because its retired provider runtime is still active.`,
              );
            }

            if (!canReusePersistedResumeCursor && !requiresCredentialRotation) {
              return yield* toValidationError(
                input.operation,
                `Cannot recover thread '${threadId}' because no provider resume state is persisted.`,
              );
            }

            const persistedComputerControl = readPersistedComputerControl(binding.runtimePayload);
            const persistedAutoApproveSynaraTools = readPersistedAutoApproveSynaraTools(
              binding.runtimePayload,
            );
            const persistedAdditionalDirectories = readPersistedAdditionalDirectories(
              binding.runtimePayload,
            );
            yield* validateAutoRuntimeMode(
              input.operation,
              resolved.instance.driver,
              binding.runtimeMode ?? "full-access",
            );
            yield* ensureProviderEnabled(resolved.instance.driver, input.operation);

            const resumeStartInput = {
              ...resolved.compactionOptions,
              threadId,
              provider: resolved.instance.driver,
              ...(resolved.instance.driver === "claudeAgent" && input.interactiveChat
                ? { interactiveChat: input.interactiveChat }
                : {}),
              providerInstanceId: resolved.instance.instanceId,
              lifecycleGeneration: lease.generation,
              ...(persistedCwd ? { cwd: persistedCwd } : {}),
              ...(resolved.modelSelection ? { modelSelection: resolved.modelSelection } : {}),
              ...(resolved.providerOptions ? { providerOptions: resolved.providerOptions } : {}),
              ...(persistedComputerControl ? { enableComputerControl: true } : {}),
              ...(persistedAutoApproveSynaraTools ? { autoApproveSynaraTools: true } : {}),
              ...(persistedAdditionalDirectories.length > 0
                ? { additionalDirectories: persistedAdditionalDirectories }
                : {}),
              ...(canReusePersistedResumeCursor ? { resumeCursor: binding.resumeCursor } : {}),
              ...(codexImportHome ? { codexImportHome } : {}),
              ...(expectedCodexContinuationGeneration
                ? { expectedCodexContinuationGeneration }
                : {}),
              runtimeMode: binding.runtimeMode ?? "full-access",
            };
            if (shutdownStartedAt !== undefined) {
              return yield* toValidationError(
                input.operation,
                "The provider service is shutting down.",
              );
            }
            inheritedRuntimeGenerations.delete(threadId);
            const resumed = yield* adapter.startSession(resumeStartInput);
            if (resumed.provider !== adapter.provider) {
              return yield* toValidationError(
                input.operation,
                `Adapter/provider mismatch while recovering thread '${threadId}'. Expected '${adapter.provider}', received '${resumed.provider}'.`,
              );
            }
            const resumedWithInstance: ProviderSession = {
              ...resumed,
              providerInstanceId: resolved.instance.instanceId,
            };

            yield* withBindingWriteLock(
              threadId,
              upsertSessionBinding(resumedWithInstance, threadId, {
                lifecycleGeneration: lease.generation,
                ...(resolved.modelSelection ? { modelSelection: resolved.modelSelection } : {}),
                ...(resolved.providerOptions ? { providerOptions: resolved.providerOptions } : {}),
                ...(persistedComputerControl ? { enableComputerControl: true } : {}),
                ...(persistedAutoApproveSynaraTools ? { autoApproveSynaraTools: true } : {}),
                additionalDirectories: persistedAdditionalDirectories,
                launchOptionsAuthoritative: true,
                ...(codexImportHome ? { codexImportHome } : {}),
              }).pipe(
                Effect.andThen(
                  requiresCredentialRotation
                    ? directory.upsert({
                        threadId,
                        provider: binding.provider,
                        providerInstanceId: binding.providerInstanceId,
                        runtimePayload: {
                          [AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED]: false,
                          ...(persistedComputerControl ? { enableComputerControl: true } : {}),
                          ...(persistedAutoApproveSynaraTools
                            ? { autoApproveSynaraTools: true }
                            : {}),
                        },
                      })
                    : Effect.void,
                ),
              ),
            );
            lease.commit();
            return adapter;
          }),
        );
      });

    const retiredGatewaySessionRecoveries = new Set<ThreadId>();
    scheduleRetiredGatewaySessionRecovery = (event) => {
      if (
        (event.type !== "turn.completed" && event.type !== "turn.aborted") ||
        !runtimeEventRetiredGatewayTurnAuthority(event)
      ) {
        return Effect.void;
      }

      return Effect.suspend(() => {
        if (
          shutdownStartedAt !== undefined ||
          retiredGatewaySessionRecoveries.has(event.threadId)
        ) {
          return Effect.void;
        }
        retiredGatewaySessionRecoveries.add(event.threadId);

        return Effect.gen(function* () {
          yield* Effect.yieldNow;
          const binding = Option.getOrUndefined(yield* directory.getBinding(event.threadId));
          if (!binding || shutdownStartedAt !== undefined) return;
          yield* recoverSessionForThread({
            binding,
            operation: "ProviderService.proactiveGatewayCredentialRotation",
          });
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("provider.session.proactive_gateway_rotation_failed", {
              threadId: event.threadId,
              provider: event.provider,
              cause: Cause.pretty(cause),
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              retiredGatewaySessionRecoveries.delete(event.threadId);
            }),
          ),
          Effect.forkIn(runtimeEventProducerScope),
          Effect.asVoid,
        );
      });
    };

    // Start the pumps only after proactive recovery is installed so a queued terminal event can schedule credential rotation.
    yield* Effect.forEach(adapters, (adapter) =>
      runProviderRuntimeEventPump({
        provider: adapter.provider,
        stream: adapter.streamEvents,
        batchAssistantText:
          options?.persistRuntimeEvent !== undefined &&
          adapter.runtimeEventDelivery === "fresh-ids-once",
        onTextBatchFlusher: (flush) => {
          if (flush === undefined) textBatchFlushers.delete(adapter.provider);
          else textBatchFlushers.set(adapter.provider, flush);
        },
        processEvent: processRuntimeEvent,
        updateHealth: runtimeEventPumpHealth.update,
        shutdownRetryDeadline: () => shutdownRetryDeadline,
        isPermanentFailure: (cause) =>
          Option.match(Cause.findErrorOption(cause), {
            onNone: () => false,
            onSome: (error) => error instanceof PersistenceDecodeError,
          }),
        ...(options?.quarantineRuntimeEvent !== undefined
          ? { quarantineEvent: options.quarantineRuntimeEvent }
          : {}),
        ...(options?.runtimeEventRetryBaseDelayMs !== undefined
          ? { retryBaseDelayMs: options.runtimeEventRetryBaseDelayMs }
          : {}),
        ...(options?.runtimeEventRetryMaxDelayMs !== undefined
          ? { retryMaxDelayMs: options.runtimeEventRetryMaxDelayMs }
          : {}),
      }).pipe(Effect.forkIn(runtimeEventProducerScope)),
    ).pipe(Effect.asVoid);

    const findLiveSession = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const matches = yield* Effect.forEach(
          adapters,
          (adapter) =>
            adapter.listSessions().pipe(
              Effect.flatMap((sessions) => {
                const session = sessions.find((candidate) => candidate.threadId === threadId);
                return session
                  ? adapter
                      .hasSession(threadId)
                      .pipe(Effect.map((active) => (active ? { adapter, session } : null)))
                  : Effect.succeed(null);
              }),
              Effect.orElseSucceed(() => null),
            ),
          { concurrency: "unbounded" },
        );
        return matches.find((match) => match !== null) ?? null;
      });

    const findRetainedAdapter = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const matches = yield* Effect.forEach(
          adapters,
          (adapter) =>
            adapter.hasRetainedSession
              ? adapter
                  .hasRetainedSession(threadId)
                  .pipe(Effect.map((retained) => (retained ? adapter : null)))
              : Effect.succeed(null),
          { concurrency: "unbounded" },
        );
        return matches.find((match) => match !== null) ?? null;
      });

    const stopStaleSessionsForThread = (input: {
      readonly threadId: ThreadId;
      readonly provider: ProviderKind;
      readonly providerInstanceId: string;
    }): Effect.Effect<void> =>
      Effect.forEach(
        adapters,
        (adapter) =>
          Effect.gen(function* () {
            const binding = Option.getOrUndefined(
              yield* directory
                .getBinding(input.threadId)
                .pipe(Effect.orElseSucceed(() => Option.none<ProviderRuntimeBinding>())),
            );
            const bindingProviderInstanceId =
              binding?.provider === adapter.provider
                ? providerInstanceIdFromBinding(binding)
                : undefined;
            const activeSessions = yield* adapter.listSessions();
            const staleSession = activeSessions.find((session) => {
              if (session.threadId !== input.threadId) {
                return false;
              }
              if (adapter.provider !== input.provider) {
                return true;
              }
              return !sessionMatchesProviderInstance(
                session,
                input.providerInstanceId,
                bindingProviderInstanceId,
              );
            });
            if (!staleSession) {
              return;
            }
            inheritedRuntimeGenerations.delete(input.threadId);
            yield* adapter.stopSession(input.threadId).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("provider.session.stop-stale-failed", {
                  threadId: input.threadId,
                  provider: adapter.provider,
                  providerInstanceId: staleSession.providerInstanceId,
                  cause: Cause.pretty(cause),
                }),
              ),
            );
          }),
        { discard: true, concurrency: "unbounded" },
      ).pipe(Effect.asVoid);

    const providerInstanceExists = (input: {
      readonly operation: string;
      readonly instanceId: string;
      readonly provider: string;
    }) =>
      serverSettings.getSettings.pipe(
        Effect.mapError((cause) =>
          toValidationError(input.operation, "Failed to load provider instance settings.", cause),
        ),
        Effect.map((settings) =>
          Boolean(
            resolveProviderInstance(settings, {
              instanceId: input.instanceId,
              ...providerKindConstraint(input.provider),
            }),
          ),
        ),
      );

    const resolveRoutableSession = (input: {
      readonly threadId: ThreadId;
      readonly operation: string;
      readonly allowRecovery: boolean;
      readonly interactiveChat?: ProviderInteractiveChat;
      readonly allowDisabled?: boolean;
      readonly allowDeleted?: boolean;
    }) =>
      Effect.gen(function* () {
        const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
        if (!binding) {
          const live = yield* findLiveSession(input.threadId);
          if (live) {
            const liveProviderInstanceId = live.session.providerInstanceId ?? live.session.provider;
            if (input.allowDeleted === true) {
              const exists = yield* providerInstanceExists({
                operation: input.operation,
                instanceId: liveProviderInstanceId,
                provider: live.session.provider,
              });
              if (!exists) {
                return {
                  adapter: live.adapter,
                  threadId: input.threadId,
                  providerInstanceId: liveProviderInstanceId,
                  isActive: true,
                  lifecycleGeneration: lifecycle.currentGeneration(input.threadId),
                } as const;
              }
            }
            const resolved = yield* resolveLaunchProviderInstance({
              operation: input.operation,
              provider: live.session.provider,
              providerInstanceId: liveProviderInstanceId,
              ...(input.allowDisabled !== undefined ? { allowDisabled: input.allowDisabled } : {}),
            });
            return {
              adapter: yield* getAdapterForInstance(
                resolved.instance,
                input.allowDisabled !== undefined
                  ? { allowDisabled: input.allowDisabled }
                  : undefined,
              ),
              threadId: input.threadId,
              providerInstanceId: resolved.instance.instanceId,
              isActive: true,
              lifecycleGeneration: lifecycle.currentGeneration(input.threadId),
            } as const;
          }
          return yield* new ProviderValidationError({
            operation: input.operation,
            issue: `Cannot route thread '${input.threadId}' because no persisted provider binding exists.`,
            reason: "runtime-unavailable",
          });
        }
        const persistedProviderInstanceId = providerInstanceIdFromBinding(binding);
        if (input.allowDeleted === true) {
          const exists = yield* providerInstanceExists({
            operation: input.operation,
            instanceId: persistedProviderInstanceId,
            provider: binding.provider,
          });
          if (!exists) {
            const adapter = yield* getAdapterForBinding(
              binding,
              input.allowDisabled !== undefined
                ? { allowDisabled: input.allowDisabled }
                : undefined,
            );
            return {
              adapter,
              threadId: input.threadId,
              providerInstanceId: persistedProviderInstanceId,
              isActive: yield* adapter.hasSession(input.threadId),
              lifecycleGeneration: binding.lifecycleGeneration,
            } as const;
          }
        }
        const resolved = input.allowRecovery
          ? yield* resolveLaunchProviderInstance({
              operation: input.operation,
              ...providerKindConstraint(binding.provider),
              providerInstanceId: persistedProviderInstanceId,
              ...(input.allowDisabled !== undefined ? { allowDisabled: input.allowDisabled } : {}),
            })
          : undefined;
        const adapter = resolved
          ? yield* getAdapterForInstance(
              resolved.instance,
              input.allowDisabled !== undefined
                ? { allowDisabled: input.allowDisabled }
                : undefined,
            )
          : yield* getAdapterForBinding(
              binding,
              input.allowDisabled !== undefined
                ? { allowDisabled: input.allowDisabled }
                : undefined,
            );
        const providerAdapter = Schema.is(ProviderKind)(binding.provider)
          ? yield* registry.getByProvider(binding.provider)
          : adapter;
        const routedProviderInstanceId =
          resolved?.instance.instanceId ?? persistedProviderInstanceId;

        const activeSession = (yield* providerAdapter.listSessions()).find(
          (session) => session.threadId === input.threadId,
        );
        const requiresCredentialRotation =
          runtimePayloadRecord(binding.runtimePayload)[
            AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED
          ] === true ||
          (yield* adapterReportsRetiredGatewayCredential(providerAdapter, input.threadId));
        // A live session with a stale generation is a zombie whose events are dropped; turn sends must replace it, control calls keep routing.
        const bindingMatchesCurrentGeneration =
          binding.lifecycleGeneration === undefined ||
          binding.lifecycleGeneration === lifecycle.currentGeneration(input.threadId);
        if (
          activeSession !== undefined &&
          (yield* providerAdapter.hasSession(input.threadId)) &&
          sessionMatchesProviderInstance(
            activeSession,
            routedProviderInstanceId,
            persistedProviderInstanceId,
          ) &&
          (!input.allowRecovery || (bindingMatchesCurrentGeneration && !requiresCredentialRotation))
        ) {
          return {
            adapter,
            providerInstanceId: routedProviderInstanceId,
            isActive: true,
            lifecycleGeneration: binding.lifecycleGeneration,
          } as const;
        }

        if (activeSession) {
          yield* stopStaleSessionsForThread({
            threadId: input.threadId,
            provider: adapter.provider,
            providerInstanceId: routedProviderInstanceId,
          });
        }

        if (!input.allowRecovery) {
          return {
            adapter,
            providerInstanceId: routedProviderInstanceId,
            isActive: false,
            lifecycleGeneration: binding.lifecycleGeneration,
          } as const;
        }

        return {
          adapter: yield* recoverSessionForThread({
            binding,
            operation: input.operation,
            ...(input.interactiveChat ? { interactiveChat: input.interactiveChat } : {}),
          }),
          providerInstanceId: routedProviderInstanceId,
          isActive: true,
          lifecycleGeneration: lifecycle.currentGeneration(input.threadId),
        } as const;
      });

    const startSessionWithOutcome: NonNullable<ProviderServiceShape["startSessionWithOutcome"]> = (
      threadId,
      rawInput,
      outcomeOptions,
    ) =>
      Effect.gen(function* () {
        const parsed = yield* decodeInputOrValidationError({
          operation: "ProviderService.startSession",
          schema: ProviderSessionStartInput,
          payload: rawInput,
        });

        const resolvedProvider = parsed.provider ?? parsed.modelSelection?.provider;
        if (resolvedProvider === undefined) {
          return yield* toValidationError(
            "provider.session.start",
            "startSession requires an explicit provider or modelSelection with a provider",
          );
        }
        if (!Schema.is(ProviderKind)(resolvedProvider)) {
          return yield* toValidationError(
            "ProviderService.startSession",
            `Unknown provider '${resolvedProvider}'.`,
          );
        }
        const input = {
          ...parsed,
          threadId,
          provider: resolvedProvider,
        };
        yield* ensureProviderEnabled(resolvedProvider, "ProviderService.startSession");
        const replacementFence = yield* waitForCurrentInterruptionFence(threadId);
        clearRuntimeIdleTimer(threadId);
        yield* waitForRuntimeIdleStop(threadId);
        const requestedProviderInstanceId =
          input.providerInstanceId ?? input.modelSelection?.instanceId ?? input.provider;
        const readPersistedInstanceId = (binding: ProviderRuntimeBinding) =>
          binding.providerInstanceId ??
          readPersistedProviderInstanceId(binding.runtimePayload) ??
          binding.provider;
        const resolveStartInstance = (binding: ProviderRuntimeBinding | undefined) =>
          Effect.gen(function* () {
            const persistedProviderInstanceId = binding
              ? readPersistedInstanceId(binding)
              : undefined;
            const persistedBindingMatchesRequest =
              binding !== undefined &&
              (parsed.provider === undefined || binding.provider === parsed.provider) &&
              persistedProviderInstanceId === requestedProviderInstanceId;
            const persistedProviderOptions = persistedBindingMatchesRequest
              ? readPersistedProviderOptions(binding.runtimePayload)
              : undefined;
            const resolved = yield* resolveLaunchProviderInstance({
              operation: "ProviderService.startSession",
              provider: parsed.provider,
              providerInstanceId: requestedProviderInstanceId,
              ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
              ...((input.providerOptions ?? persistedProviderOptions)
                ? { providerOptions: input.providerOptions ?? persistedProviderOptions }
                : {}),
            });
            return { resolved, persistedProviderInstanceId, persistedProviderOptions } as const;
          });
        const { resolved: initialResolved } = yield* resolveStartInstance(
          Option.getOrUndefined(yield* directory.getBinding(threadId)),
        );
        const adapter = yield* getAdapterForInstance(initialResolved.instance);
        yield* ensureProviderEnabled(adapter.provider, "ProviderService.startSession");
        yield* validateAutoRuntimeMode(
          "ProviderService.startSession",
          adapter.provider,
          input.runtimeMode,
        );
        let retiredSession: ProviderSession | undefined;
        let preparedStart: ProviderAdapterShape<ProviderAdapterError>["startSession"] | undefined;
        const prepareReplacement = adapter.prepareSessionReplacement
          ? Effect.gen(function* () {
              const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
              const { resolved } = yield* resolveStartInstance(binding);
              const prepared = yield* adapter.prepareSessionReplacement!({
                ...input,
                providerInstanceId: resolved.instance.instanceId,
                ...(resolved.providerOptions !== undefined
                  ? { providerOptions: resolved.providerOptions }
                  : {}),
              });
              retiredSession = prepared?.previousSession;
              preparedStart = prepared?.startSession;
            })
          : undefined;
        return yield* lifecycle.run(
          threadId,
          (lease) =>
            Effect.gen(function* () {
              const persistedBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
              const { resolved, persistedProviderInstanceId } =
                yield* resolveStartInstance(persistedBinding);
              if (
                resolved.instance.instanceId !== initialResolved.instance.instanceId ||
                resolved.instance.driver !== adapter.provider
              ) {
                return yield* toValidationError(
                  "ProviderService.startSession",
                  `Provider instance '${resolved.instance.instanceId}' changed while its session was starting.`,
                );
              }
              const freshAccountHandoff =
                outcomeOptions?.startFreshForAccountHandoff === true &&
                persistedBinding?.provider === resolved.instance.driver &&
                persistedProviderInstanceId !== resolved.instance.instanceId;
              const boundPrivateHome =
                resolved.instance.driver === "codex"
                  ? codexImportHomeForBinding(persistedBinding)
                  : undefined;
              const startPrivateMate =
                resolved.instance.driver === "codex" &&
                !boundPrivateHome &&
                (yield* isMateCoordinator(threadId, "ProviderService.startSession"));
              const codexImportHome = startPrivateMate
                ? options?.codexImportHome
                : boundPrivateHome;
              if (startPrivateMate && !codexImportHome) {
                return yield* toValidationError(
                  "ProviderService.startSession",
                  "Private Codex storage is unavailable.",
                );
              }
              const exactPersistedLaunchMatch =
                persistedBinding !== undefined &&
                persistedLaunchMatches({
                  binding: persistedBinding,
                  provider: resolved.instance.driver,
                  providerInstanceId: resolved.instance.instanceId,
                  providerOptions: resolved.providerOptions,
                  credentialsFingerprintKey,
                });
              const freshContinuation =
                freshAccountHandoff || (startPrivateMate && exactPersistedLaunchMatch);
              const hasExplicitResumeCursor = input.resumeCursor !== undefined;
              const currentContinuationIdentity =
                !freshContinuation &&
                ((hasExplicitResumeCursor && resolved.instance.driver === "codex") ||
                  persistedBinding?.provider === resolved.instance.driver)
                  ? yield* prepareContinuationIdentityForCompatibility({
                      operation: "ProviderService.startSession",
                      provider: resolved.instance.driver,
                      providerOptions: resolved.providerOptions,
                      persistedIdentity: readPersistedContinuationIdentity(
                        persistedBinding?.runtimePayload,
                      ),
                      ...(codexImportHome ? { codexImportHome } : {}),
                      ...(hasExplicitResumeCursor && resolved.instance.driver === "codex"
                        ? { explicitResume: true }
                        : {}),
                    })
                  : undefined;
              const bindingMatchesResolvedInstance =
                persistedBinding?.provider === resolved.instance.driver &&
                persistedProviderInstanceId === resolved.instance.instanceId;
              const continuationCompatible =
                persistedBinding !== undefined &&
                persistedContinuationMatchesLaunch({
                  binding: persistedBinding,
                  provider: resolved.instance.driver,
                  providerInstanceId: resolved.instance.instanceId,
                  providerOptions: resolved.providerOptions,
                  credentialsFingerprintKey,
                  currentIdentity: currentContinuationIdentity,
                });
              const hasAvailableResumeCursor =
                input.resumeCursor !== undefined ||
                hasResumeCursor(retiredSession?.resumeCursor) ||
                hasResumeCursor(persistedBinding?.resumeCursor);
              const continuationResetRequested =
                persistedBinding !== undefined &&
                readPersistedContinuationResetRequested(persistedBinding.runtimePayload);
              const abandonsOtherProviderContinuation =
                outcomeOptions?.abandonOtherProviderContinuation === true &&
                persistedBinding !== undefined &&
                persistedBinding.provider !== resolved.instance.driver;
              const canReusePersistedResumeCursor =
                persistedBinding !== undefined &&
                hasResumeCursor(persistedBinding.resumeCursor) &&
                continuationCompatible;
              if (
                persistedBinding !== undefined &&
                !continuationResetRequested &&
                !abandonsOtherProviderContinuation &&
                !freshContinuation &&
                ((!hasAvailableResumeCursor && !exactPersistedLaunchMatch) ||
                  (hasAvailableResumeCursor && !continuationCompatible)) &&
                (providerUsesProtectedNativeContinuation(persistedBinding.provider) ||
                  providerUsesProtectedNativeContinuation(resolved.instance.driver))
              ) {
                yield* Effect.sync(() => scheduleRuntimeIdleStop(threadId));
                return yield* toValidationError(
                  "ProviderService.startSession",
                  incompatibleContinuationMessage({
                    threadId,
                    previousProvider: persistedBinding.provider,
                    previousInstanceId: providerInstanceIdFromBinding(persistedBinding),
                    nextProvider: resolved.instance.driver,
                    nextInstanceId: resolved.instance.instanceId,
                  }),
                );
              }
              const effectiveResumeCursor =
                freshContinuation || input.forkSourceResumeCursor !== undefined
                  ? undefined
                  : (input.resumeCursor ??
                    (canReusePersistedResumeCursor ? retiredSession?.resumeCursor : undefined) ??
                    (persistedBinding && canReusePersistedResumeCursor
                      ? persistedBinding.resumeCursor
                      : undefined));
              const expectedCodexContinuationGeneration =
                hasResumeCursor(effectiveResumeCursor) && resolved.instance.driver === "codex"
                  ? codexSharedContinuationGeneration(currentContinuationIdentity)
                  : undefined;
              if (
                hasResumeCursor(effectiveResumeCursor) &&
                resolved.instance.driver === "codex" &&
                expectedCodexContinuationGeneration === undefined
              ) {
                yield* Effect.sync(() => scheduleRuntimeIdleStop(threadId));
                return yield* toValidationError(
                  "ProviderService.startSession",
                  "Cannot resume a Codex native thread because the selected continuation source has no verified generation.",
                );
              }
              const persistedPriorTranscriptBootstrapPending =
                persistedBinding !== undefined &&
                bindingMatchesResolvedInstance &&
                runtimePayloadRecord(persistedBinding.runtimePayload)[
                  PRIOR_TRANSCRIPT_BOOTSTRAP_PENDING
                ] === true;
              const { resumeCursor: _inputResumeCursor, ...adapterStartInput } = input;
              const effectiveProviderOptions = resolved.providerOptions;
              const effectiveComputerControl =
                input.enableComputerControl ??
                (persistedBinding !== undefined && bindingMatchesResolvedInstance
                  ? readPersistedComputerControl(persistedBinding.runtimePayload)
                  : false);
              const effectiveAutoApproveSynaraTools =
                input.autoApproveSynaraTools ??
                (persistedBinding?.provider === input.provider
                  ? readPersistedAutoApproveSynaraTools(persistedBinding.runtimePayload)
                  : false);
              let replacementStarted = false;
              const startupLifecycle = new ProviderStartupLifecycle();
              const startAndPersistReplacement = Effect.gen(function* () {
                yield* ensureProviderEnabled(
                  resolved.instance.driver,
                  "ProviderService.startSession",
                );
                yield* stopStaleSessionsForThread({
                  threadId,
                  provider: resolved.instance.driver,
                  providerInstanceId: resolved.instance.instanceId,
                });
                const resolvedAdapterStartInput = {
                  ...adapterStartInput,
                  ...resolved.compactionOptions,
                  ...(resolved.instance.driver === "claudeAgent" && outcomeOptions?.interactiveChat
                    ? { interactiveChat: outcomeOptions.interactiveChat }
                    : {}),
                  provider: resolved.instance.driver,
                  providerInstanceId: resolved.instance.instanceId,
                  enableComputerControl: effectiveComputerControl,
                  autoApproveSynaraTools: effectiveAutoApproveSynaraTools,
                  lifecycleGeneration: lease.generation,
                  ...(resolved.modelSelection !== undefined
                    ? { modelSelection: resolved.modelSelection }
                    : {}),
                  ...(effectiveProviderOptions !== undefined
                    ? { providerOptions: effectiveProviderOptions }
                    : {}),
                  ...(hasResumeCursor(effectiveResumeCursor)
                    ? { resumeCursor: effectiveResumeCursor }
                    : {}),
                  ...(codexImportHome ? { codexImportHome } : {}),
                  ...(expectedCodexContinuationGeneration
                    ? { expectedCodexContinuationGeneration }
                    : {}),
                };
                startupLifecycle.transition("starting");
                startupLifecycle.transition("handshaking");
                const started = yield* observeProviderStartup(
                  startAdapterWithStaleSessionFallback(
                    adapter,
                    resolvedAdapterStartInput,
                    preparedStart,
                  ),
                  { lifecycle: startupLifecycle, timeout: PROVIDER_START_SESSION_TIMEOUT },
                ).pipe(
                  Effect.tapError((cause) =>
                    Effect.logError("provider.session.start_failed", {
                      threadId,
                      provider: input.provider,
                      startup: startupLifecycle.snapshot(),
                      cause: cause instanceof Error ? cause.message : String(cause),
                    }),
                  ),
                  Effect.onInterrupt(() =>
                    Effect.logInfo("provider.session.start_cancelled", {
                      threadId,
                      provider: input.provider,
                      startup: startupLifecycle.snapshot(),
                    }),
                  ),
                );
                if (Option.isNone(started)) {
                  yield* Effect.logError("provider session start exceeded its deadline", {
                    threadId,
                    provider: input.provider,
                    timeoutMs: Duration.toMillis(PROVIDER_START_SESSION_TIMEOUT),
                    startup: startupLifecycle.snapshot(),
                  });
                  yield* adapter.stopSession(threadId).pipe(
                    Effect.timeoutOption(PROVIDER_STOP_SESSION_TIMEOUT),
                    Effect.catchCause((cause) =>
                      Effect.logWarning("failed to retire a timed-out provider session start", {
                        threadId,
                        provider: input.provider,
                        cause: Cause.pretty(cause),
                      }),
                    ),
                  );
                  return yield* toValidationError(
                    "ProviderService.startSession",
                    `Provider '${input.provider}' did not finish starting within ${Duration.toMillis(
                      PROVIDER_START_SESSION_TIMEOUT,
                    )}ms for thread '${threadId}'.`,
                  );
                }
                const { session, staleSessionFallbackOccurred } = started.value;
                startupLifecycle.transition("ready");
                replacementStarted = true;
                const nativeResumeAttempted = hasResumeCursor(effectiveResumeCursor);
                const nativeResumeSucceeded =
                  nativeResumeAttempted && !staleSessionFallbackOccurred
                    ? (adapter.didResumeSession?.(resolvedAdapterStartInput, session) ?? true)
                    : false;
                const priorTranscriptBootstrapPending =
                  persistedPriorTranscriptBootstrapPending ||
                  staleSessionFallbackOccurred ||
                  abandonsOtherProviderContinuation ||
                  freshContinuation ||
                  ((nativeResumeAttempted ||
                    outcomeOptions?.registerPriorTranscriptBootstrapOnFreshStart === true) &&
                    !nativeResumeSucceeded);

                if (session.provider !== adapter.provider) {
                  return yield* toValidationError(
                    "ProviderService.startSession",
                    `Adapter/provider mismatch: requested '${adapter.provider}', received '${session.provider}'.`,
                  );
                }
                const sessionWithInstance: ProviderSession = {
                  ...session,
                  providerInstanceId: resolved.instance.instanceId,
                  ...(freshContinuation && session.resumeCursor === undefined
                    ? { resumeCursor: null }
                    : {}),
                };

                yield* withBindingWriteLock(
                  threadId,
                  upsertSessionBinding(sessionWithInstance, threadId, {
                    modelSelection: resolved.modelSelection,
                    providerOptions: effectiveProviderOptions,
                    providerInstanceId: resolved.instance.instanceId,
                    enableComputerControl: effectiveComputerControl,
                    autoApproveSynaraTools: effectiveAutoApproveSynaraTools,
                    additionalDirectories: input.additionalDirectories ?? [],
                    lifecycleGeneration: lease.generation,
                    launchOptionsAuthoritative: true,
                    ...(codexImportHome ? { codexImportHome } : {}),
                    runtimePayload: {
                      [AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED]: false,
                      ...(effectiveComputerControl ? { enableComputerControl: true } : {}),
                      [PRIOR_TRANSCRIPT_BOOTSTRAP_PENDING]: priorTranscriptBootstrapPending,
                    },
                  }),
                );
                lease.commit();
                startupLifecycle.transition("running");
                const startupSnapshot = startupLifecycle.snapshot();
                yield* Effect.logDebug("provider.session.started", {
                  threadId,
                  provider: resolved.instance.driver,
                  startup: startupSnapshot,
                  startupDurationsMs: startupPhaseDurations(startupSnapshot),
                });
                if (
                  replacementFence !== undefined &&
                  providerInterruptionFences.get(threadId) === replacementFence
                ) {
                  providerInterruptionFences.delete(threadId);
                }

                return {
                  session: sessionWithInstance,
                  nativeResumeAttempted,
                  nativeResumeSucceeded,
                  priorTranscriptBootstrapPending,
                };
              });

              if (!persistedBinding || bindingMatchesResolvedInstance) {
                return yield* startAndPersistReplacement;
              }

              const previousAdapter = yield* getAdapterForBinding(persistedBinding);
              const previousSessionLive = yield* previousAdapter.hasSession(threadId);
              const previousSessionRetained = previousAdapter.hasRetainedSession
                ? yield* previousAdapter.hasRetainedSession(threadId)
                : previousSessionLive;
              if (!previousSessionRetained) {
                return yield* startAndPersistReplacement;
              }

              const previousGeneration = persistedBinding.lifecycleGeneration ?? "legacy";
              const previousModelSelection = readPersistedModelSelection(
                persistedBinding.runtimePayload,
              );
              let previousProviderOptions = readPersistedProviderOptions(
                persistedBinding.runtimePayload,
              );
              const previousImportHome = codexImportHomeForBinding(persistedBinding);
              const previousContinuationIdentity = readPersistedContinuationIdentity(
                persistedBinding.runtimePayload,
              );
              const previousCodexGeneration = codexSharedContinuationGeneration(
                previousContinuationIdentity,
              );
              if (previousSessionLive && previousImportHome) {
                const operation = "ProviderService.startSession";
                previousProviderOptions = yield* Effect.gen(function* () {
                  const previousResolved = yield* resolveLaunchProviderInstance({
                    operation,
                    provider: "codex",
                    providerInstanceId: providerInstanceIdFromBinding(persistedBinding),
                    modelSelection: previousModelSelection,
                    providerOptions: previousProviderOptions,
                  });
                  if (
                    !persistedLaunchMatches({
                      binding: persistedBinding,
                      provider: "codex",
                      providerInstanceId: previousResolved.instance.instanceId,
                      providerOptions: previousResolved.providerOptions,
                      credentialsFingerprintKey,
                    })
                  ) {
                    return yield* toValidationError(
                      operation,
                      "The imported Codex runtime's account settings changed. Restore the account settings before switching providers.",
                    );
                  }
                  yield* prepareContinuationIdentityForCompatibility({
                    operation,
                    provider: "codex",
                    providerOptions: previousResolved.providerOptions,
                    persistedIdentity: previousContinuationIdentity,
                    codexImportHome: previousImportHome,
                  });
                  return previousResolved.providerOptions;
                }).pipe(
                  Effect.onExit((exit) =>
                    Exit.isFailure(exit)
                      ? Effect.sync(() => scheduleRuntimeIdleStop(threadId))
                      : Effect.void,
                  ),
                );
              }
              const previousProviderCredentialsFingerprint = readPersistedCredentialsFingerprint(
                persistedBinding.runtimePayload,
              );
              const previousComputerControl = readPersistedComputerControl(
                persistedBinding.runtimePayload,
              );
              const previousAutoApproveSynaraTools = readPersistedAutoApproveSynaraTools(
                persistedBinding.runtimePayload,
              );
              const previousAdditionalDirectories = readPersistedAdditionalDirectories(
                persistedBinding.runtimePayload,
              );
              const restoredComputerControl =
                input.enableComputerControl ?? previousComputerControl;
              const restoredAutoApproveSynaraTools =
                input.autoApproveSynaraTools ?? previousAutoApproveSynaraTools;
              const previousCwd = readPersistedCwd(persistedBinding.runtimePayload);
              yield* previousAdapter.stopSession(threadId);

              return yield* startAndPersistReplacement.pipe(
                Effect.onExit((exit) =>
                  Exit.isSuccess(exit)
                    ? Effect.void
                    : Effect.gen(function* () {
                        if (replacementStarted) {
                          yield* adapter.stopSession(threadId);
                        }
                        if (!previousSessionLive) return;
                        const restored = yield* previousAdapter.startSession({
                          ...(retiredSession?.backgroundCompactionEnabled
                            ? { backgroundCompactionEnabled: true }
                            : {}),
                          ...(previousImportHome ? { codexImportHome: previousImportHome } : {}),
                          ...(previousImportHome && previousCodexGeneration
                            ? { expectedCodexContinuationGeneration: previousCodexGeneration }
                            : {}),
                          threadId,
                          provider: persistedBinding.provider,
                          ...(persistedProviderInstanceId
                            ? { providerInstanceId: persistedProviderInstanceId }
                            : {}),
                          lifecycleGeneration: previousGeneration,
                          runtimeMode: persistedBinding.runtimeMode ?? "full-access",
                          ...(previousCwd !== undefined ? { cwd: previousCwd } : {}),
                          ...(previousModelSelection !== undefined
                            ? { modelSelection: previousModelSelection }
                            : {}),
                          ...(previousProviderOptions !== undefined
                            ? { providerOptions: previousProviderOptions }
                            : {}),
                          ...(restoredComputerControl ? { enableComputerControl: true } : {}),
                          ...(restoredAutoApproveSynaraTools
                            ? { autoApproveSynaraTools: true }
                            : {}),
                          ...(previousAdditionalDirectories.length > 0
                            ? { additionalDirectories: previousAdditionalDirectories }
                            : {}),
                          ...(persistedBinding.resumeCursor !== undefined
                            ? { resumeCursor: persistedBinding.resumeCursor }
                            : {}),
                        });
                        if (restored.provider !== previousAdapter.provider) {
                          return yield* toValidationError(
                            "ProviderService.startSession",
                            `Adapter/provider mismatch while restoring '${previousAdapter.provider}': received '${restored.provider}'.`,
                          );
                        }
                        const restoredWithInstance: ProviderSession = {
                          ...restored,
                          ...(persistedProviderInstanceId
                            ? { providerInstanceId: persistedProviderInstanceId }
                            : {}),
                        };
                        yield* withBindingWriteLock(
                          threadId,
                          upsertSessionBinding(restoredWithInstance, threadId, {
                            lifecycleGeneration: previousGeneration,
                            modelSelection: previousModelSelection,
                            providerOptions: previousProviderOptions,
                            ...(previousImportHome ? { codexImportHome: previousImportHome } : {}),
                            enableComputerControl: restoredComputerControl,
                            autoApproveSynaraTools: restoredAutoApproveSynaraTools,
                            additionalDirectories: previousAdditionalDirectories,
                            runtimePayload: {
                              ...(previousImportHome && previousContinuationIdentity
                                ? { continuationIdentity: previousContinuationIdentity }
                                : {}),
                              providerOptionsCredentialsFingerprint:
                                previousProviderCredentialsFingerprint ?? null,
                            },
                          }),
                        );
                        lease.adopt(previousGeneration);
                      }),
                ),
              );
            }),
          prepareReplacement,
        );
      });

    const startSession: ProviderServiceShape["startSession"] = (threadId, input) =>
      startSessionWithOutcome(threadId, input).pipe(Effect.map(({ session }) => session));

    const getPersistedSessionProfile: ProviderServiceShape["getPersistedSessionProfile"] = (
      threadId,
    ) =>
      directory.getBinding(threadId).pipe(
        Effect.map((bindingOption) => {
          const binding = Option.getOrUndefined(bindingOption);
          if (!binding || !hasResumeCursor(binding.resumeCursor)) return undefined;
          const provider = Schema.is(ProviderKind)(binding.provider) ? binding.provider : undefined;
          if (!provider) return undefined;
          const modelSelection = readPersistedModelSelection(binding.runtimePayload);
          return {
            provider,
            ...(modelSelection ? { modelSelection } : {}),
            ...(binding.runtimeMode !== undefined ? { runtimeMode: binding.runtimeMode } : {}),
            enableComputerControl: readPersistedComputerControl(binding.runtimePayload),
          };
        }),
      );

    const completePriorTranscriptBootstrap: NonNullable<
      ProviderServiceShape["completePriorTranscriptBootstrap"]
    > = (rawInput) =>
      Effect.gen(function* () {
        const input = yield* decodeInputOrValidationError({
          operation: "ProviderService.completePriorTranscriptBootstrap",
          schema: CompletePriorTranscriptBootstrapInput,
          payload: rawInput,
        });
        yield* withBindingWriteLock(
          input.threadId,
          Effect.gen(function* () {
            const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
            if (!binding) {
              return;
            }
            if (
              input.expectedLifecycleGeneration !== undefined &&
              binding.lifecycleGeneration !== input.expectedLifecycleGeneration
            ) {
              return yield* toValidationError(
                "ProviderService.completePriorTranscriptBootstrap",
                "Cannot complete transcript recovery from a replaced provider session.",
              );
            }
            yield* directory.upsert({
              threadId: input.threadId,
              provider: binding.provider,
              providerInstanceId: binding.providerInstanceId,
              runtimePayload: {
                [PRIOR_TRANSCRIPT_BOOTSTRAP_PENDING]: false,
              },
            });
          }),
        );
      });

    const forkThread: NonNullable<ProviderServiceShape["forkThread"]> = (rawInput) =>
      Effect.gen(function* () {
        const input = yield* decodeInputOrValidationError({
          operation: "ProviderService.forkThread",
          schema: ProviderForkThreadInput,
          payload: rawInput,
        });

        const existingTargetBinding = Option.getOrUndefined(
          yield* directory.getBinding(input.threadId),
        );
        if (existingTargetBinding) {
          const existingTargetPayload = runtimePayloadRecord(existingTargetBinding.runtimePayload);
          if (
            existingTargetPayload.lastRuntimeEvent === "provider.thread.forked" &&
            hasResumeCursor(existingTargetBinding.resumeCursor)
          ) {
            return {
              threadId: input.threadId,
              resumeCursor: existingTargetBinding.resumeCursor,
            };
          }
          return null;
        }

        const sourceBinding = Option.getOrUndefined(
          yield* directory.getBinding(input.sourceThreadId),
        );
        if (!sourceBinding) {
          return null;
        }

        const sourcePayloadProviderInstanceId = readPersistedProviderInstanceId(
          sourceBinding.runtimePayload,
        );
        const sourceBoundProviderInstanceId = providerInstanceIdFromBinding(sourceBinding);
        const requestedProviderInstanceId = input.modelSelection
          ? resolveModelSelectionInstanceId(input.modelSelection)
          : undefined;
        const sourceProviderInstanceId =
          requestedProviderInstanceId ?? sourceBoundProviderInstanceId;
        const hasSourceProviderInstanceBinding = bindingHasExplicitProviderInstance({
          binding: sourceBinding,
          persistedPayloadProviderInstanceId: sourcePayloadProviderInstanceId,
          persistedModelSelection: input.modelSelection,
        });
        const sourcePersistedProviderOptions = readPersistedProviderOptions(
          sourceBinding.runtimePayload,
        );
        const usesPersistedSourceOptions =
          input.providerOptions === undefined &&
          !hasSourceProviderInstanceBinding &&
          sourcePersistedProviderOptions !== undefined;
        const resolvedSource = yield* resolveLaunchProviderInstance({
          operation: "ProviderService.forkThread",
          providerInstanceId: sourceProviderInstanceId,
          ...(input.modelSelection !== undefined ? { modelSelection: input.modelSelection } : {}),
          providerOptions:
            input.providerOptions ??
            (hasSourceProviderInstanceBinding ? undefined : sourcePersistedProviderOptions),
          ...(usesPersistedSourceOptions ? { providerOptionsPrecedence: "caller" as const } : {}),
        });
        if (resolvedSource.instance.driver !== sourceBinding.provider) {
          yield* Effect.logInfo(
            "provider native fork skipped because requested instance uses another provider",
            {
              sourceThreadId: input.sourceThreadId,
              threadId: input.threadId,
              sourceProvider: sourceBinding.provider,
              sourceProviderInstanceId: sourceBoundProviderInstanceId,
              requestedProvider: resolvedSource.instance.driver,
              requestedProviderInstanceId: resolvedSource.instance.instanceId,
            },
          );
          return null;
        }
        const effectiveProviderOptions = resolvedSource.providerOptions;
        if (
          sourceBinding.provider === "codex" &&
          ((yield* isMateCoordinator(input.sourceThreadId, "ProviderService.forkThread")) ||
            (yield* isMateCoordinator(input.threadId, "ProviderService.forkThread")))
        ) {
          return null;
        }
        const codexImportHome = codexImportHomeForBinding(sourceBinding);
        const hasSourceResumeCursor = hasResumeCursor(sourceBinding.resumeCursor);
        const currentContinuationIdentity = hasSourceResumeCursor
          ? yield* prepareContinuationIdentityForCompatibility({
              operation: "ProviderService.forkThread",
              provider: resolvedSource.instance.driver,
              providerOptions: effectiveProviderOptions,
              persistedIdentity: readPersistedContinuationIdentity(sourceBinding.runtimePayload),
              ...(codexImportHome ? { codexImportHome } : {}),
            })
          : undefined;
        const canReuseSourceResumeCursor =
          hasSourceResumeCursor &&
          persistedContinuationMatchesLaunch({
            binding: sourceBinding,
            provider: resolvedSource.instance.driver,
            providerInstanceId: resolvedSource.instance.instanceId,
            providerOptions: effectiveProviderOptions,
            credentialsFingerprintKey,
            currentIdentity: currentContinuationIdentity,
          });
        const expectedCodexContinuationGeneration = canReuseSourceResumeCursor
          ? codexSharedContinuationGeneration(currentContinuationIdentity)
          : undefined;
        if (
          canReuseSourceResumeCursor &&
          resolvedSource.instance.driver === "codex" &&
          expectedCodexContinuationGeneration === undefined
        ) {
          yield* Effect.logInfo(
            "provider native fork skipped because source continuation has no verified generation",
            {
              sourceThreadId: input.sourceThreadId,
              threadId: input.threadId,
              sourceProviderInstanceId: sourceBoundProviderInstanceId,
              requestedProviderInstanceId: resolvedSource.instance.instanceId,
            },
          );
          return null;
        }
        if (
          resolvedSource.instance.instanceId !== sourceBoundProviderInstanceId &&
          !canReuseSourceResumeCursor
        ) {
          yield* Effect.logInfo(
            "provider native fork skipped because requested instance cannot reuse source continuation",
            {
              sourceThreadId: input.sourceThreadId,
              threadId: input.threadId,
              sourceProviderInstanceId: sourceBoundProviderInstanceId,
              requestedProviderInstanceId: resolvedSource.instance.instanceId,
            },
          );
          return null;
        }
        if (
          hasSourceResumeCursor &&
          providerUsesProtectedNativeContinuation(resolvedSource.instance.driver) &&
          !canReuseSourceResumeCursor
        ) {
          yield* Effect.logInfo(
            "provider native fork skipped because source continuation storage is incompatible",
            {
              sourceThreadId: input.sourceThreadId,
              threadId: input.threadId,
              sourceProviderInstanceId: sourceBoundProviderInstanceId,
              requestedProviderInstanceId: resolvedSource.instance.instanceId,
            },
          );
          return null;
        }
        const sourceCwd = readPersistedCwd(sourceBinding.runtimePayload);
        const targetCwd = input.cwd ?? sourceCwd;
        yield* validateAutoRuntimeMode(
          "ProviderService.forkThread",
          resolvedSource.instance.driver,
          input.runtimeMode,
        );

        const adapter = yield* getAdapterForInstance(resolvedSource.instance);
        if (!adapter.forkThread) {
          return null;
        }
        if (
          input.throughTurnId !== undefined &&
          adapter.capabilities.supportsForkThroughTurn !== true
        ) {
          yield* Effect.logInfo(
            "provider native fork skipped because the provider cannot fork at an earlier turn",
            {
              sourceThreadId: input.sourceThreadId,
              threadId: input.threadId,
              provider: resolvedSource.instance.driver,
              throughTurnId: input.throughTurnId,
            },
          );
          return null;
        }

        const forked = yield* adapter
          .forkThread({
            ...input,
            ...resolvedSource.compactionOptions,
            threadId: input.threadId,
            sourceThreadId: input.sourceThreadId,
            ...(resolvedSource.modelSelection !== undefined
              ? { modelSelection: resolvedSource.modelSelection }
              : {}),
            ...(effectiveProviderOptions !== undefined
              ? { providerOptions: effectiveProviderOptions }
              : {}),
            ...(canReuseSourceResumeCursor
              ? { sourceResumeCursor: sourceBinding.resumeCursor }
              : {}),
            ...(codexImportHome ? { codexImportHome } : {}),
            ...(expectedCodexContinuationGeneration ? { expectedCodexContinuationGeneration } : {}),
            ...(sourceCwd ? { sourceCwd } : {}),
            runtimeMode: input.runtimeMode,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("provider native fork failed; falling back", {
                sourceThreadId: input.sourceThreadId,
                targetThreadId: input.threadId,
                cause: error instanceof Error ? error.message : String(error),
              }).pipe(Effect.as(null)),
            ),
          );
        if (!forked) {
          return null;
        }

        const forkedSession = (yield* adapter.listSessions()).find(
          (session) => session.threadId === input.threadId,
        );
        // Write the fork binding under the coordinator, or it lands on the "legacy" generation and later adoption diverges from the runtime's.
        yield* lifecycle.run(input.threadId, (lease) =>
          Effect.gen(function* () {
            if (forkedSession) {
              const forkedSessionWithInstance: ProviderSession = {
                ...forkedSession,
                providerInstanceId: resolvedSource.instance.instanceId,
              };
              yield* upsertSessionBinding(forkedSessionWithInstance, input.threadId, {
                lifecycleGeneration: lease.generation,
                providerInstanceId: resolvedSource.instance.instanceId,
                ...(resolvedSource.modelSelection !== undefined
                  ? { modelSelection: resolvedSource.modelSelection }
                  : {}),
                ...(effectiveProviderOptions !== undefined
                  ? { providerOptions: effectiveProviderOptions }
                  : {}),
                ...(input.enableComputerControl ? { enableComputerControl: true } : {}),
                ...(input.autoApproveSynaraTools ? { autoApproveSynaraTools: true } : {}),
                additionalDirectories: input.additionalDirectories ?? [],
                lastRuntimeEvent: "provider.thread.forked",
                lastRuntimeEventAt: new Date().toISOString(),
                launchOptionsAuthoritative: true,
                ...(codexImportHome ? { codexImportHome } : {}),
              });
            } else {
              const forkedAt = new Date().toISOString();
              const stoppedForkSession: ProviderSession = {
                threadId: input.threadId,
                provider: adapter.provider,
                providerInstanceId: resolvedSource.instance.instanceId,
                runtimeMode: input.runtimeMode,
                status: "closed",
                ...(targetCwd ? { cwd: targetCwd } : {}),
                ...(resolvedSource.modelSelection?.model
                  ? { model: resolvedSource.modelSelection.model }
                  : {}),
                ...(forked.resumeCursor !== undefined ? { resumeCursor: forked.resumeCursor } : {}),
                createdAt: forkedAt,
                updatedAt: forkedAt,
              };
              yield* upsertSessionBinding(stoppedForkSession, input.threadId, {
                lifecycleGeneration: lease.generation,
                providerInstanceId: resolvedSource.instance.instanceId,
                ...(resolvedSource.modelSelection !== undefined
                  ? { modelSelection: resolvedSource.modelSelection }
                  : {}),
                ...(effectiveProviderOptions !== undefined
                  ? { providerOptions: effectiveProviderOptions }
                  : {}),
                ...(input.enableComputerControl ? { enableComputerControl: true } : {}),
                lastRuntimeEvent: "provider.thread.forked",
                lastRuntimeEventAt: forkedAt,
                launchOptionsAuthoritative: true,
                ...(codexImportHome ? { codexImportHome } : {}),
              });
            }
            lease.commit();
          }),
        );
        return forked;
      });

    const importExternalThread: NonNullable<ProviderServiceShape["importExternalThread"]> = (
      rawInput,
    ) =>
      Effect.gen(function* () {
        const operation = "ProviderService.importExternalThread";
        const input = yield* decodeInputOrValidationError({
          operation,
          schema: ImportExternalThreadInput,
          payload: rawInput,
        });
        if (input.modelSelection.provider !== input.provider) {
          return yield* toValidationError(
            operation,
            "Import model and source provider must match.",
          );
        }
        yield* ensureProviderEnabled(input.provider, operation);
        yield* validateAutoRuntimeMode(operation, input.provider, input.runtimeMode);
        yield* waitForCurrentInterruptionFence(input.threadId);
        clearRuntimeIdleTimer(input.threadId);
        yield* waitForRuntimeIdleStop(input.threadId);
        const requestedInstanceId = resolveModelSelectionInstanceId(input.modelSelection);
        const requestedSourceInstanceId = input.sourceProviderInstanceId ?? requestedInstanceId;
        if (requestedSourceInstanceId !== requestedInstanceId && input.provider !== "claudeAgent") {
          return yield* toValidationError(
            operation,
            "Only a Claude conversation can be copied from another account's store.",
          );
        }
        return yield* lifecycle.run(input.threadId, (lease) =>
          Effect.gen(function* () {
            const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
            if (binding) {
              const payload = runtimePayloadRecord(binding.runtimePayload);
              const boundInstanceId = providerInstanceIdFromBinding(binding);
              const recordedSourceInstanceId =
                typeof payload.importSourceProviderInstanceId === "string"
                  ? payload.importSourceProviderInstanceId
                  : boundInstanceId;
              if (
                binding.provider === input.provider &&
                boundInstanceId === requestedInstanceId &&
                recordedSourceInstanceId === requestedSourceInstanceId &&
                payload.importExternalThreadId === input.externalThreadId &&
                payload.importSourceCwd === input.sourceCwd &&
                hasResumeCursor(binding.resumeCursor)
              ) {
                lease.adopt(binding.lifecycleGeneration ?? "legacy");
                const identity = parseCodexSharedContinuationIdentity(
                  readPersistedContinuationIdentity(binding.runtimePayload),
                );
                return {
                  threadId: input.threadId,
                  resumeCursor: binding.resumeCursor,
                  ...(identity?.version === 2 && identity.privateImport
                    ? { codexImportGeneration: identity.generation }
                    : {}),
                };
              }
              return yield* toValidationError(
                operation,
                "The target conversation already has a different provider binding.",
              );
            }
            yield* ensureProviderEnabled(input.provider, operation);
            const codexImportHome =
              input.provider === "codex" ? options?.codexImportHome : undefined;
            if (input.provider === "codex" && (!codexImportHome || !input.codexImportSource)) {
              return yield* toValidationError(
                operation,
                "Synara's Codex import storage or the selected rollout is unavailable.",
              );
            }
            const resolved = yield* resolveLaunchProviderInstance({
              operation,
              provider: input.provider,
              providerInstanceId: resolveModelSelectionInstanceId(input.modelSelection),
              modelSelection: input.modelSelection,
              ...(input.providerOptions !== undefined
                ? { providerOptions: input.providerOptions }
                : {}),
            });
            const importModelSelection = resolved.modelSelection ?? input.modelSelection;
            const importProviderOptions = resolved.providerOptions;
            const importSource =
              requestedSourceInstanceId === resolved.instance.instanceId
                ? undefined
                : yield* resolveLaunchProviderInstance({
                    operation,
                    provider: input.provider,
                    providerInstanceId: requestedSourceInstanceId,
                    allowDisabled: true,
                  }).pipe(
                    Effect.map((source) => ({
                      providerInstanceId: source.instance.instanceId,
                      providerOptions: source.providerOptions,
                    })),
                  );
            const adapter = yield* getAdapterForInstance(resolved.instance);
            if (!adapter.forkThread) {
              return yield* toValidationError(
                operation,
                "This provider cannot copy native conversations.",
              );
            }
            yield* adapter.stopSession(input.threadId);
            const importContinuationIdentity = yield* Effect.tryPromise({
              try: () =>
                prepareProviderContinuationIdentityForImport(
                  input.provider,
                  importProviderOptions,
                  codexImportHome,
                ),
              catch: (cause) =>
                toValidationError(
                  operation,
                  cause instanceof Error
                    ? cause.message
                    : "Provider continuation storage could not be prepared safely.",
                  cause,
                ),
            });
            const expectedCodexContinuationGeneration = codexSharedContinuationGeneration(
              importContinuationIdentity,
            );
            if (input.provider === "codex" && expectedCodexContinuationGeneration === undefined) {
              return yield* toValidationError(
                operation,
                "The Codex import source has no verified continuation generation.",
              );
            }
            return yield* Effect.gen(function* () {
              const forkedOption = yield* adapter.forkThread!({
                ...resolved.compactionOptions,
                threadId: input.threadId,
                sourceThreadId: ThreadId.makeUnsafe(input.externalThreadId),
                sourceResumeCursor:
                  input.provider === "codex"
                    ? { threadId: input.externalThreadId }
                    : { resume: input.externalThreadId },
                sourceCwd: input.sourceCwd,
                ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
                modelSelection: importModelSelection,
                runtimeMode: input.runtimeMode,
                ...(importProviderOptions !== undefined
                  ? { providerOptions: importProviderOptions }
                  : {}),
                providerInstanceId: resolved.instance.instanceId,
                lifecycleGeneration: lease.generation,
                ...(expectedCodexContinuationGeneration
                  ? { expectedCodexContinuationGeneration }
                  : {}),
                ...(importSource ? { importSource } : {}),
                ...(codexImportHome ? { codexImportHome } : {}),
                ...(input.codexImportSource ? { codexImportSource: input.codexImportSource } : {}),
                requireCompletedSource: true,
              }).pipe(Effect.timeoutOption(PROVIDER_START_SESSION_TIMEOUT));
              if (Option.isNone(forkedOption)) {
                return yield* toValidationError(
                  operation,
                  "The native conversation copy timed out.",
                );
              }
              const forked = forkedOption.value;
              const nativeCopyId = runtimePayloadRecord(forked.resumeCursor)[
                input.provider === "codex" ? "threadId" : "resume"
              ];
              if (
                forked.threadId !== input.threadId ||
                typeof nativeCopyId !== "string" ||
                nativeCopyId.length === 0 ||
                nativeCopyId === input.externalThreadId
              ) {
                return yield* toValidationError(
                  operation,
                  "The provider returned an invalid conversation copy.",
                );
              }
              const session = (yield* adapter.listSessions()).find(
                (candidate) => candidate.threadId === input.threadId,
              );
              if (session && session.provider !== input.provider) {
                return yield* toValidationError(
                  operation,
                  "The copied session belongs to a different provider.",
                );
              }
              const runtimePayload = {
                importExternalThreadId: input.externalThreadId,
                importSourceCwd: input.sourceCwd,
                ...(importSource
                  ? { importSourceProviderInstanceId: importSource.providerInstanceId }
                  : {}),
                cwd: input.cwd ?? input.sourceCwd,
                modelSelection: importModelSelection,
                model: importModelSelection.model,
                providerInstanceId: resolved.instance.instanceId,
                providerOptions:
                  importProviderOptions !== undefined
                    ? redactProviderOptionsForPersistence(importProviderOptions)
                    : null,
                providerOptionsCredentialsFingerprint:
                  credentialsFingerprintForProvider(
                    input.provider,
                    importProviderOptions,
                    credentialsFingerprintKey,
                  ) ?? null,
                continuationIdentity: importContinuationIdentity ?? null,
                activeTurnId: null,
                lastError: null,
                lastRuntimeEvent: "provider.thread.imported",
                lastRuntimeEventAt: new Date().toISOString(),
              };
              yield* withBindingWriteLock(
                input.threadId,
                directory.upsert({
                  threadId: input.threadId,
                  provider: input.provider,
                  providerInstanceId: resolved.instance.instanceId,
                  runtimeMode: input.runtimeMode,
                  status: session ? toRuntimeStatus(session) : "stopped",
                  lifecycleGeneration: lease.generation,
                  resumeCursor: forked.resumeCursor,
                  runtimePayload,
                }),
              );
              lease.commit();
              return {
                ...forked,
                ...(codexImportHome && expectedCodexContinuationGeneration
                  ? { codexImportGeneration: expectedCodexContinuationGeneration }
                  : {}),
              };
            }).pipe(
              Effect.onExit((exit) =>
                Exit.isSuccess(exit)
                  ? Effect.void
                  : adapter.stopSession(input.threadId).pipe(
                      Effect.timeoutOption(PROVIDER_STOP_SESSION_TIMEOUT),
                      Effect.flatMap((stopped) =>
                        Option.isSome(stopped)
                          ? Effect.void
                          : Effect.fail(
                              toValidationError(
                                operation,
                                "The failed import runtime did not finish stopping.",
                              ),
                            ),
                      ),
                    ),
              ),
            );
          }),
        );
      });

    const isNativeClaudeCompaction = (provider: ProviderKind, text: string | undefined) =>
      provider === "claudeAgent" && /^\/compact(?:\s|$)/.test(text?.trim() ?? "");
    const requireClaudeCompactionPreparationActive = (
      text: string | undefined,
      options: ProviderTurnDispatchOptions | undefined,
      operation: string,
    ) =>
      Effect.gen(function* () {
        if (
          options?.claudeCompactionCancellation &&
          /^\/compact(?:\s|$)/.test(text?.trim() ?? "") &&
          (yield* Deferred.isDone(options.claudeCompactionCancellation))
        ) {
          return yield* toValidationError(
            operation,
            "Claude compaction preparation was cancelled. Try again.",
          );
        }
      });

    // Verify the copy under the old generation. Persist its new cursor before
    // dispatch so a restart can't replay the prompt on the original session.
    const usePreparedClaudeCompaction = (
      adapter: ProviderAdapterShape<ProviderAdapterError>,
      input: ProviderSendTurnInput,
      expected: string,
    ) =>
      Effect.gen(function* () {
        const claim = adapter.prepareClaudeCompactionSwap;
        const { threadId } = input;
        if (adapter.provider !== "claudeAgent" || !claim) return expected;
        const enabled = yield* serverSettings.getSettings.pipe(
          Effect.map((settings) => settings.backgroundCompactionEnabled),
          Effect.orElseSucceed(() => false),
        );
        if (!enabled) return expected;

        let start: Effect.Success<ReturnType<typeof claim>>;
        const prepare = Effect.gen(function* () {
          if (
            expected !== lifecycle.currentGeneration(threadId) ||
            shutdownStartedAt !== undefined ||
            providerInterruptionFences.has(threadId)
          ) {
            return;
          }
          const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
          if (
            !binding ||
            binding.lifecycleGeneration !== expected ||
            binding.provider !== "claudeAgent" ||
            providerInstanceIdFromBinding(binding) !== input.modelSelection?.instanceId ||
            runtimeActiveTurnId(binding.runtimePayload) ||
            runtimePayloadRecord(binding.runtimePayload)[PRIOR_TRANSCRIPT_BOOTSTRAP_PENDING] ===
              true
          ) {
            return;
          }
          start = yield* claim(input, expected);
        });
        return yield* lifecycle
          .run(
            threadId,
            (lease) =>
              Effect.gen(function* () {
                if (!start) return expected;
                const session = yield* start(lease.generation);
                yield* withBindingWriteLock(
                  threadId,
                  directory.upsert({
                    threadId,
                    provider: session.provider,
                    ...(session.providerInstanceId
                      ? { providerInstanceId: session.providerInstanceId }
                      : {}),
                    lifecycleGeneration: lease.generation,
                    resumeCursor: session.resumeCursor,
                  }),
                ).pipe(Effect.onError(() => adapter.stopSession(threadId).pipe(Effect.ignore)));
                lease.commit();
                return lease.generation;
              }),
            prepare,
          )
          .pipe(
            Effect.onInterrupt(() =>
              start ? adapter.stopSession(threadId).pipe(Effect.ignore) : Effect.void,
            ),
          );
      });

    const sendTurn: ProviderServiceShape["sendTurn"] = (rawInput, options) =>
      Effect.gen(function* () {
        const parsed = yield* decodeInputOrValidationError({
          operation: "ProviderService.sendTurn",
          schema: ProviderSendTurnInput,
          payload: rawInput,
        });

        const input = {
          ...parsed,
          attachments: carryProviderAttachmentPaths(rawInput, parsed.attachments ?? []),
        };
        if (!input.input && input.attachments.length === 0) {
          return yield* toValidationError(
            "ProviderService.sendTurn",
            "Either input text or at least one attachment is required",
          );
        }
        return yield* runTurnDispatch(input.threadId, (generation) =>
          Effect.gen(function* () {
            yield* requireClaudeCompactionPreparationActive(
              input.input,
              options,
              "ProviderService.sendTurn",
            );
            const routed = yield* resolveRoutableSession({
              threadId: input.threadId,
              operation: "ProviderService.sendTurn",
              allowRecovery: true,
              ...(options?.interactiveChat ? { interactiveChat: options.interactiveChat } : {}),
            });
            const routeValidationError = validateModelSelectionMatchesRoute({
              operation: "ProviderService.sendTurn",
              modelSelection: input.modelSelection,
              provider: routed.adapter.provider,
              providerInstanceId: routed.providerInstanceId,
            });
            if (routeValidationError) {
              return yield* routeValidationError;
            }
            const routedModelSelection = modelSelectionForRoute(
              input.modelSelection,
              routed.adapter.provider,
              routed.providerInstanceId,
            );
            const routedInput = {
              ...input,
              ...(routedModelSelection !== undefined
                ? { modelSelection: routedModelSelection }
                : {}),
            };
            const lifecycleGeneration =
              options?.usePreparedClaudeCompaction && routed.lifecycleGeneration
                ? yield* usePreparedClaudeCompaction(
                    routed.adapter,
                    routedInput,
                    routed.lifecycleGeneration,
                  )
                : routed.lifecycleGeneration;
            const turn = yield* options
              ? routed.adapter.sendTurn(routedInput, options)
              : routed.adapter.sendTurn(routedInput);
            const persistenceInput: StartedTurnPersistenceInput = {
              threadId: input.threadId,
              provider: routed.adapter.provider,
              providerInstanceId: routed.providerInstanceId,
              turnId: String(turn.turnId),
              generation,
              ...(lifecycleGeneration !== undefined ? { lifecycleGeneration } : {}),
              ...(turn.resumeCursor !== undefined ? { resumeCursor: turn.resumeCursor } : {}),
              ...(routedModelSelection !== undefined &&
              !isNativeClaudeCompaction(routed.adapter.provider, input.input)
                ? { modelSelection: routedModelSelection }
                : {}),
              lastRuntimeEvent: "provider.sendTurn",
            };
            rememberSuccessfulTurnDispatch(persistenceInput);
            // A turn can settle before this write lands; re-marking it running would strand a stale active turn, so check under the binding lock.
            yield* persistStartedTurn(persistenceInput);
            return turn;
          }),
        );
      });

    const steerTurn: ProviderServiceShape["steerTurn"] = (rawInput, options) =>
      Effect.gen(function* () {
        const parsed = yield* decodeInputOrValidationError({
          operation: "ProviderService.steerTurn",
          schema: ProviderSteerTurnInput,
          payload: rawInput,
        });

        const input = {
          ...parsed,
          attachments: carryProviderAttachmentPaths(rawInput, parsed.attachments ?? []),
        };
        if (!input.input && input.attachments.length === 0) {
          return yield* toValidationError(
            "ProviderService.steerTurn",
            "Either input text or at least one attachment is required",
          );
        }
        return yield* runTurnDispatch(input.threadId, (generation) =>
          Effect.gen(function* () {
            yield* requireClaudeCompactionPreparationActive(
              input.input,
              options,
              "ProviderService.steerTurn",
            );
            const routed = yield* resolveRoutableSession({
              threadId: input.threadId,
              operation: "ProviderService.steerTurn",
              allowRecovery: options?.expectedTurnId === undefined,
              ...(options?.interactiveChat ? { interactiveChat: options.interactiveChat } : {}),
            });
            if (
              !routed.adapter.steerTurn ||
              routed.adapter.capabilities.supportsTurnSteering !== true
            ) {
              return yield* toValidationError(
                "ProviderService.steerTurn",
                `Provider '${routed.adapter.provider}' does not support steering an active turn.`,
              );
            }
            const routeValidationError = validateModelSelectionMatchesRoute({
              operation: "ProviderService.steerTurn",
              modelSelection: input.modelSelection,
              provider: routed.adapter.provider,
              providerInstanceId: routed.providerInstanceId,
            });
            if (routeValidationError) {
              return yield* routeValidationError;
            }
            const routedModelSelection = modelSelectionForRoute(
              input.modelSelection,
              routed.adapter.provider,
              routed.providerInstanceId,
            );
            const routedInput = {
              ...input,
              ...(routedModelSelection !== undefined
                ? { modelSelection: routedModelSelection }
                : {}),
            };
            const turn = yield* options
              ? routed.adapter.steerTurn(routedInput, options)
              : routed.adapter.steerTurn(routedInput);
            const persistenceInput: StartedTurnPersistenceInput = {
              threadId: input.threadId,
              provider: routed.adapter.provider,
              providerInstanceId: routed.providerInstanceId,
              turnId: String(turn.turnId),
              generation,
              ...(routed.lifecycleGeneration !== undefined
                ? { lifecycleGeneration: routed.lifecycleGeneration }
                : {}),
              ...(turn.resumeCursor !== undefined ? { resumeCursor: turn.resumeCursor } : {}),
              ...(routedModelSelection !== undefined &&
              !isNativeClaudeCompaction(routed.adapter.provider, input.input)
                ? { modelSelection: routedModelSelection }
                : {}),
              lastRuntimeEvent: "provider.steerTurn",
            };
            rememberSuccessfulTurnDispatch(persistenceInput);
            yield* persistStartedTurn(persistenceInput);
            return turn;
          }),
        );
      });

    const startReview: ProviderServiceShape["startReview"] = (rawInput) =>
      Effect.gen(function* () {
        const input = yield* decodeInputOrValidationError({
          operation: "ProviderService.startReview",
          schema: ProviderStartReviewInput,
          payload: rawInput,
        });

        return yield* runTurnDispatch(input.threadId, (generation) =>
          Effect.gen(function* () {
            const routed = yield* resolveRoutableSession({
              threadId: input.threadId,
              operation: "ProviderService.startReview",
              allowRecovery: true,
            });
            if (!routed.adapter.startReview) {
              return yield* toValidationError(
                "ProviderService.startReview",
                `Provider '${routed.adapter.provider}' does not support native review.`,
              );
            }

            const turn = yield* routed.adapter.startReview(input);
            const persistenceInput: StartedTurnPersistenceInput = {
              threadId: input.threadId,
              provider: routed.adapter.provider,
              providerInstanceId: routed.providerInstanceId,
              turnId: String(turn.turnId),
              generation,
              ...(routed.lifecycleGeneration !== undefined
                ? { lifecycleGeneration: routed.lifecycleGeneration }
                : {}),
              ...(turn.resumeCursor !== undefined ? { resumeCursor: turn.resumeCursor } : {}),
              lastRuntimeEvent: "provider.startReview",
            };
            rememberSuccessfulTurnDispatch(persistenceInput);
            yield* persistStartedTurn(persistenceInput);
            return turn;
          }),
        );
      });

    const stopControlForBinding = (input: {
      readonly binding: ProviderRuntimeBinding;
      readonly generation: string | null;
      readonly expectedLifecycleGeneration?: string | null | undefined;
      readonly controlRequestId?: string | undefined;
      readonly providerThreadId?: string | undefined;
      readonly turnId?: string | undefined;
      readonly operation: "ProviderService.interruptTurn" | "ProviderService.stopRuntimeSession";
    }) =>
      Effect.gen(function* () {
        const previous = runtimeStopControlReceipt(input.binding.runtimePayload);
        const pinned =
          input.controlRequestId !== undefined &&
          previous?.controlRequestId === input.controlRequestId
            ? previous
            : undefined;
        const expected = pinned
          ? (pinned.retiredLifecycleGeneration ?? pinned.observedLifecycleGeneration)
          : input.expectedLifecycleGeneration;
        const active = runtimeActiveTurnId(input.binding.runtimePayload);
        if (
          (expected !== undefined && expected !== input.generation) ||
          (pinned &&
            (pinned.providerThreadId !== input.providerThreadId ||
              (input.providerThreadId === undefined &&
                active !== undefined &&
                active !== pinned.turnId) ||
              (input.providerThreadId !== undefined &&
                input.turnId !== undefined &&
                input.turnId !== pinned.turnId)))
        ) {
          return yield* new ProviderValidationError({
            operation: input.operation,
            issue: "The provider runtime or turn changed after Stop was requested.",
            reason: "stale-interaction",
          });
        }
        if (input.controlRequestId === undefined) return undefined;
        return (
          pinned ?? {
            controlRequestId: input.controlRequestId,
            observedLifecycleGeneration: input.generation,
            turnId: input.turnId === undefined ? null : TurnId.makeUnsafe(input.turnId),
            ...(input.providerThreadId !== undefined
              ? { providerThreadId: input.providerThreadId }
              : {}),
          }
        );
      });

    const persistStopControlTarget = (
      binding: ProviderRuntimeBinding,
      receipt: ProviderRuntimeStopControlReceipt,
    ) =>
      withBindingWriteLock(
        binding.threadId,
        directory.upsert({
          threadId: binding.threadId,
          provider: binding.provider,
          providerInstanceId: binding.providerInstanceId,
          runtimePayload: { providerStopControlReceipt: receipt },
        }),
      ).pipe(
        Effect.mapError((cause) =>
          runtimeStopControlReceipt(binding.runtimePayload)?.controlRequestId ===
          receipt.controlRequestId
            ? cause
            : new ProviderValidationError({
                operation: "ProviderService.recordStopTarget",
                issue: "Stop was not sent because its target could not be saved. Try Stop again.",
                reason: "runtime-unavailable",
                cause,
              }),
        ),
      );

    const interruptTurn: ProviderServiceShape["interruptTurn"] = (rawInput) =>
      Effect.gen(function* () {
        const input = yield* decodeInputOrValidationError({
          operation: "ProviderService.interruptTurn",
          schema: ProviderInterruptTurnInput,
          payload: rawInput,
        });
        let rotationStarted = false;
        const runInterrupt: typeof lifecycle.runCurrentUrgent =
          input.providerThreadId === undefined ||
          rawInput.expectedLifecycleGeneration !== undefined ||
          rawInput.controlRequestId !== undefined
            ? lifecycle.runCurrentUrgent
            : lifecycle.runCurrent;
        const interruptActiveTurn = runInterrupt(
          input.threadId,
          (currentGeneration) =>
            Effect.gen(function* () {
              const stopBinding = Option.getOrUndefined(
                yield* directory.getBinding(input.threadId),
              );
              if (
                !stopBinding &&
                rawInput.expectedLifecycleGeneration !== undefined &&
                rawInput.expectedLifecycleGeneration !== (currentGeneration ?? null)
              ) {
                return yield* new ProviderValidationError({
                  operation: "ProviderService.interruptTurn",
                  issue: "The provider runtime changed after Stop was requested.",
                  reason: "stale-interaction",
                });
              }
              let controlReceipt = stopBinding
                ? yield* stopControlForBinding({
                    binding: stopBinding,
                    generation: currentGeneration ?? null,
                    expectedLifecycleGeneration: rawInput.expectedLifecycleGeneration,
                    controlRequestId: rawInput.controlRequestId,
                    providerThreadId: input.providerThreadId,
                    turnId:
                      input.providerThreadId !== undefined
                        ? input.turnId
                        : runtimeActiveTurnId(stopBinding.runtimePayload),
                    operation: "ProviderService.interruptTurn",
                  })
                : undefined;
              if (controlReceipt?.retiredLifecycleGeneration !== undefined) return;
              const routed = yield* resolveRoutableSession({
                threadId: input.threadId,
                operation: "ProviderService.interruptTurn",
                allowRecovery: false,
              });
              if (!routed.isActive) {
                return yield* toValidationError(
                  "ProviderService.interruptTurn",
                  `Cannot interrupt thread '${input.threadId}' because its provider runtime is not active.`,
                );
              }

              const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
              if (!binding) {
                return yield* toValidationError(
                  "ProviderService.interruptTurn",
                  `Cannot interrupt thread '${input.threadId}' without a persisted provider binding.`,
                );
              }
              const bindingGeneration = binding.lifecycleGeneration ?? currentGeneration;
              if (
                currentGeneration !== undefined &&
                bindingGeneration !== undefined &&
                bindingGeneration !== currentGeneration
              ) {
                return yield* toValidationError(
                  "ProviderService.interruptTurn",
                  `Cannot interrupt stale provider generation '${bindingGeneration}' for thread '${input.threadId}'.`,
                );
              }

              const boundActiveTurnId = runtimeActiveTurnId(binding.runtimePayload);
              if (
                rawInput.exactTurnId === true &&
                input.providerThreadId === undefined &&
                (input.turnId === undefined || input.turnId !== boundActiveTurnId)
              ) {
                return yield* new ProviderValidationError({
                  operation: "ProviderService.interruptTurn",
                  issue: "The provider turn changed after the exact Stop was requested.",
                  reason: "stale-interaction",
                });
              }

              controlReceipt = yield* stopControlForBinding({
                binding,
                generation: currentGeneration ?? null,
                expectedLifecycleGeneration: rawInput.expectedLifecycleGeneration,
                controlRequestId: rawInput.controlRequestId,
                providerThreadId: input.providerThreadId,
                turnId:
                  input.providerThreadId !== undefined
                    ? input.turnId
                    : runtimeActiveTurnId(binding.runtimePayload),
                operation: "ProviderService.interruptTurn",
              });
              inheritedRuntimeGenerations.delete(input.threadId);
              const providerTurnId =
                input.providerThreadId !== undefined ? input.turnId : boundActiveTurnId;
              if (controlReceipt !== undefined) {
                yield* persistStopControlTarget(binding, controlReceipt);
              }
              if (providerTurnId === undefined) {
                return yield* new ProviderValidationError({
                  operation: "ProviderService.interruptTurn",
                  issue: `Cannot interrupt thread '${input.threadId}' because no exact active provider turn is bound.`,
                  reason: "active-turn-unavailable",
                });
              }
              if (
                input.providerThreadId === undefined &&
                input.turnId !== undefined &&
                input.turnId !== providerTurnId
              ) {
                yield* Effect.logWarning(
                  "provider interrupt received stale projection turn; using authoritative active turn",
                  {
                    threadId: input.threadId,
                    requestedTurnId: input.turnId,
                    activeTurnId: providerTurnId,
                    provider: routed.adapter.provider,
                  },
                );
              }

              const targetedInterruptKey =
                input.providerThreadId === undefined
                  ? undefined
                  : targetedChildInterruptKey(
                      input.threadId,
                      TurnId.makeUnsafe(providerTurnId),
                      input.providerThreadId,
                    );
              if (targetedInterruptKey !== undefined) {
                const previousTargetedInterrupt =
                  targetedChildInterruptTombstones.get(targetedInterruptKey);
                if (
                  previousTargetedInterrupt?.state === "confirmed" ||
                  (previousTargetedInterrupt?.state === "uncertain" &&
                    previousTargetedInterrupt.lifecycleGeneration !== bindingGeneration)
                ) {
                  return;
                }
              }

              if (input.providerThreadId !== undefined && routed.adapter.provider !== "devin") {
                yield* withBindingWriteLock(
                  input.threadId,
                  directory.upsert({
                    threadId: input.threadId,
                    provider: binding.provider,
                    providerInstanceId: binding.providerInstanceId,
                    runtimePayload: {
                      [AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED]: true,
                      lastRuntimeEvent: "provider.subagentInterruptedCredentialRotationRequired",
                      lastRuntimeEventAt: new Date().toISOString(),
                    },
                  }),
                );
                if (targetedInterruptKey !== undefined) {
                  rememberTargetedChildInterrupt(targetedInterruptKey, {
                    lifecycleGeneration: bindingGeneration,
                    state: "uncertain",
                  });
                }
              }

              rotationStarted = input.providerThreadId === undefined;
              yield* routed.adapter.interruptTurn(
                input.threadId,
                TurnId.makeUnsafe(providerTurnId),
                input.providerThreadId,
              );
              yield* flushRuntimeText(input.threadId);
              if (targetedInterruptKey !== undefined) {
                rememberTargetedChildInterrupt(targetedInterruptKey, {
                  lifecycleGeneration: bindingGeneration,
                  state: "confirmed",
                });
              }
            }),
          rawInput.exactTurnId === true ||
            rawInput.expectedLifecycleGeneration !== undefined ||
            rawInput.controlRequestId !== undefined
            ? Effect.fail(
                new ProviderValidationError({
                  operation: "ProviderService.interruptTurn",
                  issue:
                    "The provider lifecycle is busy; Stop could not acquire its observed runtime.",
                  reason: rawInput.exactTurnId === true ? "lifecycle-busy" : "stale-interaction",
                }),
              )
            : undefined,
        );
        return yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const fence = yield* acquireProviderInterruptionFence(input.threadId);
            const rotationExit = yield* Effect.exit(
              input.providerThreadId === undefined
                ? interruptActiveTurn.pipe(
                    Effect.andThen(
                      stopRuntimeSessionInternal(
                        {
                          threadId: input.threadId,
                          ...(rawInput.expectedLifecycleGeneration !== undefined
                            ? { expectedLifecycleGeneration: rawInput.expectedLifecycleGeneration }
                            : {}),
                          ...(rawInput.controlRequestId !== undefined
                            ? { controlRequestId: rawInput.controlRequestId }
                            : {}),
                        },
                        undefined,
                        { requireAgentGatewayCredentialRotation: true },
                      ),
                    ),
                  )
                : interruptActiveTurn,
            );
            if (Exit.isFailure(rotationExit)) {
              if (rotationStarted) {
                fence.failure = Cause.pretty(rotationExit.cause);
              } else if (providerInterruptionFences.get(input.threadId) === fence) {
                providerInterruptionFences.delete(input.threadId);
              }
              fence.resolve();
              return yield* Effect.failCause(rotationExit.cause);
            }
            if (providerInterruptionFences.get(input.threadId) === fence) {
              providerInterruptionFences.delete(input.threadId);
            }
            fence.resolve();
          }),
        );
      });

    const stopTask: ProviderServiceShape["stopTask"] = (rawInput) =>
      decodeInputOrValidationError({
        operation: "ProviderService.stopTask",
        schema: ProviderStopTaskInput,
        payload: rawInput,
      }).pipe(
        Effect.flatMap((input) =>
          lifecycle.runCurrent(input.threadId, () =>
            Effect.gen(function* () {
              const routed = yield* resolveRoutableSession({
                threadId: input.threadId,
                operation: "ProviderService.stopTask",
                allowRecovery: false,
              });
              if (!routed.isActive) {
                return yield* toValidationError(
                  "ProviderService.stopTask",
                  `Cannot stop provider task '${input.taskId}' because the provider runtime is not active.`,
                );
              }
              if (!routed.adapter.stopTask) {
                return yield* toValidationError(
                  "ProviderService.stopTask",
                  `Provider '${routed.adapter.provider}' does not support stopping a provider task.`,
                );
              }
              inheritedRuntimeGenerations.delete(input.threadId);
              yield* routed.adapter.stopTask(input.threadId, input.taskId);
            }),
          ),
        ),
      );

    const backgroundTask: ProviderServiceShape["backgroundTask"] = (rawInput) =>
      decodeInputOrValidationError({
        operation: "ProviderService.backgroundTask",
        schema: ProviderBackgroundTaskInput,
        payload: rawInput,
      }).pipe(
        Effect.flatMap((input) =>
          lifecycle.runCurrent(input.threadId, () =>
            Effect.gen(function* () {
              const routed = yield* resolveRoutableSession({
                threadId: input.threadId,
                operation: "ProviderService.backgroundTask",
                allowRecovery: false,
              });
              if (!routed.isActive) {
                return yield* toValidationError(
                  "ProviderService.backgroundTask",
                  `Cannot background provider task '${input.toolUseId}' because the provider runtime is not active.`,
                );
              }
              if (!routed.adapter.backgroundTask) {
                return yield* toValidationError(
                  "ProviderService.backgroundTask",
                  `Provider '${routed.adapter.provider}' does not support backgrounding a provider task.`,
                );
              }
              inheritedRuntimeGenerations.delete(input.threadId);
              yield* routed.adapter.backgroundTask(input.threadId, input.toolUseId);
            }),
          ),
        ),
      );

    const steerSubagent: ProviderServiceShape["steerSubagent"] = (rawInput) =>
      decodeInputOrValidationError({
        operation: "ProviderService.steerSubagent",
        schema: ProviderSteerSubagentInput,
        payload: rawInput,
      }).pipe(
        Effect.flatMap((input) =>
          lifecycle.runCurrent(input.threadId, () =>
            Effect.gen(function* () {
              const routed = yield* resolveRoutableSession({
                threadId: input.threadId,
                operation: "ProviderService.steerSubagent",
                allowRecovery: false,
              });
              if (!routed.isActive) {
                return yield* toValidationError(
                  "ProviderService.steerSubagent",
                  `Cannot message subagent '${input.providerThreadId}' because the provider runtime is not active.`,
                );
              }
              if (!routed.adapter.steerSubagent) {
                return yield* toValidationError(
                  "ProviderService.steerSubagent",
                  `Provider '${routed.adapter.provider}' does not support messaging a running subagent.`,
                );
              }
              const attachments = carryProviderAttachmentPaths(rawInput, input.attachments ?? []);
              inheritedRuntimeGenerations.delete(input.threadId);
              yield* routed.adapter.steerSubagent(input.threadId, input.providerThreadId, {
                input: input.input ?? "",
                ...(attachments.length > 0 ? { attachments } : {}),
                ...(input.skills !== undefined ? { skills: input.skills } : {}),
                ...(input.mentions !== undefined ? { mentions: input.mentions } : {}),
              });
            }),
          ),
        ),
      );

    const respondToInteraction = (response: InteractionResponse) => {
      const { input } = response;
      if (response.kind === "approval" && input.requestId.startsWith("computer:")) {
        return Effect.gen(function* () {
          if (
            !computerApprovalGate.respond(input.threadId, input.requestId, response.input.decision)
          ) {
            return yield* toValidationError(
              "ProviderService.respondToRequest",
              "This computer approval expired or belongs to another conversation.",
            );
          }
        });
      }
      const operation =
        response.kind === "approval"
          ? "ProviderService.respondToRequest"
          : "ProviderService.respondToUserInput";
      return lifecycle.runCurrent(input.threadId, (currentGeneration) =>
        Effect.gen(function* () {
          const routed = yield* resolveRoutableSession({
            threadId: input.threadId,
            operation,
            allowRecovery: false,
          });
          if (!routed.isActive) {
            return yield* new ProviderValidationError({
              operation,
              issue: `Cannot respond to request '${input.requestId}' because the provider runtime is not active.`,
              reason: "runtime-unavailable",
            });
          }
          const routedGeneration = routed.lifecycleGeneration ?? currentGeneration;
          if (
            routedGeneration !== undefined &&
            routedGeneration !== "legacy" &&
            input.lifecycleGeneration === undefined
          ) {
            return yield* toValidationError(
              operation,
              `Cannot respond to request '${input.requestId}' without its provider lifecycle generation.`,
            );
          }
          if (
            input.lifecycleGeneration !== undefined &&
            input.lifecycleGeneration !== routedGeneration
          ) {
            return yield* new ProviderValidationError({
              operation,
              issue: `Cannot respond to stale request '${input.requestId}' from provider generation '${input.lifecycleGeneration}'.`,
              reason: "stale-interaction",
            });
          }
          inheritedRuntimeGenerations.delete(input.threadId);
          if (response.kind === "approval") {
            yield* routed.adapter.respondToRequest(
              input.threadId,
              input.requestId,
              response.input.decision,
            );
            return;
          }
          yield* routed.adapter.respondToUserInput(
            input.threadId,
            input.requestId,
            response.input.answers,
          );
        }),
      );
    };

    const respondToRequest: ProviderServiceShape["respondToRequest"] = (rawInput) =>
      decodeInputOrValidationError({
        operation: "ProviderService.respondToRequest",
        schema: ProviderRespondToRequestInput,
        payload: rawInput,
      }).pipe(Effect.flatMap((input) => respondToInteraction({ kind: "approval", input })));

    const respondToUserInput: ProviderServiceShape["respondToUserInput"] = (rawInput) =>
      decodeInputOrValidationError({
        operation: "ProviderService.respondToUserInput",
        schema: ProviderRespondToUserInputInput,
        payload: rawInput,
      }).pipe(Effect.flatMap((input) => respondToInteraction({ kind: "userInput", input })));

    const stopSession: ProviderServiceShape["stopSession"] = (rawInput) =>
      Effect.gen(function* () {
        const input = yield* decodeInputOrValidationError({
          operation: "ProviderService.stopSession",
          schema: ProviderStopSessionInput,
          payload: rawInput,
        });
        yield* waitForRuntimeIdleStop(input.threadId);
        clearRuntimeIdleTimer(input.threadId);
        let hasRoutableBinding = false;
        return yield* lifecycle.run(
          input.threadId,
          (lease) =>
            Effect.gen(function* () {
              clearLiveRuntimeTasks(input.threadId);
              if (hasRoutableBinding) {
                yield* waitForRuntimeIdleStop(input.threadId);
                yield* withBindingWriteLock(input.threadId, directory.remove(input.threadId));
                providerInterruptionFences.delete(input.threadId);
              }
              lease.retire();
              retireRuntimeIdleGeneration(input.threadId);
            }),
          Effect.gen(function* () {
            const routed = yield* resolveRoutableSession({
              threadId: input.threadId,
              operation: "ProviderService.stopSession",
              allowRecovery: false,
              allowDisabled: true,
              allowDeleted: true,
            }).pipe(
              Effect.catchTag("ProviderValidationError", (error) =>
                error.issue.includes("no persisted provider binding exists")
                  ? Effect.succeed(null)
                  : Effect.fail(error),
              ),
            );
            const adapter = routed?.adapter ?? (yield* findRetainedAdapter(input.threadId));
            if (adapter === null) return;
            hasRoutableBinding = routed !== null;
            yield* settleConcurrentTeardowns(
              [adapter.stopSession(input.threadId), flushRuntimeText(input.threadId)],
              (teardown) => teardown,
            );
          }),
        );
      });

    const readRuntimeSessionStopTarget = (
      input: { readonly threadId: ThreadId },
      generation: string | undefined,
    ) =>
      Effect.gen(function* () {
        const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
        const adapter = binding ? yield* getAdapterForBinding(binding) : null;
        const activeSession =
          adapter && (yield* adapter.hasSession(input.threadId))
            ? (yield* adapter.listSessions()).find((session) => session.threadId === input.threadId)
            : undefined;
        const target: ProviderRuntimeSessionStopTarget = {
          session: activeSession
            ? yield* sessionWithPersistedProviderInstance(activeSession)
            : null,
          lifecycleGeneration: generation ?? null,
          ...(generation !== undefined &&
          inheritedRuntimeGenerations.get(input.threadId) === generation
            ? { inheritedLifecycleGeneration: generation }
            : {}),
          ...(binding && runtimeStopControlReceipt(binding.runtimePayload)
            ? { stopControlReceipt: runtimeStopControlReceipt(binding.runtimePayload)! }
            : {}),
        };
        return target;
      });

    const getRuntimeSessionStopTarget: NonNullable<
      ProviderServiceShape["getRuntimeSessionStopTarget"]
    > = (input) =>
      lifecycle.runCurrent(input.threadId, (generation) =>
        readRuntimeSessionStopTarget(input, generation),
      );

    const withRuntimeSessionStopTarget: NonNullable<
      ProviderServiceShape["withRuntimeSessionStopTarget"]
    > = <A, E, R>(
      input: { readonly threadId: ThreadId },
      use: (target: ProviderRuntimeSessionStopTarget) => Effect.Effect<A, E, R>,
    ) =>
      lifecycle.runCurrentUrgent<A, E | ProviderServiceError, R>(
        input.threadId,
        (generation) => readRuntimeSessionStopTarget(input, generation).pipe(Effect.flatMap(use)),
        Effect.fail(
          toValidationError(
            "ProviderService.withRuntimeSessionStopTarget",
            "Runtime ownership is busy; delivery reconciliation was not attempted.",
          ),
        ),
      );

    const stopRuntimeSessionInternal = (
      rawInput: StopRuntimeSessionInput,
      expectedIdleGeneration?: symbol,
      options?: { readonly requireAgentGatewayCredentialRotation?: boolean },
    ): StopRuntimeSessionEffect =>
      Effect.gen(function* () {
        const input = yield* decodeInputOrValidationError({
          operation: "ProviderService.stopRuntimeSession",
          schema: ProviderStopSessionInput,
          payload: rawInput,
        });
        const changedIdleTurn = () =>
          new ProviderValidationError({
            operation: "ProviderService.stopRuntimeSession",
            issue: "The provider turn changed after the idle recovery Stop was requested.",
            reason: "stale-interaction",
          });
        const requireNoActiveTurn = (binding: ProviderRuntimeBinding | undefined) =>
          !binding ||
          runtimeActiveTurnId(binding.runtimePayload) !== undefined ||
          (dispatchStateByThread.get(input.threadId)?.inFlightGenerations.size ?? 0) > 0
            ? Effect.fail(changedIdleTurn())
            : Effect.void;
        const isExpectedIdleStopCurrent = () =>
          expectedIdleGeneration === undefined ||
          isRuntimeIdleGenerationCurrent(input.threadId, expectedIdleGeneration);
        if (expectedIdleGeneration === undefined) {
          yield* waitForRuntimeIdleStop(input.threadId);
          if (
            rawInput.expectedLifecycleGeneration === undefined &&
            rawInput.controlRequestId === undefined
          )
            clearRuntimeIdleTimer(input.threadId);
        } else if (!isExpectedIdleStopCurrent()) {
          return;
        }
        let runtimeCursorWriteBaseline = runtimeCursorWriteVersion;
        let stoppedState:
          | {
              readonly binding: ProviderRuntimeBinding;
              readonly resumeCursor: unknown;
              readonly controlReceipt?: ProviderRuntimeStopControlReceipt;
            }
          | undefined;
        let releaseIdleStopFence: (() => void) | undefined;
        return yield* lifecycle
          .run(
            input.threadId,
            (lease): StopRuntimeSessionEffect =>
              Effect.gen(function* () {
                if (!stoppedState) return;
                const { binding, resumeCursor } = stoppedState;
                clearLiveRuntimeTasks(input.threadId);
                yield* withBindingWriteLock(
                  input.threadId,
                  Effect.gen(function* () {
                    const latest = Option.getOrUndefined(
                      yield* directory.getBinding(input.threadId),
                    );
                    const queuedCursorWrite = latestRuntimeCursorWriteByThread.get(input.threadId);
                    const retiredCursor =
                      queuedCursorWrite !== undefined &&
                      queuedCursorWrite.version > runtimeCursorWriteBaseline
                        ? queuedCursorWrite.resumeCursor
                        : resumeCursor;
                    yield* directory.upsert({
                      threadId: input.threadId,
                      provider: binding.provider,
                      providerInstanceId: binding.providerInstanceId,
                      ...(binding.adapterKey !== undefined
                        ? { adapterKey: binding.adapterKey }
                        : {}),
                      ...(binding.runtimeMode !== undefined
                        ? { runtimeMode: binding.runtimeMode }
                        : {}),
                      status: "stopped",
                      lifecycleGeneration: lease.generation,
                      resumeCursor: retiredCursor,
                      runtimePayload: {
                        ...runtimePayloadRecord(latest?.runtimePayload ?? binding.runtimePayload),
                        activeTurnId: null,
                        lastRuntimeEvent:
                          options?.requireAgentGatewayCredentialRotation === true
                            ? "provider.interruptRuntimeFenced"
                            : "provider.stopRuntimeSession",
                        lastRuntimeEventAt: new Date().toISOString(),
                        lifecycleGeneration: lease.generation,
                        ...(options?.requireAgentGatewayCredentialRotation === true
                          ? { [AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED]: true }
                          : {}),
                        ...(stoppedState?.controlReceipt
                          ? {
                              providerStopControlReceipt: {
                                ...stoppedState.controlReceipt,
                                retiredLifecycleGeneration: lease.generation,
                              },
                            }
                          : {}),
                      },
                    });
                  }),
                );
                lease.commit();
                retireRuntimeIdleGeneration(input.threadId, expectedIdleGeneration);
              }),
            Effect.gen(function* () {
              if (!isExpectedIdleStopCurrent()) return;
              if (rawInput.onlyIfIdleSince !== undefined || rawInput.onlyIfNoActiveTurn === true) {
                releaseIdleStopFence = acquireRuntimeIdleStopFence(input.threadId);
              }
              const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
              if (
                !binding &&
                rawInput.expectedLifecycleGeneration !== undefined &&
                rawInput.expectedLifecycleGeneration !==
                  (lifecycle.currentGeneration(input.threadId) ?? null)
              ) {
                return yield* new ProviderValidationError({
                  operation: "ProviderService.stopRuntimeSession",
                  issue: "The provider runtime changed after Stop was requested.",
                  reason: "stale-interaction",
                });
              }
              if (rawInput.onlyIfNoActiveTurn === true) yield* requireNoActiveTurn(binding);
              if (!binding || !isExpectedIdleStopCurrent()) return;
              const controlReceipt = yield* stopControlForBinding({
                binding,
                generation: lifecycle.currentGeneration(input.threadId) ?? null,
                expectedLifecycleGeneration: rawInput.expectedLifecycleGeneration,
                controlRequestId: rawInput.controlRequestId,
                turnId: runtimeActiveTurnId(binding.runtimePayload),
                operation: "ProviderService.stopRuntimeSession",
              });
              if (
                rawInput.expectedLifecycleGeneration !== undefined ||
                rawInput.controlRequestId !== undefined
              )
                clearRuntimeIdleTimer(input.threadId);
              const adapter = yield* getAdapterForBinding(binding);
              const hasActiveSession = yield* adapter.hasSession(input.threadId);
              const hasRetainedSession = adapter.hasRetainedSession
                ? yield* adapter.hasRetainedSession(input.threadId)
                : hasActiveSession;
              let resumeCursor = binding.resumeCursor;
              if (!isExpectedIdleStopCurrent()) return;
              if (hasRetainedSession) {
                const activeSessions = yield* adapter.listSessions();
                const activeSession = activeSessions.find(
                  (session) => session.threadId === input.threadId,
                );
                if (
                  controlReceipt &&
                  activeSession?.activeTurnId !== undefined &&
                  activeSession.activeTurnId !== controlReceipt.turnId
                ) {
                  return yield* new ProviderValidationError({
                    operation: "ProviderService.stopRuntimeSession",
                    issue: "The provider turn changed after Stop was requested.",
                    reason: "stale-interaction",
                  });
                }
                if (
                  rawInput.onlyIfNoActiveTurn === true &&
                  hasActiveSession &&
                  (!activeSession ||
                    activeSession.status === "running" ||
                    activeSession.status === "connecting" ||
                    activeSession.activeTurnId !== undefined)
                ) {
                  return yield* changedIdleTurn();
                }
                if (
                  hasActiveSession &&
                  rawInput.onlyIfIdleSince !== undefined &&
                  (!activeSession ||
                    activeSession.status === "connecting" ||
                    activeSession.status === "running" ||
                    activeSession.activeTurnId !== undefined ||
                    !Number.isFinite(Date.parse(activeSession.updatedAt)) ||
                    Date.parse(activeSession.updatedAt) > Date.parse(rawInput.onlyIfIdleSince))
                )
                  return;
                if (activeSession?.resumeCursor !== undefined) {
                  resumeCursor = activeSession.resumeCursor;
                  runtimeCursorWriteBaseline = runtimeCursorWriteVersion;
                }
              }
              if (
                controlReceipt?.retiredLifecycleGeneration !== undefined &&
                !hasActiveSession &&
                !hasRetainedSession
              )
                return;
              if (rawInput.onlyIfNoActiveTurn === true) {
                yield* withBindingWriteLock(
                  input.threadId,
                  Effect.gen(function* () {
                    const current = Option.getOrUndefined(
                      yield* directory.getBinding(input.threadId),
                    );
                    yield* requireNoActiveTurn(current);
                  }),
                );
              }
              if (controlReceipt !== undefined) {
                yield* persistStopControlTarget(binding, controlReceipt);
              }
              if (rawInput.onlyIfIdleSince !== undefined) {
                const current = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
                const cutoff = Date.parse(rawInput.onlyIfIdleSince);
                const lastSeen = Date.parse(current?.lastSeenAt ?? "");
                if (
                  !current ||
                  !Number.isFinite(cutoff) ||
                  !Number.isFinite(lastSeen) ||
                  lastSeen > cutoff ||
                  runtimeActiveTurnId(current.runtimePayload) !== undefined ||
                  (dispatchStateByThread.get(input.threadId)?.inFlightGenerations.size ?? 0) > 0 ||
                  (liveRuntimeTaskIds.get(input.threadId)?.size ?? 0) > 0
                )
                  return;
              }
              if (!isExpectedIdleStopCurrent()) return;
              yield* settleConcurrentTeardowns(
                [adapter.stopSession(input.threadId), flushRuntimeText(input.threadId)],
                (teardown) => teardown,
              );
              stoppedState = {
                binding,
                resumeCursor,
                ...(controlReceipt ? { controlReceipt } : {}),
              };
            }),
            rawInput.expectedLifecycleGeneration !== undefined ||
              rawInput.controlRequestId !== undefined
              ? Effect.fail(
                  new ProviderValidationError({
                    operation: "ProviderService.stopRuntimeSession",
                    issue:
                      "The provider lifecycle is busy; Stop could not acquire its observed runtime.",
                    reason: "stale-interaction",
                  }),
                )
              : undefined,
          )
          .pipe(Effect.ensuring(Effect.sync(() => releaseIdleStopFence?.())));
      });

    const stopRuntimeSession: StopRuntimeSession = (rawInput) =>
      rawInput.onlyIfIdleSince === undefined
        ? stopRuntimeSessionInternal(rawInput)
        : Effect.suspend(() => {
            if (runtimeIdleStopsInFlight.has(rawInput.threadId)) {
              return waitForRuntimeIdleStop(rawInput.threadId).pipe(
                Effect.andThen(stopRuntimeSession(rawInput)),
              );
            }
            const displacedTimer = runtimeIdleTimers.has(rawInput.threadId);
            clearRuntimeIdleTimer(rawInput.threadId);
            const generation = runtimeIdleGenerations.get(rawInput.threadId)!;
            return stopRuntimeSessionInternal(rawInput, generation).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (
                    displacedTimer &&
                    isRuntimeIdleGenerationCurrent(rawInput.threadId, generation)
                  )
                    scheduleRuntimeIdleStop(rawInput.threadId);
                  else retireRuntimeIdleGeneration(rawInput.threadId, generation);
                }),
              ),
            );
          });

    const hasLiveRuntimeTasks: NonNullable<ProviderServiceShape["hasLiveRuntimeTasks"]> = (input) =>
      Effect.sync(() => (liveRuntimeTaskIds.get(input.threadId)?.size ?? 0) > 0);

    const getSessionAdditionalDirectories: NonNullable<
      ProviderServiceShape["getSessionAdditionalDirectories"]
    > = (threadId) =>
      directory.getBinding(threadId).pipe(
        Effect.map((bindingOption) => {
          const binding = Option.getOrUndefined(bindingOption);
          return binding ? readPersistedAdditionalDirectories(binding.runtimePayload) : undefined;
        }),
      );

    stopIdleRuntimeSession = (threadId, generation, cleanupStarted = false) => {
      const stopEffect = Effect.gen(function* () {
        if (!isRuntimeIdleGenerationCurrent(threadId, generation)) {
          return;
        }
        const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        if (!binding) {
          retireRuntimeIdleGeneration(threadId, generation);
          return;
        }

        const bindingRuntimePayload = runtimePayloadRecord(binding.runtimePayload);
        if (
          (bindingRuntimePayload.activeTurnId !== null &&
            bindingRuntimePayload.activeTurnId !== undefined) ||
          (liveRuntimeTaskIds.get(threadId)?.size ?? 0) > 0
        ) {
          retireRuntimeIdleGeneration(threadId, generation);
          return;
        }
        if (cleanupStarted) {
          yield* stopRuntimeSessionInternal({ threadId }, generation);
          return;
        }
        const adapter = yield* getAdapterForBinding(binding);
        const sessions = yield* adapter.listSessions();
        const session = sessions.find((entry) => entry.threadId === threadId);
        const isIdleReadySession =
          session?.status === "ready" ||
          (session?.status === "running" &&
            binding.status === "stopped" &&
            (bindingRuntimePayload.lastRuntimeEvent === "thread.state.changed" ||
              bindingRuntimePayload.lastRuntimeEvent === "provider.compactThread"));
        if (
          !session ||
          !isIdleReadySession ||
          session.activeTurnId !== undefined ||
          (liveRuntimeTaskIds.get(threadId)?.size ?? 0) > 0
        ) {
          retireRuntimeIdleGeneration(threadId, generation);
          return;
        }
        // Live adapter snapshots can temporarily omit cursors even though the
        // directory already persisted one from an earlier runtime event.
        if (!hasResumeCursor(session.resumeCursor) && !hasResumeCursor(binding.resumeCursor)) {
          retireRuntimeIdleGeneration(threadId, generation);
          return;
        }
        if (!isRuntimeIdleGenerationCurrent(threadId, generation)) {
          return;
        }

        cleanupStarted = true;
        runtimeIdleCleanupGenerations.set(threadId, generation);
        yield* stopRuntimeSessionInternal({ threadId }, generation);
      }).pipe(
        Effect.catchCause((cause) => {
          if (
            !Cause.hasInterruptsOnly(cause) &&
            isRuntimeIdleGenerationCurrent(threadId, generation)
          ) {
            const timer = setTimeout(
              () => {
                runtimeIdleTimers.delete(threadId);
                stopIdleRuntimeSession?.(threadId, generation, cleanupStarted);
              },
              Math.max(1_000, Math.min(runtimeIdleStopMs, 30_000)),
            );
            timer.unref();
            runtimeIdleTimers.set(threadId, timer);
          }
          return Effect.logWarning("provider.session.idle_stop_failed", {
            threadId,
            cause,
          });
        }),
      );
      const release = acquireRuntimeIdleStopFence(threadId);
      void Effect.runPromise(stopEffect).finally(release);
    };

    const clearSessionResumeCursor: NonNullable<
      ProviderServiceShape["clearSessionResumeCursor"]
    > = (rawInput) =>
      Effect.gen(function* () {
        const input = yield* decodeInputOrValidationError({
          operation: "ProviderService.clearSessionResumeCursor",
          schema: ClearSessionResumeCursorInput,
          payload: rawInput,
        });
        yield* waitForRuntimeIdleStop(input.threadId);
        clearRuntimeIdleTimer(input.threadId);
        yield* lifecycle.run(input.threadId, (lease) =>
          withBindingWriteLock(
            input.threadId,
            Effect.gen(function* () {
              const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
              if (!binding) {
                return undefined;
              }
              const adapter = yield* getAdapterForBinding(binding);
              const hasActiveSession = yield* adapter.hasSession(input.threadId);
              const preserveActive = hasActiveSession && input.preserveActiveRuntime === true;
              const hasRetainedSession = adapter.hasRetainedSession
                ? yield* adapter.hasRetainedSession(input.threadId)
                : hasActiveSession;
              if (hasRetainedSession && !preserveActive) {
                yield* adapter.stopSession(input.threadId);
              }
              if (!preserveActive) {
                clearLiveRuntimeTasks(input.threadId);
              }
              // A preserved runtime keeps stamping its start generation, so clearing the cursor must not relabel the thread with another one.
              const effectiveGeneration = preserveActive
                ? (binding.lifecycleGeneration ?? lease.generation)
                : lease.generation;
              yield* directory.upsert({
                threadId: input.threadId,
                provider: binding.provider,
                providerInstanceId: binding.providerInstanceId,
                ...(binding.adapterKey !== undefined ? { adapterKey: binding.adapterKey } : {}),
                ...(binding.runtimeMode !== undefined ? { runtimeMode: binding.runtimeMode } : {}),
                status: preserveActive ? (binding.status ?? "running") : "stopped",
                lifecycleGeneration: effectiveGeneration,
                resumeCursor: null,
                runtimePayload: {
                  ...runtimePayloadRecord(binding.runtimePayload),
                  ...(preserveActive ? {} : { activeTurnId: null }),
                  ...(input.priorTranscriptBootstrapPending === true
                    ? { [PRIOR_TRANSCRIPT_BOOTSTRAP_PENDING]: true }
                    : {}),
                  continuationResetRequested: true,
                  lifecycleGeneration: effectiveGeneration,
                },
              });
              lease.adopt(effectiveGeneration);
              return binding.provider;
            }),
          ),
        );
        yield* waitForRuntimeIdleStop(input.threadId);
        retireRuntimeIdleGeneration(input.threadId);
      });

    const listSessions: ProviderServiceShape["listSessions"] = () =>
      Effect.gen(function* () {
        const activeSessions = (yield* Effect.forEach(adapters, (adapter) =>
          adapter
            .listSessions()
            .pipe(
              Effect.flatMap((sessions) =>
                adapter.hasRetainedSession
                  ? Effect.filter(sessions, (session) => adapter.hasSession(session.threadId))
                  : Effect.succeed(sessions),
              ),
            ),
        )).flatMap((sessions) => sessions);
        const persistedBindings = yield* directory
          .listBindings()
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProviderRuntimeBinding>));
        const bindingsByThreadId = new Map(
          persistedBindings.map((binding) => [binding.threadId, binding] as const),
        );

        return activeSessions.map((session) => {
          const binding = bindingsByThreadId.get(session.threadId);
          if (!binding || binding.provider !== session.provider) {
            return session;
          }
          const bindingProviderInstanceId =
            binding.providerInstanceId ?? readPersistedProviderInstanceId(binding.runtimePayload);
          if (
            session.providerInstanceId !== undefined &&
            bindingProviderInstanceId !== undefined &&
            session.providerInstanceId !== bindingProviderInstanceId
          ) {
            return session;
          }

          const overrides: {
            resumeCursor?: ProviderSession["resumeCursor"];
            runtimeMode?: ProviderSession["runtimeMode"];
            providerInstanceId?: ProviderSession["providerInstanceId"];
          } = {};
          if (session.resumeCursor === undefined && binding.resumeCursor !== undefined) {
            overrides.resumeCursor = binding.resumeCursor;
          }
          if (binding.runtimeMode !== undefined) {
            overrides.runtimeMode = binding.runtimeMode;
          }
          if (bindingProviderInstanceId !== undefined) {
            overrides.providerInstanceId = bindingProviderInstanceId;
          }
          return Object.assign({}, session, overrides);
        });
      });

    const listRetainedSessions: NonNullable<ProviderServiceShape["listRetainedSessions"]> = () =>
      Effect.forEach(adapters, (adapter) =>
        adapter.hasRetainedSession
          ? Effect.flatMap(adapter.listSessions(), (sessions) =>
              Effect.filter(sessions, (session) =>
                adapter.hasSession(session.threadId).pipe(Effect.map((live) => !live)),
              ),
            )
          : Effect.succeed<ReadonlyArray<ProviderSession>>([]),
      ).pipe(Effect.map((sessions) => sessions.flatMap((entries) => entries)));

    const startClaudeCompaction: NonNullable<ProviderServiceShape["startClaudeCompaction"]> = (
      input,
    ) =>
      runTurnDispatch(input.threadId, (generation) =>
        Effect.gen(function* () {
          if (input.cancellation && (yield* Deferred.isDone(input.cancellation))) {
            return yield* toValidationError(
              "ProviderService.startClaudeCompaction",
              "Claude compaction preparation was cancelled. Try again.",
            );
          }
          const routed = yield* resolveRoutableSession({
            threadId: input.threadId,
            operation: "ProviderService.startClaudeCompaction",
            allowRecovery: true,
          });
          if (!routed.adapter.startClaudeCompaction) {
            return yield* toValidationError(
              "ProviderService.startClaudeCompaction",
              "Native Claude compaction is unavailable.",
            );
          }
          const turn = yield* routed.adapter.startClaudeCompaction(input);
          const persistenceInput: StartedTurnPersistenceInput = {
            threadId: input.threadId,
            provider: routed.adapter.provider,
            turnId: String(turn.turnId),
            generation,
            ...(turn.resumeCursor !== undefined ? { resumeCursor: turn.resumeCursor } : {}),
            lastRuntimeEvent: "provider.startClaudeCompaction",
          };
          rememberSuccessfulTurnDispatch(persistenceInput);
          yield* persistStartedTurn(persistenceInput);
          return turn;
        }),
      );

    const cancelClaudeCompactionDiscovery: NonNullable<
      ProviderServiceShape["cancelClaudeCompactionDiscovery"]
    > = (threadId) =>
      registry
        .getByProvider("claudeAgent")
        .pipe(
          Effect.flatMap(
            (adapter) => adapter.cancelClaudeCompactionDiscovery?.(threadId) ?? Effect.void,
          ),
        );

    const getClaudeCacheObservation: NonNullable<
      ProviderServiceShape["getClaudeCacheObservation"]
    > = (threadId) =>
      Effect.gen(function* () {
        const routed = yield* resolveRoutableSession({
          threadId,
          operation: "ProviderService.getClaudeCacheObservation",
          allowRecovery: false,
        });
        if (!routed.adapter.getClaudeCacheObservation) return undefined;
        if (routed.isActive) inheritedRuntimeGenerations.delete(threadId);
        return yield* routed.adapter.getClaudeCacheObservation(threadId);
      });

    const getCapabilities: ProviderServiceShape["getCapabilities"] = (provider) =>
      registry.getByProvider(provider).pipe(Effect.map((adapter) => adapter.capabilities));

    const rollbackConversation: ProviderServiceShape["rollbackConversation"] = (rawInput) =>
      Effect.gen(function* () {
        const input = yield* decodeInputOrValidationError({
          operation: "ProviderService.rollbackConversation",
          schema: ProviderRollbackConversationInput,
          payload: rawInput,
        });
        if (input.numTurns === 0) {
          return;
        }
        yield* runIdleSensitiveProviderWork(
          input.threadId,
          Effect.gen(function* () {
            const routed = yield* resolveRoutableSession({
              threadId: input.threadId,
              operation: "ProviderService.rollbackConversation",
              allowRecovery: false,
            });
            if (routed.adapter.capabilities.conversationRollback === "restart-session") {
              yield* clearSessionResumeCursor({
                threadId: input.threadId,
                priorTranscriptBootstrapPending: true,
              });
            } else {
              const active = routed.isActive
                ? routed
                : yield* resolveRoutableSession({
                    threadId: input.threadId,
                    operation: "ProviderService.rollbackConversation",
                    allowRecovery: true,
                  });
              yield* active.adapter.rollbackThread(input.threadId, input.numTurns);
            }
          }),
          { scheduleIdleStopOnSuccess: true },
        );
      });

    const compactThread: ProviderServiceShape["compactThread"] = (rawInput) =>
      Effect.gen(function* () {
        const input = yield* decodeInputOrValidationError({
          operation: "ProviderService.compactThread",
          schema: ProviderCompactThreadInput,
          payload: rawInput,
        });
        yield* runIdleSensitiveProviderWork(
          input.threadId,
          Effect.gen(function* () {
            const routed = yield* resolveRoutableSession({
              threadId: input.threadId,
              operation: "ProviderService.compactThread",
              allowRecovery: true,
            });
            if (!routed.adapter.compactThread) {
              return yield* toValidationError(
                "ProviderService.compactThread",
                `Context compaction is unavailable for provider '${routed.adapter.provider}'.`,
              );
            }
            yield* routed.adapter.compactThread(input.threadId);
            const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
            if (binding) {
              yield* directory.upsert({
                threadId: input.threadId,
                provider: binding.provider,
                providerInstanceId: binding.providerInstanceId,
                ...(binding.adapterKey !== undefined ? { adapterKey: binding.adapterKey } : {}),
                ...(binding.runtimeMode !== undefined ? { runtimeMode: binding.runtimeMode } : {}),
                status: "stopped",
                resumeCursor: binding.resumeCursor,
                runtimePayload: {
                  ...runtimePayloadRecord(binding.runtimePayload),
                  activeTurnId: null,
                  lastRuntimeEvent: "provider.compactThread",
                  lastRuntimeEventAt: new Date().toISOString(),
                },
              });
            }
          }),
          { scheduleIdleStopOnSuccess: true },
        );
      });

    const draftPrewarmGate = yield* Semaphore.make(1);
    let draftPrewarmHolder:
      | {
          readonly threadId: ThreadId;
          readonly instanceId: ProviderInstanceId;
          readonly adapter: ProviderAdapterShape<ProviderAdapterError>;
        }
      | undefined;
    const releaseDraftPrewarmHolder = (
      keep?: Pick<NonNullable<typeof draftPrewarmHolder>, "threadId" | "instanceId">,
    ) =>
      Effect.suspend(() => {
        const holder = draftPrewarmHolder;
        if (
          !holder ||
          (keep !== undefined &&
            holder.threadId === keep.threadId &&
            holder.instanceId === keep.instanceId)
        ) {
          return Effect.void;
        }
        draftPrewarmHolder = undefined;
        return holder.adapter.releasePrewarmedSession?.(holder.threadId) ?? Effect.void;
      }).pipe(Effect.uninterruptible);
    const releaseDraftPrewarm: NonNullable<ProviderServiceShape["releaseDraftPrewarm"]> = (
      threadId,
    ) =>
      draftPrewarmGate.withPermit(
        Effect.suspend(() =>
          draftPrewarmHolder?.threadId === threadId ? releaseDraftPrewarmHolder() : Effect.void,
        ),
      );
    const prewarmDraftSession: NonNullable<ProviderServiceShape["prewarmDraftSession"]> = (
      threadId,
      rawInput,
    ) =>
      Effect.gen(function* () {
        const operation = "ProviderService.prewarmDraftSession";
        const parsed = yield* decodeInputOrValidationError({
          operation,
          schema: ProviderSessionStartInput,
          payload: rawInput,
        });
        const provider = parsed.provider ?? parsed.modelSelection?.provider;
        if (
          provider === undefined ||
          !Schema.is(ProviderKind)(provider) ||
          parsed.resumeCursor !== undefined ||
          Option.isSome(yield* directory.getBinding(threadId)) ||
          (yield* findLiveSession(threadId)) !== null
        ) {
          yield* releaseDraftPrewarm(threadId);
          return false;
        }
        yield* ensureProviderEnabled(provider, operation);
        const resolved = yield* resolveLaunchProviderInstance({
          operation,
          provider: parsed.provider,
          providerInstanceId:
            parsed.providerInstanceId ?? parsed.modelSelection?.instanceId ?? provider,
          ...(parsed.modelSelection ? { modelSelection: parsed.modelSelection } : {}),
          ...(parsed.providerOptions ? { providerOptions: parsed.providerOptions } : {}),
        });
        const adapter = yield* getAdapterForInstance(resolved.instance);
        const { instanceId, driver } = resolved.instance;
        return yield* draftPrewarmGate.withPermit(
          Effect.gen(function* () {
            yield* releaseDraftPrewarmHolder({ threadId, instanceId });
            if (!adapter.prewarmSession) return false;
            yield* ensureProviderEnabled(adapter.provider, operation);
            yield* validateAutoRuntimeMode(operation, adapter.provider, parsed.runtimeMode);
            draftPrewarmHolder = { threadId, instanceId, adapter };
            return yield* adapter.prewarmSession({
              ...parsed,
              ...resolved.compactionOptions,
              ...(driver === "claudeAgent" ? { interactiveChat: {} } : {}),
              threadId,
              provider: driver,
              providerInstanceId: instanceId,
              enableComputerControl: parsed.enableComputerControl ?? false,
              autoApproveSynaraTools: parsed.autoApproveSynaraTools ?? false,
              ...(resolved.modelSelection !== undefined
                ? { modelSelection: resolved.modelSelection }
                : {}),
              ...(resolved.providerOptions !== undefined
                ? { providerOptions: resolved.providerOptions }
                : {}),
            });
          }),
        );
      });

    const prewarmsInFlight = new Set<ThreadId>();
    const prewarmSession: NonNullable<ProviderServiceShape["prewarmSession"]> = (input) =>
      Effect.suspend(() => {
        if (prewarmsInFlight.has(input.threadId)) return Effect.succeed(false);
        prewarmsInFlight.add(input.threadId);
        return Effect.gen(function* () {
          const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
          if (
            !binding ||
            !hasResumeCursor(binding.resumeCursor) ||
            runtimeActiveTurnId(binding.runtimePayload) !== undefined
          ) {
            return false;
          }
          return yield* runIdleSensitiveProviderWork(
            input.threadId,
            Effect.gen(function* () {
              if ((yield* findLiveSession(input.threadId)) !== null) return false;
              yield* resolveRoutableSession({
                threadId: input.threadId,
                operation: "ProviderService.prewarmSession",
                allowRecovery: true,
                interactiveChat: input.projectRoot ? { projectRoot: input.projectRoot } : {},
              });
              return true;
            }),
            { scheduleIdleStopOnSuccess: true },
          );
        }).pipe(Effect.ensuring(Effect.sync(() => prewarmsInFlight.delete(input.threadId))));
      }).pipe(
        (work) => withProviderWork("ProviderService.prewarmSession", work),
        Effect.forkIn(runtimeEventProducerScope),
        Effect.flatMap(Fiber.join),
      );

    const releaseStalledRuntimeEventFanout = Effect.gen(function* () {
      let lastFullPublicationVersion: number | undefined;
      while (!PubSub.isShutdownUnsafe(runtimeEventPubSub)) {
        const full = PubSub.sizeUnsafe(runtimeEventPubSub) === runtimeEventBufferCapacity;
        const publicationVersion = runtimeEventPublicationVersion;
        if (full && lastFullPublicationVersion === publicationVersion) {
          yield* Effect.sync(() => {
            runtimeEventFanoutJournalOnly = true;
          }).pipe(
            Effect.andThen(PubSub.shutdown(runtimeEventPubSub)),
            Effect.andThen(Effect.logWarning("provider live event fanout stalled during teardown")),
            Effect.uninterruptible,
          );
          return;
        }
        lastFullPublicationVersion = full ? publicationVersion : undefined;
        yield* Effect.sleep(PROVIDER_SHUTDOWN_FANOUT_STALL_TIMEOUT);
      }
    }).pipe(Effect.interruptible, Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()));

    const runStopAll = () =>
      Effect.gen(function* () {
        const stoppedAt = shutdownStartedAt ?? new Date().toISOString();
        shutdownStartedAt = stoppedAt;
        shutdownRetryDeadline =
          performance.now() + Duration.toMillis(PROVIDER_SHUTDOWN_EXIT_DRAIN_TIMEOUT);
        const runtimeCursorWriteBaseline = runtimeCursorWriteVersion;
        const activeSessionByThreadId = new Map(
          (yield* Effect.forEach(adapters, (adapter) =>
            adapter
              .listSessions()
              .pipe(Effect.map((sessions) => sessions.map((session) => ({ adapter, session })))),
          ))
            .flatMap((sessions) => sessions)
            .map(({ adapter, session }) => [session.threadId, { adapter, session }] as const),
        );
        if (options?.persistRuntimeEvent && activeSessionByThreadId.size > 0) {
          const pending = new Map(shutdownSessionExits?.pending);
          for (const { session } of activeSessionByThreadId.values()) {
            pending.set(session.threadId, {
              provider: session.provider,
              generation: lifecycle.currentGeneration(session.threadId),
            });
          }
          shutdownSessionExits = { pending, drained: Deferred.makeUnsafe<void>() };
        }
        const activeSessionWrites = yield* Effect.forEach(
          activeSessionByThreadId.values(),
          ({ adapter, session }) =>
            Deferred.make<void>().pipe(Effect.map((started) => ({ adapter, session, started }))),
        );
        const persistActiveSessions = settleConcurrentTeardowns(
          activeSessionWrites,
          ({ adapter, session, started }) =>
            bindingWriteLock.withLockQueued(
              session.threadId,
              Effect.gen(function* () {
                const latestSession = (yield* adapter.listSessions()).find(
                  (candidate) => candidate.threadId === session.threadId,
                );
                const queuedCursorWrite = latestRuntimeCursorWriteByThread.get(session.threadId);
                const queuedResumeCursor =
                  queuedCursorWrite !== undefined &&
                  queuedCursorWrite.version > runtimeCursorWriteBaseline
                    ? queuedCursorWrite.resumeCursor
                    : undefined;
                const stoppedSession = latestSession ?? session;
                const resumeCursor =
                  latestSession?.resumeCursor ?? queuedResumeCursor ?? session.resumeCursor;
                yield* markThreadStopped(
                  session.threadId,
                  stoppedAt,
                  resumeCursor !== undefined && resumeCursor !== stoppedSession.resumeCursor
                    ? { ...stoppedSession, resumeCursor }
                    : stoppedSession,
                );
              }),
              started,
            ),
        );
        const persistInactiveSessions = Effect.gen(function* () {
          const bindings = yield* directory.listBindings();
          for (const { threadId, status, runtimePayload } of bindings) {
            if (activeSessionByThreadId.has(threadId)) continue;
            if (status === "stopped" && runtimeActiveTurnId(runtimePayload) === undefined) continue;
            yield* withBindingWriteLock(threadId, markThreadStopped(threadId, stoppedAt));
          }
        });
        const stopAdapters = Effect.forEach(
          activeSessionWrites,
          ({ started }) => Deferred.await(started),
          { concurrency: "unbounded", discard: true },
        ).pipe(Effect.andThen(settleConcurrentTeardowns(adapters, (adapter) => adapter.stopAll())));

        const shutdownWork: ReadonlyArray<
          Effect.Effect<void, ProviderAdapterError | ProviderSessionDirectoryWriteError, never>
        > = [persistActiveSessions, persistInactiveSessions, stopAdapters, flushRuntimeText()];
        yield* settleConcurrentTeardowns(shutdownWork, (teardown) => teardown);
      });

    const awaitShutdownSessionExits = Effect.suspend(() => {
      const exits = shutdownSessionExits;
      if (!exits || exits.pending.size === 0) return Effect.void;
      return Deferred.await(exits.drained).pipe(
        Effect.interruptible,
        Effect.timeoutOption(PROVIDER_SHUTDOWN_EXIT_DRAIN_TIMEOUT),
        // This is a process shutdown deadline, measured against the desktop
        // watchdog's real time even when the application clock is controlled.
        Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
        Effect.flatMap((outcome) =>
          Option.isNone(outcome)
            ? Effect.logWarning("provider session exit events did not finish during shutdown", {
                remaining: exits.pending.size,
              }).pipe(
                Effect.tap(() =>
                  Effect.sync(() => reportReliabilityIssue("recovery.shutdown_event_timeout")),
                ),
              )
            : Effect.void,
        ),
      );
    });

    const awaitRuntimeEventFanoutDrained: Effect.Effect<void> = Effect.suspend(() =>
      PubSub.isEmpty(runtimeEventPubSub).pipe(
        Effect.flatMap((empty) =>
          empty
            ? Effect.void
            : Effect.yieldNow.pipe(Effect.andThen(awaitRuntimeEventFanoutDrained)),
        ),
      ),
    );

    const closeRuntimeEventFanout = Effect.gen(function* () {
      const producers = yield* Scope.close(runtimeEventProducerScope, Exit.void).pipe(
        Effect.forkChild,
      );
      const drained = yield* Fiber.await(producers).pipe(
        Effect.andThen(awaitRuntimeEventFanoutDrained),
        Effect.interruptible,
        Effect.timeoutOption(PROVIDER_SHUTDOWN_EXIT_DRAIN_TIMEOUT),
        Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
      );
      if (Option.isNone(drained)) {
        yield* Effect.logWarning("provider event fanout did not drain during shutdown");
      }
      yield* PubSub.shutdown(runtimeEventPubSub);
      yield* Fiber.join(producers);
    });

    const closeRuntimeEvents = yield* Effect.cached(
      Effect.uninterruptible(
        Effect.sync(() => {
          acceptingProviderWork = false;
          shutdownStartedAt ??= new Date().toISOString();
          for (const timer of runtimeIdleTimers.values()) {
            clearTimeout(timer);
          }
          runtimeIdleTimers.clear();
          if (idleEvictionRecheckTimer) clearTimeout(idleEvictionRecheckTimer);
          idleEvictionRecheckTimer = undefined;
          idleEvictionRecheckAt = undefined;
          for (const threadId of new Set([
            ...liveRuntimeTaskIds.keys(),
            ...runtimeTaskSettlementWaiters.keys(),
          ])) {
            clearLiveRuntimeTasks(threadId);
          }
          runtimeIdleGenerations.clear();
          runtimeIdleCleanupGenerations.clear();
          runtimeIdleStopsInFlight.clear();
          stopIdleRuntimeSession = null;
          // Adapter stopAll may need a lock held by one of these children.
          // Request cancellation before teardown, then join them below.
          for (const fiber of activeProviderFibers) fiber.interruptUnsafe();
        }).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              const watchdog =
                options?.persistRuntimeEvent !== undefined
                  ? yield* releaseStalledRuntimeEventFanout.pipe(
                      Effect.forkChild({ startImmediately: true }),
                    )
                  : undefined;
              const teardown = Effect.suspend(() =>
                activeProviderWork > 0 ? runStopAll() : Effect.void,
              ).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("failed to stop provider sessions", {
                    cause: Cause.pretty(cause),
                  }),
                ),
                Effect.andThen(
                  Effect.gen(function* () {
                    if (activeProviderWork === 0) return;
                    yield* Deferred.await(providerWorkDrained).pipe(
                      Effect.interruptible,
                      Effect.timeoutOrElse({
                        duration: PROVIDER_SHUTDOWN_EXIT_DRAIN_TIMEOUT,
                        onTimeout: () =>
                          Effect.logWarning("provider work did not settle during shutdown"),
                      }),
                      Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
                    );
                  }),
                ),
                Effect.andThen(
                  runStopAll().pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("failed final provider teardown", {
                        cause: Cause.pretty(cause),
                      }),
                    ),
                  ),
                ),
                Effect.andThen(awaitShutdownSessionExits),
              );
              yield* watchdog
                ? teardown.pipe(Effect.ensuring(Fiber.interrupt(watchdog)))
                : teardown;
            }),
          ),
          Effect.andThen(closeRuntimeEventFanout),
        ),
      ),
    );

    yield* Effect.addFinalizer(() => closeRuntimeEvents);

    return {
      startSession: (...args) =>
        withProviderWork("ProviderService.startSession", startSession(...args)),
      startSessionWithOutcome: (...args) =>
        withProviderWork(
          "ProviderService.startSessionWithOutcome",
          startSessionWithOutcome(...args),
        ),
      getPersistedSessionProfile,
      completePriorTranscriptBootstrap,
      forkThread: (...args) => withProviderWork("ProviderService.forkThread", forkThread(...args)),
      importExternalThread: (...args) =>
        withProviderWork("ProviderService.importExternalThread", importExternalThread(...args)),
      sendTurn: (...args) => withProviderWork("ProviderService.sendTurn", sendTurn(...args)),
      steerTurn: (...args) => withProviderWork("ProviderService.steerTurn", steerTurn(...args)),
      startReview: (...args) =>
        withProviderWork("ProviderService.startReview", startReview(...args)),
      interruptTurn,
      stopTask,
      backgroundTask,
      steerSubagent: (...args) =>
        withProviderWork("ProviderService.steerSubagent", steerSubagent(...args)),
      respondToRequest,
      respondToUserInput,
      stopSession,
      stopRuntimeSession,
      getRuntimeSessionStopTarget,
      withRuntimeSessionStopTarget,
      hasLiveRuntimeTasks,
      getSessionAdditionalDirectories,
      clearSessionResumeCursor,
      listSessions,
      listRetainedSessions,
      getCapabilities,
      getClaudeCacheObservation,
      startClaudeCompaction: (...args) =>
        withProviderWork("ProviderService.startClaudeCompaction", startClaudeCompaction(...args)),
      cancelClaudeCompactionDiscovery,
      rollbackConversation: (...args) =>
        withProviderWork("ProviderService.rollbackConversation", rollbackConversation(...args)),
      compactThread: (...args) =>
        withProviderWork("ProviderService.compactThread", compactThread(...args)),
      prewarmSession,
      prewarmDraftSession: (...args) =>
        withProviderWork("ProviderService.prewarmDraftSession", prewarmDraftSession(...args)),
      releaseDraftPrewarm,
      closeRuntimeEvents,
      getRuntimeEventPumpHealth: () => Effect.sync(runtimeEventPumpHealth.snapshot),
      get streamEvents(): ProviderServiceShape["streamEvents"] {
        return Stream.fromPubSub(runtimeEventPubSub).pipe(Stream.map(({ event }) => event));
      },
      ...(options?.persistRuntimeEvent === undefined
        ? {}
        : {
            get streamPersistedEvents(): NonNullable<
              ProviderServiceShape["streamPersistedEvents"]
            > {
              return Stream.fromPubSub(runtimeEventPubSub).pipe(
                Stream.filter(
                  (
                    published,
                  ): published is PublishedRuntimeEvent & {
                    readonly persisted: PersistedProviderRuntimeEvent;
                  } => published.persisted !== undefined,
                ),
                Stream.map(({ persisted }) => persisted),
              );
            },
          }),
    } satisfies ProviderServiceShape;
  });

export const ProviderServiceLive = Layer.effect(ProviderService, makeProviderService());

export function makeProviderServiceLive(options?: ProviderServiceLiveOptions) {
  return Layer.effect(ProviderService, makeProviderService(options));
}

export function makeDurableProviderServiceLive(options?: ProviderServiceLiveOptions) {
  return Layer.effect(
    ProviderService,
    Effect.gen(function* () {
      const runtimeEvents = yield* ProviderRuntimeEventRepository;
      return yield* makeProviderService({
        ...options,
        persistRuntimeEvent: (event) => runtimeEvents.append(event),
        quarantineRuntimeEvent: (event, cause) =>
          runtimeEvents
            .append({
              type: "runtime.warning",
              eventId: EventId.makeUnsafe(randomUUID()),
              provider: event.provider,
              threadId: event.threadId,
              createdAt: new Date().toISOString(),
              ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
              ...(event.lifecycleGeneration !== undefined
                ? { lifecycleGeneration: event.lifecycleGeneration }
                : {}),
              payload: {
                message: `Quarantined provider runtime event '${event.type}' after a permanent journal failure.`,
                detail: {
                  originalEventId: event.eventId,
                  originalEventType: event.type,
                  ...summarizeProviderRuntimeQuarantineCause(cause),
                },
              },
            })
            .pipe(Effect.asVoid),
      });
    }),
  );
}
