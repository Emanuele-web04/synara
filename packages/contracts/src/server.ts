import { Effect, Schema, SchemaTransformation } from "effect";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas";
import { KeybindingCommand, KeybindingRule, ResolvedKeybindingsConfig } from "./keybindings";
import { EditorId } from "./editor";
import { ModelSelection, ProviderKind, ProviderStartOptions } from "./orchestration";
import {
  ProviderDriverKind,
  ProviderInstanceConfigMap,
  ProviderInstanceId,
} from "./providerInstance";
import { KeepAwakeMode, ServerSettingsPatch, ServerSettingsView } from "./settings";
import { ExecutionEnvironmentDescriptor } from "./environment";
import { AutomationCompletionPolicy, AutomationMode, AutomationSchedule } from "./automation";

export const SERVER_VOICE_TRANSCRIPTION_MAX_CLIP_DURATION_MS = 120_000;
export const SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BASE64_CHARS = 14_000_000;

/** Owner-only diagnostic pages reuse the provider diagnostic readers and sanitizer. */
export const ServerReadThreadDiagnosticsInput = Schema.Struct({
  source: Schema.Literals(["events", "runtime"]),
  threadId: ThreadId.check(Schema.isMaxLength(256)),
  cursor: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4_096))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  eventTypes: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).check(
      Schema.isMaxLength(64),
    ),
  ),
  turnId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  payloadMode: Schema.optional(Schema.Literals(["none", "summary", "full"])),
  includeDetails: Schema.optional(Schema.Boolean),
});
export type ServerReadThreadDiagnosticsInput = typeof ServerReadThreadDiagnosticsInput.Type;

/**
 * RPC JSON codecs must describe JSON values explicitly. `Schema.Unknown`
 * has no JSON representation and encodes successful pages as null.
 * The existing diagnostic readers own payload redaction and bounded detail.
 */
export const ServerReadThreadDiagnosticsResult = Schema.Struct({
  threadId: ThreadId.check(Schema.isMaxLength(256)),
  events: Schema.Array(Schema.Json).check(Schema.isMaxLength(200)),
  coverage: Schema.Union([
    Schema.Struct({
      source: Schema.Literal("orchestration_events"),
      highWaterSequence: NonNegativeInt,
      durableSourceComplete: Schema.Literal(true),
      pageHasOlder: Schema.Boolean,
      coalescingScanTruncated: Schema.optional(Schema.Boolean),
    }),
    Schema.Struct({
      source: Schema.Literal("provider_runtime_events"),
      highWaterSequence: NonNegativeInt,
      oldestRetainedSequence: Schema.NullOr(NonNegativeInt),
      retainedForThread: NonNegativeInt,
      globalAcceptedEventCap: PositiveInt,
      sourceComplete: Schema.Literal(false),
      pageHasOlder: Schema.Boolean,
    }),
  ]),
  nextCursor: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4_096))),
  requestedLimit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  appliedLimit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type ServerReadThreadDiagnosticsResult = typeof ServerReadThreadDiagnosticsResult.Type;

const KeybindingsMalformedConfigIssue = Schema.Struct({
  kind: Schema.Literal("keybindings.malformed-config"),
  message: TrimmedNonEmptyString,
});

const KeybindingsInvalidEntryIssue = Schema.Struct({
  kind: Schema.Literal("keybindings.invalid-entry"),
  message: TrimmedNonEmptyString,
  index: Schema.Number,
});

export const ServerConfigIssue = Schema.Union([
  KeybindingsMalformedConfigIssue,
  KeybindingsInvalidEntryIssue,
]);
export type ServerConfigIssue = typeof ServerConfigIssue.Type;

const ServerConfigIssues = Schema.Array(ServerConfigIssue);

export const ServerProviderStatusState = Schema.Literals(["ready", "warning", "error"]);
export type ServerProviderStatusState = typeof ServerProviderStatusState.Type;

export const ServerProviderAuthStatus = Schema.Literals([
  "authenticated",
  "unauthenticated",
  "unknown",
]);
export type ServerProviderAuthStatus = typeof ServerProviderAuthStatus.Type;

const ServerProviderStatusWire = Schema.Struct({
  provider: ProviderDriverKind,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  displayName: Schema.optional(TrimmedNonEmptyString),
  enabled: Schema.optional(Schema.Boolean),
  status: ServerProviderStatusState,
  available: Schema.Boolean,
  // False only when the provider's CLI was not found at all. An unavailable provider
  // without it is installed but could not be used, which is a different thing to tell
  // the user than "not installed".
  installed: Schema.optional(Schema.Boolean),
  availability: Schema.optional(Schema.Literals(["available", "unavailable"])),
  unavailableReason: Schema.optional(TrimmedNonEmptyString),
  authStatus: ServerProviderAuthStatus,
  authType: Schema.optional(TrimmedNonEmptyString),
  authLabel: Schema.optional(TrimmedNonEmptyString),
  accountEmail: Schema.optional(TrimmedNonEmptyString),
  accountOrganization: Schema.optional(TrimmedNonEmptyString),
  voiceTranscriptionAvailable: Schema.optional(Schema.Boolean),
  supportsAutoRuntimeMode: Schema.optional(Schema.Boolean),
  autoRuntimeModeBinaryPath: Schema.optional(TrimmedNonEmptyString),
  version: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  checkedAt: IsoDateTime,
  message: Schema.optional(TrimmedNonEmptyString),
  versionAdvisory: Schema.optionalKey(
    Schema.Struct({
      status: Schema.Literals(["unknown", "current", "behind_latest"]),
      currentVersion: Schema.NullOr(TrimmedNonEmptyString),
      latestVersion: Schema.NullOr(TrimmedNonEmptyString),
      // False when Synara has no registry to learn the latest version from (a
      // self-updating CLI like `cursor-agent`), so `status` can never leave
      // "unknown" no matter how current the install is. Absent on older servers,
      // where callers must assume a source exists and keep the legacy behavior.
      latestVersionKnowable: Schema.optional(Schema.Boolean),
      updateCommand: Schema.NullOr(TrimmedNonEmptyString),
      canUpdate: Schema.Boolean,
      checkedAt: Schema.NullOr(IsoDateTime),
      message: Schema.NullOr(TrimmedNonEmptyString),
    }),
  ),
  updateState: Schema.optionalKey(
    Schema.Struct({
      status: Schema.Literals(["idle", "queued", "running", "succeeded", "failed", "unchanged"]),
      startedAt: Schema.NullOr(IsoDateTime),
      finishedAt: Schema.NullOr(IsoDateTime),
      message: Schema.NullOr(TrimmedNonEmptyString),
      output: Schema.NullOr(Schema.String.check(Schema.isMaxLength(10_000))),
    }),
  ),
});

const ServerProviderStatusSource = Schema.Struct({
  provider: Schema.optionalKey(ProviderDriverKind),
  instanceId: Schema.optionalKey(ProviderInstanceId),
  driver: Schema.optionalKey(ProviderDriverKind),
  displayName: Schema.optional(TrimmedNonEmptyString),
  enabled: Schema.optional(Schema.Boolean),
  status: ServerProviderStatusState,
  available: Schema.Boolean,
  // False only when the provider's CLI was not found at all. An unavailable provider
  // without it is installed but could not be used, which is a different thing to tell
  // the user than "not installed".
  installed: Schema.optional(Schema.Boolean),
  availability: Schema.optional(Schema.Literals(["available", "unavailable"])),
  unavailableReason: Schema.optional(TrimmedNonEmptyString),
  authStatus: ServerProviderAuthStatus,
  authType: Schema.optional(TrimmedNonEmptyString),
  authLabel: Schema.optional(TrimmedNonEmptyString),
  accountEmail: Schema.optional(TrimmedNonEmptyString),
  accountOrganization: Schema.optional(TrimmedNonEmptyString),
  voiceTranscriptionAvailable: Schema.optional(Schema.Boolean),
  supportsAutoRuntimeMode: Schema.optional(Schema.Boolean),
  autoRuntimeModeBinaryPath: Schema.optional(TrimmedNonEmptyString),
  version: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  checkedAt: IsoDateTime,
  message: Schema.optional(TrimmedNonEmptyString),
  versionAdvisory: Schema.optionalKey(
    Schema.Struct({
      status: Schema.Literals(["unknown", "current", "behind_latest"]),
      currentVersion: Schema.NullOr(TrimmedNonEmptyString),
      latestVersion: Schema.NullOr(TrimmedNonEmptyString),
      latestVersionKnowable: Schema.optional(Schema.Boolean),
      updateCommand: Schema.NullOr(TrimmedNonEmptyString),
      canUpdate: Schema.Boolean,
      checkedAt: Schema.NullOr(IsoDateTime),
      message: Schema.NullOr(TrimmedNonEmptyString),
    }),
  ),
  updateState: Schema.optionalKey(
    Schema.Struct({
      status: Schema.Literals(["idle", "queued", "running", "succeeded", "failed", "unchanged"]),
      startedAt: Schema.NullOr(IsoDateTime),
      finishedAt: Schema.NullOr(IsoDateTime),
      message: Schema.NullOr(TrimmedNonEmptyString),
      output: Schema.NullOr(Schema.String.check(Schema.isMaxLength(10_000))),
    }),
  ),
});

export const ServerProviderStatus = ServerProviderStatusSource.pipe(
  Schema.decodeTo(
    ServerProviderStatusWire,
    SchemaTransformation.transformOrFail({
      decode: (raw) => {
        const driver = raw.driver ?? raw.provider;
        const instanceId = raw.instanceId ?? driver;
        return Effect.succeed({
          ...raw,
          provider: driver,
          driver,
          instanceId,
        } as typeof ServerProviderStatusWire.Encoded);
      },
      encode: (value) => Effect.succeed(value as typeof ServerProviderStatusSource.Encoded),
    }),
  ),
);
export type ServerProviderStatus = typeof ServerProviderStatus.Type;

export type ServerProviderVersionAdvisory = NonNullable<ServerProviderStatus["versionAdvisory"]>;
export type ServerProviderUpdateState = NonNullable<ServerProviderStatus["updateState"]>;

const ServerProviderStatuses = Schema.Array(ServerProviderStatus);

/**
 * Whether this host serves the design canvas: "granted" with a confirmed Synara Pro
 * subscription (or a development opt-in), "locked" otherwise. The server decides and
 * refuses every canvas RPC while locked; clients only choose what to show.
 */
export const ServerDesignCanvasAccess = Schema.Struct({
  access: Schema.Literals(["granted", "locked"]),
});
export type ServerDesignCanvasAccess = typeof ServerDesignCanvasAccess.Type;

/** Opaque per-session cache scope. A switch between two subscribers also clears the preview. */
export const ServerArtifactAccess = Schema.Struct({
  ownerScope: Schema.optional(Schema.String),
  canManage: Schema.optional(Schema.Boolean),
  signedIn: Schema.optional(Schema.Boolean),
  access: Schema.Literals(["granted", "locked"]),
  scope: Schema.String,
});
export type ServerArtifactAccess = typeof ServerArtifactAccess.Type;

export const ServerConfig = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  homeDir: Schema.optional(TrimmedNonEmptyString),
  chatWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
  studioWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
  groupsWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
  worktreesDir: TrimmedNonEmptyString,
  keybindingsConfigPath: TrimmedNonEmptyString,
  keybindings: ResolvedKeybindingsConfig,
  // The shipped bindings, so the shortcut editor can tell customized commands from
  // untouched ones and give a new binding its command's default condition.
  defaultKeybindings: Schema.optional(ResolvedKeybindingsConfig),
  issues: ServerConfigIssues,
  providers: ServerProviderStatuses,
  availableEditors: Schema.Array(EditorId),
  /** Absent from servers older than the Pro gate; clients treat absence as locked. */
  designCanvas: Schema.optional(ServerDesignCanvasAccess),
  artifacts: Schema.optional(ServerArtifactAccess),
});
export type ServerConfig = typeof ServerConfig.Type;

export const ServerManagedWorktree = Schema.Struct({
  path: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
});
export type ServerManagedWorktree = typeof ServerManagedWorktree.Type;

export const ServerListWorktreesResult = Schema.Struct({
  worktrees: Schema.Array(ServerManagedWorktree),
});
export type ServerListWorktreesResult = typeof ServerListWorktreesResult.Type;

export const ServerProviderUsageLimit = Schema.Struct({
  window: TrimmedNonEmptyString,
  usedPercent: Schema.optional(
    Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)).check(Schema.isLessThanOrEqualTo(100)),
  ),
  resetsAt: Schema.optional(IsoDateTime),
  windowDurationMins: Schema.optional(NonNegativeInt),
});
export type ServerProviderUsageLimit = typeof ServerProviderUsageLimit.Type;

export const ServerProviderUsageLine = Schema.Struct({
  label: TrimmedNonEmptyString,
  value: TrimmedNonEmptyString,
  subtitle: Schema.optional(TrimmedNonEmptyString),
});
export type ServerProviderUsageLine = typeof ServerProviderUsageLine.Type;

// Lifecycle of a live provider usage fetch. Absent status is treated as "ok" so
// existing local-archive snapshots stay valid without setting it.
//   ok          – fetched fresh usage from the provider backend
//   needs-auth  – no/expired credential, or the backend rejected the token (read-only mode never refreshes)
//   unsupported – the provider has no fetchable usage source for the current auth (e.g. API-key-only)
//   error       – the fetch failed unexpectedly (network/parse); detail carries the reason
export const ProviderUsageStatus = Schema.Literals(["ok", "needs-auth", "unsupported", "error"]);
export type ProviderUsageStatus = typeof ProviderUsageStatus.Type;

export const ServerCodexResetCreditStatus = Schema.Literals([
  "available",
  "redeeming",
  "redeemed",
  "unknown",
]);
export type ServerCodexResetCreditStatus = typeof ServerCodexResetCreditStatus.Type;

export const ServerCodexResetCredit = Schema.Struct({
  id: TrimmedNonEmptyString,
  status: Schema.optional(ServerCodexResetCreditStatus),
  grantedAt: Schema.optional(IsoDateTime),
  expiresAt: Schema.optional(IsoDateTime),
  title: Schema.optional(TrimmedNonEmptyString),
  description: Schema.optional(TrimmedNonEmptyString),
});
export type ServerCodexResetCredit = typeof ServerCodexResetCredit.Type;

export const ServerCodexResetCredits = Schema.Struct({
  accountId: Schema.optional(TrimmedNonEmptyString),
  canUse: Schema.optional(Schema.Boolean),
  availableCount: NonNegativeInt,
  credits: Schema.optional(Schema.Array(ServerCodexResetCredit)),
});
export type ServerCodexResetCredits = typeof ServerCodexResetCredits.Type;

export const CodexResetCreditOutcome = Schema.Literals([
  "reset",
  "nothingToReset",
  "noCredit",
  "alreadyRedeemed",
]);
export type CodexResetCreditOutcome = typeof CodexResetCreditOutcome.Type;

export const ServerConsumeCodexResetCreditInput = Schema.Struct({
  accountId: TrimmedNonEmptyString,
  idempotencyKey: TrimmedNonEmptyString,
  creditId: Schema.optional(TrimmedNonEmptyString),
});
export type ServerConsumeCodexResetCreditInput = typeof ServerConsumeCodexResetCreditInput.Type;

export const ServerConsumeCodexResetCreditResult = Schema.Struct({
  outcome: CodexResetCreditOutcome,
});
export type ServerConsumeCodexResetCreditResult = typeof ServerConsumeCodexResetCreditResult.Type;

export const ServerProviderUsageSnapshot = Schema.Struct({
  provider: ProviderKind,
  // Stable provider-account route. Omitted by legacy local/provider-only snapshots.
  instanceId: Schema.optional(ProviderInstanceId),
  updatedAt: IsoDateTime,
  limits: Schema.Array(ServerProviderUsageLimit),
  usageLines: Schema.Array(ServerProviderUsageLine),
  source: TrimmedNonEmptyString,
  status: Schema.optional(ProviderUsageStatus),
  planName: Schema.optional(TrimmedNonEmptyString),
  detail: Schema.optional(TrimmedNonEmptyString),
  resetCredits: Schema.optional(ServerCodexResetCredits),
  // True when this is a re-served last-good snapshot (e.g. the provider is rate-limiting live
  // fetches) rather than a fresh read; `updatedAt` then still reflects the original fetch time.
  stale: Schema.optional(Schema.Boolean),
});
export type ServerProviderUsageSnapshot = typeof ServerProviderUsageSnapshot.Type;

export const ServerGetProviderUsageSnapshotInput = Schema.Struct({
  provider: ProviderKind,
  homePath: Schema.optional(TrimmedNonEmptyString),
});
export type ServerGetProviderUsageSnapshotInput = typeof ServerGetProviderUsageSnapshotInput.Type;

export const ServerGetProviderUsageSnapshotResult = Schema.NullOr(ServerProviderUsageSnapshot);
export type ServerGetProviderUsageSnapshotResult = typeof ServerGetProviderUsageSnapshotResult.Type;

// Batch live-usage fetch for supported providers, powering the Settings → Usage section and
// provider-scoped usage chips. Unfiltered requests return one entry per enabled supported instance
// (including needs-auth/error) so the UI can render a row each.
export const ServerListProviderUsageInput = Schema.Struct({
  forceRefresh: Schema.optional(Schema.Boolean),
  provider: Schema.optional(ProviderKind),
  excludeProvider: Schema.optional(ProviderKind),
});
export type ServerListProviderUsageInput = typeof ServerListProviderUsageInput.Type;

export const ServerListProviderUsageResult = Schema.Array(ServerProviderUsageSnapshot);
export type ServerListProviderUsageResult = typeof ServerListProviderUsageResult.Type;

export const ServerLocalServerAddress = Schema.Struct({
  host: TrimmedNonEmptyString,
  port: PositiveInt,
  family: Schema.Literals(["tcp4", "tcp6", "tcp"]),
  url: Schema.NullOr(TrimmedNonEmptyString),
});
export type ServerLocalServerAddress = typeof ServerLocalServerAddress.Type;

export const ServerLocalServerProcess = Schema.Struct({
  id: TrimmedNonEmptyString,
  pid: PositiveInt,
  ppid: Schema.optional(PositiveInt),
  command: TrimmedNonEmptyString,
  displayName: TrimmedNonEmptyString,
  pageTitle: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  // Working directory of the listening process, when resolvable. Surfaced in the
  // UI and used to attribute manually-started dev servers to a project by folder.
  cwd: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4_096))),
  args: Schema.String.check(Schema.isMaxLength(1_000)),
  ports: Schema.Array(PositiveInt),
  addresses: Schema.Array(ServerLocalServerAddress),
  isStoppable: Schema.Boolean,
  stopDisabledReason: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
});
export type ServerLocalServerProcess = typeof ServerLocalServerProcess.Type;

// Read-only paired preview. Only paths on a project-owned development
// listener are accepted. Omit the resource to list that chat's listeners.
export const ServerPreviewWebsiteInput = Schema.Struct({
  threadId: ThreadId,
  resource: Schema.optional(
    Schema.Struct({
      pid: PositiveInt,
      port: PositiveInt.check(Schema.isLessThanOrEqualTo(65535)),
      path: Schema.String.check(Schema.isMaxLength(8192)),
    }),
  ),
});
export type ServerPreviewWebsiteInput = typeof ServerPreviewWebsiteInput.Type;
export const ServerPreviewWebsiteResult = Schema.Struct({
  servers: Schema.optional(
    Schema.Array(Schema.Struct({ pid: PositiveInt, port: PositiveInt, name: Schema.String })),
  ),
  response: Schema.optional(
    Schema.Struct({ status: PositiveInt, contentType: Schema.String, base64: Schema.String }),
  ),
});
export type ServerPreviewWebsiteResult = typeof ServerPreviewWebsiteResult.Type;

export const ServerListLocalServersResult = Schema.Struct({
  generatedAt: IsoDateTime,
  servers: Schema.Array(ServerLocalServerProcess),
});
export type ServerListLocalServersResult = typeof ServerListLocalServersResult.Type;

export const ServerStopLocalServerInput = Schema.Struct({
  pid: PositiveInt,
  port: PositiveInt,
});
export type ServerStopLocalServerInput = typeof ServerStopLocalServerInput.Type;

export const ServerStopLocalServerResult = Schema.Struct({
  pid: PositiveInt,
  stopped: Schema.Boolean,
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
});
export type ServerStopLocalServerResult = typeof ServerStopLocalServerResult.Type;

export const ServerDiagnosticsMemory = Schema.Struct({
  rssBytes: NonNegativeInt,
  heapTotalBytes: NonNegativeInt,
  heapUsedBytes: NonNegativeInt,
  externalBytes: NonNegativeInt,
  arrayBuffersBytes: NonNegativeInt,
});
export type ServerDiagnosticsMemory = typeof ServerDiagnosticsMemory.Type;

export const ServerDiagnosticsChildProcess = Schema.Struct({
  pid: NonNegativeInt,
  ppid: NonNegativeInt,
  rssBytes: NonNegativeInt,
  virtualSizeBytes: NonNegativeInt,
  command: Schema.String,
  args: Schema.String,
});
export type ServerDiagnosticsChildProcess = typeof ServerDiagnosticsChildProcess.Type;

export const ServerDiagnosticsResult = Schema.Struct({
  generatedAt: IsoDateTime,
  process: Schema.Struct({
    pid: NonNegativeInt,
    uptimeSeconds: NonNegativeInt,
    memory: ServerDiagnosticsMemory,
  }),
  childProcesses: Schema.Array(ServerDiagnosticsChildProcess),
  childProcessTotalCount: NonNegativeInt,
  childProcessTotalRssBytes: NonNegativeInt,
  projection: Schema.Struct({
    projectCount: NonNegativeInt,
    threadCount: NonNegativeInt,
  }),
});
export type ServerDiagnosticsResult = typeof ServerDiagnosticsResult.Type;

export const ServerVoicePrewarmInput = Schema.Struct({
  onDeviceOnly: Schema.optional(Schema.Boolean),
  provider: ProviderKind,
  providerInstanceId: Schema.optional(ProviderInstanceId),
  providerOptions: Schema.optional(ProviderStartOptions),
  cwd: TrimmedNonEmptyString,
  threadId: Schema.optional(ThreadId),
});
export type ServerVoicePrewarmInput = typeof ServerVoicePrewarmInput.Type;

export const ServerVoicePrewarmResult = Schema.Struct({
  ready: Schema.Boolean,
});
export type ServerVoicePrewarmResult = typeof ServerVoicePrewarmResult.Type;

export const ServerVoiceTranscriptionInput = Schema.Struct({
  onDeviceOnly: Schema.optional(Schema.Boolean),
  provider: ProviderKind,
  providerInstanceId: Schema.optional(ProviderInstanceId),
  providerOptions: Schema.optional(ProviderStartOptions),
  cwd: TrimmedNonEmptyString,
  threadId: Schema.optional(ThreadId),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  sampleRateHz: NonNegativeInt,
  durationMs: NonNegativeInt,
  audioBase64: TrimmedNonEmptyString.check(
    Schema.isMaxLength(SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BASE64_CHARS),
  ),
});
export type ServerVoiceTranscriptionInput = typeof ServerVoiceTranscriptionInput.Type;

export const ServerVoiceTranscriptionResult = Schema.Struct({
  text: TrimmedNonEmptyString,
  // Which engine produced the text. Absent from hosts older than on-device dictation.
  engine: Schema.optional(Schema.Literals(["on-device", "cloud"])),
  // Why an "auto" request did not use the on-device engine, for diagnostics.
  fallbackReason: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  // Wall-clock milliseconds the transcription took on the host.
  durationMs: Schema.optional(NonNegativeInt),
});
export type ServerVoiceTranscriptionResult = typeof ServerVoiceTranscriptionResult.Type;

// On-device dictation status: engine presence, installed models, and a
// download the settings screen is polling.
export const ServerVoiceModelStatus = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  installed: Schema.Boolean,
  verified: Schema.Boolean,
  downloadBytes: Schema.NullOr(NonNegativeInt),
  languages: Schema.Array(Schema.String),
  detectsLanguage: Schema.Boolean,
  realtime: Schema.NullOr(Schema.String),
});
export type ServerVoiceModelStatus = typeof ServerVoiceModelStatus.Type;

export const ServerVoiceDownloadState = Schema.Union([
  Schema.Struct({ state: Schema.Literal("idle") }),
  Schema.Struct({
    state: Schema.Literal("downloading"),
    model: Schema.String,
    downloadedBytes: NonNegativeInt,
    totalBytes: NonNegativeInt,
  }),
  Schema.Struct({ state: Schema.Literal("verifying"), model: Schema.String }),
  Schema.Struct({ state: Schema.Literal("loading"), model: Schema.String }),
  Schema.Struct({ state: Schema.Literal("ready"), model: Schema.String }),
  Schema.Struct({ state: Schema.Literal("failed"), model: Schema.String, message: Schema.String }),
]);
export type ServerVoiceDownloadState = typeof ServerVoiceDownloadState.Type;

export const ServerLocalVoiceStatus = Schema.Struct({
  available: Schema.Boolean,
  version: Schema.NullOr(Schema.String),
  // Whether the helper on disk is byte-identical to the release Synara pins.
  verified: Schema.Boolean,
  pinnedVersion: Schema.String,
  engineSource: Schema.NullOr(Schema.Literals(["explicit", "env", "bundled", "path"])),
  unavailableReason: Schema.NullOr(Schema.String),
  models: Schema.Array(ServerVoiceModelStatus),
  selected: Schema.Struct({
    model: Schema.String,
    language: Schema.String,
  }),
  // What the server will do with the next dictation.
  engine: Schema.Literals(["on-device", "cloud"]),
  download: Schema.Union([
    ServerVoiceDownloadState,
    Schema.Struct({ state: Schema.Literal("idle") }),
  ]),
});
export type ServerLocalVoiceStatus = typeof ServerLocalVoiceStatus.Type;

export const ServerLocalVoiceStatusInput = Schema.Struct({});
export type ServerLocalVoiceStatusInput = typeof ServerLocalVoiceStatusInput.Type;

export const ServerPrepareLocalVoiceModelInput = Schema.Struct({
  // Defaults to the model in settings.
  model: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
});
export type ServerPrepareLocalVoiceModelInput = typeof ServerPrepareLocalVoiceModelInput.Type;

export const ServerPrepareLocalVoiceModelResult = Schema.Struct({
  started: Schema.Boolean,
  model: Schema.String,
});
export type ServerPrepareLocalVoiceModelResult = typeof ServerPrepareLocalVoiceModelResult.Type;

// Compact, stateless recap generation. The caller owns debounce/cache policy so
// this endpoint never participates in the hot transcript projection path.
export const ServerGenerateThreadRecapInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  previousRecap: Schema.optional(Schema.String.check(Schema.isMaxLength(1_000))),
  newMaterial: Schema.String.check(Schema.isMaxLength(16_000)),
  currentState: Schema.optional(Schema.String.check(Schema.isMaxLength(4_000))),
  codexHomePath: Schema.optional(TrimmedNonEmptyString),
  providerOptions: Schema.optional(ProviderStartOptions),
  textGenerationModel: Schema.optional(TrimmedNonEmptyString),
  textGenerationModelSelection: Schema.optional(ModelSelection),
});
export type ServerGenerateThreadRecapInput = typeof ServerGenerateThreadRecapInput.Type;

export const ServerGenerateThreadRecapResult = Schema.Struct({
  recap: TrimmedNonEmptyString,
});
export type ServerGenerateThreadRecapResult = typeof ServerGenerateThreadRecapResult.Type;

/** Longest composer suggestion the server returns; longer output is cut at a word boundary. */
export const COMPOSER_PREDICTION_MAX_CHARS = 320;

// Composer predictions: one predicted next user message for the thread's
// settled latest turn. The client sends only ids; the server derives the
// conversation, provider, and account from the read model. Without a suggestion,
// `outcome` says whether asking again for the same turn can help.
export const ServerGenerateComposerPredictionInput = Schema.Struct({
  threadId: ThreadId.check(Schema.isMaxLength(256)),
  expectedTurnId: TurnId.check(Schema.isMaxLength(256)),
});
export type ServerGenerateComposerPredictionInput =
  typeof ServerGenerateComposerPredictionInput.Type;

/**
 * `suggested`: `suggestion` holds the prediction. `none`: the model answered with no
 * suggestion for this turn. `unavailable`: the request stopped before provider generation.
 * `generation-unavailable`: generation may have run without yielding a usable answer.
 * Both unavailable results can be retried, with a smaller budget after provider work.
 */
export const ComposerPredictionOutcome = Schema.Literals([
  "suggested",
  "none",
  "unavailable",
  "generation-unavailable",
]);
export type ComposerPredictionOutcome = typeof ComposerPredictionOutcome.Type;

export const ServerGenerateComposerPredictionResult = Schema.Struct({
  suggestion: Schema.NullOr(
    TrimmedNonEmptyString.check(Schema.isMaxLength(COMPOSER_PREDICTION_MAX_CHARS)),
  ),
  /** Absent on servers that predate it, which return a bare `suggestion: null` for every miss. */
  outcome: Schema.optional(ComposerPredictionOutcome),
});
export type ServerGenerateComposerPredictionResult =
  typeof ServerGenerateComposerPredictionResult.Type;

// Schema-validated automation intent extraction for composer-triggered creation.
// The UI still owns confirmation/error copy; this result only describes what the model understood.
export const ServerAutomationIntentMissingField = Schema.Literals([
  "schedule",
  "taskPrompt",
  "name",
  "mode",
]);
export type ServerAutomationIntentMissingField = typeof ServerAutomationIntentMissingField.Type;

export const ServerGenerateAutomationIntentInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(16_000)),
  defaultMode: Schema.optional(AutomationMode),
  nowIso: IsoDateTime,
  codexHomePath: Schema.optional(TrimmedNonEmptyString),
  providerOptions: Schema.optional(ProviderStartOptions),
  textGenerationModel: Schema.optional(TrimmedNonEmptyString),
  textGenerationModelSelection: Schema.optional(ModelSelection),
});
export type ServerGenerateAutomationIntentInput = typeof ServerGenerateAutomationIntentInput.Type;

export const ServerGenerateAutomationIntentResult = Schema.Struct({
  isAutomation: Schema.Boolean,
  confidence: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)).check(
    Schema.isLessThanOrEqualTo(1),
  ),
  language: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(80))),
  name: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(160))),
  taskPrompt: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64_000))),
  schedule: Schema.NullOr(AutomationSchedule),
  mode: Schema.NullOr(AutomationMode),
  maxIterations: Schema.optional(Schema.NullOr(PositiveInt)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  completionPolicy: Schema.optional(AutomationCompletionPolicy).pipe(
    Schema.withDecodingDefault(() => ({ type: "none" as const })),
  ),
  missingFields: Schema.Array(ServerAutomationIntentMissingField),
  needsConfirmation: Schema.Boolean,
  reason: Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
});
export type ServerGenerateAutomationIntentResult = typeof ServerGenerateAutomationIntentResult.Type;

export const ServerUpsertKeybindingInput = Schema.Struct({
  rule: KeybindingRule,
  replacing: Schema.optional(KeybindingRule),
});
export type ServerUpsertKeybindingInput = typeof ServerUpsertKeybindingInput.Type;

export const ServerUpsertKeybindingResult = Schema.Struct({
  keybindings: ResolvedKeybindingsConfig,
  issues: ServerConfigIssues,
});
export type ServerUpsertKeybindingResult = typeof ServerUpsertKeybindingResult.Type;

export const MAX_KEYBINDING_EDITS = 64;

/**
 * One step of a shortcut-editor change. `set` adds a binding (replacing exactly
 * `replacing` when given, leaving the command's other bindings alone), `remove` drops
 * one binding and leaves the command unassigned when it was the last, and `reset`
 * restores the shipped bindings for one command or, without `command`, for every
 * built-in command.
 */
export const ServerKeybindingEdit = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("set"),
    rule: KeybindingRule,
    replacing: Schema.optional(KeybindingRule),
  }),
  Schema.Struct({ type: Schema.Literal("remove"), rule: KeybindingRule }),
  Schema.Struct({ type: Schema.Literal("reset"), command: Schema.optional(KeybindingCommand) }),
]);
export type ServerKeybindingEdit = typeof ServerKeybindingEdit.Type;

export const ServerEditKeybindingsInput = Schema.Struct({
  edits: Schema.Array(ServerKeybindingEdit).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_KEYBINDING_EDITS),
  ),
});
export type ServerEditKeybindingsInput = typeof ServerEditKeybindingsInput.Type;

export const ServerEditKeybindingsResult = ServerUpsertKeybindingResult;
export type ServerEditKeybindingsResult = typeof ServerEditKeybindingsResult.Type;

export const ServerConfigUpdatedPayload = Schema.Struct({
  issues: ServerConfigIssues,
  providers: ServerProviderStatuses,
  /** Present when the update is a design canvas access change; clients refetch the config. */
  designCanvas: Schema.optional(ServerDesignCanvasAccess),
  artifacts: Schema.optional(ServerArtifactAccess),
});
export type ServerConfigUpdatedPayload = typeof ServerConfigUpdatedPayload.Type;

export const ServerProviderStatusesUpdatedPayload = Schema.Struct({
  providers: ServerProviderStatuses,
});
export type ServerProviderStatusesUpdatedPayload = typeof ServerProviderStatusesUpdatedPayload.Type;

export const ServerSettingsUpdatedPayload = Schema.Struct({
  settings: ServerSettingsView,
});
export type ServerSettingsUpdatedPayload = typeof ServerSettingsUpdatedPayload.Type;

export const ServerKeepAwakeState = Schema.Struct({
  available: Schema.Boolean,
  mode: KeepAwakeMode,
  active: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
export type ServerKeepAwakeState = typeof ServerKeepAwakeState.Type;

export const ServerKeepAwakeUpdatedPayload = Schema.Struct({
  keepAwake: ServerKeepAwakeState,
});
export type ServerKeepAwakeUpdatedPayload = typeof ServerKeepAwakeUpdatedPayload.Type;

export const ServerLifecycleWelcomePayload = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  homeDir: Schema.optional(TrimmedNonEmptyString),
  chatWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
  studioWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
  groupsWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
  projectName: TrimmedNonEmptyString,
  bootstrapProjectId: Schema.optional(ProjectId),
  bootstrapThreadId: Schema.optional(ThreadId),
});
export type ServerLifecycleWelcomePayload = typeof ServerLifecycleWelcomePayload.Type;

export const ServerLifecycleStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("welcome"),
    payload: ServerLifecycleWelcomePayload,
  }),
  Schema.Struct({
    type: Schema.Literal("ready"),
    payload: Schema.Struct({
      at: IsoDateTime,
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("maintenance"),
    payload: Schema.Struct({
      task: Schema.Literal("thread-retention"),
      state: Schema.Literals(["started", "progress", "completed", "failed"]),
      at: IsoDateTime,
      // Legacy wire name retained so older clients can read retention progress.
      deletedCount: Schema.optional(Schema.Number),
      totalCount: Schema.optional(Schema.Number),
      error: Schema.optional(Schema.String),
    }),
  }),
]);
export type ServerLifecycleStreamEvent = typeof ServerLifecycleStreamEvent.Type;

export const ServerConfigStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    config: ServerConfig,
  }),
  Schema.Struct({
    type: Schema.Literal("configUpdated"),
    payload: ServerConfigUpdatedPayload,
  }),
  Schema.Struct({
    type: Schema.Literal("providerStatuses"),
    payload: ServerProviderStatusesUpdatedPayload,
  }),
  Schema.Struct({
    type: Schema.Literal("settingsUpdated"),
    payload: ServerSettingsUpdatedPayload,
  }),
]);
export type ServerConfigStreamEvent = typeof ServerConfigStreamEvent.Type;

export const ServerRefreshProvidersResult = ServerProviderStatusesUpdatedPayload;
export type ServerRefreshProvidersResult = typeof ServerRefreshProvidersResult.Type;

export const ServerProviderUpdateInput = Schema.Struct({
  provider: ProviderKind,
  instanceId: Schema.optional(ProviderInstanceId),
});
export type ServerProviderUpdateInput = typeof ServerProviderUpdateInput.Type;

export class ServerProviderUpdateError extends Schema.TaggedErrorClass<ServerProviderUpdateError>()(
  "ServerProviderUpdateError",
  {
    provider: ProviderKind,
    instanceId: Schema.optional(ProviderInstanceId),
    reason: TrimmedNonEmptyString,
  },
) {
  override get message(): string {
    const target = this.instanceId ? `${this.provider}/${this.instanceId}` : this.provider;
    return `Provider update failed for ${target}: ${this.reason}`;
  }
}

export const ServerProviderUpdateResult = ServerProviderStatusesUpdatedPayload;
export type ServerProviderUpdateResult = typeof ServerProviderUpdateResult.Type;

export const ServerGetSettingsResult = ServerSettingsView;
export type ServerGetSettingsResult = typeof ServerGetSettingsResult.Type;

export const ServerGetEnvironmentResult = ExecutionEnvironmentDescriptor;
export type ServerGetEnvironmentResult = typeof ServerGetEnvironmentResult.Type;

export const ServerUpdateSettingsInput = Schema.Struct({
  ...ServerSettingsPatch.fields,
  /** Import provider defaults and explicit instances from the owner's legacy browser settings. */
  legacyProviders: ServerSettingsPatch.fields.providers,
  legacyProviderInstances: Schema.optionalKey(ProviderInstanceConfigMap),
});
export type ServerUpdateSettingsInput = typeof ServerUpdateSettingsInput.Type;

export const ServerUpdateSettingsResult = Schema.Struct({
  ...ServerSettingsView.fields,
  /** The authoritative server processed and recorded this legacy provider import. */
  legacyProviderImportAcknowledged: Schema.optionalKey(Schema.Literal(true)),
});
export type ServerUpdateSettingsResult = typeof ServerUpdateSettingsResult.Type;

/** Aggregate runtime counters only: safe for the unauthenticated health route. */
const RuntimeMilliseconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
export const ServerRuntimeStatus = Schema.Struct({
  available: Schema.Boolean,
  sampleWindowMs: RuntimeMilliseconds,
  sampleCount: NonNegativeInt,
  delayP50Ms: RuntimeMilliseconds,
  delayP99Ms: RuntimeMilliseconds,
  delayMaxMs: RuntimeMilliseconds,
  utilization: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  stallWindowCount: NonNegativeInt,
  maxStallMs: RuntimeMilliseconds,
  /** Ambiguous suspend/scheduling gaps excluded from active-stall percentiles. */
  discardedIdleGapCount: Schema.optional(NonNegativeInt),
  discardedIdleGapMs: Schema.optional(RuntimeMilliseconds),
  lastStall: Schema.NullOr(
    Schema.Struct({ durationMs: RuntimeMilliseconds, ageMs: RuntimeMilliseconds }),
  ),
});
export type ServerRuntimeStatus = typeof ServerRuntimeStatus.Type;
