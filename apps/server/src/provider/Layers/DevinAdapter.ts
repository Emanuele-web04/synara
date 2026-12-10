import { snapshotProviderTurns } from "../snapshotProviderTurns.ts";
import { makeKeyedLock } from "../keyedLock.ts";
import { computeUsagePercent, nonNegativeInteger, positiveInteger } from "../tokenUsage.ts";
import { isVerbatimDevinNativeCommandPrompt } from "../nativeSlashCommand.ts";
/**
 * DevinAdapterLive — Devin CLI (`devin acp`) via ACP.
 *
 * A thin adapter around `AcpSessionRuntime` that reuses the shared ACP
 * lifecycle, permission, and event-stream plumbing.
 *
 * @module DevinAdapterLive
 */
import {
  ApprovalRequestId,
  type ChatAttachment,
  type DevinAgentType,
  type DevinModelOptions,
  EventId,
  MODEL_OPTIONS_BY_PROVIDER,
  type ProviderApprovalDecision,
  type ProviderComposerCapabilities,
  type ProviderInteractionMode,
  type ProviderListCommandsResult,
  type ProviderListModelsResult,
  type ProviderModelDescriptor,
  type ProviderRuntimeEvent,
  type ProviderSession,
  type ProviderTaskReconciliation,
  type ProviderUserInputAnswers,
  type ThreadTokenUsageSnapshot,
  THREAD_GOAL_MAX_CHARS,
  RuntimeTaskId,
  RuntimeItemId,
  RuntimeRequestId,
  ThreadId,
  TurnId,
  type ProviderSessionStartInput,
  type RuntimeMode,
  type DevinPermissionMode,
} from "@synara/contracts";
import {
  getDevinStaticModelVariants,
  getModelCapabilities,
  getProviderOptionDescriptors,
  humanizeModelSlug,
  normalizeModelSlug,
  resolveDevinModelVariant,
  trimOrNull,
} from "@synara/shared/model";
import {
  DEVIN_SPEED_VALUES,
  DEVIN_THOUGHT_LEVEL_VALUES,
  currentDevinPairing,
  devinPairingLegacySpeed,
  getDevinPairingModel,
  isDevinThoughtLevel,
  resolveCanonicalDevinPairingVariant,
} from "@synara/shared/devinFusionPairing";
import { makeKeyedSingleFlightCache } from "@synara/shared/KeyedSingleFlightCache";
import {
  Cause,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  MutableList,
  Option,
  PubSub,
  Random,
  Semaphore,
  Scope,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { makeEffectProcessCommand } from "../../platform/effectProcessRuntime.ts";
import type * as Acp from "@agentclientprotocol/sdk";

import {
  type SynaraHarnessPolicyDeliveryState,
  takeSynaraHarnessPolicyTextPartForProviderSession,
} from "../../agentGateway/harnessPolicy.ts";
import { buildAcpSynaraMcpServers } from "../../agentGateway/mcpInjection.ts";
import { AgentGatewayCredentials } from "../../agentGateway/Services/AgentGatewayCredentials.ts";
import {
  acquireAgentGatewaySessionLease,
  cancelAgentGatewayTurn,
  startAgentGatewaySessionLeaseExitWatcher,
  type AgentGatewaySessionLease,
  withAgentGatewayTurnCancellation,
} from "../../agentGateway/sessionLease.ts";
import { ServerConfig } from "../../config.ts";
import { collectUint8StreamText } from "../../stream/collectUint8StreamText.ts";
import { appendFileAttachmentsPromptBlock } from "../attachmentProjection.ts";
import { loadProviderPromptImageBlocks } from "../promptAttachments.ts";
import {
  ProviderAdapterError,
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../Errors.ts";
import { AcpRequestError } from "../acp/AcpErrors.ts";
import {
  ACP_SUBAGENT_TOOL_KIND,
  classifyAcpPromptTurnCompletion,
  mapAcpToAdapterError,
  readAcpFailedToolDetail,
  resolveAcpPermissionPolicy,
  selectAcpPermissionOptionId,
} from "../acp/AcpAdapterSupport.ts";
import {
  acceptAcpPlanUpdate,
  clearAcpActiveTurn,
  finalizeAcpActiveTurnCost,
  forkAcpAdapterTurnIdleWatchdog,
  makeAcpThreadLock,
  recordAcpSessionCost,
  resolveAcpSessionCwd,
  resolveAcpTurnInteractionMode,
  scopeAcpRuntimeItemIdForTurn,
  scopeAcpToolCallStateForTurn,
  settleAcpPendingApprovalsAsCancelled,
  settleAcpPendingUserInputsAsEmptyAnswers,
  waitForAcpQueuedTurnEventsDrained,
  withAcpPlanModePrompt,
} from "../acp/AcpAdapterSessionSupport.ts";
import {
  canonicalRequestTypeFromAcpKind,
  makeAcpAssistantItemEvent,
  makeAcpContentDeltaEvent,
  makeAcpPlanUpdatedEvent,
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
  makeAcpTokenUsageEvent,
  makeAcpToolCallEvent,
  stampAcpRuntimeEventLifecycleGeneration,
} from "../acp/AcpCoreRuntimeEvents.ts";
import {
  type AcpPermissionRequest,
  type AcpPlanUpdate,
  type AcpSessionMode,
  type AcpSessionModeState,
  type AcpToolCallState,
  collectSessionConfigOptionValues,
  findSessionConfigOption,
  findSessionConfigSelectOption,
  isProviderGenericToolTitle,
  mergeToolCallState,
  parsePermissionRequest,
} from "../acp/AcpRuntimeModel.ts";
import {
  redactAcpLogSecrets,
  makeAcpDebugLoggers,
  makeAcpNativeLoggers,
} from "../acp/AcpNativeLogging.ts";
import {
  isAcpTurnProgressEventTag,
  type TurnIdlePolicy,
  turnIdleBudgetMs,
  resolveAcpTurnIdleTimeoutMs,
} from "../acp/AcpTurnIdleWatchdog.ts";
import {
  elicitationQuestionsFromRequest,
  elicitationResponseFromAnswers,
  isFormElicitationRequest,
} from "../acp/AcpElicitationSupport.ts";
import {
  hasDevinApiKeyEnv,
  devinDiscoveryCacheKey,
  mapDevinAcpCommands,
  makeDevinAcpRuntime,
  mergeDevinConfiguredEnvironment,
  resolveDevinAcpEnvironment,
  resolveDevinBinaryPath,
  runDevinAcpCompactionCommand,
  validateDevinAcpSpawnConfig,
  devinSupportsMidTurnPrompts,
  buildDevinCliEnvironment,
  makeCachedDevinSkillDiscovery,
  type DevinAcpRuntimeSettings,
} from "../acp/DevinAcpSupport.ts";
import {
  DEVIN_RESUME_VERSION,
  isDevinAgentType,
  parseDevinResumeCursor,
} from "../devinResumeCursor.ts";
import { readDevinPlanFile, readDevinPlanFilePathFromSessionMeta } from "../acp/DevinPlanFiles.ts";
import { extractProposedPlanMarkdown } from "../planMode.ts";
import { isAcpStartupTimeoutError, type AcpSessionRuntimeShape } from "../acp/AcpSessionRuntime.ts";
import { makeEventNdjsonLogger, type EventNdjsonLogger } from "./EventNdjsonLogger.ts";
import {
  PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY,
  type ProviderThreadSnapshot,
  type ProviderThreadTurnSnapshot,
} from "../Services/ProviderAdapter.ts";
import { DevinAdapter, type DevinAdapterShape } from "../Services/DevinAdapter.ts";

const PROVIDER = "devin" as const;

const DEVIN_FAST_CONTEXT_HARNESS_LINE =
  "When a turn needs codebase exploration, use Devin fast context (`find_code_context`) first, before ordinary grep/glob/read exploration; do not wait for the user to ask for it.";

export const takeDevinSynaraHarnessPolicyTextPart = (
  state: SynaraHarnessPolicyDeliveryState,
  scopedGatewayConnectionAvailable: boolean,
) => {
  const part = takeSynaraHarnessPolicyTextPartForProviderSession(state, {
    provider: PROVIDER,
    scopedGatewayConnectionAvailable,
  });
  if (part === null) return null;
  return {
    ...part,
    text: part.text.replace(
      "</synara_host_context>",
      `${DEVIN_FAST_CONTEXT_HARNESS_LINE}\n</synara_host_context>`,
    ),
  };
};

const DEVIN_IDLE_CONTEXT_PROBE_DELAY_MS = 150;
const DEVIN_IDLE_CONTEXT_PROBE_TIMEOUT_MS = 2_000;

const DEVIN_TURN_IDLE_TIMEOUT_MS = resolveAcpTurnIdleTimeoutMs({
  envVar: "SYNARA_DEVIN_TURN_IDLE_TIMEOUT_MS",
  defaultMs: 30 * 60 * 1000,
});

// Wedge recovery: the devin child can deadlock while staying alive (observed
// twice in its exec session_manager: a hung sandbox_manager lock acquisition,
// and a PTY spawn that never reached "waiting for shell ready"). A wedged
// child emits no ACP events, so the idle budgets alone leave the turn hanging
// for up to an hour; the child announces both shapes on its mirrored stderr.
const DEVIN_STALL_WATCH_LOG_PATTERN = "affogato::stall_watch";
const DEVIN_SPAWN_START_LOG_PATTERN = /session_id=([0-9a-f]+) \[create_session\] starting/;
const DEVIN_SPAWN_READY_LOG_PATTERN =
  /session_id=([0-9a-f]+) \[create_session\] waiting for shell ready/;
const DEVIN_WEDGE_RECOVERY_CONTINUATION_PROMPT = "continue";
const DEVIN_WEDGE_RECOVERY_WARNING =
  "Devin stopped responding; restarting this session automatically and continuing the task.";
const DEVIN_WEDGE_RECOVERY_MAX_PER_THREAD = 3;
const DEVIN_WEDGE_RECOVERY_WINDOW_MS = 30 * 60 * 1000;
const DEVIN_WEDGE_SUPERVISOR_INTERVAL_MS = 5_000;
const DEVIN_SUBAGENT_CONTEXT_META = "cognition.ai/subagent_context";
const DEVIN_SUBAGENT_STARTED_META = "cognition.ai/subagent_started";
const DEVIN_SUBAGENT_COMPLETED_META = "cognition.ai/subagent_completed";
const DEVIN_BACKGROUND_META = "cognition.ai/background";
const DEVIN_BACKGROUND_SHELL_ID_META = "cognition.ai/backgroundShellId";
const DEVIN_BACKGROUND_COMMAND_META = "cognition.ai/backgroundCommand";
const DEVIN_BACKGROUND_EXIT_CODE_META = "cognition.ai/exitCode";

export interface DevinWedgeRecoveryOptions {
  /** Silence required after a child stall warning before recovering. */
  readonly stallFuseMs: number;
  /** How long a command spawn may stay un-ready before recovering. */
  readonly spawnStallTimeoutMs: number;
  /** How often the wedge supervisor re-evaluates. */
  readonly checkIntervalMs: number;
  /** Automatic recoveries allowed per thread inside the window. */
  readonly maxPerThread: number;
  /** Rolling window for the per-thread recovery budget. */
  readonly windowMs: number;
}

/**
 * Like {@link resolveAcpTurnIdleTimeoutMs} but `0` is meaningful: it disables
 * the wedge detector instead of falling back to the default.
 */
export function resolveDevinOptionalTimeoutMs(input: {
  readonly envVar: string;
  readonly defaultMs: number;
  readonly env?: NodeJS.ProcessEnv;
}): number {
  const raw = (input.env ?? process.env)[input.envVar]?.trim();
  if (raw === undefined || raw === "") return input.defaultMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return input.defaultMs;
  return parsed;
}

function resolveDevinWedgeRecoveryOptions(
  env: NodeJS.ProcessEnv = process.env,
): DevinWedgeRecoveryOptions {
  return {
    stallFuseMs: resolveDevinOptionalTimeoutMs({
      envVar: "SYNARA_DEVIN_STALL_FUSE_MS",
      defaultMs: 90_000,
      env,
    }),
    spawnStallTimeoutMs: resolveDevinOptionalTimeoutMs({
      envVar: "SYNARA_DEVIN_SPAWN_STALL_TIMEOUT_MS",
      defaultMs: 30_000,
      env,
    }),
    checkIntervalMs: DEVIN_WEDGE_SUPERVISOR_INTERVAL_MS,
    maxPerThread: DEVIN_WEDGE_RECOVERY_MAX_PER_THREAD,
    windowMs: DEVIN_WEDGE_RECOVERY_WINDOW_MS,
  };
}

export type DevinWedgeSignal =
  | { readonly kind: "stall-watch"; readonly silentMs: number }
  | { readonly kind: "spawn-stall"; readonly spawnSessionId: string; readonly stalledMs: number };

/**
 * Pure wedge decision for one supervisor tick. A signal exists only while a
 * turn is active, no human input is pending, and the child has announced a
 * failure shape that has persisted past its fuse.
 */
export function evaluateDevinWedgeSignal(input: {
  readonly activeTurnId: string | undefined;
  readonly awaitingHuman: boolean;
  readonly stallWatchDetectedAt: number | undefined;
  readonly spawnStalls: ReadonlyMap<string, number>;
  readonly now: number;
  readonly stallFuseMs: number;
  readonly spawnStallTimeoutMs: number;
}): DevinWedgeSignal | undefined {
  if (input.activeTurnId === undefined || input.awaitingHuman) return undefined;
  if (input.stallWatchDetectedAt !== undefined && input.stallFuseMs > 0) {
    const silentMs = input.now - input.stallWatchDetectedAt;
    if (silentMs >= input.stallFuseMs) {
      return { kind: "stall-watch", silentMs };
    }
  }
  if (input.spawnStallTimeoutMs > 0) {
    for (const [spawnSessionId, startedAt] of input.spawnStalls) {
      const stalledMs = input.now - startedAt;
      if (stalledMs >= input.spawnStallTimeoutMs) {
        return { kind: "spawn-stall", spawnSessionId, stalledMs };
      }
    }
  }
  return undefined;
}

/** Rolling per-thread budget for automatic wedge recoveries. */
export function canRecoverDevinWedge(input: {
  readonly recoveryAt: ReadonlyArray<number>;
  readonly now: number;
  readonly maxPerWindow: number;
  readonly windowMs: number;
}): boolean {
  return (
    input.recoveryAt.filter((at) => input.now - at < input.windowMs).length < input.maxPerWindow
  );
}
const DEVIN_MODEL_DISCOVERY_TIMEOUT_MS = 15_000;
const DEVIN_MODEL_DISCOVERY_CACHE_MS = 5 * 60_000;
const DEVIN_COMMAND_DISCOVERY_TIMEOUT_MS = 15_000;
const DEVIN_COMMAND_DISCOVERY_CACHE_MS = 5 * 60_000;
const DEVIN_DISCOVERY_CACHE_MAX_ENTRIES = 16;
const DEVIN_ACP_TRANSPORT_DEBUG_MARKER = "devin-acp-meta-stripper-v2";
const DEVIN_ACP_LOG_PAYLOAD_LIMIT = 4_000;
const DEVIN_ACP_DEBUG_ENV = "SYNARA_DEVIN_ACP_DEBUG";
const LEGACY_DEVIN_ACP_DEBUG_ENV = "DP_DEVIN_ACP_DEBUG";
// On session/load, Devin can replay old ACP updates after the session reports
// ready; suppression stays active until that stream goes quiet.
const DEVIN_RESUME_REPLAY_QUIET_MS = 200;
// Longest that startSession blocks waiting for the resume replay to settle.
// Suppression stays active past this point; only the startup path is unblocked.
const DEVIN_RESUME_REPLAY_MAX_WAIT_MS = 1_500;
// Absolute cap on replay suppression. A replay still streaming after this long
// is treated as pathological: give up, warn, and unblock turns rather than
// gating the thread forever.
const DEVIN_RESUME_REPLAY_HARD_TIMEOUT_MS = 30_000;
// Backstop for an alive-but-silent devin child: if a turn produces no ACP
// activity for this long, force-fail it instead of showing "Working" forever.
const DEVIN_TURN_SETTLE_DRAIN_MAX_WAIT_MS = 1_000;
const DEVIN_TURN_SETTLE_DRAIN_POLL_MS = 25;
const DEVIN_PLAN_READ_TIMEOUT_MS = 1_000;
// Reuses the turn idle timeout value as a generous ceiling (compactions stream
// activity well under it); override it with SYNARA_DEVIN_TURN_IDLE_TIMEOUT_MS.
const DEVIN_COMPACT_TIMEOUT_MS = DEVIN_TURN_IDLE_TIMEOUT_MS;
// After a timed-out /compact the cancel is only best-effort: the child may
// still stream stale compaction updates for a moment. Hold new turns for this
// long so those events cannot be attributed to the next active turn.
const DEVIN_COMPACT_ABANDON_QUIET_MS = 5_000;
// Bounded wait for the forked post-timeout cancel to be written before the
// next prompt is dispatched. stdio delivers in order, so once the cancel is
// on the wire it cannot cancel a prompt written after it; a fully wedged
// child never confirms, hence the cap.
const DEVIN_COMPACT_CANCEL_WAIT_MS = 10_000;
// The compaction outcome (failed tool detail) is recorded by the notification
// consumer, which can lag the /compact response; wait for inbound activity to
// go quiet (bounded) before deciding success.
const DEVIN_COMPACT_OUTCOME_QUIET_MS = 200;
const DEVIN_COMPACT_OUTCOME_MAX_WAIT_MS = 2_000;

const ACP_PLAN_MODE_ALIASES = ["plan", "architect"] as const;
const ACP_ASK_MODE_ALIASES = ["ask"] as const;
const ACP_APPROVAL_MODE_ALIASES = ["accept-edits", "code"] as const;
const ACP_SMART_MODE_ALIASES = ["smart"] as const;
const ACP_FULL_ACCESS_MODE_ALIASES = ["bypass", "full access"] as const;
const DEVIN_PLAN_MODE_PROMPT_PREFIX = [
  "Devin plan mode is active.",
  "Do not implement or mutate files in this turn.",
  "Do not ask follow-up questions or wait for confirmation; if scope is ambiguous, choose a reasonable default and state the assumption in the plan.",
  "When ready, create the final implementation plan.",
  "In addition to writing the plan file, wrap only the final plan markdown in these exact tags in your reply:",
  "<proposed_plan>",
  "plan content",
  "</proposed_plan>",
  "Use at most one proposed_plan block. Keep the tags in English exactly as shown.",
].join("\n");

// Cap on accumulated plan-turn assistant text held for tag extraction. Matches
// the plan-file size ceiling scale; extraction only needs the tagged block.
const DEVIN_PLAN_RESPONSE_TEXT_CAP = 512 * 1024;

export interface DevinAdapterTimeouts {
  readonly turnIdleMs: number;
  readonly toolIdleMs: number;
}

export function resolveDevinAdapterTimeouts(
  env: NodeJS.ProcessEnv = process.env,
): DevinAdapterTimeouts {
  return {
    turnIdleMs: resolveAcpTurnIdleTimeoutMs({
      envVar: "SYNARA_DEVIN_TURN_IDLE_TIMEOUT_MS",
      defaultMs: 30 * 60 * 1000,
      env,
    }),
    toolIdleMs: resolveAcpTurnIdleTimeoutMs({
      envVar: "SYNARA_DEVIN_TOOL_IDLE_TIMEOUT_MS",
      defaultMs: 60 * 60 * 1000,
      env,
    }),
  };
}

interface DevinAdapterLiveOptions extends TurnIdlePolicy {
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
  readonly makeAcpRuntime?: typeof makeDevinAcpRuntime;
  readonly onSessionUpdateProcessed?: () => void;
  readonly timeouts?: DevinAdapterTimeouts;
  readonly wedgeRecovery?: DevinWedgeRecoveryOptions;
}

interface PendingApproval {
  readonly ownerAgentId?: string | undefined;
  readonly decision: Deferred.Deferred<ProviderApprovalDecision>;
  readonly kind: string;
}

interface PendingUserInput {
  readonly ownerAgentId?: string | undefined;
  readonly answers: Deferred.Deferred<ProviderUserInputAnswers>;
}

interface DevinSubagentState {
  interactionMode?: ProviderInteractionMode | undefined;
  readonly agentId: string;
  readonly toolCallId: string;
  readonly turnId: TurnId | undefined;
  readonly parentAgentId?: string | undefined;
  readonly title?: string;
  readonly profile?: string;
  readonly task?: string;
  summary?: string;
  isBackground: boolean;
  /** Stop RPC succeeded before the matching provider terminal update arrived. */
  locallyStopped?: boolean;
  status: "running" | "completed" | "failed" | "stopped";
}

interface DevinBackgroundShellState {
  readonly shellId: string;
  readonly toolCallId: string;
  readonly parentAgentId?: string | undefined;
  readonly command?: string;
  readonly turnId: TurnId | undefined;
  /** Kill RPC succeeded before the matching provider terminal update arrived. */
  locallyStopped?: boolean;
  status: "running" | "completed" | "failed" | "stopped";
}

interface DevinSessionContext extends SynaraHarnessPolicyDeliveryState {
  readonly threadId: ThreadId;
  readonly acpSessionId: string;
  readonly lifecycleGeneration: string | undefined;
  session: ProviderSession;
  readonly scope: Scope.Closeable;
  readonly acp: AcpSessionRuntimeShape;
  notificationFiber: Fiber.Fiber<void, never> | undefined;
  pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  turns: Array<ProviderThreadTurnSnapshot>;
  activeInteractionMode: ProviderInteractionMode | undefined;
  activeTurnId: TurnId | undefined;
  activeTurnHadAssistantContent: boolean;
  activeNativeGoalCompletion: string | undefined;
  readonly activeAssistantItemsWithContent: Set<string>;
  readonly replayRegisteredTaskIds: Set<string>;
  readonly assistantItemOwners: Map<
    string,
    { turnId: TurnId | undefined; parentAgentId: string | undefined }
  >;
  activeTurnFailedToolDetail: string | undefined;
  activePromptFiber: Fiber.Fiber<void, never> | undefined;
  // After ACP returns, the prompt fiber still owns local turn settlement.
  // Native steering, interruption, and idle recovery no longer target it.
  activePromptResolved: boolean;
  // Id of the most recently settled (cleared) turn, captured at the settle
  // boundary. Preserved until the next turn dispatches so
  // pruneDevinToolCallTurnIds can keep the just-settled turn's tool-call
  // mappings for in-place resolution of trailing ToolCallUpdated events even
  // when the turn already cleared activeTurnId (the dispatch cannot read the
  // settled turn from activeTurnId once it is undefined). Reset at dispatch
  // after pruning so only one previous turn's mappings survive.
  lastSettledTurnId: TurnId | undefined;
  lastPlanFingerprint: string | undefined;
  // Nonempty file content observed before the active plan turn prompted. `null`
  // means no readable prior plan; reused content is stale and must not be re-emitted.
  turnStartPlanMarkdown: string | null | undefined;
  // Validated `cognition.ai/planFilePath` captured from session setup metadata.
  // Devin's harness maintains the plan markdown at this path during plan-mode
  // turns; the file is the primary proposed-plan source at turn settle.
  planFilePath: string | undefined;
  // Assistant text accumulated during the active plan-mode turn (memory-capped),
  // the fallback proposed-plan source via <proposed_plan> tag extraction.
  activePlanResponseText: string;
  // Concrete model UID the native session currently runs on. Initialized from
  // the spawn-time resolution and advanced when a live in-session model switch
  // is confirmed, so per-turn selections that change nothing cost no RPC.
  activeNativeModel: string | undefined;
  readonly execution: "local" | "cloud";
  // Discovery inputs captured at session start so per-turn trait resolution
  // reuses the same binary/environment instead of re-deriving them.
  readonly discoveryBinaryPath: string;
  readonly discoveryEnvironment: Readonly<Record<string, string>>;
  // Mid-turn steering prompts in flight. Tracked so activity timestamps and
  // teardown account for them; delivery failures surface as runtime warnings.
  activeSteerRequests: number;
  // Instance-configured permission posture refining the approval-required
  // baseline mode. Never widens the runtime ceiling.
  readonly permissionMode: DevinPermissionMode | undefined;
  lastTurnActivityAt: number | undefined;
  // Provider tool-call ids seen during a turn, mapped to that turn. A
  // backlogged consumer can process a queued ToolCallUpdated after the prompt
  // response cleared activeTurnId or after the next turn dispatched; the
  // mapping keeps the event attributed to its originating turn instead of
  // being re-associated with — and allowed to set failure state on — a newer
  // turn. Pruned to the just-settled turn on each dispatch (a straggler can
  // lag by at most one turn on the FIFO session/update stream).
  readonly turnToolCallIds: Map<string, TurnId>;
  readonly turnInteractionModes: Map<TurnId, ProviderInteractionMode>;
  // Latest ACP tool-call state per provider tool-call id, merged across
  // ToolCallUpdated events. Devin's request_permission toolCall arrives sparse
  // (usually only {toolCallId, kind}), so the permission handler looks up this
  // tracked state to show the tool name and its arguments on the approval
  // card. Payloads retain the ordinary turn window and still-running child tools.
  readonly devinToolCallStateById: Map<string, AcpToolCallState>;
  // Ownership IDs survive payload pruning for this session. A late
  // child permission must never inherit a newer parent policy; null is ambiguous.
  readonly devinToolCallOwners: Map<string, string | null>;
  readonly devinToolCallLifecycleById: Map<string, "active" | "terminal">;
  /** Native Devin child agents keyed by provider thread/agent id. */
  readonly devinSubagents: Map<string, DevinSubagentState>;
  /** Tool-call id to child agent id, for sparse subsequent tool updates. */
  readonly devinSubagentIdByToolCallId: Map<string, string>;
  /** Native background shell jobs keyed by Devin shell id. */
  readonly devinBackgroundShells: Map<string, DevinBackgroundShellState>;
  /** Locally stopped tasks awaiting a provider terminal update, including after resume. */
  readonly pendingTaskReconciliations: Map<string, ProviderTaskReconciliation>;
  // Session-scoped approval keys recorded by "Always allow this session".
  // Each key is (canonical request kind + the exact thing approved): the full
  // command string for execute, the provider's tool name for other tools — so
  // approving `ls` never silently extends to `rm -rf`, and approving one MCP
  // tool never extends to another. Destructive and network kinds (delete,
  // move, fetch) are never remembered at all, matching the other adapters:
  // Codex/Cursor/Grok/Droid remember nothing, and OpenCode forwards the
  // choice to the provider instead of caching it.
  readonly devinSessionApprovedRequestKeys: Set<string>;
  // Wedge detection state, fed by the child's mirrored stderr log stream and
  // consumed by the per-session wedge supervisor. stallWatchDetectedAt records
  // the child's own stall confession (first warning wins; any turn progress
  // clears it). spawnStalls tracks exec create_session starts that have not
  // reached "waiting for shell ready", keyed by the child's session id.
  devinStallWatchDetectedAt: number | undefined;
  readonly devinSpawnStalls: Map<string, number>;
  // Turn id the wedge supervisor already auto-recovered, so a recovered turn
  // cannot trigger a second recovery if its replacement also stalls.
  devinWedgeRecoveryAttemptedFor: string | undefined;
  // True while a forked wedge recovery for this session is still running; the
  // supervisor skips forking duplicates and retries after it settles (a bail —
  // e.g. a pending approval landed — is retried on a later tick).
  devinWedgeRecoveryInFlight: boolean;
  // Keep live model selection separate from the launch-only provider settings.
  devinModelSelection: ProviderSessionStartInput["modelSelection"];
  readonly devinStartAgentType: DevinAcpRuntimeSettings["agentType"];
  readonly devinStartProviderOptions: ProviderSessionStartInput["providerOptions"];
  readonly additionalDirectories: ProviderSessionStartInput["additionalDirectories"];
  // Compared against acp.sessionUpdatesEnqueuedCount to detect when queued
  // session updates have been fully handled by the notification consumer.
  sessionUpdatesProcessed: number;
  // Pending until startSession has completed its post-registration setup.
  // The session is registered first so replay keeps draining, which means
  // sendTurn/compactThread can route to it mid-startup; they await this gate
  // until the remaining startup work has settled. Resolved by
  // stopSessionInternal too, like resumeReplayReady, so a failed startup never
  // strands waiters.
  sessionConfigReady: Deferred.Deferred<void> | undefined;
  resumeReplayReady: Deferred.Deferred<void> | undefined;
  resumeReplayLastSuppressedAt: number | undefined;
  // True while sendTurn is between its compaction check and settling the turn;
  // compactThread reads it so a compaction prompt cannot slip into the gap
  // before ctx.activeTurnId is assigned.
  turnStarting: boolean;
  // Set by interruptTurn while a turn is still starting (no prompt fiber to
  // interrupt yet, e.g. gated on resume replay); startDevinTurn re-checks it
  // before dispatching so a cancelled turn is never prompted.
  pendingTurnInterrupted: boolean;
  compactingThread: boolean;
  // Failed compaction tool-call detail recorded while compactingThread is set;
  // runDevinCompaction reads it so a failed compaction tool call is not
  // persisted as a completed one.
  compactionFailedToolDetail: string | undefined;
  // Epoch-ms until which an abandoned (timed-out) /compact may still stream
  // stale updates; new turns wait it out so they cannot pollute the next turn.
  compactionQuietUntil: number | undefined;
  // Forked best-effort cancel from a timed-out /compact. The next prompt
  // waits (bounded) for it so the cancel is on the wire first — stdio
  // ordering then guarantees it cannot cancel the new turn.
  compactionCancelFiber: Fiber.Fiber<void> | undefined;
  latestSessionCostUsd: number | undefined;
  contextProbe: { readonly done: Deferred.Deferred<void>; usage?: DevinContextUsage } | undefined;
  // Latest mid-turn `usage_update` snapshot; the prompt response often omits
  // the token breakdown, so the settle-time merge falls back to these values.
  latestTurnUsage: ThreadTokenUsageSnapshot | undefined;
  stopped: boolean;
  gatewaySessionLease: AgentGatewaySessionLease | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface DevinContextUsage {
  readonly modelLabel?: string;
  readonly totalTokens?: number;
  readonly maxTokens?: number;
  readonly sections?: ReadonlyArray<{ readonly kind: string; readonly tokens: number }>;
}

// Extracts the structured `/context` table Devin embeds in the probed
// response's `cognition.ai/contextUsage` metadata. Every field is optional
// and independently validated so a partial or malformed payload degrades to
// whatever subset is trustworthy.
function parseDevinContextUsageMeta(meta: unknown): DevinContextUsage | undefined {
  if (!isRecord(meta)) {
    return undefined;
  }
  const raw = meta["cognition.ai/contextUsage"];
  if (!isRecord(raw)) {
    return undefined;
  }
  const modelLabel =
    typeof raw.modelLabel === "string" && raw.modelLabel.trim().length > 0
      ? raw.modelLabel.trim()
      : undefined;
  const totalTokens = nonNegativeInteger(raw.totalTokens);
  const maxTokens = positiveInteger(raw.maxTokens);
  const sections = Array.isArray(raw.sections)
    ? raw.sections.flatMap((entry) => {
        if (!isRecord(entry)) {
          return [];
        }
        const kind = typeof entry.kind === "string" ? entry.kind.trim() : "";
        const tokens = nonNegativeInteger(entry.tokens);
        return kind.length > 0 && tokens !== undefined ? [{ kind, tokens }] : [];
      })
    : undefined;
  if (
    modelLabel === undefined &&
    totalTokens === undefined &&
    maxTokens === undefined &&
    (sections === undefined || sections.length === 0)
  ) {
    return undefined;
  }
  return {
    ...(modelLabel !== undefined ? { modelLabel } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(sections !== undefined && sections.length > 0 ? { sections } : {}),
  };
}

function taskReconciliation(
  taskId: string,
  task: DevinSubagentState | DevinBackgroundShellState,
): ProviderTaskReconciliation {
  return {
    taskId: RuntimeTaskId.makeUnsafe(taskId),
    ...(task.turnId ? { turnId: task.turnId } : {}),
    toolUseId: task.toolCallId,
    ...("agentId" in task && task.interactionMode ? { interactionMode: task.interactionMode } : {}),
    ...(task.parentAgentId ? { parentAgentId: task.parentAgentId } : {}),
  };
}

function restoreTaskCorrelation<T extends DevinSubagentState | DevinBackgroundShellState>(
  ctx: DevinSessionContext,
  taskId: string,
  task: T,
): T {
  const correlation = ctx.pendingTaskReconciliations.get(taskId);
  if (!correlation) return task;
  // Absence is the original unscoped/root identity, not permission to use a newer context.
  const parentAgentId = correlation.parentAgentId;
  return {
    ...task,
    turnId: correlation.turnId,
    // Older stop activities used the agent ID here; replay supplies the real tool ID.
    toolCallId:
      correlation.toolUseId && correlation.toolUseId !== taskId
        ? correlation.toolUseId
        : task.toolCallId,
    parentAgentId,
    ...(correlation.interactionMode ? { interactionMode: correlation.interactionMode } : {}),
  };
}

function metadataString(value: unknown, ...keys: string[]): string | undefined {
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

function readDevinSubagentContext(
  metadata: Record<string, unknown> | undefined,
): { readonly parentAgentId: string } | undefined {
  const parentAgentId = metadataString(metadata?.[DEVIN_SUBAGENT_CONTEXT_META], "parentAgentId");
  return parentAgentId ? { parentAgentId } : undefined;
}

function readDevinSubagentStart(
  toolCall: AcpToolCallState,
  parentAgentId: string | undefined,
  turnId: TurnId | undefined,
): DevinSubagentState | undefined {
  const start = toolCall.metadata?.[DEVIN_SUBAGENT_STARTED_META];
  if (!isRecord(start)) return undefined;
  const agentId = metadataString(start, "agentId", "agent_id", "id") ?? toolCall.toolCallId;
  const title = metadataString(start, "title", "name", "nickname");
  const profile = metadataString(start, "profile", "agentType", "agent_type", "role");
  const task = metadataString(start, "task", "prompt", "description");
  return {
    agentId,
    toolCallId: toolCall.toolCallId,
    turnId,
    ...(parentAgentId ? { parentAgentId } : {}),
    ...(title ? { title } : {}),
    ...(profile ? { profile } : {}),
    ...(task ? { task } : {}),
    isBackground: start.isBackground === true || start.background === true,
    status: "running",
  };
}

function readDevinSubagentCompletion(
  toolCall: AcpToolCallState,
): { readonly agentId: string; readonly success: boolean; readonly summary?: string } | undefined {
  const completion = toolCall.metadata?.[DEVIN_SUBAGENT_COMPLETED_META];
  if (!isRecord(completion)) return undefined;
  const agentId = metadataString(completion, "agentId", "agent_id", "id") ?? toolCall.toolCallId;
  const summary = metadataString(completion, "summary", "message");
  return {
    agentId,
    success: completion.success !== false,
    ...(summary ? { summary } : {}),
  };
}

function readDevinBackgroundShellUpdate(toolCall: AcpToolCallState):
  | {
      readonly shellId: string;
      readonly command?: string;
      readonly exitCode?: number | null;
    }
  | undefined {
  const metadata = toolCall.metadata;
  if (metadata?.[DEVIN_BACKGROUND_META] !== true) return undefined;
  const shellId = metadataString(metadata, DEVIN_BACKGROUND_SHELL_ID_META);
  if (!shellId) return undefined;
  const command = metadataString(metadata, DEVIN_BACKGROUND_COMMAND_META);
  const rawExitCode = metadata[DEVIN_BACKGROUND_EXIT_CODE_META];
  return {
    shellId,
    ...(command ? { command } : {}),
    ...(typeof rawExitCode === "number" || rawExitCode === null ? { exitCode: rawExitCode } : {}),
  };
}

function readDevinBackgroundShellExitCode(
  metadata: Record<string, unknown> | undefined,
): number | undefined {
  const exitCode = metadata?.[DEVIN_BACKGROUND_EXIT_CODE_META];
  return typeof exitCode === "number" ? exitCode : undefined;
}

function asDevinSubagentToolCallState(
  toolCall: AcpToolCallState,
  subagent: DevinSubagentState,
): AcpToolCallState {
  const currentAgentStates = isRecord(toolCall.data.agentsStates) ? toolCall.data.agentsStates : {};
  const currentAgentState: Record<string, unknown> = isRecord(currentAgentStates[subagent.agentId])
    ? (currentAgentStates[subagent.agentId] as Record<string, unknown>)
    : {};
  const receiverAgent = {
    threadId: subagent.agentId,
    agentId: subagent.agentId,
    ...(subagent.title ? { agentNickname: subagent.title } : {}),
    ...(subagent.profile ? { agentRole: subagent.profile } : {}),
    background: subagent.isBackground,
    ...(subagent.task ? { prompt: subagent.task } : {}),
  };
  return {
    ...toolCall,
    kind: ACP_SUBAGENT_TOOL_KIND,
    title: subagent.title ?? subagent.task ?? toolCall.title ?? "Subagent",
    ...(subagent.status === "completed"
      ? { status: "completed" as const }
      : subagent.status === "failed" || subagent.status === "stopped"
        ? { status: "failed" as const }
        : {}),
    data: {
      ...toolCall.data,
      toolCallId: subagent.toolCallId,
      kind: ACP_SUBAGENT_TOOL_KIND,
      tool: "task",
      ...(subagent.agentId ? { agentId: subagent.agentId, threadId: subagent.agentId } : {}),
      ...(subagent.title ? { agentNickname: subagent.title } : {}),
      ...(subagent.profile ? { agentRole: subagent.profile } : {}),
      ...(subagent.task ? { prompt: subagent.task, task: subagent.task } : {}),
      background: subagent.isBackground,
      receiverThreadIds: [subagent.agentId],
      receiverAgents: [receiverAgent],
      agentsStates: {
        ...currentAgentStates,
        [subagent.agentId]: {
          ...currentAgentState,
          status: subagent.status,
          ...(subagent.summary ? { message: subagent.summary } : {}),
        },
      },
    },
  };
}

function readDevinProviderStartOptions(providerOptions: unknown):
  | {
      readonly binaryPath?: string;
      readonly environment?: Readonly<Record<string, string>>;
      readonly execution?: "local" | "cloud";
      readonly processModel?: "in-process" | "daemon";
      readonly agentType?: DevinAgentType;
      readonly permissionMode?: "auto" | "accept-edits" | "smart" | "dangerous";
      readonly sandbox?: boolean;
      readonly refusalFallback?: ReadonlyArray<string>;
      readonly verbosity?: "quiet" | "compact" | "detailed" | "verbose";
    }
  | undefined {
  if (!isRecord(providerOptions) || !isRecord(providerOptions.devin)) {
    return undefined;
  }
  const devin = providerOptions.devin;
  const binaryPath = devin.binaryPath;
  const rawEnvironment = devin.environment;
  const environment = isRecord(rawEnvironment)
    ? Object.fromEntries(
        Object.entries(rawEnvironment).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      )
    : undefined;
  const execution = devin.execution;
  const processModel = devin.processModel;
  const agentType = devin.agentType;
  const permissionMode = devin.permissionMode;
  const verbosity = devin.verbosity;
  const refusalFallback = Array.isArray(devin.refusalFallback)
    ? devin.refusalFallback.filter(
        (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
      )
    : undefined;
  return {
    ...(typeof binaryPath === "string" ? { binaryPath } : {}),
    ...(environment && Object.keys(environment).length > 0 ? { environment } : {}),
    ...(execution === "local" || execution === "cloud" ? { execution } : {}),
    ...(processModel === "in-process" || processModel === "daemon" ? { processModel } : {}),
    ...(isDevinAgentType(agentType) ? { agentType } : {}),
    ...(permissionMode === "auto" ||
    permissionMode === "accept-edits" ||
    permissionMode === "smart" ||
    permissionMode === "dangerous"
      ? { permissionMode }
      : {}),
    ...(typeof devin.sandbox === "boolean" ? { sandbox: devin.sandbox } : {}),
    ...(refusalFallback && refusalFallback.length > 0 ? { refusalFallback } : {}),
    ...(verbosity === "quiet" ||
    verbosity === "compact" ||
    verbosity === "detailed" ||
    verbosity === "verbose"
      ? { verbosity }
      : {}),
  };
}

function normalizeModeToken(value: string): string {
  return value.toLowerCase().trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

function tokenizeMode(value: string): ReadonlyArray<string> {
  const normalized = normalizeModeToken(value);
  return normalized.length === 0 ? [] : normalized.split(" ");
}

function findModeByExactNormalizedAliases(
  modes: ReadonlyArray<AcpSessionMode>,
  aliases: ReadonlyArray<string>,
): AcpSessionMode | undefined {
  const normalizedAliases = aliases.map(normalizeModeToken);
  return modes.find((mode) => {
    const normalizedId = normalizeModeToken(mode.id);
    const normalizedName = normalizeModeToken(mode.name);
    return normalizedAliases.some((alias) => normalizedId === alias || normalizedName === alias);
  });
}

function findModeByWholeTokenAliases(
  modes: ReadonlyArray<AcpSessionMode>,
  aliases: ReadonlyArray<string>,
): AcpSessionMode | undefined {
  const aliasTokens = aliases.flatMap(tokenizeMode);
  return modes.find((mode) => {
    const modeTokens = new Set([...tokenizeMode(mode.id), ...tokenizeMode(mode.name)]);
    return aliasTokens.some((token) => modeTokens.has(token));
  });
}

export function resolveRequestedModeId(input: {
  readonly modeState: AcpSessionModeState | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly permissionMode?: DevinPermissionMode | undefined;
}): Effect.Effect<string | undefined, ProviderAdapterValidationError> {
  return Effect.gen(function* () {
    const { modeState, runtimeMode, interactionMode, permissionMode } = input;

    const requiresInteractionMode = interactionMode === "plan" || interactionMode === "ask";
    if (!modeState) {
      const requiredBy = requiresInteractionMode
        ? `${interactionMode} interaction mode`
        : runtimeMode === "approval-required" || runtimeMode === "auto"
          ? `runtime mode "${runtimeMode}"`
          : undefined;

      if (requiredBy) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "resolveRequestedModeId",
          issue: `Requested ${requiredBy} requires the ACP session to expose modes, but none were reported.`,
        });
      }

      return undefined;
    }

    // Auto maps to Devin's smart mode: both auto-approve operations the CLI
    // considers safe and prompt for the rest, and those prompts still surface
    // as Synara approvals. An explicit instance permissionMode refines the
    // approval-required baseline; it can never widen the runtime ceiling
    // (dangerous is only ever reached through runtime full-access).
    const aliases =
      interactionMode === "plan"
        ? ACP_PLAN_MODE_ALIASES
        : interactionMode === "ask"
          ? ACP_ASK_MODE_ALIASES
          : runtimeMode === "auto"
            ? ACP_SMART_MODE_ALIASES
            : runtimeMode === "approval-required"
              ? permissionMode === "smart"
                ? ACP_SMART_MODE_ALIASES
                : ACP_APPROVAL_MODE_ALIASES
              : ACP_FULL_ACCESS_MODE_ALIASES;

    // Restricted modes require a complete id or name from the known aliases.
    const targetMode =
      findModeByExactNormalizedAliases(modeState.availableModes, aliases) ??
      (requiresInteractionMode
        ? undefined
        : runtimeMode === "approval-required"
          ? findModeByExactNormalizedAliases(modeState.availableModes, [
              "ask everytime",
              "ask every time",
            ])
          : findModeByWholeTokenAliases(modeState.availableModes, aliases));

    if (!targetMode) {
      if (runtimeMode === "full-access" && !requiresInteractionMode) {
        return undefined;
      }
      const requiredBy = requiresInteractionMode
        ? `${interactionMode} interaction mode`
        : `runtime mode "${runtimeMode}"`;
      return yield* new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "resolveRequestedModeId",
        issue: `Requested ${requiredBy} does not match any available ACP mode. Available modes: ${modeState.availableModes
          .map((mode) => `${mode.id} (${mode.name})`)
          .join(", ")}`,
      });
    }

    return targetMode.id === modeState.currentModeId ? undefined : targetMode.id;
  });
}

export function applyDevinSessionConfiguration(input: {
  readonly runtime: Pick<AcpSessionRuntimeShape, "getModeState" | "setMode">;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly permissionMode?: DevinPermissionMode | undefined;
}): Effect.Effect<void, ProviderAdapterError> {
  return Effect.gen(function* () {
    const readModeState = () =>
      input.runtime.getModeState.pipe(
        Effect.timeoutOption(5_000),
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );

    const modeState = yield* readModeState();

    const requestedModeId = yield* resolveRequestedModeId({
      modeState,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      permissionMode: input.permissionMode,
    });

    if (requestedModeId) {
      yield* input.runtime.setMode(requestedModeId).pipe(
        Effect.mapError(
          (error) =>
            new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "applyDevinSessionConfiguration",
              issue: `setMode("${requestedModeId}") failed: ${error.message}`,
            }),
        ),
      );

      const modeStateAfter = yield* readModeState();
      const stillRequired = yield* resolveRequestedModeId({
        modeState: modeStateAfter,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        permissionMode: input.permissionMode,
      }).pipe(
        Effect.mapError(
          (error) =>
            new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "applyDevinSessionConfiguration",
              issue: `setMode("${requestedModeId}") did not put the session into the requested mode: ${error.message}`,
            }),
        ),
      );
      if (stillRequired !== undefined) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "applyDevinSessionConfiguration",
          issue: `setMode("${requestedModeId}") was not confirmed by the ACP agent. Current mode: ${modeStateAfter?.currentModeId ?? "undefined"}`,
        });
      }
    }
  });
}

export function scopeDevinRuntimeItemIdForTurn(turnId: TurnId, itemId: string): string {
  return scopeAcpRuntimeItemIdForTurn(PROVIDER, turnId, itemId);
}

// Devin can close a stale assistant segment before any visible text arrives.
export function isRenderableDevinAssistantDelta(input: {
  readonly streamKind?: string | undefined;
  readonly text: string;
}): boolean {
  return input.streamKind !== "reasoning_text" && input.text.trim().length > 0;
}

export function scopeDevinToolCallStateForTurn(
  turnId: TurnId,
  toolCall: AcpToolCallState,
): AcpToolCallState {
  return scopeAcpToolCallStateForTurn(PROVIDER, turnId, toolCall);
}

export function makeCachedDevinModelDiscovery<E, R>(
  discover: (
    binaryPath: string,
    environment?: Readonly<Record<string, string>>,
  ) => Effect.Effect<ProviderListModelsResult, E, R>,
) {
  return Effect.gen(function* () {
    const cache = new Map<
      string,
      { readonly expiresAt: number; readonly result: ProviderListModelsResult }
    >();
    const discoveryLock = makeKeyedLock<string>();
    const probeSlots = yield* Semaphore.make(3);
    return (
      binaryPath: string | undefined,
      options?: {
        readonly forceReload?: boolean;
        readonly instanceId?: string;
        readonly environment?: Readonly<Record<string, string>>;
      },
    ) =>
      Effect.gen(function* () {
        const resolvedBinaryPath = resolveDevinBinaryPath(binaryPath, {
          env: resolveDevinAcpEnvironment(options?.environment),
        });
        const key = devinDiscoveryCacheKey({
          binaryPath: resolvedBinaryPath,
          ...(options?.instanceId ? { instanceId: options.instanceId } : {}),
          ...(options?.environment ? { environment: options.environment } : {}),
        });

        const initialEntry = cache.get(key);
        const forceReload = options?.forceReload === true;
        if (!forceReload && initialEntry && initialEntry.expiresAt > Date.now()) {
          return { ...initialEntry.result, cached: true };
        }

        return yield* discoveryLock.withLock(
          key,
          Effect.gen(function* () {
            const cached = cache.get(key);
            // A queued refresh can reuse a catalog that changed while it waited.
            if (
              cached &&
              cached.expiresAt > Date.now() &&
              (!forceReload || cached !== initialEntry)
            ) {
              return { ...cached.result, cached: true };
            }

            const result = yield* probeSlots.withPermits(1)(
              Effect.suspend(() => discover(resolvedBinaryPath, options?.environment)),
            );
            if (result.error === undefined) {
              cache.delete(key);
              cache.set(key, {
                expiresAt: Date.now() + DEVIN_MODEL_DISCOVERY_CACHE_MS,
                result,
              });
              if (cache.size > DEVIN_DISCOVERY_CACHE_MAX_ENTRIES) {
                const oldestKey = cache.keys().next().value;
                if (oldestKey !== undefined) cache.delete(oldestKey);
              }
            }
            return result;
          }),
        );
      });
  });
}

function isDevinAcpDebugEnabled(): boolean {
  return (
    process.env[DEVIN_ACP_DEBUG_ENV] === "1" || process.env[LEGACY_DEVIN_ACP_DEBUG_ENV] === "1"
  );
}

interface DevinModelDescriptorSeed {
  readonly slug: string;
  readonly name?: string;
  readonly description?: string;
  readonly variants?: ReadonlyArray<DevinModelVariantSeed>;
}

interface DevinModelVariantSeed {
  readonly model: string;
  readonly label?: string;
  readonly maxContextTokens?: number;
}

function readDevinModelString(
  model: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): string | undefined {
  for (const key of keys) {
    const value = model[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function readDevinModelNumber(
  model: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): number | undefined {
  for (const key of keys) {
    const value = model[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return value;
    }
    if (typeof value === "string") {
      const parsed = Number(value.trim());
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return undefined;
}

function parseDevinModelVariant(value: unknown): DevinModelVariantSeed | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const model = readDevinModelString(value, ["model_uid", "modelUid", "uid", "model", "id"]);
  if (!model) {
    return undefined;
  }
  const label = readDevinModelString(value, ["label", "name", "displayName", "title"]);
  const maxContextTokens = readDevinModelNumber(value, [
    "max_context_tokens",
    "maxContextTokens",
    "context_window_tokens",
    "contextWindowTokens",
  ]);
  return {
    model,
    ...(label ? { label } : {}),
    ...(maxContextTokens !== undefined ? { maxContextTokens } : {}),
  };
}

function parseDevinModelFamily(
  value: Record<string, unknown>,
): DevinModelDescriptorSeed | undefined {
  const hasVariantIdentity =
    readDevinModelString(value, ["model_uid", "modelUid", "uid"]) !== undefined;
  const slug = readDevinModelString(
    value,
    hasVariantIdentity
      ? ["family_uid", "familyUid", "slug"]
      : ["slug", "family_uid", "familyUid", "id", "model"],
  );
  if (!slug) {
    return undefined;
  }

  const variants = Array.isArray(value.variants)
    ? value.variants
        .map(parseDevinModelVariant)
        .filter((variant): variant is DevinModelVariantSeed => variant !== undefined)
    : [];
  const name = readDevinModelString(value, ["family_label", "name", "label", "displayName"]);
  const description = readDevinModelString(value, ["description", "details"]);
  return {
    slug,
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(variants.length > 0 ? { variants } : {}),
  };
}

function collectDevinModelDescriptors(
  value: unknown,
  models: DevinModelDescriptorSeed[],
  seen: Set<unknown>,
): void {
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectDevinModelDescriptors(entry, models, seen);
    }
    return;
  }
  if (!isRecord(value) || seen.has(value)) {
    return;
  }
  seen.add(value);

  const family = parseDevinModelFamily(value);
  if (family) {
    models.push(family);
    // A family owns its variants. Do not recurse into them as if they were
    // independent model families; doing so loses the effort matrix.
    for (const [key, nested] of Object.entries(value)) {
      if (key === "variants") {
        continue;
      }
      if (Array.isArray(nested) || isRecord(nested)) {
        collectDevinModelDescriptors(nested, models, seen);
      }
    }
    return;
  }

  // Tolerate older/alternate flat lists that contain concrete model UIDs but
  // no family wrapper. They remain selectable even though no controls can be
  // inferred for them.
  const concreteModel = readDevinModelString(value, ["model_uid", "modelUid", "uid"]);
  if (concreteModel) {
    const name = readDevinModelString(value, ["label", "name", "displayName", "title"]);
    models.push({ slug: concreteModel, ...(name ? { name } : {}) });
  }

  for (const nested of Object.values(value)) {
    if (Array.isArray(nested) || isRecord(nested)) {
      collectDevinModelDescriptors(nested, models, seen);
    }
  }
}

export function parseDevinCliModelList(stdout: string): DevinModelDescriptorSeed[] {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return [];
  }

  const candidates = new Set<string>([trimmed]);
  const firstObject = trimmed.search(/[[{]/u);
  const lastObject = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
  if (firstObject >= 0 && lastObject > firstObject) {
    candidates.add(trimmed.slice(firstObject, lastObject + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate.replace(/^\uFEFF/u, ""));
      const models: DevinModelDescriptorSeed[] = [];
      collectDevinModelDescriptors(parsed, models, new Set());
      return models;
    } catch {
      // Try the next tolerant JSON boundary; CLI diagnostics are ignored.
    }
  }
  return [];
}

function formatDevinContextWindow(value: number | undefined, model: string): string | undefined {
  if (value !== undefined) {
    if (value >= 1_000_000 && value % 1_000_000 === 0) {
      return `${value / 1_000_000}m`;
    }
    if (value >= 1_000 && value % 1_000 === 0) {
      return `${value / 1_000}k`;
    }
    return String(value);
  }
  const suffix = model.match(/(?:^|[-_])(\d+(?:\.\d+)?m)(?:$|[-_])/iu)?.[1];
  return suffix?.toLowerCase();
}

function inferDevinReasoningEffort(variant: DevinModelVariantSeed): string | undefined {
  const haystack = `${variant.model} ${variant.label ?? ""}`.toLowerCase().replace(/[_.-]+/gu, " ");
  if (/\b(?:no thinking|none|off)\b/u.test(haystack)) return "none";
  if (/\bminimal\b/u.test(haystack)) return "minimal";
  if (/\blow\b/u.test(haystack)) return "low";
  if (/\bmedium\b/u.test(haystack)) return "medium";
  if (/\bxhigh\b|\bextra high\b/u.test(haystack)) return "xhigh";
  if (/\bhigh\b/u.test(haystack)) return "high";
  if (/\bmax\b/u.test(haystack)) return "max";
  return undefined;
}

function isDevinFastVariant(variant: DevinModelVariantSeed): boolean {
  const haystack = `${variant.model} ${variant.label ?? ""}`.toLowerCase();
  return (
    /\b(?:fast|lightning)\b/u.test(haystack) || /(?:^|[-_])priority(?:$|[-_])/u.test(variant.model)
  );
}

function isDevinThinkingVariant(variant: DevinModelVariantSeed): boolean {
  const haystack = `${variant.model} ${variant.label ?? ""}`.toLowerCase().replace(/[_.-]+/gu, " ");
  return (
    /\bthinking\b/u.test(haystack) &&
    !/\bno thinking\b/u.test(haystack) &&
    inferDevinReasoningEffort(variant) === undefined
  );
}

const DEVIN_EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const DEVIN_EFFORT_ORDER: ReadonlyArray<string> = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

function uniqueStrings(values: ReadonlyArray<string | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const normalized = value?.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

export function mergeDevinModelDescriptors(
  groups: ReadonlyArray<ReadonlyArray<DevinModelDescriptorSeed>>,
): Array<ProviderModelDescriptor> {
  const models: ProviderModelDescriptor[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const model of group) {
      const slug = model.slug.trim();
      const key = slug.toLowerCase();
      if (!slug || seen.has(key)) continue;
      seen.add(key);
      const name = model.name?.trim() || humanizeModelSlug(slug);
      const rawVariants = model.variants ?? [];
      const effortValues = uniqueStrings(rawVariants.map(inferDevinReasoningEffort)).toSorted(
        (left, right) => DEVIN_EFFORT_ORDER.indexOf(left) - DEVIN_EFFORT_ORDER.indexOf(right),
      );
      const rawContextValues = uniqueStrings(
        rawVariants.map((variant) =>
          formatDevinContextWindow(variant.maxContextTokens, variant.model),
        ),
      );
      const contextWindowValues = rawContextValues.length > 1 ? rawContextValues : [];
      const defaultContextWindow =
        contextWindowValues.length > 0
          ? (rawVariants
              .map((variant) => formatDevinContextWindow(variant.maxContextTokens, variant.model))
              .find((value) => value === undefined) ?? contextWindowValues[0])
          : undefined;
      const hasPairingVariants = rawVariants.some((variant) =>
        variant.model.includes("-sidekick-"),
      );
      const hasFastMode = rawVariants.some(isDevinFastVariant);
      const hasThinkingVariant = rawVariants.some(isDevinThinkingVariant);
      const hasPlainThinkingVariant = rawVariants.some(
        (variant) =>
          !isDevinThinkingVariant(variant) && inferDevinReasoningEffort(variant) === undefined,
      );
      const hasThinkingToggle = hasThinkingVariant && hasPlainThinkingVariant;
      const modelVariants = rawVariants.map((variant) => {
        const reasoningEffort = inferDevinReasoningEffort(variant);
        const contextWindow = formatDevinContextWindow(variant.maxContextTokens, variant.model);
        return {
          model: variant.model,
          ...(variant.label ? { label: variant.label } : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...(contextWindowValues.length > 0 && contextWindow ? { contextWindow } : {}),
          ...(hasFastMode ? { fastMode: isDevinFastVariant(variant) } : {}),
          ...(hasThinkingToggle ? { thinking: isDevinThinkingVariant(variant) } : {}),
        };
      });
      const defaultVariant = rawVariants.find(
        (variant) =>
          !isDevinFastVariant(variant) &&
          !isDevinThinkingVariant(variant) &&
          (contextWindowValues.length === 0 ||
            formatDevinContextWindow(variant.maxContextTokens, variant.model) ===
              defaultContextWindow),
      );
      const defaultReasoningEffort =
        inferDevinReasoningEffort(defaultVariant ?? rawVariants[0] ?? { model: "" }) ??
        effortValues[0];
      const contextWindowOptions = contextWindowValues.map((value) =>
        value === defaultContextWindow
          ? { value, label: value.toUpperCase(), isDefault: true as const }
          : { value, label: value.toUpperCase() },
      );
      models.push({
        slug,
        name,
        ...(model.description ? { description: model.description } : {}),
        ...(hasPairingVariants
          ? {
              optionDescriptors: [
                {
                  id: "thought_level",
                  label: "Thinking",
                  type: "select" as const,
                  options: DEVIN_THOUGHT_LEVEL_VALUES.map((value) => ({
                    id: value,
                    label:
                      value === "xhigh"
                        ? "Extra High"
                        : `${value.charAt(0).toUpperCase()}${value.slice(1)}`,
                  })),
                },
                {
                  id: "speed",
                  label: "Speed",
                  type: "select" as const,
                  currentValue: "standard",
                  options: DEVIN_SPEED_VALUES.map((value) => ({
                    id: value,
                    label: value === "ultrafast" ? "Ultrafast" : "Standard",
                    ...(value === "standard" ? { isDefault: true as const } : {}),
                  })),
                },
              ],
            }
          : {}),
        ...(effortValues.length > 0
          ? {
              supportedReasoningEfforts: effortValues.map((value) => ({
                value,
                label: DEVIN_EFFORT_LABELS[value] ?? humanizeModelSlug(value),
              })),
              ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
            }
          : {}),
        ...(hasFastMode ? { supportsFastMode: true } : {}),
        ...(hasThinkingToggle ? { supportsThinkingToggle: true } : {}),
        ...(contextWindowOptions.length > 1
          ? {
              contextWindowOptions,
              ...(defaultContextWindow ? { defaultContextWindow } : {}),
            }
          : {}),
        ...(modelVariants.length > 0 ? { modelVariants } : {}),
      });
    }
  }
  return models;
}

export function buildDevinStaticModelDescriptors(): ReadonlyArray<ProviderModelDescriptor> {
  return MODEL_OPTIONS_BY_PROVIDER.devin.map((modelDefinition) => {
    const caps = getModelCapabilities(PROVIDER, modelDefinition.slug);
    const modelVariants = getDevinStaticModelVariants(modelDefinition.slug);
    return {
      slug: modelDefinition.slug,
      name: modelDefinition.name,
      optionDescriptors: getProviderOptionDescriptors({
        provider: PROVIDER,
        caps,
      }),
      supportsFastMode: caps.supportsFastMode,
      supportsThinkingToggle: caps.supportsThinkingToggle,
      contextWindowOptions: caps.contextWindowOptions,
      supportedReasoningEfforts: caps.reasoningEffortLevels,
      defaultReasoningEffort: caps.reasoningEffortLevels.find((o) => o.isDefault)?.value,
      ...(modelVariants ? { modelVariants } : {}),
    };
  });
}

export function buildDevinPromptMeta(interactionMode: ProviderInteractionMode): {
  readonly mode: "plan" | "agent";
} {
  // Devin ACP reconciles its native Plan tracker from session/prompt `_meta.mode`.
  // This is idempotent, so reconnects cannot invert the provider state when
  // Synara sends the desired mode again.
  return { mode: interactionMode === "plan" ? "plan" : "agent" };
}

function redactDevinDiscoveryError(value: unknown): string {
  const message = value instanceof Error ? value.message : String(value);
  return String(redactAcpLogSecrets(message));
}

function acpToAdapterError(threadId: ThreadId) {
  return (cause: { readonly message: string }) =>
    new ProviderAdapterProcessError({
      provider: PROVIDER,
      threadId,
      detail: cause.message,
      cause,
    });
}

function devinVerbatimCommand(
  text: string | undefined,
  attachments: ReadonlyArray<ChatAttachment> | undefined,
): string | undefined {
  const trimmed = text?.trim();
  return trimmed && !attachments?.length && isVerbatimDevinNativeCommandPrompt(trimmed)
    ? trimmed
    : undefined;
}

function buildDevinPromptParts(input: {
  readonly text: string | undefined;
  readonly attachments: ReadonlyArray<ChatAttachment> | undefined;
  readonly attachmentsDir: string;
  readonly interactionMode: ProviderInteractionMode;
  readonly fileSystem: FileSystem.FileSystem;
}): Effect.Effect<Array<Acp.ContentBlock>, ProviderAdapterRequestError> {
  return Effect.gen(function* () {
    const nativeCommand = devinVerbatimCommand(input.text, input.attachments);
    if (nativeCommand) return [{ type: "text", text: nativeCommand }];

    const promptText = appendFileAttachmentsPromptBlock({
      text: input.text
        ? withAcpPlanModePrompt({
            text: input.text.trim(),
            interactionMode: input.interactionMode,
            promptPrefix: DEVIN_PLAN_MODE_PROMPT_PREFIX,
          })
        : undefined,
      attachments: input.attachments,
      attachmentsDir: input.attachmentsDir,
      include: "all-files",
    });

    const promptParts: Array<Acp.ContentBlock> = [];
    if (promptText?.trim()) {
      promptParts.push({ type: "text", text: promptText });
    }

    promptParts.push(
      ...(yield* loadProviderPromptImageBlocks({
        attachments: input.attachments,
        attachmentsDir: input.attachmentsDir,
        provider: PROVIDER,
        method: "session/prompt",
        readFile: input.fileSystem.readFile,
      })),
    );
    return promptParts;
  });
}

// Devin's ACP process accepts a concrete model UID as its `--model` value, not
// a separate effort/context flag. Both web and server resolve current traits
// through the shared resolver. Concrete variants, selection slugs, and explicit
// config remain candidates; reasoning-effort labels are never used as model
// identifiers.
const DEVIN_LEGACY_SPEED_SUFFIXES = ["ultrafast", "lightning", "priority", "fast"] as const;
const DEVIN_LEGACY_EFFORT_SUFFIXES = [
  "minimal",
  "medium",
  "xhigh",
  "high",
  "low",
  "none",
  "max",
] as const;

function stripDevinLegacyModelUid(uid: string):
  | {
      readonly family: string;
      readonly effort?: string;
      readonly fastMode?: boolean;
      readonly thinking?: boolean;
    }
  | undefined {
  let core = uid.trim().replaceAll(".", "-");
  if (!core) return undefined;
  let fastMode: boolean | undefined;
  let thinking: boolean | undefined;
  let effort: string | undefined;

  for (const suffix of DEVIN_LEGACY_SPEED_SUFFIXES) {
    const tail = `-${suffix}`;
    if (core.endsWith(tail) && core.length > tail.length) {
      core = core.slice(0, -tail.length);
      fastMode = true;
      break;
    }
  }
  if (core.endsWith("-thinking") && core.length > "-thinking".length) {
    core = core.slice(0, -"-thinking".length);
    thinking = true;
  }
  for (const candidate of DEVIN_LEGACY_EFFORT_SUFFIXES) {
    const tail = `-${candidate}`;
    if (core.endsWith(tail) && core.length > tail.length) {
      core = core.slice(0, -tail.length);
      effort = candidate;
      break;
    }
  }
  if (core === uid.trim().replaceAll(".", "-")) return undefined;
  return {
    family: core,
    ...(effort !== undefined ? { effort } : {}),
    ...(fastMode !== undefined ? { fastMode } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
  };
}

function couldShareDevinLiveModelUid(spawnUid: string, persistedUid: string): boolean {
  if (spawnUid.includes("-sidekick-") || persistedUid.includes("-sidekick-")) return false;
  const spawnParts = stripDevinLegacyModelUid(spawnUid);
  const persistedParts = stripDevinLegacyModelUid(persistedUid);
  return (
    (spawnParts?.family ?? spawnUid.replaceAll(".", "-")) ===
      (persistedParts?.family ?? persistedUid.replaceAll(".", "-")) &&
    spawnParts?.fastMode === persistedParts?.fastMode &&
    spawnParts?.thinking === persistedParts?.thinking
  );
}

function liveDevinPairingModel(
  enumValues: ReadonlyArray<string>,
  additionalUids: ReadonlyArray<string> = [],
): ProviderModelDescriptor {
  return {
    slug: "fusion",
    name: "Fusion",
    modelVariants: [...enumValues, ...additionalUids].map((model) => ({ model })),
  };
}

function liveEnumFamilyUid(
  enumValues: ReadonlyArray<string>,
  uidFamily: string,
): string | undefined {
  if (enumValues.includes(uidFamily)) return uidFamily;
  const mediumUid = `${uidFamily}-medium`;
  if (enumValues.includes(mediumUid)) return mediumUid;
  return enumValues
    .filter((value) => value.startsWith(`${uidFamily}-`))
    .sort((left, right) => left.length - right.length)[0];
}

/**
 * Migrates legacy discovery-matrix selections onto Devin's current live model+config
 * axes. The input selection is never mutated: embedded fusion/matrix effort and speed
 * become explicit config-axis values only when the user has not already supplied them.
 */
export function normalizeDevinLiveSessionSelection(input: {
  readonly enumValues: ReadonlyArray<string>;
  readonly selection: { readonly model: string; readonly options?: DevinModelOptions | undefined };
}): { readonly model: string; readonly options?: DevinModelOptions | undefined } {
  const { enumValues, selection } = input;
  const options = selection.options;
  let model = selection.model;
  let modelVariant = trimOrNull(options?.modelVariant);
  let reasoningEffort = trimOrNull(options?.reasoningEffort);
  let thoughtLevel = trimOrNull(options?.thought_level);
  let speed = trimOrNull(options?.speed);
  let fastMode = options?.fastMode;
  let thinking = options?.thinking;

  const inheritLegacyParts = (parts: {
    readonly effort?: string | undefined;
    readonly fastMode?: boolean | undefined;
    readonly thinking?: boolean | undefined;
  }) => {
    if (
      thoughtLevel === null &&
      reasoningEffort === null &&
      parts.effort !== undefined &&
      isDevinThoughtLevel(parts.effort)
    ) {
      reasoningEffort = parts.effort;
    }
    if (speed === null && fastMode === undefined && parts.fastMode === true) {
      fastMode = true;
    }
    if (thinking === undefined && parts.thinking !== undefined) thinking = parts.thinking;
  };

  if (modelVariant?.includes("-sidekick-")) {
    const runtimeModel = liveDevinPairingModel(enumValues, [modelVariant]);
    const pairing = getDevinPairingModel(runtimeModel);
    const raw = pairing?.variants.find((variant) => variant.uid === modelVariant);
    const resolved = pairing && currentDevinPairing(pairing, { modelVariant });
    if (resolved?.explicit && resolved.model !== undefined) modelVariant = resolved.model;
    if (raw && raw.canonical !== true) {
      if (
        thoughtLevel === null &&
        reasoningEffort === null &&
        isDevinThoughtLevel(raw.parts.effort)
      ) {
        reasoningEffort = raw.parts.effort;
      }
      if (speed === null && fastMode === undefined) {
        speed = devinPairingLegacySpeed(raw.parts);
      }
    }
  } else if (modelVariant !== null && !enumValues.includes(modelVariant)) {
    const legacy = stripDevinLegacyModelUid(modelVariant);
    if (legacy) inheritLegacyParts(legacy);
  }

  const uidModel = model.replaceAll(".", "-");
  if (!enumValues.includes(uidModel)) {
    const legacy = stripDevinLegacyModelUid(model);
    if (legacy && liveEnumFamilyUid(enumValues, legacy.family) !== undefined) {
      model = legacy.family;
      inheritLegacyParts(legacy);
    }
  }

  return {
    model,
    ...(options !== undefined ||
    modelVariant !== null ||
    reasoningEffort !== null ||
    thoughtLevel !== null ||
    speed !== null ||
    fastMode !== undefined ||
    thinking !== undefined
      ? {
          options: {
            ...options,
            ...(modelVariant !== null ? { modelVariant } : {}),
            ...(reasoningEffort !== null ? { reasoningEffort } : {}),
            ...(thoughtLevel !== null ? { thought_level: thoughtLevel } : {}),
            ...(speed !== null ? { speed } : {}),
            ...(fastMode !== undefined ? { fastMode } : {}),
            ...(thinking !== undefined ? { thinking } : {}),
          },
        }
      : {}),
  };
}

// The live session's `model` config enum is authoritative for in-session
// switches and it is NOT composable by rule: most families carry exactly one
// entry ('swe-2-1-medium'), some are bare ('glm-5-2'), some bake a tier
// ('swe-2-high'), and reasoning effort is never part of the uid — it lives in
// the separate 'thought_level' axis. Discovery-derived uids like 'swe-2-1-low'
// are spawn-time naming and the enum rejects them.
export function resolveDevinLiveSessionModelUid(input: {
  readonly enumValues: ReadonlyArray<string>;
  readonly selection: { readonly model: string; readonly options?: DevinModelOptions | undefined };
}): string | undefined {
  const { enumValues, selection } = input;
  if (enumValues.length === 0) return undefined;
  const explicitVariant = trimOrNull(selection.options?.modelVariant);
  if (explicitVariant !== null && explicitVariant.includes("-sidekick-")) {
    const canonical = resolveCanonicalDevinPairingVariant(
      liveDevinPairingModel(enumValues, [explicitVariant]),
      explicitVariant,
    );
    // Fusion family fallback is never safe: every value names a different
    // lead+sidekick pair, so an unmigratable pin must fail rather than run the
    // wrong agents.
    return canonical !== undefined && enumValues.includes(canonical) ? canonical : undefined;
  }
  if (explicitVariant !== null && enumValues.includes(explicitVariant)) {
    return explicitVariant;
  }
  // Canonical slugs keep dots in the version position ('swe-2.1',
  // 'gpt-5.6-sol'); enum uids are dash-only ('swe-2-1-medium').
  const uidFamily = selection.model.replaceAll(".", "-");
  const direct = liveEnumFamilyUid(enumValues, uidFamily);
  if (direct !== undefined) return direct;
  const legacy = stripDevinLegacyModelUid(selection.model);
  return legacy ? liveEnumFamilyUid(enumValues, legacy.family) : undefined;
}

export function resolveDevinStartModel<E, R>(input: {
  readonly explicitModel: string | undefined;
  readonly modelSelection:
    | {
        readonly model: string;
        readonly options?: DevinModelOptions | undefined;
      }
    | undefined;
  readonly discoverModels: () => Effect.Effect<ProviderListModelsResult, E, R>;
}): Effect.Effect<string | undefined, E | ProviderAdapterValidationError, R> {
  const modelSelection = input.modelSelection;
  const options = modelSelection?.options;
  const explicitVariant = trimOrNull(options?.modelVariant);
  const normalizedSelection =
    normalizeModelSlug(modelSelection?.model, PROVIDER) ?? modelSelection?.model;
  const traitsNeedResolution =
    trimOrNull(options?.reasoningEffort) !== null ||
    options?.fastMode !== undefined ||
    options?.thinking !== undefined ||
    trimOrNull(options?.contextWindow) !== null ||
    (normalizedSelection === "fusion" && explicitVariant !== null) ||
    (explicitVariant?.includes("-sidekick-") ?? false);
  // A concrete non-Fusion pin already supplies the model UID for the CLI.
  if (explicitVariant !== null && !traitsNeedResolution) return Effect.succeed(explicitVariant);

  const resolveVariant = (runtimeModel?: ProviderModelDescriptor) => {
    const canonicalPairingVariant = resolveCanonicalDevinPairingVariant(
      runtimeModel,
      explicitVariant,
    );
    // A fusion pin is valid only while its canonical ACP model value is still
    // advertised. Legacy matrix pins canonicalize; vanished pins fall through to
    // the family/default instead of being sent to a config enum that rejects them.
    if (
      runtimeModel &&
      explicitVariant !== null &&
      explicitVariant.includes("-sidekick-") &&
      canonicalPairingVariant === undefined
    ) {
      return modelSelection?.model.includes("-sidekick-") ? undefined : modelSelection?.model;
    }
    return resolveDevinModelVariant({
      model: modelSelection?.model,
      modelVariant: canonicalPairingVariant ?? explicitVariant,
      // Sparse selections persist no explicit effort when it matches the
      // default; without the descriptor default the variant gate never opens
      // and the resolver falls through to the bare family id, which the live
      // config enum rejects (only compound '<family>-<effort>' uids are valid).
      // An explicit variant pin is a complete uid, though: injecting trait
      // defaults beside it would filter the pin out of the match set.
      reasoningEffort:
        options?.reasoningEffort ??
        ((canonicalPairingVariant ?? explicitVariant) === null
          ? runtimeModel?.defaultReasoningEffort
          : undefined) ??
        undefined,
      fastMode: options?.fastMode,
      thinking: options?.thinking,
      contextWindow:
        options?.contextWindow ??
        ((canonicalPairingVariant ?? explicitVariant) === null
          ? runtimeModel?.defaultContextWindow
          : undefined) ??
        undefined,
      ...(runtimeModel ? { runtimeModel } : {}),
    });
  };
  const resolve = (runtimeModel?: ProviderModelDescriptor) =>
    resolveVariant(runtimeModel) ?? modelSelection?.model ?? input.explicitModel;
  if (!modelSelection) {
    return Effect.succeed(resolve());
  }

  // Bare canonical family slugs ('swe-2-flash', 'gpt-5.6-sol') are never valid
  // live config-enum values — only compound variant uids are — so even a
  // traitless selection must resolve through discovery to the family default
  // variant. Families that are valid bare ids (glm-5-2, kimi-k2-6) carry no
  // variants in the descriptor and fall through unchanged below.
  return input.discoverModels().pipe(
    Effect.matchEffect({
      // A traitless selection never consulted discovery before; keep it
      // available when the discovery CLI itself fails rather than newly
      // hard-failing turns that used to send.
      onFailure: (error) => (traitsNeedResolution ? Effect.fail(error) : Effect.succeed(resolve())),
      onSuccess: (result) => {
        const runtimeModel = result.models.find((candidate) => {
          const normalizedCandidate =
            normalizeModelSlug(candidate.slug, PROVIDER) ?? candidate.slug;
          return (
            normalizedCandidate === normalizedSelection ||
            candidate.modelVariants?.some((variant) => variant.model === modelSelection.model) ===
              true
          );
        });
        const resolvedModel = resolveVariant(runtimeModel);
        if (resolvedModel !== undefined) {
          return Effect.succeed(resolvedModel);
        }
        if (!traitsNeedResolution) {
          // No trait was requested and the family exposes no mappable variant
          // metadata: bare family ids are valid enum values for exactly those
          // families (glm-5-2, kimi-k2-6), so the selection resolves to itself.
          return Effect.succeed(modelSelection.model);
        }
        return Effect.fail(
          new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "resolveDevinStartModel",
            issue: `Could not resolve the requested traits to a concrete variant for Devin model '${modelSelection.model}'. Refresh models or clear the unsupported trait selection.`,
          }),
        );
      },
    }),
  );
}

// Applies Devin's independent ACP config axes. Unknown or unadvertised values are
// hard failures: silently prompting on the wrong thought level or speed would be
// indistinguishable from a successful selection.
export function applyDevinModelConfigOptions(input: {
  readonly runtime: Pick<AcpSessionRuntimeShape, "getConfigOptions" | "setConfigOption">;
  readonly options: DevinModelOptions | undefined;
  readonly operation: string;
}): Effect.Effect<void, ProviderAdapterValidationError> {
  return Effect.gen(function* () {
    // Legacy and non-fusion selections persist effort as generic
    // 'reasoningEffort'; Devin keeps effort on the thought_level axis, so a
    // valid legacy value is honored through the same axis rather than silently
    // dropped. Explicit thought_level always wins.
    const legacyEffort = trimOrNull(input.options?.reasoningEffort);
    const explicitThoughtLevel =
      trimOrNull(input.options?.thought_level) ??
      (legacyEffort !== null && isDevinThoughtLevel(legacyEffort) ? legacyEffort : null);
    const explicitSpeed =
      trimOrNull(input.options?.speed) ??
      (input.options?.fastMode === true
        ? "ultrafast"
        : input.options?.fastMode === false
          ? "standard"
          : null);
    const desired = [
      ["thought_level", explicitThoughtLevel],
      ["speed", explicitSpeed],
    ].filter((entry): entry is [string, string] => entry[1] !== null);
    if (desired.length === 0) return;

    const configOptions = yield* input.runtime.getConfigOptions.pipe(
      Effect.mapError(
        (error) =>
          new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: input.operation,
            issue: `Devin could not read the live session config options (${error.message}).`,
          }),
      ),
    );
    const writes: Array<[string, string]> = [];
    for (const [category, value] of desired) {
      const option = findSessionConfigSelectOption(configOptions, category);
      if (!option) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: input.operation,
          issue: `Devin does not advertise the '${category}' config option in this session.`,
        });
      }
      const allowedValues = collectSessionConfigOptionValues(option);
      if (!allowedValues.includes(value)) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: input.operation,
          issue: `Devin does not advertise '${value}' for the '${option.id}' config option.`,
        });
      }
      writes.push([option.id.trim(), value]);
    }
    for (const [index, [configId, value]] of writes.entries()) {
      const response = yield* input.runtime.setConfigOption(configId, value).pipe(
        Effect.mapError(
          (error) =>
            new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: input.operation,
              issue: `Devin could not set '${configId}' to '${value}' (${error.message}).`,
            }),
        ),
      );
      // A later write can also change settings that were already applied.
      for (const [appliedId, requested] of writes.slice(0, index + 1)) {
        const reported = findSessionConfigOption(response.configOptions, appliedId);
        if (reported?.type !== "select" || reported.currentValue.trim() !== requested) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: input.operation,
            issue: `Devin did not confirm '${requested}' for the '${appliedId}' config option.`,
          });
        }
      }
    }
  });
}

// Which turn a ToolCallUpdated belongs to. A tool call already mapped to a
// previous turn keeps that provenance even while a newer turn is active, so a
// trailing update resolves the older turn's row in place instead of being
// re-associated with the current turn. The caller applies current-turn failure
// state only when the resolved turn is the active turn, so a reroute can never
// set the active turn's failed-tool detail. Resume replay stays suppressed.
export function resolveDevinToolCallUpdatedTurnId(input: {
  readonly toolCallId: string;
  readonly activeTurnId: TurnId | undefined;
  readonly resumeReplayReady: boolean;
  readonly toolCallTurnIds: ReadonlyMap<string, TurnId>;
}): TurnId | undefined {
  if (input.resumeReplayReady) {
    return undefined;
  }
  const recordedTurnId = input.toolCallTurnIds.get(input.toolCallId);
  if (recordedTurnId !== undefined && recordedTurnId !== input.activeTurnId) {
    return recordedTurnId;
  }
  return input.activeTurnId;
}

// Prunes tool-call provenance to a single keep turn: a trailing ToolCallUpdated
// can lag by at most one turn (the session/update stream is FIFO), so the
// just-settled turn's mappings survive into the next active turn for in-place
// resolution; anything older is dropped (bounded to one turn of tool-call ids).
export function pruneDevinToolCallTurnIds(
  toolCallTurnIds: Map<string, TurnId>,
  keepTurnId: TurnId | undefined,
): void {
  for (const [toolCallId, mappedTurnId] of toolCallTurnIds) {
    if (mappedTurnId !== keepTurnId) {
      toolCallTurnIds.delete(toolCallId);
    }
  }
}

const DEVIN_PERMISSION_PARAMS_PREVIEW_MAX_CHARS = 400;

// What a session-scoped "Always allow" may safely cover. Only the request
// kinds that key cleanly to a specific tool or command are eligible: execute
// keys on the exact command string (Codex remembers nothing and Claude's SDK
// suggestions scope to concrete commands, so this is never broader); other
// kinds key on the provider-reported tool name. Destructive and network
// kinds never get a key — a remembered approval must not extend to them —
// and a request with no identifiable command/tool is never remembered.
function devinSessionApprovalKey(
  permissionRequest: AcpPermissionRequest,
  toolCall: AcpToolCallState | undefined,
): string | undefined {
  const kind = permissionRequest.kind;
  if (kind === "delete" || kind === "move" || kind === "fetch") {
    return undefined;
  }
  const requestKind = canonicalRequestTypeFromAcpKind(kind);
  if (kind === "execute") {
    const command = toolCall?.command;
    return typeof command === "string" && command.trim().length > 0
      ? `${requestKind}:${command.trim()}`
      : undefined;
  }
  const toolName = readDevinPermissionToolName(toolCall);
  return toolName === undefined ? undefined : `${requestKind}:${toolName}`;
}

function readDevinPermissionToolName(toolCall: AcpToolCallState | undefined): string | undefined {
  const dataName = toolCall?.data.toolName;
  if (typeof dataName === "string" && dataName.trim().length > 0) {
    return dataName.trim();
  }
  const rawInput = toolCall?.data.rawInput;
  if (isRecord(rawInput)) {
    for (const key of ["_toolName", "toolName", "tool_name"] as const) {
      const value = rawInput[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
    }
  }
  const permissionRule = toolCall?.metadata?.["cognition.ai/permissionRule"];
  // MCP permission rules are exact tool identities. Exec rules are only the
  // executable (`Exec(python3)`), so they are not a narrow enough cache key or
  // card label here; the provider's own session grant covers that case.
  return typeof permissionRule === "string" &&
    permissionRule.trim().startsWith("mcp__") &&
    permissionRule.trim().length > 0
    ? permissionRule.trim()
    : undefined;
}

// Approval cards read their label from `detail` in the same "name: {args}"
// shape the other adapters use. Devin's request_permission toolCall arrives
// sparse (often only {toolCallId, kind}), so the tracked tool-call state —
// merged at the call site — supplies the tool name and a short argument
// preview instead of the bare "Session <id>" fallback.
export function summarizeDevinPermissionToolCall(toolCall: AcpToolCallState | undefined): {
  readonly detail?: string;
  readonly toolName?: string;
  readonly input?: unknown;
} {
  // The tracked/merged state synthesizes a generic "Tool" presentation title
  // for sparse toolCalls; only a provider-supplied name is a useful label.
  const meaningfulTitle =
    toolCall !== undefined && !isProviderGenericToolTitle(toolCall.title, toolCall.kind)
      ? toolCall.title
      : undefined;
  const toolName = readDevinPermissionToolName(toolCall) ?? meaningfulTitle;
  const meaningfulDetail =
    toolCall !== undefined && !isProviderGenericToolTitle(toolCall.detail, toolCall.kind)
      ? toolCall.detail
      : undefined;
  const rawInput = toolCall?.data.rawInput;
  const toolInput = isRecord(rawInput)
    ? (rawInput.arguments ?? rawInput.input ?? rawInput)
    : rawInput;
  let paramsPreview: string | undefined;
  if (toolInput !== undefined) {
    try {
      paramsPreview = JSON.stringify(toolInput).slice(0, DEVIN_PERMISSION_PARAMS_PREVIEW_MAX_CHARS);
    } catch {
      paramsPreview = undefined;
    }
  }
  const detail =
    toolCall?.command ??
    (toolName !== undefined
      ? paramsPreview !== undefined
        ? `${toolName}: ${paramsPreview}`
        : toolName
      : (meaningfulTitle ?? meaningfulDetail));
  return {
    ...(detail !== undefined ? { detail } : {}),
    ...(toolName !== undefined ? { toolName } : {}),
    ...(toolInput !== undefined ? { input: toolInput } : {}),
  };
}

// Settles the active turn and records it as the last settled turn. Returns
// whether the turn was actually cleared (false when it already settled,
// keeping the call sites idempotent). lastSettledTurnId is what the next
// dispatch prunes tool-call provenance against: clearAcpActiveTurn wipes
// activeTurnId, so the dispatch cannot recover the settled turn from it.
function settleDevinActiveTurn(ctx: DevinSessionContext, turnId: TurnId): boolean {
  const childItems = [...ctx.assistantItemOwners]
    .filter(([, owner]) => owner.parentAgentId)
    .map(([itemId, owner]) =>
      owner.turnId ? scopeDevinRuntimeItemIdForTurn(owner.turnId, itemId) : itemId,
    )
    .filter((itemId) => ctx.activeAssistantItemsWithContent.has(itemId));
  if (!clearAcpActiveTurn(ctx, turnId)) {
    return false;
  }
  for (const itemId of childItems) ctx.activeAssistantItemsWithContent.add(itemId);
  ctx.lastSettledTurnId = turnId;
  clearDevinActiveToolCallIdleState(ctx);
  return true;
}

class DevinRuntimeEventBackPressure extends PubSub.BackPressureStrategy<ProviderRuntimeEvent> {
  override removeUnsafe(deferred: Deferred.Deferred<boolean>): void {
    // The pinned Effect version leaves a stale length and an empty head after filtering.
    const remaining = MutableList.toArray(this.publishers).filter(
      ([, waiter]) => waiter !== deferred,
    );
    MutableList.clear(this.publishers);
    for (const publisher of remaining) MutableList.append(this.publishers, publisher);
  }
}

function resolveDevinCurrentIdleTimeoutMs(
  ctx: Pick<DevinSessionContext, "devinToolCallLifecycleById">,
  timeouts: DevinAdapterTimeouts,
): number {
  for (const lifecycle of ctx.devinToolCallLifecycleById.values()) {
    if (lifecycle === "active") {
      return timeouts.toolIdleMs;
    }
  }
  return timeouts.turnIdleMs;
}

function updateDevinToolCallIdleState(
  ctx: Pick<DevinSessionContext, "devinToolCallLifecycleById">,
  toolCall: AcpToolCallState,
): void {
  const { toolCallId, status } = toolCall;
  if (status === "completed" || status === "failed") {
    ctx.devinToolCallLifecycleById.set(toolCallId, "terminal");
    return;
  }
  if (
    (status === "pending" || status === "inProgress") &&
    ctx.devinToolCallLifecycleById.get(toolCallId) !== "terminal"
  ) {
    ctx.devinToolCallLifecycleById.set(toolCallId, "active");
  }
}

function clearDevinActiveToolCallIdleState(ctx: DevinSessionContext): void {
  ctx.devinToolCallLifecycleById.clear();
}

function rememberDevinNativeModel(ctx: DevinSessionContext, model: string | undefined): void {
  if (model === ctx.activeNativeModel) return;
  ctx.activeNativeModel = model;
  ctx.session = {
    ...ctx.session,
    resumeCursor: {
      schemaVersion: DEVIN_RESUME_VERSION,
      sessionId: ctx.acpSessionId,
      ...(model !== undefined ? { model } : {}),
      ...(ctx.devinStartAgentType !== undefined ? { agentType: ctx.devinStartAgentType } : {}),
    },
  };
}

export function makeDevinAdapter(
  devinSettings: DevinAcpRuntimeSettings = {},
  options?: DevinAdapterLiveOptions,
) {
  const timeouts = options?.timeouts ?? resolveDevinAdapterTimeouts();
  const watchdogIntervalMs = Math.min(5_000, timeouts.turnIdleMs, timeouts.toolIdleMs);
  const wedge = options?.wedgeRecovery ?? resolveDevinWedgeRecoveryOptions();

  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const serverConfig = yield* Effect.service(ServerConfig);
    const createAcpRuntime = options?.makeAcpRuntime ?? makeDevinAcpRuntime;
    const agentGatewayCredentials = Option.getOrUndefined(
      yield* Effect.serviceOption(AgentGatewayCredentials),
    );

    let nativeEventLogger = options?.nativeEventLogger;
    let managedNativeEventLogger: EventNdjsonLogger | undefined;
    if (nativeEventLogger === undefined && options?.nativeEventLogPath !== undefined) {
      managedNativeEventLogger = yield* makeEventNdjsonLogger(options.nativeEventLogPath, {
        stream: "native",
      });
      nativeEventLogger = managedNativeEventLogger;
    }

    const sessions = new Map<ThreadId, DevinSessionContext>();
    // Rolling per-thread budget for automatic wedge recoveries. Lives at the
    // adapter level so the budget survives session restarts (each recovery
    // replaces the session context).
    const wedgeRecoveryAtByThread = new Map<ThreadId, number[]>();
    // Ownership survives the gap where restart has removed the old session.
    const wedgeRecoveries = new Map<
      ThreadId,
      { turnId: TurnId; cancelled: Deferred.Deferred<void> }
    >();
    const cancelWedgeRecovery = (threadId: ThreadId, turnId?: TurnId) =>
      Effect.gen(function* () {
        const recovery = wedgeRecoveries.get(threadId);
        if (!recovery || (turnId !== undefined && recovery.turnId !== turnId)) return false;
        wedgeRecoveries.delete(threadId);
        yield* Deferred.succeed(recovery.cancelled, undefined);
        return true;
      });
    // Recoveries fork here instead of the session scope: a recovery stops the
    // wedged session, and a fiber running inside that session's scope would be
    // interrupted mid-recovery when the scope closes.
    const wedgeRecoveryScope = yield* Scope.make("sequential");
    const commandDiscoveryCache = yield* makeKeyedSingleFlightCache<
      ProviderListCommandsResult,
      ProviderAdapterError | ProviderListCommandsResult
    >({
      maxEntries: DEVIN_DISCOVERY_CACHE_MAX_ENTRIES,
      ttlMs: DEVIN_COMMAND_DISCOVERY_CACHE_MS,
    });
    const commandProbeSlots = yield* Semaphore.make(3);
    const discoverDevinSkills = yield* makeCachedDevinSkillDiscovery();
    const withThreadLock = yield* makeAcpThreadLock();
    const runtimeEventCommits = new WeakMap<ProviderRuntimeEvent, () => void>();
    const runtimeEventPubSub = yield* PubSub.make<ProviderRuntimeEvent>({
      atomicPubSub: () => {
        const buffer = PubSub.makeAtomicBounded<ProviderRuntimeEvent>(
          PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY,
        );
        const publish = buffer.publish.bind(buffer);
        buffer.publish = (event) => {
          if (!publish(event)) return false;
          // Both direct and backpressured publications enter here before readers wake.
          if (event.type === "turn.completed") runtimeEventCommits.get(event)?.();
          return true;
        };
        return buffer;
      },
      strategy: () => new DevinRuntimeEventBackPressure(),
    });

    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const nextEventId = Effect.map(Random.nextUUIDv4, (id) => EventId.makeUnsafe(id));
    const makeEventStamp = () => Effect.all({ eventId: nextEventId, createdAt: nowIso });

    const makeDevinDiscoveryRuntime = (input: {
      readonly binaryPath?: string;
      readonly environment?: Readonly<Record<string, string>>;
      readonly cwd: string;
    }) => {
      const mergedEnvironment = mergeDevinConfiguredEnvironment(
        devinSettings.environment,
        input.environment,
      );
      return createAcpRuntime({
        devinSettings: {
          ...(devinSettings.binaryPath ? { binaryPath: devinSettings.binaryPath } : {}),
          ...(input.binaryPath ? { binaryPath: input.binaryPath } : {}),
          // Discovery is read-only: never start a background daemon for it.
          processModel: "in-process",
          ...(Object.keys(mergedEnvironment).length > 0 ? { environment: mergedEnvironment } : {}),
        },
        childProcessSpawner,
        cwd: input.cwd,
        runtimeMode: "approval-required",
        clientInfo: { name: "Synara Command Discovery", version: "0.0.0" },
      });
    };

    const discoverDevinModelsUncached = (
      binaryPath: string,
      environment?: Readonly<Record<string, string>>,
    ) => {
      const fallbackResult = {
        models: buildDevinStaticModelDescriptors(),
        source: "devin.static",
        cached: false,
      } satisfies ProviderListModelsResult;

      return Effect.gen(function* () {
        let discoveryError: string | undefined;
        const cliModels = yield* Effect.gen(function* () {
          const childEnv = buildDevinCliEnvironment(resolveDevinAcpEnvironment(environment));
          const child = yield* childProcessSpawner.spawn(
            // `in-process` keeps discovery read-only: no background daemon is
            // started as a side effect of listing models.
            makeEffectProcessCommand(
              binaryPath,
              ["models", "list", "--format", "json", "--process-model", "in-process"],
              {
                env: childEnv,
                stdin: "ignore",
              },
            ),
          );
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [
              collectUint8StreamText({ stream: child.stdout, maxBytes: 4 * 1024 * 1024 }),
              collectUint8StreamText({ stream: child.stderr, maxBytes: 8 * 1024 }),
              child.exitCode.pipe(Effect.map(Number)),
            ],
            { concurrency: "unbounded" },
          );
          if (exitCode !== 0) {
            discoveryError = redactDevinDiscoveryError(
              (stderr.truncated ? "" : stderr.text.trim()) ||
                `Devin model discovery failed because '${binaryPath} models list' exited with code ${exitCode}.`,
            );
            return [];
          }
          if (stdout.truncated) {
            discoveryError = "Devin model discovery output exceeded 4 MiB.";
            return [];
          }
          return parseDevinCliModelList(stdout.text);
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              discoveryError = redactDevinDiscoveryError(error);
              return [];
            }),
          ),
        );

        if (cliModels.length === 0 && discoveryError === undefined) {
          discoveryError = `'${binaryPath} models list' returned no models.`;
        }

        const models =
          cliModels.length > 0 ? mergeDevinModelDescriptors([cliModels]) : fallbackResult.models;

        return {
          models,
          source: cliModels.length > 0 ? "devin-cli" : fallbackResult.source,
          cached: false,
          ...(discoveryError !== undefined ? { error: discoveryError } : {}),
        } satisfies ProviderListModelsResult;
      }).pipe(
        Effect.scoped,
        Effect.timeoutOption(DEVIN_MODEL_DISCOVERY_TIMEOUT_MS),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.succeed({
                ...fallbackResult,
                error: `Timed out after ${Math.round(DEVIN_MODEL_DISCOVERY_TIMEOUT_MS / 1000)}s while discovering Devin models via CLI.`,
              } satisfies ProviderListModelsResult),
            onSome: (result) => Effect.succeed(result),
          }),
        ),
      );
    };
    const discoverDevinModels = yield* makeCachedDevinModelDiscovery(discoverDevinModelsUncached);

    const offerRuntimeEvent = (
      lifecycleGeneration: string | undefined,
      event: ProviderRuntimeEvent,
      onAccepted?: () => void,
    ) => {
      const stamped = stampAcpRuntimeEventLifecycleGeneration(event, lifecycleGeneration);
      if (onAccepted === undefined)
        return PubSub.publish(runtimeEventPubSub, stamped).pipe(Effect.asVoid);
      return Effect.suspend(() => {
        runtimeEventCommits.set(stamped, onAccepted);
        return PubSub.publish(runtimeEventPubSub, stamped);
      }).pipe(
        Effect.asVoid,
        Effect.ensuring(Effect.sync(() => runtimeEventCommits.delete(stamped))),
      );
    };

    const logNative = (threadId: ThreadId, method: string, payload: unknown) =>
      Effect.gen(function* () {
        if (!nativeEventLogger) return;
        const observedAt = new Date().toISOString();
        yield* nativeEventLogger.write(
          {
            observedAt,
            event: {
              id: crypto.randomUUID(),
              kind: "notification",
              provider: PROVIDER,
              createdAt: observedAt,
              method,
              threadId,
              payload,
            },
          },
          threadId,
        );
      });

    const emitPlanUpdate = (
      ctx: DevinSessionContext,
      payload: AcpPlanUpdate,
      rawPayload: unknown,
    ) =>
      Effect.gen(function* () {
        if (!acceptAcpPlanUpdate(ctx, payload)) return;
        yield* offerRuntimeEvent(
          ctx.lifecycleGeneration,
          makeAcpPlanUpdatedEvent({
            stamp: yield* makeEventStamp(),
            provider: PROVIDER,
            threadId: ctx.threadId,
            turnId: ctx.activeTurnId,
            payload,
            source: "acp.jsonrpc",
            method: "session/update",
            rawPayload,
          }),
        );
      });

    // Read the plan while the turn still owns the session. Tags are the fallback
    // when the harness file is unchanged, unavailable, or too slow to read.
    const readDevinProposedPlan = (
      ctx: DevinSessionContext,
      turnId: TurnId,
      interactionMode: ProviderInteractionMode | undefined,
    ) =>
      Effect.gen(function* () {
        if (interactionMode !== "plan" || ctx.lastPlanFingerprint !== undefined) return;
        const { activePlanResponseText, planFilePath, turnStartPlanMarkdown } = ctx;
        let planMarkdown: string | undefined;
        let source: "file" | "tags" | undefined;
        let fileReadStatus: string | undefined;
        if (planFilePath !== undefined) {
          const fileResult = yield* readDevinPlanFile(planFilePath).pipe(
            Effect.timeoutOption(DEVIN_PLAN_READ_TIMEOUT_MS),
            Effect.map(Option.getOrUndefined),
          );
          fileReadStatus = fileResult?.status ?? "timed-out";
          if (
            fileResult?.status === "ok" &&
            fileResult.planMarkdown.trim().length > 0 &&
            fileResult.planMarkdown !== turnStartPlanMarkdown
          ) {
            planMarkdown = fileResult.planMarkdown;
            source = "file";
          }
        }
        if (planMarkdown === undefined) {
          const tagged = extractProposedPlanMarkdown(activePlanResponseText);
          if (tagged !== undefined) {
            planMarkdown = tagged;
            source = "tags";
          }
        }
        if (planMarkdown === undefined || source === undefined) {
          yield* Effect.logDebug("devin.acp.plan_detection_none", {
            threadId: ctx.threadId,
            turnId,
            hasPlanFilePath: planFilePath !== undefined,
            fileReadStatus: fileReadStatus ?? null,
            responseTextLength: activePlanResponseText.length,
          });
          return;
        }
        return { planMarkdown, source };
      });

    const devinProviderRefsForAgent = (ctx: DevinSessionContext, agentId: string | undefined) =>
      agentId
        ? {
            providerThreadId: agentId,
            providerParentThreadId: ctx.acpSessionId,
          }
        : undefined;

    const emitDevinSubagentStarted = (
      ctx: DevinSessionContext,
      subagent: DevinSubagentState,
      turnId: TurnId | undefined,
    ) =>
      Effect.gen(function* () {
        const providerRefs = devinProviderRefsForAgent(ctx, subagent.parentAgentId);
        const taskId = RuntimeTaskId.makeUnsafe(subagent.agentId);
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "task.started",
          ...stamp,
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId,
          ...(providerRefs ? { providerRefs } : {}),
          payload: {
            taskId,
            ...(subagent.interactionMode ? { interactionMode: subagent.interactionMode } : {}),
            ...((subagent.task ?? subagent.title)
              ? { description: subagent.task ?? subagent.title }
              : {}),
            taskType: "subagent",
            ...(subagent.profile ? { subagentType: subagent.profile } : {}),
            toolUseId: subagent.toolCallId,
          },
        });
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "task.updated",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId,
          ...(providerRefs ? { providerRefs } : {}),
          payload: {
            taskId,
            ...(subagent.interactionMode ? { interactionMode: subagent.interactionMode } : {}),
            status: "running",
            isBackgrounded: subagent.isBackground,
            toolUseId: subagent.toolCallId,
          },
        });
      });

    const emitDevinSubagentCompleted = (
      ctx: DevinSessionContext,
      subagent: DevinSubagentState,
      status: "completed" | "failed" | "stopped",
      turnId: TurnId | undefined,
      summary?: string,
      reconcilesStop = false,
      awaitingProviderConfirmation = false,
    ) =>
      Effect.gen(function* () {
        const providerRefs = devinProviderRefsForAgent(ctx, subagent.parentAgentId);
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "task.completed",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId,
          ...(providerRefs ? { providerRefs } : {}),
          payload: {
            taskId: RuntimeTaskId.makeUnsafe(subagent.agentId),
            ...(subagent.interactionMode ? { interactionMode: subagent.interactionMode } : {}),
            status,
            toolUseId: subagent.toolCallId,
            ...(summary ? { summary } : {}),
            ...(reconcilesStop ? { reconcilesStop: true } : {}),
            ...(awaitingProviderConfirmation ? { awaitingProviderConfirmation: true } : {}),
          },
        });
      });

    const emitDevinSubagentItemUpdate = (ctx: DevinSessionContext, subagent: DevinSubagentState) =>
      Effect.gen(function* () {
        const toolCall =
          ctx.devinToolCallStateById.get(subagent.toolCallId) ??
          ({
            toolCallId: subagent.toolCallId,
            kind: ACP_SUBAGENT_TOOL_KIND,
            data: {},
          } satisfies AcpToolCallState);
        const turnId = subagent.turnId;
        yield* offerRuntimeEvent(
          ctx.lifecycleGeneration,
          makeAcpToolCallEvent({
            stamp: yield* makeEventStamp(),
            provider: PROVIDER,
            threadId: ctx.threadId,
            turnId,
            toolCall: turnId
              ? scopeDevinToolCallStateForTurn(
                  turnId,
                  asDevinSubagentToolCallState(toolCall, subagent),
                )
              : asDevinSubagentToolCallState(toolCall, subagent),
            providerRefs: devinProviderRefsForAgent(ctx, subagent.parentAgentId),
            rawPayload: {
              source: "synara.devin.subagent-control",
              toolCallId: subagent.toolCallId,
              agentId: subagent.agentId,
              status: subagent.status,
              background: subagent.isBackground,
            },
          }),
        );
      });

    const emitDevinBackgroundShellStarted = (
      ctx: DevinSessionContext,
      shell: DevinBackgroundShellState,
    ) =>
      Effect.gen(function* () {
        const providerRefs = devinProviderRefsForAgent(ctx, shell.parentAgentId);
        const taskId = RuntimeTaskId.makeUnsafe(shell.shellId);
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "task.started",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId: shell.turnId,
          ...(providerRefs ? { providerRefs } : {}),
          payload: {
            taskId,
            ...(shell.command ? { description: shell.command } : {}),
            taskType: "local_bash",
            toolUseId: shell.toolCallId,
          },
        });
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "task.updated",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId: shell.turnId,
          ...(providerRefs ? { providerRefs } : {}),
          payload: {
            taskId,
            status: "running",
            isBackgrounded: true,
            toolUseId: shell.toolCallId,
          },
        });
      });

    const emitDevinBackgroundShellCompleted = (
      ctx: DevinSessionContext,
      shell: DevinBackgroundShellState,
      status: "completed" | "failed" | "stopped",
      summary?: string,
      reconcilesStop = false,
      awaitingProviderConfirmation = false,
    ) =>
      Effect.gen(function* () {
        const providerRefs = devinProviderRefsForAgent(ctx, shell.parentAgentId);
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "task.completed",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId: shell.turnId,
          ...(providerRefs ? { providerRefs } : {}),
          payload: {
            taskId: RuntimeTaskId.makeUnsafe(shell.shellId),
            status,
            toolUseId: shell.toolCallId,
            ...(summary ? { summary } : {}),
            ...(reconcilesStop ? { reconcilesStop: true } : {}),
            ...(awaitingProviderConfirmation ? { awaitingProviderConfirmation: true } : {}),
          },
        });
      });

    const requireSession = (threadId: ThreadId) => {
      const ctx = sessions.get(threadId);
      if (!ctx || ctx.stopped) {
        return Effect.fail(
          new ProviderAdapterSessionNotFoundError({
            provider: PROVIDER,
            threadId,
          }),
        );
      }
      return Effect.succeed(ctx);
    };

    const closeOwnedChildAssistantItems = (
      ctx: DevinSessionContext,
      owners?: ReadonlySet<string>,
    ) =>
      Effect.gen(function* () {
        for (const [itemId, owner] of ctx.assistantItemOwners) {
          if (!owner.parentAgentId || (owners && !owners.has(owner.parentAgentId))) continue;
          const scopedItemId = owner.turnId
            ? scopeDevinRuntimeItemIdForTurn(owner.turnId, itemId)
            : itemId;
          if (!ctx.activeAssistantItemsWithContent.has(scopedItemId)) continue;
          yield* offerRuntimeEvent(
            ctx.lifecycleGeneration,
            makeAcpAssistantItemEvent({
              stamp: yield* makeEventStamp(),
              provider: PROVIDER,
              threadId: ctx.threadId,
              turnId: owner.turnId,
              itemId: scopedItemId,
              lifecycle: "item.completed",
              providerRefs: devinProviderRefsForAgent(ctx, owner.parentAgentId),
            }),
          );
          ctx.activeAssistantItemsWithContent.delete(scopedItemId);
          ctx.assistantItemOwners.delete(itemId);
        }
      });

    const stopSessionInternal = (
      ctx: DevinSessionContext,
      preserveTasksForResume = false,
      exitKind: "graceful" | "error" = "graceful",
    ) =>
      Effect.gen(function* () {
        if (ctx.stopped) return;
        if (exitKind === "error") {
          yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
            type: "runtime.error",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: ctx.threadId,
            ...(ctx.activeTurnId ? { turnId: ctx.activeTurnId } : {}),
            payload: { message: "Devin runtime exited unexpectedly.", class: "transport_error" },
          });
        }
        ctx.stopped = true;
        clearDevinActiveToolCallIdleState(ctx);
        ctx.devinStallWatchDetectedAt = undefined;
        ctx.devinSpawnStalls.clear();
        for (const subagent of ctx.devinSubagents.values()) {
          if (subagent.status !== "running") continue;
          subagent.status = "stopped";
          if (preserveTasksForResume) {
            subagent.locallyStopped = true;
            ctx.pendingTaskReconciliations.set(
              subagent.agentId,
              taskReconciliation(subagent.agentId, subagent),
            );
          }
          yield* emitDevinSubagentCompleted(
            ctx,
            subagent,
            "stopped",
            subagent.turnId,
            undefined,
            false,
            preserveTasksForResume,
          );
          yield* emitDevinSubagentItemUpdate(ctx, subagent);
        }
        for (const shell of ctx.devinBackgroundShells.values()) {
          if (shell.status !== "running") continue;
          shell.status = "stopped";
          if (preserveTasksForResume) {
            shell.locallyStopped = true;
            ctx.pendingTaskReconciliations.set(
              shell.shellId,
              taskReconciliation(shell.shellId, shell),
            );
          }
          yield* emitDevinBackgroundShellCompleted(
            ctx,
            shell,
            "stopped",
            "Devin session stopped",
            false,
            preserveTasksForResume,
          );
        }
        yield* cancelAgentGatewayTurn(ctx.gatewaySessionLease, ctx.activeTurnId);
        ctx.gatewaySessionLease?.release();
        yield* settleAcpPendingApprovalsAsCancelled(ctx.pendingApprovals);
        yield* settleAcpPendingUserInputsAsEmptyAnswers(ctx.pendingUserInputs);
        if (ctx.sessionConfigReady !== undefined) {
          yield* Deferred.succeed(ctx.sessionConfigReady, undefined);
          ctx.sessionConfigReady = undefined;
        }
        if (ctx.resumeReplayReady !== undefined) {
          yield* Deferred.succeed(ctx.resumeReplayReady, undefined);
          ctx.resumeReplayReady = undefined;
          ctx.resumeReplayLastSuppressedAt = undefined;
        }
        yield* closeOwnedChildAssistantItems(ctx);
        if (ctx.notificationFiber) {
          yield* Fiber.interrupt(ctx.notificationFiber);
        }
        yield* Effect.ignore(Scope.close(ctx.scope, Exit.void));
        sessions.delete(ctx.threadId);
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "session.exited",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          payload: {
            exitKind,
            ...(exitKind === "error"
              ? { reason: "Devin runtime exited unexpectedly.", recoverable: true }
              : {}),
          },
        });
      });

    const waitForDevinQueuedTurnEventsDrained = (ctx: DevinSessionContext) =>
      waitForAcpQueuedTurnEventsDrained({
        sessionUpdatesEnqueuedCount: ctx.acp.sessionUpdatesEnqueuedCount,
        sessionUpdatesProcessed: () => ctx.sessionUpdatesProcessed,
        maxWaitMs: DEVIN_TURN_SETTLE_DRAIN_MAX_WAIT_MS,
        pollMs: DEVIN_TURN_SETTLE_DRAIN_POLL_MS,
      });

    const noteSuppressedDevinRuntimeEvent = (
      ctx: DevinSessionContext,
      eventTag: string,
      reason: "resume-replay" | "orphan-turn-event",
    ) =>
      Effect.gen(function* () {
        if (reason === "resume-replay") {
          ctx.resumeReplayLastSuppressedAt = Date.now();
        }
        if (!isDevinAcpDebugEnabled()) {
          return;
        }
        yield* Effect.logInfo("devin.acp.runtime_event_suppressed", {
          threadId: ctx.threadId,
          turnId: ctx.activeTurnId,
          eventTag,
          reason,
        });
      });

    const activeTurnIdForDevinRuntimeEvent = (ctx: DevinSessionContext, eventTag: string) =>
      Effect.gen(function* () {
        if (ctx.resumeReplayReady !== undefined) {
          yield* noteSuppressedDevinRuntimeEvent(ctx, eventTag, "resume-replay");
          return undefined;
        }
        if (ctx.compactingThread) {
          return undefined;
        }
        if (ctx.activeTurnId === undefined) {
          yield* noteSuppressedDevinRuntimeEvent(ctx, eventTag, "orphan-turn-event");
          return undefined;
        }
        return ctx.activeTurnId;
      });

    const emitDevinContextCompactionRuntimeEvent = (
      ctx: DevinSessionContext,
      input: {
        readonly lifecycle: "item.updated" | "item.completed";
        readonly status: "inProgress" | "completed" | "failed";
        readonly title: string;
        readonly detail?: string;
      },
    ) =>
      Effect.gen(function* () {
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: input.lifecycle,
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          itemId: RuntimeItemId.makeUnsafe(`devin-compaction:${ctx.threadId}`),
          payload: {
            itemType: "context_compaction",
            status: input.status,
            title: input.title,
            ...(input.detail ? { detail: input.detail } : {}),
          },
        });
      });

    // Waits until the notification consumer has been quiet briefly so state it
    // records from queued events (e.g. compactionFailedToolDetail) is visible
    // before the compaction outcome is decided. Bounded — a chatty session
    // cannot hold the /compact RPC open past the cap.
    const settleDevinCompactionOutcome = (ctx: DevinSessionContext) =>
      Effect.gen(function* () {
        // First drain events that were already enqueued when the /compact
        // response resolved — a backlogged consumer may not have applied a
        // failed compaction tool update yet, and the quiet window below only
        // covers in-transit stragglers, not the existing backlog.
        yield* waitForDevinQueuedTurnEventsDrained(ctx);
        const startedAt = Date.now();
        while (true) {
          const now = Date.now();
          // Seed the quiet measurement from startedAt: a backlogged consumer
          // may not have bumped lastTurnActivityAt yet, so always wait at
          // least one full quiet interval after the prompt response before
          // deciding the outcome.
          const lastActivityAt = Math.max(ctx.lastTurnActivityAt ?? 0, startedAt);
          if (
            now - lastActivityAt >= DEVIN_COMPACT_OUTCOME_QUIET_MS ||
            now - startedAt >= DEVIN_COMPACT_OUTCOME_MAX_WAIT_MS
          ) {
            return;
          }
          yield* Effect.sleep(50);
        }
      });

    // After a timed-out /compact, hold new prompts until the forked cancel is
    // on the wire (bounded — a fully wedged child never confirms) and the
    // stale update stream has had its quiet window. stdio ordering then
    // guarantees the cancel cannot cancel the new prompt, and stragglers
    // cannot be attributed to the new turn.
    const waitForAbandonedDevinCompaction = (ctx: DevinSessionContext) =>
      Effect.gen(function* () {
        const cancelFiber = ctx.compactionCancelFiber;
        if (cancelFiber !== undefined) {
          yield* Fiber.join(cancelFiber).pipe(
            Effect.ignoreCause(),
            Effect.timeoutOption(DEVIN_COMPACT_CANCEL_WAIT_MS),
          );
          ctx.compactionCancelFiber = undefined;
          // The cancel wait can outlive the quiet window armed at the original
          // compaction timeout; restart it from now so stragglers arriving
          // just after the cancel drains are still held off (and dropped).
          if (ctx.compactionQuietUntil !== undefined) {
            ctx.compactionQuietUntil = Math.max(
              ctx.compactionQuietUntil,
              Date.now() + DEVIN_COMPACT_ABANDON_QUIET_MS,
            );
          }
        }
        const compactionQuietUntil = ctx.compactionQuietUntil;
        if (compactionQuietUntil !== undefined) {
          const waitMs = compactionQuietUntil - Date.now();
          if (waitMs > 0) {
            yield* Effect.sleep(waitMs);
          }
          ctx.compactionQuietUntil = undefined;
        }
      });

    const registerReplayedDevinTasks = (ctx: DevinSessionContext) =>
      Effect.gen(function* () {
        for (const task of [
          ...ctx.devinSubagents.values(),
          ...ctx.devinBackgroundShells.values(),
        ]) {
          if (task.status !== "running") continue;
          const taskId = "agentId" in task ? task.agentId : task.shellId;
          if (ctx.replayRegisteredTaskIds.has(taskId)) continue;
          ctx.replayRegisteredTaskIds.add(taskId);
          yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
            type: "task.updated",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: ctx.threadId,
            turnId: task.turnId,
            providerRefs: devinProviderRefsForAgent(ctx, task.parentAgentId),
            payload: {
              taskId: RuntimeTaskId.makeUnsafe(taskId),
              status: "running",
              reconcilesStop: true,
              isBackgrounded: "agentId" in task ? task.isBackground : true,
              toolUseId: task.toolCallId,
            },
          });
          if ("agentId" in task) yield* emitDevinSubagentItemUpdate(ctx, task);
        }
      });

    // On session/load, Devin can replay old ACP updates after the session is "ready".
    // Keep suppression active until that stream actually goes quiet — clearing it
    // on a fixed timeout lets late historical deltas leak into the first turn as
    // its content. The hard cap only guards against a replay that never settles.
    const settleDevinResumeReplayWhenQuiet = (ctx: DevinSessionContext) =>
      Effect.gen(function* () {
        const ready = ctx.resumeReplayReady;
        if (ready === undefined) {
          return;
        }
        const startedAt = Date.now();
        // The ACP mode read already waited for replay quiet. Keep the time
        // recorded by the consumer so the two quiet windows overlap.
        yield* waitForDevinQueuedTurnEventsDrained(ctx);
        while (ctx.resumeReplayReady !== undefined) {
          const now = Date.now();
          const lastSuppressedAt = ctx.resumeReplayLastSuppressedAt ?? startedAt;
          const quietForMs = now - lastSuppressedAt;
          const elapsedMs = now - startedAt;
          if (
            quietForMs >= DEVIN_RESUME_REPLAY_QUIET_MS ||
            elapsedMs >= DEVIN_RESUME_REPLAY_HARD_TIMEOUT_MS
          ) {
            const timedOut = elapsedMs >= DEVIN_RESUME_REPLAY_HARD_TIMEOUT_MS;
            yield* registerReplayedDevinTasks(ctx);
            ctx.resumeReplayReady = undefined;
            ctx.resumeReplayLastSuppressedAt = undefined;
            if (timedOut) {
              yield* Effect.logWarning("devin.acp.resume_replay_quiet_wait_timeout", {
                threadId: ctx.threadId,
                elapsedMs,
              });
            }
            yield* Deferred.succeed(ready, undefined);
            return;
          }
          yield* Effect.sleep(Math.min(DEVIN_RESUME_REPLAY_QUIET_MS - quietForMs, 50));
        }
        yield* Deferred.succeed(ready, undefined);
      });

    const startSession: DevinAdapterShape["startSession"] = (input) =>
      cancelWedgeRecovery(input.threadId).pipe(Effect.andThen(startDevinSession(input)));

    const startDevinSession = (
      input: Parameters<DevinAdapterShape["startSession"]>[0],
      recoverySession?: DevinSessionContext,
    ): ReturnType<DevinAdapterShape["startSession"]> =>
      withThreadLock(
        input.threadId,
        Effect.gen(function* () {
          if (input.provider !== undefined && input.provider !== PROVIDER) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
            });
          }

          const cwd = resolveAcpSessionCwd({
            inputCwd: input.cwd,
            serverCwd: serverConfig.cwd,
            homeDir: serverConfig.homeDir,
          });
          if (cwd === undefined) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: "cwd is required and no server cwd fallback is available.",
            });
          }

          const devinModelSelection =
            input.modelSelection?.provider === PROVIDER ? input.modelSelection : undefined;
          const providerDevinOptions = readDevinProviderStartOptions(input.providerOptions);
          const configuredEnvironment = mergeDevinConfiguredEnvironment(
            devinSettings.environment,
            providerDevinOptions?.environment,
          );
          const providerEnvironment = resolveDevinAcpEnvironment(
            Object.keys(configuredEnvironment).length > 0 ? configuredEnvironment : undefined,
          );

          const resume = parseDevinResumeCursor(input.resumeCursor);
          const existing = sessions.get(input.threadId);
          // Recheck under the lock: a user turn may start while recovery waits.
          if (
            recoverySession !== undefined &&
            (existing !== recoverySession ||
              existing.stopped ||
              existing.activeTurnId !== undefined ||
              existing.turnStarting)
          ) {
            return yield* Effect.interrupt;
          }
          const preserveTasksForResume =
            existing !== undefined && resume?.sessionId === existing.acpSessionId;
          if (existing && !existing.stopped) {
            yield* stopSessionInternal(existing, preserveTasksForResume);
          }

          const pendingApprovals = new Map<ApprovalRequestId, PendingApproval>();
          const pendingUserInputs = new Map<ApprovalRequestId, PendingUserInput>();
          const sessionScope = yield* Scope.make("sequential");
          let sessionScopeTransferred = false;

          const gatewaySessionLease = acquireAgentGatewaySessionLease(
            agentGatewayCredentials,
            input.threadId,
            PROVIDER,
            input,
          );

          yield* Effect.addFinalizer(() =>
            sessionScopeTransferred ? Effect.void : Scope.close(sessionScope, Exit.void),
          );
          yield* Effect.addFinalizer(() =>
            sessionScopeTransferred || !gatewaySessionLease
              ? Effect.void
              : Effect.sync(gatewaySessionLease.release),
          );

          let ctx!: DevinSessionContext;
          const resumeSessionId = resume?.sessionId;
          const acpNativeLoggers = makeAcpNativeLoggers({
            nativeEventLogger,
            provider: PROVIDER,
            threadId: input.threadId,
          });
          const acpRuntimeLoggers = makeAcpDebugLoggers({
            base: acpNativeLoggers,
            enabled: isDevinAcpDebugEnabled(),
            provider: PROVIDER,
            marker: DEVIN_ACP_TRANSPORT_DEBUG_MARKER,
            payloadLimit: DEVIN_ACP_LOG_PAYLOAD_LIMIT,
            shouldMirrorIncomingRaw: (payload) => payload.includes("devinShell"),
          });
          const discoveryBinaryPath = resolveDevinBinaryPath(
            providerDevinOptions?.binaryPath?.trim() || devinSettings.binaryPath,
            { env: providerEnvironment },
          );
          // Cloud ignores the local spawn model. Its live ACP catalog resolves
          // the selection on the first turn, without first running local discovery.
          const effectiveModel =
            providerDevinOptions?.execution === "cloud"
              ? undefined
              : yield* resolveDevinStartModel({
                  explicitModel: devinSettings.model,
                  modelSelection: devinModelSelection,
                  discoverModels: () =>
                    discoverDevinModels(discoveryBinaryPath, {
                      ...(input.providerInstanceId ? { instanceId: input.providerInstanceId } : {}),
                      ...(Object.keys(configuredEnvironment).length > 0
                        ? { environment: configuredEnvironment }
                        : {}),
                    }),
                });
          const resumeAgentType =
            providerDevinOptions?.execution === "cloud" ? undefined : resume?.agentType;
          const agentType = recoverySession
            ? recoverySession.devinStartAgentType
            : (resumeAgentType ??
              devinModelSelection?.options?.agentType ??
              providerDevinOptions?.agentType);
          const effectiveDevinSettings: DevinAcpRuntimeSettings = {
            ...(devinSettings.binaryPath !== undefined
              ? { binaryPath: devinSettings.binaryPath }
              : {}),
            ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
            ...(providerDevinOptions?.binaryPath !== undefined
              ? { binaryPath: providerDevinOptions.binaryPath }
              : {}),
            ...(Object.keys(configuredEnvironment).length > 0
              ? { environment: configuredEnvironment }
              : {}),
            ...(providerDevinOptions?.execution !== undefined
              ? { execution: providerDevinOptions.execution }
              : {}),
            ...(providerDevinOptions?.processModel !== undefined
              ? { processModel: providerDevinOptions.processModel }
              : {}),
            ...(agentType !== undefined ? { agentType } : {}),
            ...(providerDevinOptions?.sandbox !== undefined
              ? { sandbox: providerDevinOptions.sandbox }
              : devinSettings.sandbox !== undefined
                ? { sandbox: devinSettings.sandbox }
                : {}),
            ...(providerDevinOptions?.refusalFallback !== undefined
              ? { refusalFallback: providerDevinOptions.refusalFallback }
              : {}),
            ...(providerDevinOptions?.verbosity !== undefined
              ? { verbosity: providerDevinOptions.verbosity }
              : {}),
          };

          const spawnConfigIssue = validateDevinAcpSpawnConfig(effectiveDevinSettings);
          if (spawnConfigIssue !== undefined) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "session/start",
              issue: spawnConfigIssue,
            });
          }
          const additionalDirectories =
            effectiveDevinSettings.execution === "cloud" ? undefined : input.additionalDirectories;

          // Spawn discovery and the live ACP enum use different UIDs. Check the
          // native enum when a local cursor could be an alias for the selection.
          // Cloud ignores --model and applies selections through the live enum.
          const localModelMismatch =
            effectiveDevinSettings.execution !== "cloud" &&
            resume !== undefined &&
            effectiveModel !== undefined &&
            resume.model !== effectiveModel
              ? {
                  sessionId: resume.sessionId,
                  persistedUid: resume.model,
                  spawnUid: effectiveModel,
                }
              : undefined;
          const rejectResumeModelMismatch = (mismatch: NonNullable<typeof localModelMismatch>) =>
            new ProviderAdapterProcessError({
              provider: PROVIDER,
              threadId: input.threadId,
              detail: `Devin session '${mismatch.sessionId}' runs on ${mismatch.persistedUid ? `model '${mismatch.persistedUid}'` : "an unrecorded model"}, not '${mismatch.spawnUid}'.`,
              reason: "resume-state-unavailable",
            });
          if (
            localModelMismatch !== undefined &&
            (devinModelSelection === undefined ||
              localModelMismatch.persistedUid === undefined ||
              !couldShareDevinLiveModelUid(
                localModelMismatch.spawnUid,
                localModelMismatch.persistedUid,
              ))
          ) {
            return yield* rejectResumeModelMismatch(localModelMismatch);
          }

          yield* Effect.logInfo("devin.acp.start", {
            marker: DEVIN_ACP_TRANSPORT_DEBUG_MARKER,
            debugEnv: DEVIN_ACP_DEBUG_ENV,
            threadId: input.threadId,
            cwd,
            resume: resumeSessionId !== undefined,
            model: effectiveDevinSettings.model,
            requestedModel: devinModelSelection?.model,
            modelVariant: devinModelSelection?.options?.modelVariant,
            reasoningEffort: devinModelSelection?.options?.reasoningEffort,
            apiKeyConfigured: hasDevinApiKeyEnv(providerEnvironment),
            alwaysApprove: input.runtimeMode === "full-access",
            binaryPath: effectiveDevinSettings.binaryPath ?? "devin",
          });

          // Wedge detection tap on the child's mirrored stderr log stream.
          // Runs before ctx is assigned (startup logs arrive early), so every
          // access guards on the binding. Startup-time lines carry no active
          // turn and are recorded nowhere.
          const onChildStderrLine = (line: string) => {
            if (line.includes(DEVIN_STALL_WATCH_LOG_PATTERN)) {
              if (ctx?.activeTurnId !== undefined && ctx.devinStallWatchDetectedAt === undefined) {
                ctx.devinStallWatchDetectedAt = Date.now();
              }
              return;
            }
            const spawnStart = DEVIN_SPAWN_START_LOG_PATTERN.exec(line);
            if (spawnStart) {
              if (ctx?.activeTurnId !== undefined) {
                ctx.devinSpawnStalls.set(spawnStart[1]!, Date.now());
              }
              return;
            }
            const spawnReady = DEVIN_SPAWN_READY_LOG_PATTERN.exec(line);
            if (spawnReady) {
              ctx?.devinSpawnStalls.delete(spawnReady[1]!);
            }
          };

          const acp = yield* createAcpRuntime({
            assistantItemScope: (metadata) => readDevinSubagentContext(metadata)?.parentAgentId,
            loadReplayPolicy: { retainToolState: true },
            devinSettings: effectiveDevinSettings,
            childProcessSpawner,
            cwd,
            ...(additionalDirectories !== undefined ? { additionalDirectories } : {}),
            runtimeMode: input.runtimeMode,
            clientInfo: { name: "Synara", version: "0.0.0" },
            // Devin Desktop persists sessions at creation so native /share and
            // later resume/open flows have a durable session record. Without
            // this opt-in a locally spawned ACP session can remain ephemeral
            // and produce a share link with nothing behind it.
            ...(effectiveDevinSettings.execution !== "cloud"
              ? { newSessionMeta: { "cognition.ai/persistOnCreate": true } }
              : {}),
            clientCapabilities: {
              elicitation: { form: {} },
              _meta: {
                "cognition.ai/subagentSupport": true,
                "cognition.ai/subagentControl": true,
                // Opts the session into SWE-grep fast-context retrieval: without
                // this client capability the agent falls back to plain grep even
                // though the CLI ships the fast-context subagent. Verified live
                // against CLI 3000.15.14 (see docs/devin-acp-capabilities.md).
                "cognition.ai/fastContext": true,
                // Ask Devin for structured context/session-stat updates when
                // available so the composer meter can render a breakdown instead
                // of scraping slash-command text. Unknown metadata is ignored by
                // older CLIs.
                "cognition.ai/contextUsage": true,
                "cognition.ai/sessionStats": true,
              },
            },
            ...(resumeSessionId ? { resumeSessionId } : {}),
            // Keep Devin's native config and login paths intact, including APPDATA on Windows.
            ...(gatewaySessionLease && agentGatewayCredentials
              ? {
                  buildMcpServers: (initializeResult: Acp.InitializeResponse) =>
                    buildAcpSynaraMcpServers({
                      connection: gatewaySessionLease.connection,
                      initializeResult,
                      stdioProxy: agentGatewayCredentials.stdioProxy,
                    }),
                }
              : {}),
            onChildStderrLine,
            ...acpRuntimeLoggers,
          }).pipe(
            Effect.provideService(Scope.Scope, sessionScope),
            Effect.mapError(acpToAdapterError(input.threadId)),
          );

          yield* startAgentGatewaySessionLeaseExitWatcher(gatewaySessionLease, acp.awaitExit);

          const started = yield* Effect.gen(function* () {
            yield* acp.handleRequestPermission((params) =>
              Effect.gen(function* () {
                yield* logNative(input.threadId, "session/request_permission", params);

                const parsedRequest = parsePermissionRequest(params);
                // Devin's request_permission toolCall arrives sparse (usually
                // only {toolCallId, kind}); merge the tracked session/update
                // state so policy matching and the approval card can see the
                // tool name and its arguments.
                const trackedToolCall = ctx?.devinToolCallStateById.get(params.toolCall.toolCallId);
                // A sparse request must keep the tracked shell classification
                // so the coordinator's MCP auto-approval cannot cover execution.
                const permissionRequest: AcpPermissionRequest =
                  trackedToolCall?.kind === "execute"
                    ? { ...parsedRequest, kind: "execute" }
                    : parsedRequest;
                const toolCall =
                  permissionRequest.toolCall === undefined
                    ? trackedToolCall
                    : mergeToolCallState(trackedToolCall, permissionRequest.toolCall);
                const toolCallRawInput = isRecord(toolCall?.data.rawInput)
                  ? toolCall.data.rawInput
                  : params.toolCall.rawInput;

                // Sparse permission metadata must not erase a tracked child's
                // policy. Explicit identities must agree; ambiguity fails closed.
                let ownerAgentId = ctx?.devinToolCallOwners.get(params.toolCall.toolCallId);
                if (ownerAgentId === null) return { outcome: { outcome: "cancelled" as const } };
                for (const metadata of [
                  trackedToolCall?.metadata,
                  params._meta,
                  params.toolCall._meta,
                ]) {
                  if (!metadata || !Object.hasOwn(metadata, DEVIN_SUBAGENT_CONTEXT_META)) continue;
                  const context = readDevinSubagentContext(metadata);
                  if (
                    !context ||
                    (ownerAgentId !== undefined && ownerAgentId !== context.parentAgentId)
                  ) {
                    ctx?.devinToolCallOwners.set(params.toolCall.toolCallId, null);
                    return { outcome: { outcome: "cancelled" as const } };
                  }
                  ownerAgentId = context.parentAgentId;
                }
                if (ownerAgentId !== undefined) {
                  ctx?.devinToolCallOwners.set(params.toolCall.toolCallId, ownerAgentId);
                }
                const owner = ownerAgentId ? ctx?.devinSubagents.get(ownerAgentId) : undefined;
                // Event delivery can keep the turn active after its ACP prompt has ended.
                const activeRoot = ctx?.activePromptResolved ? undefined : ctx;
                const requestTurnId = ownerAgentId ? owner?.turnId : activeRoot?.activeTurnId;
                const requestInteractionMode = ownerAgentId
                  ? owner?.status === "running"
                    ? owner.interactionMode
                    : undefined
                  : activeRoot?.activeInteractionMode;
                const policyOutcome = resolveAcpPermissionPolicy({
                  runtimeMode: input.runtimeMode,
                  interactionMode:
                    requestInteractionMode === "ask" ? "plan" : requestInteractionMode,
                  options: params.options,
                  computerControlEnabled: ctx?.enableComputerControl === true,
                  activeTurn: ownerAgentId
                    ? owner?.status === "running" && requestInteractionMode !== undefined
                    : requestTurnId !== undefined,
                  autoApproveSynaraTools: input.autoApproveSynaraTools === true,
                  gatewaySessionActive: gatewaySessionLease !== undefined,
                  toolCall: {
                    kind: permissionRequest.kind,
                    rawInput: toolCallRawInput,
                    metadata: params.toolCall._meta ?? params._meta,
                  },
                });
                if (policyOutcome !== undefined) {
                  return { outcome: policyOutcome };
                }

                // "Always allow this session" sticks to the exact request it
                // covered — same kind AND same command/tool — never the whole
                // request kind.
                const sessionApprovalKey = devinSessionApprovalKey(permissionRequest, toolCall);
                if (
                  sessionApprovalKey !== undefined &&
                  input.runtimeMode !== "auto" &&
                  ctx?.devinSessionApprovedRequestKeys.has(sessionApprovalKey)
                ) {
                  const sessionAllowOptionId = selectAcpPermissionOptionId(
                    "acceptForSession",
                    params.options,
                  );
                  if (sessionAllowOptionId !== undefined) {
                    return {
                      outcome: {
                        outcome: "selected" as const,
                        optionId: sessionAllowOptionId,
                      },
                    };
                  }
                }

                const toolSummary = summarizeDevinPermissionToolCall(toolCall);
                // parsePermissionRequest's own detail can carry the same
                // synthesized "Tool" label; only a real provider detail counts
                // before the session-name fallback.
                const permissionDetail =
                  permissionRequest.detail !== undefined &&
                  !isProviderGenericToolTitle(permissionRequest.detail, permissionRequest.kind)
                    ? permissionRequest.detail
                    : undefined;
                const requestId = ApprovalRequestId.makeUnsafe(crypto.randomUUID());
                const runtimeRequestId = RuntimeRequestId.makeUnsafe(requestId);
                const decision = yield* Deferred.make<ProviderApprovalDecision>();
                pendingApprovals.set(requestId, {
                  decision,
                  ownerAgentId,
                  kind: permissionRequest.kind,
                });

                yield* offerRuntimeEvent(
                  input.lifecycleGeneration,
                  makeAcpRequestOpenedEvent({
                    stamp: yield* makeEventStamp(),
                    provider: PROVIDER,
                    threadId: input.threadId,
                    turnId: requestTurnId,
                    providerRefs: ctx ? devinProviderRefsForAgent(ctx, ownerAgentId) : undefined,
                    requestId: runtimeRequestId,
                    permissionRequest,
                    detail:
                      toolSummary.detail ??
                      permissionDetail ??
                      (typeof params.sessionId === "string"
                        ? `Session ${params.sessionId}`
                        : JSON.stringify(params).slice(0, 2000)),
                    args: {
                      ...params,
                      ...(toolSummary.toolName !== undefined
                        ? { toolName: toolSummary.toolName }
                        : {}),
                      ...(toolSummary.input !== undefined ? { input: toolSummary.input } : {}),
                    },
                    source: "acp.jsonrpc",
                    method: "session/request_permission",
                    rawPayload: params,
                  }),
                );

                const resolved = yield* Deferred.await(decision);
                pendingApprovals.delete(requestId);

                if (
                  resolved === "acceptForSession" &&
                  input.runtimeMode !== "auto" &&
                  sessionApprovalKey !== undefined
                ) {
                  ctx?.devinSessionApprovedRequestKeys.add(sessionApprovalKey);
                }

                yield* offerRuntimeEvent(
                  input.lifecycleGeneration,
                  makeAcpRequestResolvedEvent({
                    stamp: yield* makeEventStamp(),
                    provider: PROVIDER,
                    threadId: input.threadId,
                    turnId: requestTurnId,
                    providerRefs: ctx ? devinProviderRefsForAgent(ctx, ownerAgentId) : undefined,
                    requestId: runtimeRequestId,
                    permissionRequest,
                    decision: resolved,
                  }),
                );

                if (resolved === "cancel") {
                  return { outcome: { outcome: "cancelled" } as const };
                }

                const selectedOptionId = selectAcpPermissionOptionId(resolved, params.options);
                return selectedOptionId === undefined
                  ? { outcome: { outcome: "cancelled" } as const }
                  : {
                      outcome: {
                        outcome: "selected" as const,
                        optionId: selectedOptionId,
                      },
                    };
              }),
            );

            yield* acp.handleElicitation((params) =>
              Effect.gen(function* () {
                yield* logNative(input.threadId, "session/elicitation", params);

                if (!isFormElicitationRequest(params)) {
                  return {
                    action: "decline",
                  } satisfies Acp.CreateElicitationResponse;
                }

                const ownerAgentId = readDevinSubagentContext(
                  params._meta ?? undefined,
                )?.parentAgentId;
                const owner = ownerAgentId ? ctx?.devinSubagents.get(ownerAgentId) : undefined;
                if (ownerAgentId && owner?.status !== "running")
                  return { action: "decline" } satisfies Acp.CreateElicitationResponse;
                const activeRoot = ctx?.activePromptResolved ? undefined : ctx;
                const requestTurnId = ownerAgentId ? owner?.turnId : activeRoot?.activeTurnId;
                const questions = elicitationQuestionsFromRequest(params);
                const requestId = ApprovalRequestId.makeUnsafe(crypto.randomUUID());
                const runtimeRequestId = RuntimeRequestId.makeUnsafe(requestId);
                const answers = yield* Deferred.make<ProviderUserInputAnswers>();
                pendingUserInputs.set(requestId, { answers, ownerAgentId });

                yield* offerRuntimeEvent(input.lifecycleGeneration, {
                  type: "user-input.requested",
                  ...(yield* makeEventStamp()),
                  provider: PROVIDER,
                  threadId: input.threadId,
                  turnId: requestTurnId,
                  ...(ctx && ownerAgentId
                    ? { providerRefs: devinProviderRefsForAgent(ctx, ownerAgentId) }
                    : {}),
                  requestId: runtimeRequestId,
                  payload: { questions },
                  raw: {
                    source: "acp.jsonrpc",
                    method: "session/elicitation",
                    payload: params,
                  },
                });

                const resolved = yield* Deferred.await(answers);
                pendingUserInputs.delete(requestId);

                yield* offerRuntimeEvent(input.lifecycleGeneration, {
                  type: "user-input.resolved",
                  ...(yield* makeEventStamp()),
                  provider: PROVIDER,
                  threadId: input.threadId,
                  turnId: requestTurnId,
                  ...(ctx && ownerAgentId
                    ? { providerRefs: devinProviderRefsForAgent(ctx, ownerAgentId) }
                    : {}),
                  requestId: runtimeRequestId,
                  payload: { answers: resolved },
                  raw: {
                    source: "acp.jsonrpc",
                    method: "session/elicitation",
                    payload: params,
                  },
                });

                return elicitationResponseFromAnswers(params, resolved);
              }).pipe(
                Effect.catch(() =>
                  Effect.succeed({
                    action: "decline",
                  } as Acp.CreateElicitationResponse),
                ),
              ),
            );

            return yield* acp.start().pipe(
              Effect.catch((cause) =>
                Effect.gen(function* () {
                  if (isAcpStartupTimeoutError(cause)) {
                    // No prompt has been submitted. Only declare rejection after
                    // the scoped ACP finalizer proves its process tree stopped.
                    // A cleanup defect must propagate as an uncertain delivery.
                    yield* Scope.close(sessionScope, Exit.void);
                    return yield* new ProviderAdapterProcessError({
                      provider: PROVIDER,
                      threadId: input.threadId,
                      detail: cause.message,
                      reason: "startup-failed",
                      cause,
                    });
                  }
                  return yield* resumeSessionId !== undefined &&
                  cause instanceof AcpRequestError &&
                  (cause.errorMessage.trim().toLowerCase() === "failed to load session data" ||
                    (isRecord(cause.data) &&
                      cause.data["cognition.ai/errorKind"] === "session_not_found"))
                    ? new ProviderAdapterProcessError({
                        provider: PROVIDER,
                        threadId: input.threadId,
                        detail: cause.message,
                        reason: "resume-state-unavailable",
                        cause,
                      })
                    : acpToAdapterError(input.threadId)(cause);
                }),
              ),
            );
          });

          const confirmedModelForSelection = (liveModel: Acp.SessionConfigOption | undefined) => {
            if (liveModel?.type !== "select" || devinModelSelection === undefined) return undefined;
            const enumValues = collectSessionConfigOptionValues(liveModel);
            const selection = normalizeDevinLiveSessionSelection({
              enumValues,
              selection: devinModelSelection,
            });
            const model = resolveDevinLiveSessionModelUid({ enumValues, selection });
            return model === liveModel.currentValue ? model : undefined;
          };

          if (localModelMismatch !== undefined && devinModelSelection !== undefined) {
            const configOptions = yield* acp.getConfigOptions.pipe(
              Effect.mapError(acpToAdapterError(input.threadId)),
            );
            const liveModel = findSessionConfigSelectOption(configOptions, "model");
            if (
              localModelMismatch.persistedUid === undefined ||
              confirmedModelForSelection(liveModel) !== localModelMismatch.persistedUid
            ) {
              return yield* rejectResumeModelMismatch(localModelMismatch);
            }
          }

          const setupModel = findSessionConfigSelectOption(
            started.sessionSetupResult.configOptions,
            "model",
          );
          const confirmedAlias =
            resumeSessionId === undefined &&
            effectiveDevinSettings.execution !== "cloud" &&
            effectiveModel !== undefined &&
            setupModel?.type === "select" &&
            setupModel.currentValue !== effectiveModel &&
            couldShareDevinLiveModelUid(effectiveModel, setupModel.currentValue)
              ? confirmedModelForSelection(setupModel)
              : undefined;
          const resumeReplayReady =
            resumeSessionId !== undefined ? yield* Deferred.make<void>() : undefined;
          const nativeModel =
            effectiveDevinSettings.execution === "cloud" && setupModel !== undefined
              ? (trimOrNull(setupModel.currentValue) ?? undefined)
              : started.sessionId === resumeSessionId
                ? resume?.model
                : (confirmedAlias ?? effectiveModel);
          const sessionConfigReady = yield* Deferred.make<void>();
          const now = yield* nowIso;
          const localAgentType =
            effectiveDevinSettings.execution === "cloud" ? undefined : agentType;
          const session: ProviderSession = {
            provider: PROVIDER,
            ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
            status: "ready",
            runtimeMode: input.runtimeMode,
            cwd,
            // Keep the logical family slug in the session projection. The
            // concrete variant is a process-start detail; reporting it here
            // would make the reactor compare the family slug to the variant
            // UID and restart Devin on every subsequent turn.
            model: devinModelSelection?.model ?? effectiveDevinSettings.model,
            threadId: input.threadId,
            resumeCursor: {
              schemaVersion: DEVIN_RESUME_VERSION,
              sessionId: started.sessionId,
              // The model this native session actually runs on, so a later
              // restart can tell whether reloading it would honor `--model`.
              ...(nativeModel !== undefined ? { model: nativeModel } : {}),
              ...(localAgentType !== undefined ? { agentType: localAgentType } : {}),
            },
            ...(devinSupportsMidTurnPrompts(started.initializeResult)
              ? { supportsNativeTurnSteering: true }
              : {}),
            createdAt: now,
            updatedAt: now,
          };

          ctx = {
            enableComputerControl: input.enableComputerControl === true,
            threadId: input.threadId,
            acpSessionId: started.sessionId,
            lifecycleGeneration: input.lifecycleGeneration,
            session,
            scope: sessionScope,
            acp,
            notificationFiber: undefined,
            pendingApprovals,
            pendingUserInputs,
            turns: [],
            activeInteractionMode: undefined,
            activeTurnId: undefined,
            activeTurnHadAssistantContent: false,
            activeNativeGoalCompletion: undefined,
            activeAssistantItemsWithContent: new Set(),
            assistantItemOwners: new Map(),
            replayRegisteredTaskIds: new Set(),
            activeTurnFailedToolDetail: undefined,
            activePromptFiber: undefined,
            activePromptResolved: false,
            lastSettledTurnId: undefined,
            lastPlanFingerprint: undefined,
            turnStartPlanMarkdown: undefined,
            planFilePath: readDevinPlanFilePathFromSessionMeta(started.sessionSetupResult._meta),
            activePlanResponseText: "",
            activeNativeModel: nativeModel,
            execution: effectiveDevinSettings.execution ?? "local",
            discoveryBinaryPath,
            discoveryEnvironment: configuredEnvironment,
            activeSteerRequests: 0,
            permissionMode: providerDevinOptions?.permissionMode,
            lastTurnActivityAt: undefined,
            turnToolCallIds: new Map(),
            turnInteractionModes: new Map(),
            devinToolCallStateById: new Map(),
            devinToolCallOwners: new Map(),
            devinToolCallLifecycleById: new Map(),
            devinSubagents: new Map(),
            devinSubagentIdByToolCallId: new Map(),
            devinBackgroundShells: new Map(),
            pendingTaskReconciliations: new Map([
              ...(input.pendingTaskReconciliations ?? []).map(
                (task) => [task.taskId, task] as const,
              ),
              ...(preserveTasksForResume && existing ? existing.pendingTaskReconciliations : []),
            ]),
            devinSessionApprovedRequestKeys: new Set(),
            devinStallWatchDetectedAt: undefined,
            devinSpawnStalls: new Map(),
            devinWedgeRecoveryAttemptedFor: undefined,
            devinWedgeRecoveryInFlight: false,
            devinModelSelection,
            devinStartAgentType: localAgentType,
            devinStartProviderOptions: input.providerOptions,
            additionalDirectories,
            sessionUpdatesProcessed: 0,
            sessionConfigReady,
            resumeReplayReady,
            resumeReplayLastSuppressedAt: resumeReplayReady !== undefined ? Date.now() : undefined,
            turnStarting: false,
            pendingTurnInterrupted: false,
            compactingThread: false,
            compactionFailedToolDetail: undefined,
            compactionQuietUntil: undefined,
            compactionCancelFiber: undefined,
            latestSessionCostUsd: undefined,
            contextProbe: undefined,
            latestTurnUsage: undefined,
            stopped: false,
            gatewaySessionLease,
          };

          yield* forkDevinWedgeSupervisor(ctx);

          const nf = yield* Stream.runDrain(
            Stream.mapEffect(acp.getEvents(), (event) =>
              Effect.gen(function* () {
                // Only genuine turn-progress events keep the idle watchdog at
                // bay; mode/config/usage heartbeats must not mask a hung turn.
                if (event._tag !== "ToolCallUpdated" && isAcpTurnProgressEventTag(event._tag)) {
                  ctx.lastTurnActivityAt = Date.now();
                  ctx.devinStallWatchDetectedAt = undefined;
                  // A wedged create_session emits no ACP events, so progress
                  // proves any recorded spawn stall is a failed (not hung)
                  // spawn; drop it before its timeout can misfire later.
                  ctx.devinSpawnStalls.clear();
                }
                switch (event._tag) {
                  case "ModeChanged":
                    return;
                  case "SessionInfoUpdated": {
                    if (ctx.activeTurnId === undefined) return;
                    const goal = event.metadata["cognition.ai/goal"];
                    if (!isRecord(goal)) return;
                    if (goal.status === "complete" && typeof goal.objective === "string") {
                      const objective = goal.objective.trim();
                      if (objective.length > 0 && objective.length <= THREAD_GOAL_MAX_CHARS) {
                        ctx.activeNativeGoalCompletion = objective;
                      }
                    } else if (goal.status === "running" || goal.status === "cleared") {
                      ctx.activeNativeGoalCompletion = undefined;
                    }
                    return;
                  }

                  case "AssistantItemStarted":
                    {
                      const activeTurnId = yield* activeTurnIdForDevinRuntimeEvent(ctx, event._tag);
                      if (activeTurnId === undefined) {
                        return;
                      }
                      // Content deltas open the visible message; empty starts only add noise.
                    }
                    return;

                  case "AssistantItemCompleted":
                    {
                      const owner = ctx.assistantItemOwners.get(event.itemId);
                      const activeTurnId = owner
                        ? owner.turnId
                        : yield* activeTurnIdForDevinRuntimeEvent(ctx, event._tag);
                      if (activeTurnId === undefined && !owner) {
                        return;
                      }
                      const scopedItemId = activeTurnId
                        ? scopeDevinRuntimeItemIdForTurn(activeTurnId, event.itemId)
                        : event.itemId;
                      if (!ctx.activeAssistantItemsWithContent.has(scopedItemId)) {
                        if (isDevinAcpDebugEnabled()) {
                          yield* Effect.logInfo("devin.acp.empty_assistant_item_suppressed", {
                            threadId: ctx.threadId,
                            turnId: activeTurnId,
                            itemId: scopedItemId,
                          });
                        }
                        return;
                      }
                      ctx.activeAssistantItemsWithContent.delete(scopedItemId);
                      ctx.assistantItemOwners.delete(event.itemId);
                      yield* offerRuntimeEvent(
                        input.lifecycleGeneration,
                        makeAcpAssistantItemEvent({
                          stamp: yield* makeEventStamp(),
                          provider: PROVIDER,
                          threadId: ctx.threadId,
                          turnId: activeTurnId,
                          itemId: scopedItemId,
                          lifecycle: "item.completed",
                          providerRefs: devinProviderRefsForAgent(ctx, owner?.parentAgentId),
                        }),
                      );
                    }
                    return;

                  case "PlanUpdated":
                    {
                      const activeTurnId = yield* activeTurnIdForDevinRuntimeEvent(ctx, event._tag);
                      if (activeTurnId === undefined) {
                        return;
                      }
                      yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                      yield* emitPlanUpdate(ctx, event.payload, event.rawPayload);
                    }
                    return;

                  case "ToolCallUpdated":
                    {
                      const metadata = event.toolCall.metadata;
                      if (metadata && Object.hasOwn(metadata, DEVIN_SUBAGENT_CONTEXT_META)) {
                        const declaredOwner = readDevinSubagentContext(metadata)?.parentAgentId;
                        const knownOwner = ctx.devinToolCallOwners.get(event.toolCall.toolCallId);
                        ctx.devinToolCallOwners.set(
                          event.toolCall.toolCallId,
                          declaredOwner === undefined ||
                            knownOwner === null ||
                            (knownOwner !== undefined && knownOwner !== declaredOwner)
                            ? null
                            : declaredOwner,
                        );
                      }
                      // Always merge first: a later request_permission for this
                      // tool call may carry a sparse toolCall and relies on the
                      // tracked state for its approval-card label.
                      let toolCall = mergeToolCallState(
                        ctx.devinToolCallStateById.get(event.toolCall.toolCallId),
                        event.toolCall,
                      );
                      if (ctx.compactingThread) {
                        ctx.devinToolCallStateById.set(event.toolCall.toolCallId, toolCall);
                        const failedToolDetail = readAcpFailedToolDetail(event.toolCall);
                        if (failedToolDetail !== undefined) {
                          ctx.compactionFailedToolDetail = failedToolDetail;
                        }
                        return;
                      }
                      if (ctx.resumeReplayReady !== undefined || event.replayed) {
                        ctx.devinToolCallStateById.set(event.toolCall.toolCallId, toolCall);
                        // Rebuild native control state from session/load replay,
                        // while suppressing all historical UI lifecycle events.
                        const replaySubagentContext = readDevinSubagentContext(toolCall.metadata);
                        const replayStart = readDevinSubagentStart(
                          toolCall,
                          replaySubagentContext?.parentAgentId,
                          ctx.activeTurnId,
                        );
                        if (replayStart) {
                          const previous = ctx.devinSubagents.get(replayStart.agentId);
                          let subagent: DevinSubagentState = previous
                            ? {
                                ...previous,
                                ...replayStart,
                                turnId: previous.turnId ?? replayStart.turnId,
                                ...((previous.parentAgentId ?? replayStart.parentAgentId)
                                  ? {
                                      parentAgentId:
                                        previous.parentAgentId ?? replayStart.parentAgentId,
                                    }
                                  : {}),
                                isBackground: previous.isBackground || replayStart.isBackground,
                                status: previous.status,
                              }
                            : replayStart;
                          subagent = restoreTaskCorrelation(ctx, subagent.agentId, subagent);
                          subagent.interactionMode ??= subagent.turnId
                            ? ctx.turnInteractionModes.get(subagent.turnId)
                            : undefined;
                          ctx.devinSubagents.set(subagent.agentId, subagent);
                          ctx.devinSubagentIdByToolCallId.set(
                            subagent.toolCallId,
                            subagent.agentId,
                          );
                        }
                        const replayCompletion = readDevinSubagentCompletion(toolCall);
                        if (replayCompletion) {
                          const knownId = ctx.devinSubagentIdByToolCallId.get(
                            event.toolCall.toolCallId,
                          );
                          const previous =
                            ctx.devinSubagents.get(replayCompletion.agentId) ??
                            (knownId ? ctx.devinSubagents.get(knownId) : undefined);
                          let subagent: DevinSubagentState = previous ?? {
                            agentId: replayCompletion.agentId,
                            toolCallId: event.toolCall.toolCallId,
                            turnId: ctx.activeTurnId,
                            ...(replaySubagentContext?.parentAgentId
                              ? { parentAgentId: replaySubagentContext.parentAgentId }
                              : {}),
                            isBackground: false,
                            status: "running",
                          };
                          subagent = restoreTaskCorrelation(ctx, subagent.agentId, subagent);
                          if (subagent.status === "running") {
                            subagent.status = replayCompletion.success ? "completed" : "failed";
                            if (replayCompletion.summary)
                              subagent.summary = replayCompletion.summary;
                            // Only replay a correction when Synara persisted
                            // evidence that it stopped this task before the
                            // process restarted. Ordinary replay is silent.
                            if (ctx.pendingTaskReconciliations.delete(subagent.agentId)) {
                              yield* emitDevinSubagentCompleted(
                                ctx,
                                subagent,
                                subagent.status,
                                subagent.turnId,
                                replayCompletion.summary,
                                true,
                              );
                              yield* emitDevinSubagentItemUpdate(ctx, subagent);
                            }
                          }
                          subagent.interactionMode ??= subagent.turnId
                            ? ctx.turnInteractionModes.get(subagent.turnId)
                            : undefined;
                          ctx.devinSubagents.set(subagent.agentId, subagent);
                          ctx.devinSubagentIdByToolCallId.set(
                            subagent.toolCallId,
                            subagent.agentId,
                          );
                        }
                        const replayShell = readDevinBackgroundShellUpdate(toolCall);
                        if (replayShell) {
                          let shell = ctx.devinBackgroundShells.get(replayShell.shellId);
                          if (!shell) {
                            shell = {
                              shellId: replayShell.shellId,
                              toolCallId: event.toolCall.toolCallId,
                              ...(replaySubagentContext?.parentAgentId
                                ? { parentAgentId: replaySubagentContext.parentAgentId }
                                : {}),
                              ...(replayShell.command ? { command: replayShell.command } : {}),
                              turnId: ctx.activeTurnId,
                              status: "running",
                            };
                          } else if (replayShell.command && !shell.command) {
                            shell = { ...shell, command: replayShell.command };
                          }
                          shell = restoreTaskCorrelation(ctx, shell.shellId, shell);
                          if (
                            typeof replayShell.exitCode === "number" &&
                            shell.status === "running"
                          ) {
                            shell.status = replayShell.exitCode === 0 ? "completed" : "failed";
                            // Resume replay is normally silent. Emit one
                            // corrective completion only for a locally
                            // stopped task recorded by the reactor.
                            if (ctx.pendingTaskReconciliations.delete(shell.shellId)) {
                              yield* emitDevinBackgroundShellCompleted(
                                ctx,
                                shell,
                                shell.status,
                                replayShell.exitCode === 0
                                  ? undefined
                                  : `Exited with code ${replayShell.exitCode}`,
                                true,
                              );
                            }
                          }
                          ctx.devinBackgroundShells.set(shell.shellId, shell);
                        }
                        yield* noteSuppressedDevinRuntimeEvent(ctx, event._tag, "resume-replay");
                        if (ctx.resumeReplayReady === undefined) {
                          yield* registerReplayedDevinTasks(ctx);
                        }
                        return;
                      }
                      const subagentContext = readDevinSubagentContext(toolCall.metadata);
                      const parent = subagentContext?.parentAgentId
                        ? ctx.devinSubagents.get(subagentContext.parentAgentId)
                        : undefined;
                      const toolCallTurnId = ctx.turnToolCallIds.has(event.toolCall.toolCallId)
                        ? ctx.turnToolCallIds.get(event.toolCall.toolCallId)
                        : parent
                          ? parent.turnId
                          : resolveDevinToolCallUpdatedTurnId({
                              toolCallId: event.toolCall.toolCallId,
                              activeTurnId: ctx.activeTurnId,
                              resumeReplayReady: false,
                              toolCallTurnIds: ctx.turnToolCallIds,
                            });
                      const startedSubagent = readDevinSubagentStart(
                        toolCall,
                        subagentContext?.parentAgentId,
                        toolCallTurnId,
                      );
                      if (startedSubagent) {
                        const previous = ctx.devinSubagents.get(startedSubagent.agentId);
                        let subagent = previous
                          ? {
                              ...previous,
                              ...startedSubagent,
                              turnId: previous.turnId,
                              toolCallId: previous.toolCallId,
                              parentAgentId: previous.parentAgentId,
                              // Devin's background transition is one-way for a
                              // running agent. Sparse/replayed start metadata
                              // must not undo the user's background action.
                              isBackground: previous.isBackground || startedSubagent.isBackground,
                              ...(previous.locallyStopped || startedSubagent.locallyStopped
                                ? { locallyStopped: true }
                                : {}),
                              status: previous.status,
                            }
                          : startedSubagent;
                        subagent = restoreTaskCorrelation(ctx, subagent.agentId, subagent);
                        subagent.interactionMode ??= subagent.turnId
                          ? ctx.turnInteractionModes.get(subagent.turnId)
                          : undefined;
                        ctx.devinSubagents.set(subagent.agentId, subagent);
                        ctx.devinSubagentIdByToolCallId.set(subagent.toolCallId, subagent.agentId);
                        if (previous === undefined) {
                          yield* emitDevinSubagentStarted(ctx, subagent, subagent.turnId);
                        }
                      }

                      const completion = readDevinSubagentCompletion(toolCall);
                      if (completion) {
                        const knownId = ctx.devinSubagentIdByToolCallId.get(
                          event.toolCall.toolCallId,
                        );
                        const existingSubagent =
                          ctx.devinSubagents.get(completion.agentId) ??
                          (knownId ? ctx.devinSubagents.get(knownId) : undefined);
                        let subagent: DevinSubagentState = existingSubagent ?? {
                          agentId: completion.agentId,
                          toolCallId: event.toolCall.toolCallId,
                          turnId: toolCallTurnId,
                          ...(subagentContext?.parentAgentId
                            ? { parentAgentId: subagentContext.parentAgentId }
                            : {}),
                          isBackground: false,
                          status: "running" as const,
                        };
                        subagent = restoreTaskCorrelation(ctx, subagent.agentId, subagent);
                        subagent.interactionMode ??= subagent.turnId
                          ? ctx.turnInteractionModes.get(subagent.turnId)
                          : undefined;
                        ctx.devinSubagents.set(subagent.agentId, subagent);
                        ctx.devinSubagentIdByToolCallId.set(subagent.toolCallId, subagent.agentId);
                        if (
                          existingSubagent === undefined &&
                          !ctx.pendingTaskReconciliations.has(subagent.agentId)
                        ) {
                          yield* emitDevinSubagentStarted(ctx, subagent, subagent.turnId);
                        }
                        if (
                          subagent.status === "running" ||
                          subagent.locallyStopped ||
                          ctx.pendingTaskReconciliations.has(subagent.agentId)
                        ) {
                          const locallyStopped = subagent.locallyStopped === true;
                          const awaitingConfirmation = ctx.pendingTaskReconciliations.delete(
                            subagent.agentId,
                          );
                          const reconcilesStop = locallyStopped || awaitingConfirmation;
                          subagent.status = completion.success ? "completed" : "failed";
                          subagent.locallyStopped = false;
                          if (completion.summary) subagent.summary = completion.summary;
                          yield* emitDevinSubagentCompleted(
                            ctx,
                            subagent,
                            subagent.status,
                            subagent.turnId,
                            completion.summary,
                            reconcilesStop,
                          );
                          if (reconcilesStop) yield* emitDevinSubagentItemUpdate(ctx, subagent);
                        }
                      }

                      const shellUpdate = readDevinBackgroundShellUpdate(toolCall);
                      // Devin may send the exit code as a sparse follow-up long
                      // after the original tool-call snapshot has been pruned.
                      // The tracked shell keeps the durable correlation key.
                      let shell = shellUpdate
                        ? ctx.devinBackgroundShells.get(shellUpdate.shellId)
                        : undefined;
                      shell ??= [...ctx.devinBackgroundShells.values()].find(
                        (candidate) => candidate.toolCallId === event.toolCall.toolCallId,
                      );
                      if (shellUpdate && !shell) {
                        shell = {
                          shellId: shellUpdate.shellId,
                          toolCallId: event.toolCall.toolCallId,
                          ...(subagentContext?.parentAgentId
                            ? { parentAgentId: subagentContext.parentAgentId }
                            : {}),
                          ...(shellUpdate.command ? { command: shellUpdate.command } : {}),
                          turnId: toolCallTurnId,
                          status: "running",
                        };
                        shell = restoreTaskCorrelation(ctx, shell.shellId, shell);
                        ctx.devinBackgroundShells.set(shell.shellId, shell);
                        if (!ctx.pendingTaskReconciliations.has(shell.shellId))
                          yield* emitDevinBackgroundShellStarted(ctx, shell);
                      } else if (shell && shellUpdate?.command && !shell.command) {
                        shell = { ...shell, command: shellUpdate.command };
                        ctx.devinBackgroundShells.set(shell.shellId, shell);
                      }
                      const exitCode =
                        shellUpdate?.exitCode ??
                        readDevinBackgroundShellExitCode(toolCall.metadata);
                      // A null exit code is an unknown/running state in Devin's
                      // metadata. Only a numeric exit code settles the task.
                      if (
                        shell &&
                        typeof exitCode === "number" &&
                        (shell.status === "running" ||
                          shell.locallyStopped ||
                          ctx.pendingTaskReconciliations.has(shell.shellId))
                      ) {
                        const locallyStopped = shell.locallyStopped === true;
                        const awaitingConfirmation = ctx.pendingTaskReconciliations.delete(
                          shell.shellId,
                        );
                        const reconcilesStop = locallyStopped || awaitingConfirmation;
                        shell.status = exitCode === 0 ? "completed" : "failed";
                        shell.locallyStopped = false;
                        yield* emitDevinBackgroundShellCompleted(
                          ctx,
                          shell,
                          shell.status,
                          exitCode === 0 ? undefined : `Exited with code ${exitCode}`,
                          reconcilesStop,
                        );
                      }

                      const subagentId =
                        ctx.devinSubagentIdByToolCallId.get(event.toolCall.toolCallId) ??
                        completion?.agentId;
                      const trackedSubagent = subagentId
                        ? ctx.devinSubagents.get(subagentId)
                        : undefined;
                      if (trackedSubagent) {
                        toolCall = asDevinSubagentToolCallState(toolCall, trackedSubagent);
                      }
                      ctx.devinToolCallStateById.set(event.toolCall.toolCallId, toolCall);
                      // A tool call already mapped to an older turn keeps that
                      // provenance even while a newer turn is active: emit under
                      // the recorded turn so its row resolves in place, and never
                      // let a trailing update mutate the current turn's failure
                      // state. Resume replay stays suppressed like every other
                      // event.
                      // Native task records outlive the one-turn tool-call
                      // map. A sparse late update still belongs to that task's
                      // original turn and parent, including nested tasks.
                      const recordedTurnId = trackedSubagent
                        ? trackedSubagent.turnId
                        : shell
                          ? shell.turnId
                          : toolCallTurnId;
                      const providerParentAgentId = trackedSubagent
                        ? trackedSubagent.parentAgentId
                        : shell
                          ? shell.parentAgentId
                          : subagentContext?.parentAgentId;
                      if (
                        parent ||
                        ((trackedSubagent || shell || recordedTurnId !== undefined) &&
                          recordedTurnId !== ctx.activeTurnId)
                      ) {
                        yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                        yield* offerRuntimeEvent(
                          input.lifecycleGeneration,
                          makeAcpToolCallEvent({
                            stamp: yield* makeEventStamp(),
                            provider: PROVIDER,
                            threadId: ctx.threadId,
                            turnId: recordedTurnId,
                            toolCall: recordedTurnId
                              ? scopeDevinToolCallStateForTurn(recordedTurnId, toolCall)
                              : toolCall,
                            providerRefs: devinProviderRefsForAgent(ctx, providerParentAgentId),
                            rawPayload: event.rawPayload,
                          }),
                        );
                        return;
                      }
                      const activeTurnId = yield* activeTurnIdForDevinRuntimeEvent(ctx, event._tag);
                      if (activeTurnId === undefined) {
                        return;
                      }
                      ctx.lastTurnActivityAt = Date.now();
                      ctx.devinStallWatchDetectedAt = undefined;
                      ctx.devinSpawnStalls.clear();
                      updateDevinToolCallIdleState(ctx, toolCall);
                      ctx.turnToolCallIds.set(toolCall.toolCallId, activeTurnId);
                      yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                      const failedToolDetail = readAcpFailedToolDetail(toolCall);
                      if (failedToolDetail !== undefined) {
                        ctx.activeTurnFailedToolDetail = failedToolDetail;
                      }
                      yield* offerRuntimeEvent(
                        input.lifecycleGeneration,
                        makeAcpToolCallEvent({
                          stamp: yield* makeEventStamp(),
                          provider: PROVIDER,
                          threadId: ctx.threadId,
                          turnId: activeTurnId,
                          toolCall: scopeDevinToolCallStateForTurn(activeTurnId, toolCall),
                          providerRefs: devinProviderRefsForAgent(ctx, providerParentAgentId),
                          rawPayload: event.rawPayload,
                        }),
                      );
                    }
                    return;

                  case "ContentDelta":
                    {
                      const subagentContext = readDevinSubagentContext(event.metadata);
                      if (ctx.contextProbe !== undefined && !subagentContext?.parentAgentId) {
                        const usage = parseDevinContextUsageMeta(event.metadata);
                        if (usage !== undefined) {
                          ctx.contextProbe.usage = { ...ctx.contextProbe.usage, ...usage };
                        }
                        return;
                      }
                      const parent = subagentContext?.parentAgentId
                        ? ctx.devinSubagents.get(subagentContext.parentAgentId)
                        : undefined;
                      const activeTurnId = parent
                        ? parent.turnId
                        : yield* activeTurnIdForDevinRuntimeEvent(ctx, event._tag);
                      if (activeTurnId === undefined && !parent) {
                        return;
                      }
                      yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                      const scopedItemId = event.itemId
                        ? activeTurnId
                          ? scopeDevinRuntimeItemIdForTurn(activeTurnId, event.itemId)
                          : event.itemId
                        : undefined;
                      if (isRenderableDevinAssistantDelta(event)) {
                        if (!parent) ctx.activeTurnHadAssistantContent = true;
                        if (
                          !parent &&
                          ctx.activeInteractionMode === "plan" &&
                          ctx.activePlanResponseText.length < DEVIN_PLAN_RESPONSE_TEXT_CAP
                        ) {
                          ctx.activePlanResponseText += event.text;
                        }
                        if (scopedItemId !== undefined) {
                          ctx.activeAssistantItemsWithContent.add(scopedItemId);
                          ctx.assistantItemOwners.set(event.itemId ?? scopedItemId, {
                            turnId: activeTurnId,
                            parentAgentId: subagentContext?.parentAgentId,
                          });
                        }
                      }
                      yield* offerRuntimeEvent(
                        input.lifecycleGeneration,
                        makeAcpContentDeltaEvent({
                          stamp: yield* makeEventStamp(),
                          provider: PROVIDER,
                          threadId: ctx.threadId,
                          turnId: activeTurnId,
                          ...(scopedItemId ? { itemId: scopedItemId } : {}),
                          text: event.text,
                          ...(event.streamKind ? { streamKind: event.streamKind } : {}),
                          providerRefs: devinProviderRefsForAgent(
                            ctx,
                            subagentContext?.parentAgentId,
                          ),
                          rawPayload: event.rawPayload,
                        }),
                      );
                    }
                    return;

                  case "UsageUpdated":
                    {
                      const activeTurnId = yield* activeTurnIdForDevinRuntimeEvent(ctx, event._tag);
                      if (activeTurnId === undefined) {
                        return;
                      }
                      ctx.latestTurnUsage = event.usage;
                      yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                      recordAcpSessionCost(ctx, event.cost);
                      yield* offerRuntimeEvent(
                        input.lifecycleGeneration,
                        makeAcpTokenUsageEvent({
                          stamp: yield* makeEventStamp(),
                          provider: PROVIDER,
                          threadId: ctx.threadId,
                          turnId: activeTurnId,
                          usage: event.usage,
                          method: "session/update",
                          rawPayload: event.rawPayload,
                        }),
                      );
                    }
                    return;
                }
              }).pipe(
                // Bump the processed count only after the handler fully ran, so
                // waitForDevinQueuedTurnEventsDrained cannot observe an event as
                // consumed while its state updates are still being applied.
                Effect.ensuring(
                  Effect.sync(() => {
                    ctx.sessionUpdatesProcessed += 1;
                    options?.onSessionUpdateProcessed?.();
                  }),
                ),
              ),
            ),
            // The drain's lifetime is the session's, not the caller's: forking it as
            // a child of the fiber that called startSession kills it as soon as that
            // fiber returns, silently dropping every session/update.
          ).pipe(Effect.forkIn(sessionScope));

          ctx.notificationFiber = nf;
          sessions.set(input.threadId, ctx);
          sessionScopeTransferred = true;

          // Startup finalization runs after the consumer fork so replay emitted
          // while it is in flight keeps draining. The session is already registered,
          // and the start-scope finalizer no longer owns the session scope, so any failure
          // OR interruption of the remaining startup steps must tear the session
          // down explicitly instead of leaking a live child.
          yield* Effect.gen(function* () {
            yield* applyDevinSessionConfiguration({
              runtime: acp,
              runtimeMode: input.runtimeMode,
              interactionMode: undefined,
              permissionMode: providerDevinOptions?.permissionMode,
            });
            // Startup configuration has settled; turns gated on this deferred
            // can now prompt. Devin model options are process-start settings.
            yield* Deferred.succeed(sessionConfigReady, undefined);
            ctx.sessionConfigReady = undefined;

            if (resumeReplayReady !== undefined) {
              // Settle the replay in the background: suppression stays active until
              // the stream is genuinely quiet, while startup only blocks briefly so
              // a long replay cannot hold session startup hostage. sendTurn and
              // compactThread await the deferred, so the first turn stays gated
              // until the replay has actually finished.
              yield* settleDevinResumeReplayWhenQuiet(ctx).pipe(Effect.forkIn(ctx.scope));
              yield* Deferred.await(resumeReplayReady).pipe(
                Effect.timeoutOption(DEVIN_RESUME_REPLAY_MAX_WAIT_MS),
              );
            }

            if (resumeSessionId === undefined) {
              for (const task of ctx.pendingTaskReconciliations.values()) {
                yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
                  type: "task.completed",
                  ...(yield* makeEventStamp()),
                  provider: PROVIDER,
                  threadId: ctx.threadId,
                  turnId: task.turnId,
                  providerRefs: devinProviderRefsForAgent(ctx, task.parentAgentId),
                  payload: {
                    taskId: task.taskId,
                    status: "failed",
                    reconcilesStop: true,
                    ...(task.toolUseId ? { toolUseId: task.toolUseId } : {}),
                    summary:
                      "The prior Devin session could not be resumed; this task cannot be tracked or controlled.",
                  },
                });
              }
              ctx.pendingTaskReconciliations.clear();
            }
            yield* registerReplayedDevinTasks(ctx);
            yield* offerRuntimeEvent(input.lifecycleGeneration, {
              type: "session.started",
              ...(yield* makeEventStamp()),
              provider: PROVIDER,
              threadId: input.threadId,
              payload: { resume: started.initializeResult },
            });
            yield* offerRuntimeEvent(input.lifecycleGeneration, {
              type: "session.state.changed",
              ...(yield* makeEventStamp()),
              provider: PROVIDER,
              threadId: input.threadId,
              payload: { state: "ready", reason: "Devin ACP session ready" },
            });
            yield* offerRuntimeEvent(input.lifecycleGeneration, {
              type: "thread.started",
              ...(yield* makeEventStamp()),
              provider: PROVIDER,
              threadId: input.threadId,
              payload: { providerThreadId: started.sessionId },
            });
          }).pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit) ? Effect.void : Effect.ignore(stopSessionInternal(ctx)),
            ),
          );

          yield* acp.awaitExit.pipe(
            Effect.andThen(
              Effect.suspend(() =>
                ctx.stopped ? Effect.void : stopSessionInternal(ctx, true, "error"),
              ),
            ),
            Effect.forkIn(wedgeRecoveryScope),
          );
          return session;
        }).pipe(Effect.scoped),
      );

    // Idle-progress watchdog escape hatch: force-fail a turn whose devin child
    // is alive but has gone completely silent. Mirrors the prompt-fiber
    // onFailure branch and stays idempotent via settleDevinActiveTurn, so it is
    // a no-op if the turn settled normally first (whichever fires first wins).
    const failDevinTurnAsTimedOut = (ctx: DevinSessionContext, turnId: TurnId, idleMs: number) =>
      Effect.gen(function* () {
        const promptFiber = ctx.activePromptFiber;
        if (ctx.activeTurnId !== turnId || ctx.activePromptResolved) {
          return;
        }
        yield* cancelAgentGatewayTurn(ctx.gatewaySessionLease, turnId);
        if (ctx.activePromptResolved || !settleDevinActiveTurn(ctx, turnId)) {
          return;
        }
        const completedCost = finalizeAcpActiveTurnCost(ctx);
        const idleSeconds = Math.round(idleMs / 1000);
        const detail = `Devin stopped responding (no activity for ${idleSeconds}s); the turn was timed out.`;
        ctx.turns.push({
          id: turnId,
          items: [{ prompt: turnId, timedOut: true, idleMs }],
        });
        ctx.session = {
          ...ctx.session,
          status: "error",
          updatedAt: yield* nowIso,
          lastError: detail,
        };
        yield* Effect.logWarning("devin.acp.turn_idle_timeout", {
          threadId: ctx.threadId,
          turnId,
          idleMs,
        });
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "turn.completed",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId,
          payload: {
            state: "failed",
            stopReason: null,
            errorMessage: detail,
            ...completedCost,
          },
        });
        // Best-effort: tell the child to abandon the turn, then unwind the
        // pending prompt fiber (its onInterrupt no-ops, the turn is cleared).
        // The cancel is forked, not awaited — this path only runs because the
        // child went silent, and a hung session/cancel must not block the
        // prompt-fiber interrupt or leak the watchdog fiber.
        yield* Effect.ignore(ctx.acp.cancel).pipe(Effect.forkIn(ctx.scope));
        if (promptFiber) {
          yield* Fiber.interrupt(promptFiber);
        }
      });

    // Auto-recovery for a wedged (alive-but-silent) child: settle the stuck
    // turn as cancelled, restart the session from its resume cursor, and
    // dispatch a continuation prompt — the interrupt -> resend flow that was
    // previously manual. Bounded per turn and per thread; once the budget is
    // exhausted the supervisor fails the turn instead. Every destructive step
    // re-validates against live adapter state first: a user stop, interrupt,
    // or fresh turn that lands mid-recovery always wins.
    const recoverDevinWedgedTurn = (ctx: DevinSessionContext, signal: DevinWedgeSignal) =>
      Effect.gen(function* () {
        const turnId = ctx.activeTurnId;
        // The wedged turn must still be the active one on the registered
        // session; a settled or replaced turn means the child recovered (or the
        // user acted) and this recovery is obsolete.
        const stillOwnsTurn = () =>
          !ctx.stopped &&
          !ctx.activePromptResolved &&
          sessions.get(ctx.threadId) === ctx &&
          ctx.activeTurnId === turnId;
        if (turnId === undefined || !stillOwnsTurn()) return;
        if (ctx.pendingApprovals.size > 0 || ctx.pendingUserInputs.size > 0) return;
        if (ctx.devinWedgeRecoveryAttemptedFor === turnId) return;
        const threadRecoveries = wedgeRecoveryAtByThread.get(ctx.threadId) ?? [];
        if (
          !canRecoverDevinWedge({
            recoveryAt: threadRecoveries,
            now: Date.now(),
            maxPerWindow: wedge.maxPerThread,
            windowMs: wedge.windowMs,
          })
        ) {
          yield* Effect.logWarning("devin.acp.wedge_recovery_budget_exhausted", {
            threadId: ctx.threadId,
            turnId,
            reason: signal.kind,
          });
          yield* failDevinTurnAsTimedOut(
            ctx,
            turnId,
            signal.kind === "stall-watch" ? signal.silentMs : signal.stalledMs,
          );
          return;
        }
        if (!stillOwnsTurn()) return;
        const recovery = { turnId, cancelled: yield* Deferred.make<void>() };
        wedgeRecoveries.set(ctx.threadId, recovery);
        yield* Effect.gen(function* () {
          ctx.devinWedgeRecoveryAttemptedFor = turnId;
          wedgeRecoveryAtByThread.set(ctx.threadId, [...threadRecoveries, Date.now()].slice(-16));
          yield* Effect.logWarning("devin.acp.wedge_recovery_started", {
            threadId: ctx.threadId,
            turnId,
            reason: signal.kind,
          });
          yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
            type: "runtime.warning",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: ctx.threadId,
            turnId,
            payload: { message: DEVIN_WEDGE_RECOVERY_WARNING },
          });
          // Capture restart inputs before the session context is torn down.
          const resumeCursor = ctx.session.resumeCursor;
          const cwd = ctx.session.cwd;
          const runtimeMode = ctx.session.runtimeMode;
          const interactionMode = ctx.activeInteractionMode;
          const modelSelection = ctx.devinModelSelection;
          const providerInstanceId = ctx.session.providerInstanceId;
          if (!stillOwnsTurn() || wedgeRecoveries.get(ctx.threadId) !== recovery) return;
          yield* interruptDevinTurn(ctx.threadId, turnId);
          // The interrupt settled the wedged turn. Bail if the user stopped the
          // session, replaced it with their own restart, or already dispatched a
          // new turn — none of those may be overridden by an automatic continue.
          if (
            wedgeRecoveries.get(ctx.threadId) !== recovery ||
            ctx.stopped ||
            sessions.get(ctx.threadId) !== ctx ||
            ctx.activeTurnId !== undefined ||
            ctx.turnStarting
          ) {
            return;
          }
          const started = yield* startDevinSession(
            {
              provider: PROVIDER,
              threadId: ctx.threadId,
              lifecycleGeneration: ctx.lifecycleGeneration,
              cwd,
              runtimeMode,
              ...(providerInstanceId ? { providerInstanceId } : {}),
              ...(modelSelection ? { modelSelection } : {}),
              ...(ctx.devinStartProviderOptions
                ? { providerOptions: ctx.devinStartProviderOptions }
                : {}),
              ...(ctx.additionalDirectories !== undefined
                ? { additionalDirectories: ctx.additionalDirectories }
                : {}),
              ...(ctx.pendingTaskReconciliations.size > 0
                ? {
                    pendingTaskReconciliations: [...ctx.pendingTaskReconciliations.values()],
                  }
                : {}),
              resumeCursor,
            },
            ctx,
          );
          const restarted = sessions.get(ctx.threadId);
          if (
            wedgeRecoveries.get(ctx.threadId) !== recovery ||
            restarted === undefined ||
            restarted.stopped ||
            restarted.session !== started ||
            restarted.activeTurnId !== undefined ||
            restarted.turnStarting
          ) {
            return;
          }
          yield* sendDevinTurn({
            threadId: ctx.threadId,
            input: DEVIN_WEDGE_RECOVERY_CONTINUATION_PROMPT,
            attachments: [],
            ...(modelSelection ? { modelSelection } : {}),
            ...(interactionMode ? { interactionMode } : {}),
          });
        }).pipe(
          Effect.raceFirst(
            Deferred.await(recovery.cancelled).pipe(Effect.andThen(Effect.interrupt)),
          ),
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              if (Cause.hasInterruptsOnly(cause) || wedgeRecoveries.get(ctx.threadId) !== recovery)
                return;
              const detail = `Devin automatic recovery failed: ${Cause.pretty(cause)}`;
              yield* Effect.logError("devin.acp.wedge_recovery_failed", {
                threadId: ctx.threadId,
                reason: signal.kind,
                cause: Cause.pretty(cause),
              });
              yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
                type: "runtime.error",
                ...(yield* makeEventStamp()),
                provider: PROVIDER,
                threadId: ctx.threadId,
                turnId,
                payload: {
                  message: detail,
                  class: "transport_error",
                  detail: { reason: "synara.devin.wedge-recovery" },
                },
              });
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (wedgeRecoveries.get(ctx.threadId) === recovery)
                wedgeRecoveries.delete(ctx.threadId);
            }),
          ),
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            ctx.devinWedgeRecoveryInFlight = false;
          }),
        ),
      );

    const forkDevinWedgeSupervisor = (ctx: DevinSessionContext) =>
      Effect.gen(function* () {
        const loop = Effect.gen(function* () {
          while (true) {
            yield* Effect.sleep(wedge.checkIntervalMs);
            if (ctx.stopped) return;
            if (ctx.activePromptResolved || ctx.devinWedgeRecoveryInFlight) continue;
            const signal = evaluateDevinWedgeSignal({
              activeTurnId: ctx.activeTurnId,
              awaitingHuman: ctx.pendingApprovals.size > 0 || ctx.pendingUserInputs.size > 0,
              stallWatchDetectedAt: ctx.devinStallWatchDetectedAt,
              spawnStalls: ctx.devinSpawnStalls,
              now: Date.now(),
              stallFuseMs: wedge.stallFuseMs,
              spawnStallTimeoutMs: wedge.spawnStallTimeoutMs,
            });
            if (signal === undefined) continue;
            ctx.devinWedgeRecoveryInFlight = true;
            yield* recoverDevinWedgedTurn(ctx, signal).pipe(Effect.forkIn(wedgeRecoveryScope));
          }
        });
        return yield* loop.pipe(Effect.forkIn(ctx.scope));
      });

    const emitDevinUsageSnapshot = (
      ctx: DevinSessionContext,
      turnId: TurnId,
      responseUsage: Acp.PromptResponse["usage"],
      turnUsage: ThreadTokenUsageSnapshot | undefined,
      context?: DevinContextUsage,
    ) =>
      Effect.gen(function* () {
        const usedTokens =
          context?.totalTokens ??
          turnUsage?.usedTokens ??
          nonNegativeInteger(responseUsage?.totalTokens);
        if (usedTokens === undefined) return;

        const maxTokens = context?.maxTokens ?? turnUsage?.maxTokens;
        const usedPercent = computeUsagePercent(usedTokens, maxTokens);
        const inputTokens =
          nonNegativeInteger(responseUsage?.inputTokens) ?? turnUsage?.inputTokens;
        const outputTokens =
          nonNegativeInteger(responseUsage?.outputTokens) ?? turnUsage?.outputTokens;
        const cachedInputTokens =
          nonNegativeInteger(responseUsage?.cachedReadTokens) ?? turnUsage?.cachedInputTokens;
        const cacheWriteTokens =
          nonNegativeInteger(responseUsage?.cachedWriteTokens) ?? turnUsage?.cacheWriteTokens;
        const reasoningOutputTokens =
          nonNegativeInteger(responseUsage?.thoughtTokens) ?? turnUsage?.reasoningOutputTokens;
        if (
          context === undefined &&
          turnUsage !== undefined &&
          turnUsage.inputTokens === inputTokens &&
          turnUsage.outputTokens === outputTokens &&
          turnUsage.cachedInputTokens === cachedInputTokens &&
          turnUsage.cacheWriteTokens === cacheWriteTokens &&
          turnUsage.reasoningOutputTokens === reasoningOutputTokens
        ) {
          return;
        }
        yield* offerRuntimeEvent(
          ctx.lifecycleGeneration,
          makeAcpTokenUsageEvent({
            stamp: yield* makeEventStamp(),
            provider: PROVIDER,
            threadId: ctx.threadId,
            turnId,
            usage: {
              ...turnUsage,
              usedTokens,
              ...(usedPercent !== undefined ? { usedPercent } : {}),
              ...(maxTokens !== undefined ? { maxTokens } : {}),
              ...(inputTokens !== undefined ? { inputTokens } : {}),
              ...(outputTokens !== undefined ? { outputTokens } : {}),
              ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
              ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
              ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
              ...(context?.modelLabel !== undefined
                ? { contextModelLabel: context.modelLabel }
                : {}),
              ...(context?.sections !== undefined
                ? { contextSections: [...context.sections] }
                : {}),
              compactsAutomatically: true,
            },
            method: "session/prompt",
            rawPayload: context ?? responseUsage ?? null,
          }),
        );
      });

    const refreshDevinContextWhenIdle = (
      ctx: DevinSessionContext,
      turnId: TurnId,
      responseUsage: Acp.PromptResponse["usage"],
      turnUsage: ThreadTokenUsageSnapshot | undefined,
    ) =>
      Effect.gen(function* () {
        // Let queued work claim the session before sending a local diagnostic.
        yield* Effect.sleep(DEVIN_IDLE_CONTEXT_PROBE_DELAY_MS);
        const commands = yield* ctx.acp.getAvailableCommands.pipe(Effect.orElseSucceed(() => []));
        const probe: NonNullable<DevinSessionContext["contextProbe"]> = {
          done: yield* Deferred.make<void>(),
        };
        if (
          ctx.stopped ||
          ctx.lastSettledTurnId !== turnId ||
          ctx.activeTurnId !== undefined ||
          ctx.turnStarting ||
          ctx.compactingThread ||
          ctx.compactionQuietUntil !== undefined ||
          ctx.contextProbe !== undefined ||
          !commands.some((command) => command.name.trim().toLowerCase() === "context")
        ) {
          return;
        }
        ctx.contextProbe = probe;
        yield* Effect.gen(function* () {
          const result = yield* ctx.acp
            .prompt({ prompt: [{ type: "text", text: "/context" }] })
            .pipe(Effect.ignore, Effect.timeoutOption(DEVIN_IDLE_CONTEXT_PROBE_TIMEOUT_MS));
          if (Option.isNone(result)) {
            // Stopping the local request cannot prove the ACP server stopped it.
            // Close the session before admitting work that could be steered into it.
            yield* withThreadLock(
              ctx.threadId,
              Effect.suspend(() =>
                sessions.get(ctx.threadId) === ctx
                  ? stopSessionInternal(ctx, true, "error")
                  : Effect.void,
              ),
            );
            return;
          }
          yield* waitForDevinQueuedTurnEventsDrained(ctx);
          if (probe.usage !== undefined && !ctx.stopped) {
            yield* emitDevinUsageSnapshot(ctx, turnId, responseUsage, turnUsage, probe.usage);
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              ctx.contextProbe = undefined;
            }).pipe(Effect.andThen(Deferred.succeed(probe.done, undefined))),
          ),
        );
      });

    const sendTurn: DevinAdapterShape["sendTurn"] = (input) => sendDevinTurn(input, true);

    const sendDevinTurn = (
      input: Parameters<DevinAdapterShape["sendTurn"]>[0],
      userInitiated = false,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(input.threadId);
        // compactThread holds the thread lock but sendTurn intentionally does not
        // (turns are long-running); reject instead of racing a second prompt whose
        // events the compaction suppression would silently drop. Setting
        // turnStarting in the same synchronous block as this check closes the
        // reverse gap: startDevinTurn awaits config/attachment work before it
        // assigns ctx.activeTurnId, and compactThread checks turnStarting so a
        // compaction prompt cannot slip into that window.
        if (ctx.compactingThread) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "sendTurn",
            issue: "Cannot start a turn while Devin context compaction is in progress.",
          });
        }
        // A second sendTurn entering while another turn is still starting would
        // clear that turn's pendingTurnInterrupted flag (letting a cancelled
        // turn dispatch anyway) and race two ACP prompts; reject it instead.
        if (ctx.turnStarting) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "sendTurn",
            issue: "Another Devin turn is still starting for this thread.",
          });
        }
        if (ctx.activeTurnId !== undefined) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "sendTurn",
            issue: "Another Devin turn is already active for this thread.",
          });
        }
        // An accepted user turn owns this session. Let ongoing startup finish
        // for it, but prevent recovery from dispatching an automatic continuation.
        if (userInitiated) wedgeRecoveries.delete(input.threadId);
        ctx.turnStarting = true;
        ctx.pendingTurnInterrupted = false;
        return yield* startDevinTurn(ctx, input).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              ctx.turnStarting = false;
            }),
          ),
        );
      });

    const startDevinTurn = (
      ctx: DevinSessionContext,
      input: Parameters<DevinAdapterShape["sendTurn"]>[0],
    ) =>
      Effect.gen(function* () {
        // Startup registers the session before post-registration setup settles;
        // a turn routed in during that window must wait for setup to finish.
        if (ctx.sessionConfigReady !== undefined) {
          yield* Deferred.await(ctx.sessionConfigReady);
        }
        if (ctx.resumeReplayReady !== undefined) {
          yield* Deferred.await(ctx.resumeReplayReady);
        }
        if (ctx.contextProbe !== undefined) {
          yield* Deferred.await(ctx.contextProbe.done);
        }
        yield* waitForAbandonedDevinCompaction(ctx);
        // The gates above are resolved by stopSessionInternal too (a failed or
        // stopped startup must not strand waiters); a turn that was blocked on
        // them must fail here instead of emitting lifecycle events for a dead
        // session.
        if (ctx.stopped) {
          return yield* new ProviderAdapterSessionNotFoundError({
            provider: PROVIDER,
            threadId: input.threadId,
          });
        }
        const turnId = TurnId.makeUnsafe(crypto.randomUUID());
        const turnModelSelection =
          input.modelSelection?.provider === PROVIDER ? input.modelSelection : undefined;
        const model = turnModelSelection?.model;
        const interactionMode = resolveAcpTurnInteractionMode(input.interactionMode);

        // Live in-session model switch: resolve the concrete UID the same way
        // session start does, then apply it through the model config option.
        // No-op when the selection resolves to the model already running, so
        // unchanged per-turn selections cost no RPC. Failure is explicit: the
        // turn never silently runs on the wrong model.
        if (turnModelSelection !== undefined) {
          // The live session enum is the only authority on what a switch may
          // resolve to; discovery-derived uids use spawn-time naming the enum
          // rejects. Older local sessions can still use local discovery.
          // Cloud can only confirm its models from native session state.
          const isCloud = ctx.execution === "cloud";
          const readLiveConfig = isCloud
            ? ctx.acp.getConfigOptions.pipe(Effect.mapError(acpToAdapterError(input.threadId)))
            : ctx.acp.getConfigOptions.pipe(
                Effect.catch(() => Effect.succeed([] as ReadonlyArray<Acp.SessionConfigOption>)),
              );
          const liveConfigOptions = yield* readLiveConfig;
          const liveModelOption = findSessionConfigSelectOption(liveConfigOptions, "model");
          const liveEnumValues =
            liveModelOption !== undefined ? collectSessionConfigOptionValues(liveModelOption) : [];
          if (isCloud && liveModelOption !== undefined) {
            rememberDevinNativeModel(ctx, trimOrNull(liveModelOption.currentValue) ?? undefined);
          }
          const currentModel =
            !isCloud && liveEnumValues.length > 0
              ? liveModelOption?.currentValue
              : ctx.activeNativeModel;
          const effectiveTurnModelSelection =
            liveEnumValues.length > 0
              ? normalizeDevinLiveSessionSelection({
                  enumValues: liveEnumValues,
                  selection: turnModelSelection,
                })
              : turnModelSelection;
          const requestedUid =
            trimOrNull(turnModelSelection.options?.modelVariant) ?? turnModelSelection.model.trim();
          const liveResolved =
            liveEnumValues.length > 0
              ? resolveDevinLiveSessionModelUid({
                  enumValues: liveEnumValues,
                  selection: effectiveTurnModelSelection,
                })
              : isCloud && requestedUid === currentModel
                ? currentModel
                : undefined;
          if ((isCloud || liveEnumValues.length > 0) && liveResolved === undefined) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "sendTurn",
              issue: `Devin does not offer model '${turnModelSelection.model}' in this session's live model list. Start a new thread to use this model.`,
            });
          }
          const resolvedTurnModel =
            liveResolved ??
            (yield* resolveDevinStartModel({
              explicitModel: undefined,
              modelSelection: effectiveTurnModelSelection,
              discoverModels: () =>
                discoverDevinModels(ctx.discoveryBinaryPath, {
                  ...(ctx.session.providerInstanceId
                    ? { instanceId: ctx.session.providerInstanceId }
                    : {}),
                  ...(Object.keys(ctx.discoveryEnvironment).length > 0
                    ? { environment: ctx.discoveryEnvironment }
                    : {}),
                }),
            }));
          if (resolvedTurnModel !== undefined && resolvedTurnModel !== currentModel) {
            yield* ctx.acp.setModel(resolvedTurnModel).pipe(
              Effect.mapError(
                (error) =>
                  new ProviderAdapterValidationError({
                    provider: PROVIDER,
                    operation: "sendTurn",
                    issue: `Devin could not switch the live session to model '${resolvedTurnModel}' (${error.message}). Start a new thread to use this model.`,
                  }),
              ),
            );
            if (liveModelOption !== undefined && liveEnumValues.length > 0) {
              const confirmedModel = findSessionConfigOption(
                yield* readLiveConfig,
                liveModelOption.id,
              );
              if (
                confirmedModel?.type !== "select" ||
                confirmedModel.currentValue.trim() !== resolvedTurnModel
              ) {
                return yield* new ProviderAdapterValidationError({
                  provider: PROVIDER,
                  operation: "sendTurn",
                  issue: `Devin did not confirm the live switch to model '${resolvedTurnModel}'.`,
                });
              }
            }
          }
          if (resolvedTurnModel !== undefined) rememberDevinNativeModel(ctx, resolvedTurnModel);
          yield* applyDevinModelConfigOptions({
            runtime: ctx.acp,
            options: effectiveTurnModelSelection.options,
            operation: "sendTurn",
          });
          ctx.devinModelSelection = turnModelSelection;
        }

        yield* applyDevinSessionConfiguration({
          runtime: ctx.acp,
          runtimeMode: ctx.session.runtimeMode,
          interactionMode,
          permissionMode: ctx.permissionMode,
        });

        const promptParts = yield* buildDevinPromptParts({
          text: input.input,
          attachments: input.attachments,
          attachmentsDir: serverConfig.attachmentsDir,
          interactionMode,
          fileSystem,
        });

        if (promptParts.length === 0) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "sendTurn",
            issue: "Turn requires non-empty text or attachments.",
          });
        }

        const turnStartPlanFile =
          interactionMode === "plan" && ctx.planFilePath !== undefined
            ? yield* readDevinPlanFile(ctx.planFilePath)
            : undefined;

        // An extra text part turns a native control command into model input.
        // Leave the one-time host policy for the next ordinary prompt.
        const nativeCommand = devinVerbatimCommand(input.input, input.attachments);
        if (!nativeCommand) {
          const harnessPolicy = takeDevinSynaraHarnessPolicyTextPart(
            ctx,
            ctx.gatewaySessionLease !== undefined,
          );
          if (harnessPolicy) promptParts.unshift(harnessPolicy);
        }

        // A stop can land while pre-prompt work or file reads above were
        // in flight; opening the turn now would publish turn.started (and a
        // phantom cancelled completion) for a session that already exited.
        if (ctx.stopped) {
          return yield* new ProviderAdapterSessionNotFoundError({
            provider: PROVIDER,
            threadId: input.threadId,
          });
        }
        // Interrupts that landed during the pre-prompt waits (resume replay,
        // mode configuration, attachment reads) are honored by the prompt fiber's
        // dispatch guard below, so the turn completes through the normal
        // cancelled path instead of surfacing as a provider turn-start failure.
        // A trailing ToolCallUpdated can lag by at most one turn (the
        // session/update stream is FIFO), so keep the last settled turn's
        // tool-call mapping for in-place resolution of its stragglers; anything
        // older is dropped (bounded to one turn of tool-call ids). The settled
        // turn is read from lastSettledTurnId (captured at the settle boundary),
        // not activeTurnId, which clearAcpActiveTurn already wiped.
        const keptTurnId = ctx.lastSettledTurnId;
        ctx.lastSettledTurnId = undefined;
        ctx.activeTurnId = turnId;
        clearDevinActiveToolCallIdleState(ctx);
        ctx.activeTurnHadAssistantContent = false;
        ctx.activeNativeGoalCompletion = undefined;
        ctx.latestTurnUsage = undefined;
        for (const [itemId, owner] of ctx.assistantItemOwners) {
          if (owner.parentAgentId) continue;
          ctx.assistantItemOwners.delete(itemId);
          ctx.activeAssistantItemsWithContent.delete(
            owner.turnId ? scopeDevinRuntimeItemIdForTurn(owner.turnId, itemId) : itemId,
          );
        }
        ctx.activeTurnFailedToolDetail = undefined;
        // A new turn starts with an unresolved prompt; a late interrupt must be
        // free to cancel it until ctx.acp.prompt actually returns.
        ctx.activePromptResolved = false;
        pruneDevinToolCallTurnIds(ctx.turnToolCallIds, keptTurnId);
        // Permission ownership is fail-closed evidence: a request that arrives
        // without an entry is treated as root-owned, which full-access
        // auto-approves. Requests can still arrive for any non-terminal tool
        // call — including after the owning child stops or is pruned — so only
        // entries whose last tracked state is terminal are safe to drop. This
        // must run before the state pruning below, which discards the very
        // status this check relies on.
        for (const [toolCallId] of ctx.devinToolCallOwners) {
          const state = ctx.devinToolCallStateById.get(toolCallId);
          if (state !== undefined && (state.status === "completed" || state.status === "failed")) {
            ctx.devinToolCallOwners.delete(toolCallId);
          }
        }
        // Background children can request permission after a later parent turn
        // starts. Keep their identity/policy until the child is no longer live.
        for (const [toolCallId, toolCall] of ctx.devinToolCallStateById) {
          const ownerAgentId = readDevinSubagentContext(toolCall.metadata)?.parentAgentId;
          const hasLiveChildOwner =
            ownerAgentId !== undefined &&
            ctx.devinSubagents.get(ownerAgentId)?.status === "running";
          if (!ctx.turnToolCallIds.has(toolCallId) && !hasLiveChildOwner) {
            ctx.devinToolCallStateById.delete(toolCallId);
          }
        }
        // Keep background work alive across turns, plus terminal outcomes from
        // the just-settled turn for late ACP updates. Older terminal task IDs
        // have no remaining UI controls and can be discarded.
        for (const [agentId, subagent] of ctx.devinSubagents) {
          if (
            subagent.status !== "running" &&
            !subagent.locallyStopped &&
            subagent.turnId !== keptTurnId
          ) {
            ctx.devinSubagents.delete(agentId);
          }
        }
        for (const [toolCallId, agentId] of ctx.devinSubagentIdByToolCallId) {
          if (!ctx.devinSubagents.has(agentId)) {
            ctx.devinSubagentIdByToolCallId.delete(toolCallId);
          }
        }
        for (const [shellId, shell] of ctx.devinBackgroundShells) {
          if (shell.status !== "running" && !shell.locallyStopped && shell.turnId !== keptTurnId) {
            ctx.devinBackgroundShells.delete(shellId);
          }
        }
        const retainedPolicyTurns = new Set(
          [...ctx.devinSubagents.values()]
            .filter((task) => task.status === "running")
            .map((task) => task.turnId),
        );
        retainedPolicyTurns.add(keptTurnId);
        retainedPolicyTurns.add(turnId);
        for (const id of ctx.turnInteractionModes.keys())
          if (!retainedPolicyTurns.has(id)) ctx.turnInteractionModes.delete(id);
        ctx.turnInteractionModes.set(turnId, interactionMode);
        ctx.activeInteractionMode = interactionMode;
        ctx.turnStartPlanMarkdown =
          turnStartPlanFile?.status === "ok" ? turnStartPlanFile.planMarkdown : null;
        ctx.lastPlanFingerprint = undefined;
        ctx.activePlanResponseText = "";
        ctx.lastTurnActivityAt = Date.now();
        ctx.devinStallWatchDetectedAt = undefined;
        ctx.devinSpawnStalls.clear();

        const { lastError: _lastError, ...sessionWithoutLastError } = ctx.session;
        ctx.session = {
          ...sessionWithoutLastError,
          status: "running",
          activeTurnId: turnId,
          updatedAt: yield* nowIso,
          ...(model ? { model } : {}),
        };

        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "turn.started",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: input.threadId,
          turnId,
          payload: {
            ...(model ? { model } : {}),
            // Re-supply the negotiated steering capability on every turn:
            // runtime ingestion treats turn.started payloads as authoritative,
            // so the projection survives session-row rewrites between turns.
            ...(ctx.session.supportsNativeTurnSteering !== undefined
              ? { supportsNativeTurnSteering: ctx.session.supportsNativeTurnSteering }
              : {}),
          },
        });

        const runPrompt = Effect.suspend(() =>
          // interruptTurn during the pre-prompt waits (resume replay, mode
          // configuration, attachment reads) or between turn.started publishing
          // and this fiber being registered sets pendingTurnInterrupted; honor
          // it (and a concurrent stop) here so a cancelled turn is never
          // prompted. Self-interrupting routes through the onInterrupt branch
          // below, which completes the turn as cancelled rather than as a
          // provider failure.
          ctx.pendingTurnInterrupted || ctx.stopped
            ? Effect.interrupt
            : ctx.acp.prompt({
                prompt: promptParts,
                _meta: buildDevinPromptMeta(interactionMode),
              }),
        ).pipe(
          Effect.mapError((error) =>
            mapAcpToAdapterError(PROVIDER, input.threadId, "session/prompt", error),
          ),
          Effect.matchEffect({
            onFailure: (error) =>
              Effect.gen(function* () {
                if (ctx.activeTurnId !== turnId) return;
                ctx.activePromptResolved = true;
                yield* waitForDevinQueuedTurnEventsDrained(ctx);
                yield* cancelAgentGatewayTurn(ctx.gatewaySessionLease, turnId);
                if (!settleDevinActiveTurn(ctx, turnId)) return;
                const completedCost = finalizeAcpActiveTurnCost(ctx);
                ctx.turns.push({ id: turnId, items: [{ prompt: promptParts, error }] });
                const detail = error.message;
                ctx.session = {
                  ...ctx.session,
                  status: "error",
                  updatedAt: yield* nowIso,
                  ...(model ? { model } : {}),
                  lastError: detail,
                };
                yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
                  type: "turn.completed",
                  ...(yield* makeEventStamp()),
                  provider: PROVIDER,
                  threadId: input.threadId,
                  turnId,
                  payload: {
                    state: "failed",
                    stopReason: null,
                    errorMessage: detail,
                    ...completedCost,
                  },
                });
                // Transport/prompt failures make the ACP child unusable. Remove
                // it from routing immediately so ProviderService can recover on
                // the next send instead of reusing a dead session forever.
                yield* stopSessionInternal(ctx);
              }),
            onSuccess: (result) =>
              Effect.gen(function* () {
                if (ctx.activeTurnId !== turnId) return;
                ctx.activePromptResolved = true;
                // Drain BEFORE snapshotting turn state: queued events may still
                // set activeTurnFailedToolDetail or assistant-content flags.
                yield* waitForDevinQueuedTurnEventsDrained(ctx);
                const turnUsage = ctx.latestTurnUsage;
                const nativeGoalCompleted = ctx.activeNativeGoalCompletion;
                const hadAssistantContent = ctx.activeTurnHadAssistantContent;
                const failedToolDetail = ctx.activeTurnFailedToolDetail;
                const turnSettleInteractionMode = ctx.activeInteractionMode;
                yield* cancelAgentGatewayTurn(ctx.gatewaySessionLease, turnId);
                const proposedPlan = yield* readDevinProposedPlan(
                  ctx,
                  turnId,
                  turnSettleInteractionMode,
                );
                if (ctx.activeTurnId !== turnId) return;
                if (proposedPlan !== undefined && ctx.lastPlanFingerprint === undefined) {
                  const { planMarkdown, source } = proposedPlan;
                  ctx.lastPlanFingerprint = planMarkdown;
                  yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
                    type: "turn.proposed.completed",
                    ...(yield* makeEventStamp()),
                    provider: PROVIDER,
                    threadId: ctx.threadId,
                    turnId,
                    payload: { planMarkdown },
                    raw: {
                      source: "acp.jsonrpc",
                      method: `synara.devin.plan-${source}`,
                      payload: { source },
                    },
                  });
                }
                const completedCost = finalizeAcpActiveTurnCost(ctx);
                if (!nativeCommand && !hadAssistantContent && result.stopReason !== "cancelled") {
                  yield* Effect.logWarning("devin.acp.turn_completed_without_content", {
                    threadId: input.threadId,
                    turnId,
                    stopReason: result.stopReason ?? null,
                    hasUsage: result.usage !== undefined,
                  });
                }
                const completion = classifyAcpPromptTurnCompletion({
                  stopReason: result.stopReason,
                  ...(failedToolDetail !== undefined ? { failedToolDetail } : {}),
                });
                if (result.usage !== undefined) {
                  yield* emitDevinUsageSnapshot(ctx, turnId, result.usage, turnUsage);
                }
                const updatedAt = yield* nowIso;
                yield* offerRuntimeEvent(
                  ctx.lifecycleGeneration,
                  {
                    type: "turn.completed",
                    ...(yield* makeEventStamp()),
                    provider: PROVIDER,
                    threadId: input.threadId,
                    turnId,
                    payload: {
                      state: completion.state,
                      ...(completion.state === "completed" && nativeGoalCompleted !== undefined
                        ? { nativeGoalCompleted }
                        : {}),
                      stopReason:
                        completion.state === "cancelled" &&
                        wedgeRecoveries.get(input.threadId)?.turnId === turnId
                          ? "synara.devin.wedge-recovery"
                          : (result.stopReason ?? null),
                      ...(completion.errorMessage !== undefined
                        ? { errorMessage: completion.errorMessage }
                        : {}),
                      ...(result.usage ? { usage: result.usage } : {}),
                      ...completedCost,
                    },
                  },
                  () => {
                    if (!settleDevinActiveTurn(ctx, turnId)) return;
                    ctx.turns.push({ id: turnId, items: [{ prompt: promptParts, result }] });
                    const { lastError: _lastError, ...sessionWithoutLastError } = ctx.session;
                    ctx.session = {
                      ...sessionWithoutLastError,
                      status: "ready",
                      updatedAt,
                      ...(model ? { model } : {}),
                    };
                  },
                );
                if (
                  completion.state === "completed" &&
                  (!nativeCommand || result.usage !== undefined || turnUsage !== undefined)
                ) {
                  yield* refreshDevinContextWhenIdle(ctx, turnId, result.usage, turnUsage).pipe(
                    Effect.forkIn(ctx.scope),
                  );
                }
              }),
          }),
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              // User interruption leaves a resolved prompt fiber alive. If
              // teardown interrupts it while the turn remains active, settle
              // it here before session.exited. settleDevinActiveTurn makes
              // watchdog and prior-settlement races no-ops.
              if (!settleDevinActiveTurn(ctx, turnId)) return;
              const completedCost = finalizeAcpActiveTurnCost(ctx);
              ctx.turns.push({
                id: turnId,
                items: [{ prompt: promptParts, interrupted: true }],
              });
              const { lastError: _lastError, ...sessionWithoutLastError } = ctx.session;
              ctx.session = {
                ...sessionWithoutLastError,
                status: "ready",
                updatedAt: yield* nowIso,
                ...(model ? { model } : {}),
              };
              yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
                type: "turn.completed",
                ...(yield* makeEventStamp()),
                provider: PROVIDER,
                threadId: input.threadId,
                turnId,
                payload: {
                  state: "cancelled",
                  // Public stop/interrupt revokes ownership before cancelling.
                  // Keep technical recovery distinct from a user's goal pause.
                  stopReason:
                    wedgeRecoveries.get(input.threadId)?.turnId === turnId
                      ? "synara.devin.wedge-recovery"
                      : "cancelled",
                  ...completedCost,
                },
              });
            }),
          ),
          Effect.ignoreCause({ log: true }),
          Effect.forkIn(ctx.scope),
        );

        ctx.activePromptFiber = yield* runPrompt;

        // Backstop the forked prompt: if the child goes silent, fail the turn
        // instead of leaving it "Working" forever. Self-terminates when the
        // turn settles; pauses while a human approval is pending.
        const idleTimeoutMs = turnIdleBudgetMs(options, timeouts.turnIdleMs);
        if (Number.isFinite(idleTimeoutMs)) {
          yield* forkAcpAdapterTurnIdleWatchdog({
            context: ctx,
            turnId,
            idleTimeoutMs,
            currentIdleTimeoutMs: () =>
              resolveDevinCurrentIdleTimeoutMs(ctx, {
                ...timeouts,
                turnIdleMs: idleTimeoutMs,
                toolIdleMs:
                  idleTimeoutMs === timeouts.turnIdleMs
                    ? timeouts.toolIdleMs
                    : Math.max(idleTimeoutMs, timeouts.toolIdleMs),
              }),
            checkIntervalMs: watchdogIntervalMs,
            onIdleTimeout: (idleMs) => failDevinTurnAsTimedOut(ctx, turnId, idleMs),
          });
        }

        return {
          threadId: input.threadId,
          turnId,
          resumeCursor: ctx.session.resumeCursor,
        };
      });

    const stopDevinSubagentInternal = (
      ctx: DevinSessionContext,
      agentId: string,
      turnId: TurnId | undefined,
    ) =>
      Effect.gen(function* () {
        const state = ctx.devinSubagents.get(agentId);
        if (
          state?.status === "completed" ||
          state?.status === "failed" ||
          state?.status === "stopped"
        ) {
          return;
        }
        const stoppedOwners = new Set([agentId]);
        for (let changed = true; changed; ) {
          changed = false;
          for (const child of ctx.devinSubagents.values()) {
            if (
              child.parentAgentId &&
              stoppedOwners.has(child.parentAgentId) &&
              !stoppedOwners.has(child.agentId)
            ) {
              stoppedOwners.add(child.agentId);
              changed = true;
            }
          }
        }
        for (const pending of ctx.pendingApprovals.values()) {
          if (pending.ownerAgentId && stoppedOwners.has(pending.ownerAgentId))
            yield* Deferred.succeed(pending.decision, "cancel");
        }
        for (const pending of ctx.pendingUserInputs.values()) {
          if (pending.ownerAgentId && stoppedOwners.has(pending.ownerAgentId))
            yield* Deferred.succeed(pending.answers, {});
        }
        yield* ctx.acp
          .request("_cognition.ai/subagent/cancel", { sessionId: ctx.acpSessionId, agentId })
          .pipe(Effect.mapError(acpToAdapterError(ctx.threadId)), Effect.asVoid);
        yield* waitForDevinQueuedTurnEventsDrained(ctx);
        yield* closeOwnedChildAssistantItems(ctx, stoppedOwners);
        for (const stoppedAgent of stoppedOwners) {
          const current = ctx.devinSubagents.get(stoppedAgent);
          if (current?.status !== "running") continue;
          current.status = "stopped";
          current.locallyStopped = true;
          ctx.pendingTaskReconciliations.set(
            current.agentId,
            taskReconciliation(current.agentId, current),
          );
          yield* emitDevinSubagentCompleted(
            ctx,
            current,
            "stopped",
            current.turnId ?? turnId,
            undefined,
            false,
            true,
          );
          yield* emitDevinSubagentItemUpdate(ctx, current);
        }
      });

    const steerTurn: NonNullable<DevinAdapterShape["steerTurn"]> = (input, options) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(input.threadId);
        const turnId = ctx.activeTurnId;
        if (
          ctx.session.supportsNativeTurnSteering !== true ||
          turnId === undefined ||
          (options?.expectedTurnId !== undefined && options.expectedTurnId !== turnId) ||
          ctx.activePromptResolved ||
          ctx.pendingTurnInterrupted ||
          ctx.turnStarting ||
          ctx.stopped
        ) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "turn/steer.stale",
            issue: "Devin has no active turn that supports live steering.",
          });
        }
        const interactionMode = ctx.activeInteractionMode ?? "default";
        const promptParts = yield* buildDevinPromptParts({
          text: input.input,
          attachments: input.attachments,
          attachmentsDir: serverConfig.attachmentsDir,
          interactionMode,
          fileSystem,
        });
        if (promptParts.length === 0) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "turn/steer",
            issue: "Steering requires non-empty text or attachments.",
          });
        }
        const reportDeliveryFailure = (detail: string) =>
          options?.onSteerDeliveryFailure?.(detail) ??
          Effect.gen(function* () {
            yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
              type: "runtime.warning",
              ...(yield* makeEventStamp()),
              provider: PROVIDER,
              threadId: ctx.threadId,
              turnId,
              payload: {
                message: "Devin could not deliver the steering message.",
                detail,
              },
            });
          });
        ctx.activeSteerRequests += 1;
        ctx.lastTurnActivityAt = Date.now();
        // Only the ACP call is interruptible so a rejected send can report its
        // outcome. The steering prompt continues the active turn; the turn's
        // own prompt lifecycle stays owned by the original turn fiber.
        yield* Effect.uninterruptibleMask((restore) =>
          Effect.suspend(() =>
            ctx.activePromptResolved ||
            ctx.pendingTurnInterrupted ||
            ctx.stopped ||
            ctx.activeTurnId !== turnId
              ? reportDeliveryFailure("The active turn ended before the steering message was sent.")
              : restore(
                  ctx.acp.prompt(
                    {
                      prompt: promptParts,
                      _meta: buildDevinPromptMeta(interactionMode),
                    },
                    { continueActiveTurn: true },
                  ),
                ).pipe(
                  Effect.catch((error) =>
                    !ctx.pendingTurnInterrupted && !ctx.stopped && ctx.activeTurnId === turnId
                      ? reportDeliveryFailure(error.message)
                      : Effect.void,
                  ),
                ),
          ),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              ctx.activeSteerRequests -= 1;
              if (ctx.activeTurnId === turnId) ctx.lastTurnActivityAt = Date.now();
            }),
          ),
          Effect.forkIn(ctx.scope, { startImmediately: true }),
        );
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "turn.steered",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId,
          payload: {
            message: input.input ?? "",
            target: "turn",
          },
        });
        return {
          threadId: input.threadId,
          turnId,
          resumeCursor: ctx.session.resumeCursor,
        };
      });

    const interruptTurn: DevinAdapterShape["interruptTurn"] = (
      threadId,
      turnId,
      providerThreadId,
    ) =>
      Effect.gen(function* () {
        // A targeted child stop must never cancel its parent's pending recovery.
        // If the shared runtime is unavailable, preserve that failure for the UI.
        if (providerThreadId !== undefined) {
          const active = yield* requireSession(threadId);
          yield* stopDevinSubagentInternal(active, providerThreadId, turnId);
          return;
        }
        const cancelledRecovery = yield* cancelWedgeRecovery(threadId, turnId);
        const ctx = sessions.get(threadId);
        // The caller may still know only the original turn during restart.
        if (cancelledRecovery && (!ctx || (turnId !== undefined && ctx.activeTurnId !== turnId)))
          return;
        yield* interruptDevinTurn(threadId, turnId);
      });

    const stopTask: DevinAdapterShape["stopTask"] = (threadId, taskId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const shell = ctx.devinBackgroundShells.get(taskId);
        if (shell !== undefined) {
          if (shell.status !== "running") return;
          yield* ctx.acp
            .request("_cognition.ai/terminal/killBackgroundShell", {
              sessionId: ctx.acpSessionId,
              shellId: taskId,
            })
            .pipe(
              Effect.mapError((error) =>
                mapAcpToAdapterError(PROVIDER, threadId, "terminal/killBackgroundShell", error),
              ),
            );
          yield* waitForDevinQueuedTurnEventsDrained(ctx);
          const current = ctx.devinBackgroundShells.get(taskId);
          if (current?.status !== "running") return;
          current.status = "stopped";
          current.locallyStopped = true;
          ctx.pendingTaskReconciliations.set(
            current.shellId,
            taskReconciliation(current.shellId, current),
          );
          yield* emitDevinBackgroundShellCompleted(
            ctx,
            current,
            "stopped",
            "Background shell stopped",
            false,
            true,
          );
          return;
        }
        const subagent =
          ctx.devinSubagents.get(taskId) ??
          (() => {
            const agentId = ctx.devinSubagentIdByToolCallId.get(taskId);
            return agentId ? ctx.devinSubagents.get(agentId) : undefined;
          })();
        if (!subagent) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "stopTask",
            issue: `Devin task '${taskId}' is not tracked in this session.`,
          });
        }
        yield* stopDevinSubagentInternal(ctx, subagent.agentId, subagent.turnId);
      });

    const backgroundTask: DevinAdapterShape["backgroundTask"] = (threadId, toolUseId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const existingState =
          ctx.devinSubagents.get(toolUseId) ??
          (() => {
            const agentId = ctx.devinSubagentIdByToolCallId.get(toolUseId);
            return agentId ? ctx.devinSubagents.get(agentId) : undefined;
          })();
        const state =
          existingState ??
          ({
            agentId: toolUseId,
            toolCallId: toolUseId,
            turnId: ctx.activeTurnId,
            interactionMode: ctx.activeInteractionMode,
            isBackground: false,
            status: "running",
          } satisfies DevinSubagentState);
        if (state && state.status !== "running") {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "backgroundTask",
            issue: `Devin subagent '${toolUseId}' has already finished.`,
          });
        }
        yield* ctx.acp
          .request("_cognition.ai/subagent/background", {
            sessionId: ctx.acpSessionId,
            agentId: state.agentId,
          })
          .pipe(
            Effect.mapError((error) =>
              mapAcpToAdapterError(PROVIDER, threadId, "subagent/background", error),
            ),
          );
        yield* waitForDevinQueuedTurnEventsDrained(ctx);
        const current =
          ctx.devinSubagents.get(state.agentId) ??
          [...ctx.devinSubagents.values()].find(
            (candidate) => candidate.toolCallId === state.toolCallId,
          ) ??
          // A caller can request background mode before the corresponding ACP
          // start update is available. Keep the known control target on success,
          // unless an observed terminal event above supplied a newer state.
          (!existingState ? state : undefined);
        if (!current || current.status !== "running") return;
        current.isBackground = true;
        ctx.devinSubagents.set(current.agentId, current);
        ctx.devinSubagentIdByToolCallId.set(current.toolCallId, current.agentId);
        yield* emitDevinSubagentItemUpdate(ctx, current);
        // The ACP update stream can deliver completion while the item update is
        // being emitted. Do not follow it with a stale running transition.
        if (ctx.devinSubagents.get(current.agentId)?.status !== "running") return;
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "task.updated",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId: current.turnId,
          ...(devinProviderRefsForAgent(ctx, current.parentAgentId)
            ? { providerRefs: devinProviderRefsForAgent(ctx, current.parentAgentId) }
            : {}),
          payload: {
            taskId: RuntimeTaskId.makeUnsafe(current.agentId),
            status: "running",
            isBackgrounded: true,
            ...(current.interactionMode ? { interactionMode: current.interactionMode } : {}),
            toolUseId: current.toolCallId,
          },
        });
      });

    const interruptDevinTurn: DevinAdapterShape["interruptTurn"] = (threadId, turnId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        if (turnId !== undefined && turnId !== ctx.activeTurnId) {
          yield* Effect.logWarning("devin.acp.stale_interrupt_ignored", {
            threadId,
            requestedTurnId: turnId,
            activeTurnId: ctx.activeTurnId,
          });
          return;
        }
        const activeTurnId = turnId ?? ctx.activeTurnId;
        // A turn that is still starting has no prompt fiber to interrupt yet
        // (it may be gated on resume replay); flag it so startDevinTurn aborts
        // before prompting instead of running the cancelled turn anyway.
        if (ctx.turnStarting && ctx.activePromptFiber === undefined) {
          ctx.pendingTurnInterrupted = true;
        }
        yield* withAgentGatewayTurnCancellation(
          ctx.gatewaySessionLease,
          activeTurnId,
          Effect.gen(function* () {
            yield* settleAcpPendingApprovalsAsCancelled(ctx.pendingApprovals);
            yield* settleAcpPendingUserInputsAsEmptyAnswers(ctx.pendingUserInputs);
            const activePromptFiber = ctx.activePromptFiber;
            if (activeTurnId !== undefined && ctx.activePromptResolved) return;
            yield* Effect.ignore(
              ctx.acp.cancel.pipe(
                Effect.mapError((error) =>
                  mapAcpToAdapterError(PROVIDER, threadId, "session/cancel", error),
                ),
              ),
            );
            // A resolved prompt is already draining or settling its result.
            // Leave that fiber alive so onInterrupt cannot reclassify it.
            if (activePromptFiber !== undefined && !ctx.activePromptResolved) {
              yield* Fiber.interrupt(activePromptFiber);
            }
          }),
        );
      });

    const respondToRequest: DevinAdapterShape["respondToRequest"] = (
      threadId,
      requestId,
      decision,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingApprovals.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/request_permission",
            detail: `Unknown pending approval request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.decision, decision);
      });

    const respondToUserInput: DevinAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      answers,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingUserInputs.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/elicitation",
            detail: `Unknown pending user-input request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.answers, answers);
      });

    const readThread: DevinAdapterShape["readThread"] = (threadId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        return {
          threadId,
          turns: snapshotProviderTurns(ctx.turns),
          cwd: ctx.session.cwd ?? null,
        } satisfies ProviderThreadSnapshot;
      });

    const rollbackThread: DevinAdapterShape["rollbackThread"] = (threadId, _numTurns) =>
      Effect.gen(function* () {
        yield* requireSession(threadId);
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "rollbackThread",
          issue: "Devin does not support conversation rollback.",
        });
      });

    const stopSession: DevinAdapterShape["stopSession"] = (threadId) =>
      cancelWedgeRecovery(threadId).pipe(
        Effect.andThen(
          withThreadLock(
            threadId,
            Effect.gen(function* () {
              const ctx = sessions.get(threadId);
              if (!ctx) return;
              yield* stopSessionInternal(ctx);
            }),
          ),
        ),
      );

    const listSessions: DevinAdapterShape["listSessions"] = () =>
      Effect.sync(() => Array.from(sessions.values(), (c) => ({ ...c.session })));

    const hasSession: DevinAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => {
        const c = sessions.get(threadId);
        return c !== undefined && !c.stopped;
      });

    const getComposerCapabilities: NonNullable<DevinAdapterShape["getComposerCapabilities"]> = () =>
      Effect.succeed({
        provider: PROVIDER,
        supportsSkillMentions: false,
        supportsSkillDiscovery: true,
        supportsNativeSlashCommandDiscovery: true,
        supportsPluginMentions: false,
        supportsPluginDiscovery: false,
        supportsRuntimeModelList: true,
        supportsThreadCompaction: true,
        supportsThreadImport: false,
      } satisfies ProviderComposerCapabilities);

    const listCommandsFromProbe: NonNullable<DevinAdapterShape["listCommands"]> = (input) =>
      Effect.gen(function* () {
        const cwd = resolveAcpSessionCwd({
          inputCwd: input.cwd,
          serverCwd: serverConfig.cwd,
          homeDir: serverConfig.homeDir,
        });
        if (!cwd) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "listCommands",
            issue: "cwd is required and no server cwd fallback is available.",
          });
        }
        const binaryPath = input.binaryPath?.trim() || devinSettings.binaryPath?.trim() || "devin";
        const cacheKey = devinDiscoveryCacheKey({
          binaryPath,
          cwd,
          ...(input.instanceId ? { instanceId: input.instanceId } : {}),
          ...(input.environment ? { environment: input.environment } : {}),
        });
        if (input.forceReload === true) yield* commandDiscoveryCache.invalidate(cacheKey);

        let startedProbe = false;
        const probe = commandProbeSlots.withPermits(1)(
          Effect.gen(function* () {
            startedProbe = true;
            const runtime = yield* makeDevinDiscoveryRuntime({
              ...(input.binaryPath ? { binaryPath: input.binaryPath } : {}),
              ...(input.environment ? { environment: input.environment } : {}),
              cwd,
            });
            yield* runtime.start();
            const announced = yield* runtime.getAvailableCommands;
            const commands =
              announced.length > 0
                ? announced
                : yield* runtime.awaitAvailableCommands.pipe(
                    Effect.timeoutOption(500),
                    Effect.map(Option.getOrElse(() => [])),
                  );
            return {
              commands: mapDevinAcpCommands(commands),
              source: "devin-acp",
              cached: false,
            } satisfies ProviderListCommandsResult;
          }).pipe(
            Effect.scoped,
            Effect.mapError((cause) =>
              mapAcpToAdapterError(
                PROVIDER,
                ThreadId.makeUnsafe("devin-command-discovery"),
                "command/list",
                cause,
              ),
            ),
            Effect.timeoutOrElse({
              duration: DEVIN_COMMAND_DISCOVERY_TIMEOUT_MS,
              onTimeout: () =>
                Effect.fail(
                  new ProviderAdapterRequestError({
                    provider: PROVIDER,
                    method: "command/list",
                    detail: "Timed out while discovering Devin commands over ACP.",
                  }),
                ),
            }),
          ),
        );
        return yield* commandDiscoveryCache
          .get(
            cacheKey,
            probe.pipe(
              Effect.flatMap((result) =>
                result.commands.length > 0 ? Effect.succeed(result) : Effect.fail(result),
              ),
            ),
          )
          .pipe(
            Effect.map((result) => (startedProbe ? result : { ...result, cached: true })),
            Effect.catch((error) =>
              "commands" in error ? Effect.succeed(error) : Effect.fail(error),
            ),
          );
      });

    const listCommands: NonNullable<DevinAdapterShape["listCommands"]> = (input) =>
      Effect.gen(function* () {
        const ctx = input.threadId ? sessions.get(ThreadId.makeUnsafe(input.threadId)) : undefined;
        if (
          input.forceReload !== true &&
          ctx &&
          !ctx.stopped &&
          ctx.sessionConfigReady === undefined &&
          ctx.resumeReplayReady === undefined &&
          ctx.execution === (input.execution ?? "local") &&
          (ctx.session.providerInstanceId ?? PROVIDER) === (input.instanceId ?? PROVIDER) &&
          ctx.session.cwd === input.cwd
        ) {
          const environment = mergeDevinConfiguredEnvironment(
            devinSettings.environment,
            input.environment,
          );
          const binaryPath = resolveDevinBinaryPath(
            input.binaryPath?.trim() || devinSettings.binaryPath,
            {
              env: resolveDevinAcpEnvironment(environment),
            },
          );
          const entries = Object.entries(environment);
          if (
            binaryPath === ctx.discoveryBinaryPath &&
            entries.length === Object.keys(ctx.discoveryEnvironment).length &&
            entries.every(([key, value]) => ctx.discoveryEnvironment[key] === value)
          ) {
            const commands = mapDevinAcpCommands(
              yield* ctx.acp.getAvailableCommands.pipe(Effect.orElseSucceed(() => [])),
            );
            if (commands.length > 0 && !ctx.stopped && sessions.get(ctx.threadId) === ctx) {
              return { commands, source: "devin-acp", cached: false };
            }
          }
        }
        return yield* listCommandsFromProbe(input);
      });

    const compactThread: NonNullable<DevinAdapterShape["compactThread"]> = (threadId) =>
      Effect.gen(function* () {
        // Wait for a settling resume replay before taking the thread lock:
        // stopSession/startSession need that lock, and stopping the session is
        // what resolves the deferred early, so awaiting under the lock would
        // stall stop/restart until the replay quiets or the hard timeout fires.
        const preLockCtx = yield* requireSession(threadId);
        if (preLockCtx.sessionConfigReady !== undefined) {
          yield* Deferred.await(preLockCtx.sessionConfigReady);
        }
        if (preLockCtx.resumeReplayReady !== undefined) {
          yield* Deferred.await(preLockCtx.resumeReplayReady);
        }
        // Claim the compaction slot under the thread lock, but run the
        // (potentially long) /compact prompt outside it: stopSession/restart
        // take the same lock, and a hung compaction must never block
        // stopSessionInternal from cancelling or killing the child.
        const ctx = yield* withThreadLock(threadId, claimDevinCompactionSlot(threadId, preLockCtx));
        return yield* runDevinCompaction(ctx).pipe(
          // compactingThread stays set until this clears it: sendTurn only
          // rejects while the flag is true, so clearing before the
          // completion/thread-state events publish would let a new turn start
          // and then be trailed by stale compaction bookkeeping.
          Effect.ensuring(
            Effect.sync(() => {
              ctx.compactingThread = false;
            }),
          ),
        );
      });

    const claimDevinCompactionSlot = (threadId: ThreadId, preLockCtx: DevinSessionContext) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        // The pre-lock replay wait resolves early when the session is stopped;
        // if a restart won the lock first, this thread id now maps to a fresh
        // session that the original compaction request never targeted.
        if (ctx !== preLockCtx) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "compactThread",
            issue:
              "The Devin session was restarted while waiting to compact; retry once it settles.",
          });
        }
        if (ctx.resumeReplayReady !== undefined) {
          // The session was restarted while waiting above and its new replay
          // window is still settling; reject instead of blocking the lock.
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "compactThread",
            issue: "Cannot compact while the resumed Devin thread is still replaying history.",
          });
        }
        // The prompt runs outside the thread lock, so a concurrent /compact can
        // reach this point while one is already in flight; reject it here.
        if (ctx.compactingThread) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "compactThread",
            issue: "A Devin context compaction is already in progress.",
          });
        }
        // turnStarting covers a sendTurn that is past its compaction check but
        // has not assigned ctx.activeTurnId yet; the check and the flag write
        // below stay in one synchronous block so the two paths cannot interleave.
        if (ctx.activeTurnId !== undefined || ctx.turnStarting) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "compactThread",
            issue: "Cannot compact while a Devin turn is still active.",
          });
        }
        ctx.compactingThread = true;
        ctx.compactionFailedToolDetail = undefined;
        return ctx;
      });

    // Every compaction failure path records the same terminal failed event
    // and surfaces the same request error; only the title/detail differ.
    const failDevinCompaction = (ctx: DevinSessionContext, title: string, detail: string) =>
      Effect.gen(function* () {
        yield* emitDevinContextCompactionRuntimeEvent(ctx, {
          lifecycle: "item.completed",
          status: "failed",
          title,
          detail,
        });
        return yield* Effect.fail(
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/prompt",
            detail,
          }),
        );
      });

    const runDevinCompaction = (ctx: DevinSessionContext) =>
      Effect.gen(function* () {
        // A previous timed-out /compact may still be cancelling; preserve the
        // same ordering requirement as new turns.
        if (ctx.contextProbe !== undefined) {
          yield* Deferred.await(ctx.contextProbe.done);
        }
        if (ctx.stopped) {
          return yield* new ProviderAdapterSessionNotFoundError({
            provider: PROVIDER,
            threadId: ctx.threadId,
          });
        }
        yield* waitForAbandonedDevinCompaction(ctx);
        yield* emitDevinContextCompactionRuntimeEvent(ctx, {
          lifecycle: "item.updated",
          status: "inProgress",
          title: "Compacting context",
        });

        const compactResult = yield* runDevinAcpCompactionCommand(ctx.acp).pipe(
          Effect.mapError((error) =>
            mapAcpToAdapterError(PROVIDER, ctx.threadId, "session/prompt", error),
          ),
          Effect.timeoutOption(DEVIN_COMPACT_TIMEOUT_MS),
          Effect.exit,
        );

        if (Exit.isFailure(compactResult)) {
          // Interruption (session stopping) is not a compaction failure; let it unwind.
          if (Cause.hasInterruptsOnly(compactResult.cause)) {
            return yield* Effect.failCause(compactResult.cause);
          }
          const squashed = Cause.squash(compactResult.cause);
          const detail = squashed instanceof Error ? squashed.message : String(squashed);
          return yield* failDevinCompaction(ctx, "Context compaction failed", detail);
        }

        const promptResponse = Option.getOrUndefined(compactResult.value);
        if (promptResponse === undefined) {
          // Timed out: tell the child to abandon the prompt (best effort) and
          // surface the failure instead of leaving compactingThread wedged.
          // The cancel may take a moment to drain; suppress stragglers so the
          // next turn cannot inherit stale compaction updates. The cancel is
          // forked, not awaited: the child just proved it can go silent, and a
          // hung session/cancel would keep compactingThread set forever.
          ctx.compactionQuietUntil = Date.now() + DEVIN_COMPACT_ABANDON_QUIET_MS;
          ctx.compactionCancelFiber = yield* Effect.ignore(ctx.acp.cancel).pipe(
            Effect.forkIn(ctx.scope),
          );
          const detail = `Devin did not finish context compaction within ${Math.round(DEVIN_COMPACT_TIMEOUT_MS / 1000)}s; the compaction was abandoned.`;
          yield* Effect.logWarning("devin.acp.compact_timeout", {
            threadId: ctx.threadId,
            timeoutMs: DEVIN_COMPACT_TIMEOUT_MS,
          });
          return yield* failDevinCompaction(ctx, "Context compaction timed out", detail);
        }

        // The failed-tool detail below is recorded by the notification
        // consumer, which can lag the prompt response (the update may still
        // sit in the event queue); wait for inbound activity to go quiet
        // before deciding the outcome.
        yield* settleDevinCompactionOutcome(ctx);

        // ACP can answer a /compact prompt successfully with stopReason
        // "cancelled" (user interrupt via session/cancel); that is not a
        // completed compaction and must not be persisted as one.
        if (promptResponse.stopReason === "cancelled") {
          const detail = "Devin context compaction was cancelled before it completed.";
          return yield* failDevinCompaction(ctx, "Context compaction cancelled", detail);
        }

        // A compaction tool call can fail while the /compact prompt itself
        // still resolves successfully; honor the recorded failure instead of
        // persisting the compaction as completed.
        const failedToolDetail = ctx.compactionFailedToolDetail;
        if (failedToolDetail !== undefined) {
          return yield* failDevinCompaction(ctx, "Context compaction failed", failedToolDetail);
        }

        // Success: thread.state.changed is the single terminal signal —
        // ingestion projects it into the "Context compacted manually" row, so
        // emitting an item.completed row here too would duplicate it.
        yield* offerRuntimeEvent(ctx.lifecycleGeneration, {
          type: "thread.state.changed",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          payload: {
            state: "compacted",
            detail: { reason: "provider.compactThread" },
          },
        });
      });

    const listModels: NonNullable<DevinAdapterShape["listModels"]> = (input) => {
      const environment = mergeDevinConfiguredEnvironment(
        devinSettings.environment,
        input.environment,
      );
      return discoverDevinModels(input.binaryPath?.trim() || devinSettings.binaryPath, {
        forceReload: input.refresh === "now",
        ...(input.instanceId ? { instanceId: input.instanceId } : {}),
        ...(Object.keys(environment).length > 0 ? { environment } : {}),
      });
    };

    const listSkills: NonNullable<DevinAdapterShape["listSkills"]> = (input) => {
      const environment = mergeDevinConfiguredEnvironment(
        devinSettings.environment,
        input.environment,
      );
      const cwd = resolveAcpSessionCwd({
        inputCwd: input.cwd,
        serverCwd: serverConfig.cwd,
        homeDir: serverConfig.homeDir,
      });
      return discoverDevinSkills(
        resolveDevinBinaryPath(input.binaryPath?.trim() || devinSettings.binaryPath, {
          env: resolveDevinAcpEnvironment(environment),
        }),
        {
          childProcessSpawner,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(input.instanceId ? { instanceId: input.instanceId } : {}),
          ...(Object.keys(environment).length > 0 ? { environment } : {}),
          ...(input.forceReload === true ? { forceReload: true } : {}),
        },
      ).pipe(
        // Discovery is infallible by design: CLI failures land in result.error so the
        // picker degrades to "no skills" instead of tearing down the query path.
        Effect.map((result) => ({
          skills: result.skills,
          source: result.source,
          cached: result.cached,
        })),
      );
    };

    const stopAll: DevinAdapterShape["stopAll"] = () =>
      Effect.suspend(() =>
        Effect.forEach(new Set([...sessions.keys(), ...wedgeRecoveries.keys()]), stopSession, {
          discard: true,
        }),
      );

    yield* Effect.addFinalizer(() =>
      Effect.forEach(Array.from(sessions.values()), (ctx) => stopSessionInternal(ctx), {
        discard: true,
      }).pipe(
        Effect.tap(() => PubSub.shutdown(runtimeEventPubSub)),
        Effect.tap(() => managedNativeEventLogger?.close() ?? Effect.void),
      ),
    );
    // Registered after the stopAll finalizer so LIFO teardown closes the
    // recovery scope first: an in-flight recovery must not restart a session
    // after stopAll has already torn every session down.
    yield* Effect.addFinalizer(() => Scope.close(wedgeRecoveryScope, Exit.void));

    const streamEvents = Stream.fromPubSub(runtimeEventPubSub);

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
        conversationRollback: "restart-session",
        supportsRuntimeModelList: true,
        supportsTurnSteering: true,
      },
      startSession,
      sendTurn,
      steerTurn,
      interruptTurn,
      stopTask,
      backgroundTask,
      readThread,
      rollbackThread,
      respondToRequest,
      respondToUserInput,
      stopSession,
      listSessions,
      getComposerCapabilities,
      listCommands,
      compactThread,
      listModels,
      listSkills,
      hasSession,
      stopAll,
      streamEvents,
    } satisfies DevinAdapterShape;
  });
}

export const DevinAdapterLive = Layer.effect(DevinAdapter, makeDevinAdapter());

export function makeDevinAdapterLive(
  devinSettings: DevinAcpRuntimeSettings = {},
  options?: DevinAdapterLiveOptions,
) {
  return Layer.effect(DevinAdapter, makeDevinAdapter(devinSettings, options));
}
