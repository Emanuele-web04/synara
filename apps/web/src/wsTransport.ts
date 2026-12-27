import { type CanvasStreamEvent, WS_CANVAS_LIBRARY_CAPABILITY } from "@synara/contracts";
import { readWorkspaceFrame } from "./lib/hosts/workspaceFrame";

import {
  ProductTurnObserver,
  productRpcActivity,
  trackProductAnalytics,
  trackReliabilityIssue,
} from "./lib/productAnalytics";
import { recordFeedbackError } from "./lib/feedbackLog";
import { diagnosticIssueReason } from "@synara/shared/diagnosticIssue";
import {
  createCompactShellStreamDecoder,
  createCompactThreadStreamDecoder,
} from "@synara/shared/wsCompactWire";
import { recordRendererActivity, rendererRpcActivity } from "./lib/rendererErrorDiagnostics";

import {
  ALTO_ACCESS_ERROR_CODES,
  ORCHESTRATION_STREAM_OVERFLOW_CODE,
  ORCHESTRATION_WS_CHANNELS,
  ORCHESTRATION_WS_METHODS,
  WS_BOOTSTRAP_METHOD,
  WS_BOOTSTRAP_PATH,
  WS_CHANNELS,
  WS_CLIENT_REQUIRED_CAPABILITIES,
  WS_COMPATIBILITY_QUERY,
  WS_FEATURE_PATH,
  WS_FEATURE_UNCOMPRESSED_QUERY,
  WS_NEGOTIATE_HTTP_PATH,
  WS_NEGOTIATE_QUERY,
  WS_PROTOCOL_EPOCH,
  WS_PROTOCOL_MAX_REVISION,
  WS_PROTOCOL_MIN_REVISION,
  WS_PROJECT_FILE_WATCH_CAPABILITY,
  WS_TURN_DISPATCH_SETTLEMENT_CAPABILITY,
  WS_PROJECT_IMPORT_LOOKUP_CAPABILITY,
  WS_GIT_ACTION_RECOVERY_CAPABILITY,
  WS_MATES_CAPABILITY,
  WS_SWARMS_CAPABILITY,
  WS_INBOX_CHAT_RECAPS_CAPABILITY,
  WS_STORAGE_USAGE_CAPABILITY,
  WS_SHELL_RESUME_CAPABILITY,
  WS_COMPACT_WIRE_CAPABILITY,
  WsRpcError,
  type ClientOrchestrationCommand,
  type OrchestrationSettleTurnDispatchResult,
  DEVICE_WS_CHANNELS,
  DEVICE_WS_METHODS,
  COMPUTER_WS_CHANNELS,
  COMPUTER_WS_METHODS,
  WsBootstrapNegotiateResult,
  RemoteConnectionUnavailable,
  WsBootstrapRpcGroup,
  WsDeviceRpcGroup,
  WsComputerRpcGroup,
  WS_METHODS,
  WsCompatibilityError,
  WsFeatureRpcGroup,
  WsProjectAgentRpcGroup,
  WsSwarmRpcGroup,
  WsMatesRpcGroup,
  WsInboxRecapsRpcGroup,
  type AutomationStreamEvent,
  type TodoStreamEvent,
  type MateStreamEvent,
  type ChatRecapStreamEvent,
  type GitActionProgressEvent,
  type GitCreateDetachedWorktreeResult,
  type GitRunStackedActionResult,
  type GitWorktreeSetupProgressEvent,
  type GitHubProjectProvisionProgressEvent,
  type GitHubProjectProvisionResult,
  type OrchestrationEvent,
  type OrchestrationShellStreamItem,
  type OrchestrationShellWireStreamItem,
  type OrchestrationThreadStreamItem,
  type OrchestrationThreadWireStreamItem,
  type ProjectAgentStreamEvent,
  type ProjectDevServerEvent,
  type ProjectFileChangeEvent,
  type ProjectWatchFileInput,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerLifecycleStreamEvent,
  type ServerProviderStatusesUpdatedPayload,
  type ServerKeepAwakeUpdatedPayload,
  type ServerSettingsUpdatedPayload,
  type DeviceEvent,
  type ComputerEvent,
  type TerminalEvent,
  type WsPush,
  type WsPushChannel,
  type WsPushMessage,
  TASKS_UNAVAILABLE_ERROR_CODE,
  ThreadId,
} from "@synara/contracts";
import {
  Cause,
  Data,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  Schema,
  Scope,
  Stream,
} from "effect";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/unstable/rpc";
import * as Socket from "effect/unstable/socket/Socket";

import { APP_VERSION } from "./branding";
import { t } from "./i18n/bootTranslator";
import { isRequestOutcomeUnknown } from "./lib/requestOutcome";
import {
  getRpcCapacityRetryAfterMs,
  getUnaryRpcCapacityRetryDelayMs,
  isRpcCapacityExceededError,
  MAX_UNARY_RPC_CAPACITY_RETRY_ATTEMPTS,
  UNARY_RPC_CAPACITY_QUEUE_WAIT_MS,
} from "./lib/expensiveReadRetry";
import { RpcRequestQueue, RpcRequestQueueWaitExpiredError } from "./lib/rpcRequestQueue";
import {
  classifyWsRequest,
  makeWsRequestCapacityError,
  WS_REQUEST_CLASS_LIMITS,
  type WsRequestClass,
} from "@synara/shared/wsRequestClass";
import {
  classifyRpcTransportFailure,
  describeTransportFailureForDiagnostics,
  formatTransportFailureMessage,
  markRequestNotSent,
  type RpcTransportFailure,
} from "./lib/rpcTransportFailure";
import {
  buildThreadSubscribeInput,
  clearThreadDetailResumeCursor,
} from "./threadDetailResumeCursors";
import { trackWsTurnSettlement, type WsTransportState } from "./wsTransportEvents";
import {
  createInitialWsRecoveryState,
  isWsRecoveryCandidateFailed,
  isWsRecoveryTripped,
  wsRecoveryOnApplicationSuccess,
  wsRecoveryOnEscalationCheck,
  wsRecoveryOnProtocolFailure,
  wsRecoveryOnReconnectAttempt,
  wsRecoveryOnScheduled,
  wsRecoveryOnScheduledRunStart,
  wsRecoveryOnSessionAdopted,
  wsRecoveryOnTripped,
  type WsRecoveryState,
} from "./wsTransportRecovery";
import {
  resetAllStreamRetries,
  resetStreamRetryKey,
  type StreamRetryField,
  type StreamRetryReset,
} from "./wsTransportStreamRetries";

type PushListener<C extends WsPushChannel> = (message: WsPushMessage<C>) => void;

type RpcClientEffect = typeof makeRpcClient;
type RpcClientInstance =
  RpcClientEffect extends Effect.Effect<infer Client, any, any> ? Client : never;

type ProjectFileChangeSubscription = {
  readonly input: ProjectWatchFileInput;
  readonly listeners: Set<(event: ProjectFileChangeEvent) => void>;
};

interface FeatureSession {
  readonly id: number;
  failed: boolean;
}

function settleNothing(): void {}

export function projectFileChangeStreamKey(input: ProjectWatchFileInput): string {
  return `projects.file-change:${input.cwd.length}:${input.cwd}${input.relativePath}`;
}

class WsTransportRpcError extends Data.TaggedError("WsTransportRpcError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class WsTransportRequestInterruptedError extends Data.TaggedError(
  "WsTransportRequestInterruptedError",
)<{
  readonly message: string;
  readonly code:
    | "WS_REQUEST_TIMEOUT"
    | "WS_REQUEST_ABORTED"
    | "WS_REQUEST_RECONNECTED"
    | "WS_TURN_SETTLEMENT_UNAVAILABLE";
  readonly method: string;
  readonly timeoutMs?: number;
  readonly cause?: unknown;
  readonly retryable?: boolean;
  /** not_sent is only granted by the pre-flight send wrapper; a written request whose result was lost is unknown and not replayed. */
  readonly delivery?: "not_sent" | "unknown";
}> {}

/** Interrupts have no typed channel out of runPromise; they surface as the squashed "All fibers interrupted" Error or disposal defects. */
export function isRuntimeInterruptFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.message === "All fibers interrupted without error" ||
    error.message === "Missing runtime for WebSocket RPC client" ||
    error.message.includes("ManagedRuntime disposed")
  );
}

export interface WsRequestOptions {
  readonly timeoutMs?: number | null;
  readonly signal?: AbortSignal;
}

interface RequestAbortScope {
  readonly signal: AbortSignal | undefined;
  readonly didTimeout: () => boolean;
  readonly cleanup: () => void;
}

export function makeRequestAbortScope(
  options?: WsRequestOptions,
  deadlineStart?: Promise<unknown> | null,
): RequestAbortScope {
  const timeoutMs = options?.timeoutMs;
  if (timeoutMs !== undefined && timeoutMs !== null) {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
      throw new RangeError("WebSocket RPC timeoutMs must be a finite non-negative number or null.");
    }
  }
  if (timeoutMs === undefined || timeoutMs === null) {
    return {
      signal: options?.signal,
      didTimeout: () => false,
      cleanup: () => undefined,
    };
  }

  const controller = new AbortController();
  let timedOut = false;
  let cleanedUp = false;
  const externalSignal = options?.signal;
  const abortFromExternal = () => {
    if (!controller.signal.aborted) controller.abort(externalSignal?.reason);
  };
  if (externalSignal?.aborted) {
    abortFromExternal();
  } else {
    externalSignal?.addEventListener("abort", abortFromExternal, { once: true });
  }
  let timeoutId: ReturnType<typeof globalThis.setTimeout> | undefined;
  const startDeadline = () => {
    if (cleanedUp || controller.signal.aborted) return;
    timeoutId = globalThis.setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };
  if (deadlineStart) void deadlineStart.then(startDeadline, startDeadline);
  else startDeadline();

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (cleanedUp) return;
      cleanedUp = true;
      globalThis.clearTimeout(timeoutId);
      externalSignal?.removeEventListener("abort", abortFromExternal);
    },
  };
}

function awaitWithAbort<A>(promise: Promise<A>, signal: AbortSignal | undefined): Promise<A> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<A>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

// The device group is macOS-only but the client carries its methods everywhere so the server's refusal renders the pane's blocked state.
const makeRpcClient = RpcClient.make(
  WsFeatureRpcGroup.merge(WsDeviceRpcGroup)
    .merge(WsComputerRpcGroup)
    .merge(WsProjectAgentRpcGroup)
    .merge(WsMatesRpcGroup)
    .merge(WsInboxRecapsRpcGroup)
    .merge(WsSwarmRpcGroup),
);
const makeBootstrapRpcClient = RpcClient.make(WsBootstrapRpcGroup);
const REQUEST_TIMEOUT_MS = 60_000;
const STARTUP_PREFETCH_MAX_HELD_ITEMS = 500;
const STARTUP_THREAD_PREFETCH_EXPIRY_MS = 10_000;
// Hold the shell snapshot briefly for the thread snapshot right behind it so both hydrate in one React render.
const STARTUP_PREFETCH_COALESCE_WAIT_MS = 60;
const STREAM_BACKED_REQUEST_METHODS: ReadonlySet<string> = new Set([
  WS_METHODS.gitRunStackedAction,
  WS_METHODS.gitCreateDetachedWorktree,
  WS_METHODS.projectsProvisionFromGitHub,
]);
const INITIAL_RECONNECT_RETRY_MS = 100;
/** A socket-level protocol failure must revive the session: the latched currentError fails every request until the runtime is replaced. */
const DEFECT_CIRCUIT_BREAKER_THRESHOLD = 2;
const RECOVERY_ESCALATION_LOG_MS = 20_000;
const TRIPPED_RECOVERY_MESSAGE =
  "Connection recovery stopped. Reload the app and check the operation's status.";
const MAX_RECONNECT_RETRY_MS = 5_000;
const MAX_REMOTE_RECONNECT_RETRY_MS = 60_000;

export function getReconnectRetryDelayMs(attempt: number, maxMs = MAX_RECONNECT_RETRY_MS): number {
  const exponent = Math.max(0, Math.min(Math.trunc(attempt), 16));
  return Math.min(INITIAL_RECONNECT_RETRY_MS * 2 ** exponent, maxMs);
}

function clearWindowTimeout(timeoutId: number): void {
  window.clearTimeout(timeoutId);
}

function delayWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(signal.reason);
    };
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      signal.removeEventListener("abort", onAbort);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function delayMs(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal) return delayWithAbort(ms, signal);
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function resolveRpcUrl(rawUrl: string, path: string): string {
  const url = new URL(rawUrl);
  // The endpoint is captured at construction so controller requests never inherit a remote prefix.
  const prefix = url.pathname.endsWith(WS_FEATURE_PATH)
    ? url.pathname.slice(0, -WS_FEATURE_PATH.length)
    : url.pathname.replace(/\/$/, "");
  url.pathname = `${prefix}${path}`;
  return url.toString();
}

export function rawSocketUrl(explicitUrl: string | null): string {
  if (explicitUrl) return explicitUrl;
  const bridgeUrl = readWorkspaceFrame()?.controllerWsUrl ?? window.desktopBridge?.getWsUrl();
  const envUrl = import.meta.env.VITE_WS_URL as string | undefined;
  return bridgeUrl && bridgeUrl.length > 0
    ? bridgeUrl
    : envUrl && envUrl.length > 0
      ? envUrl
      : `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.hostname}:${window.location.port}`;
}

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

export const LOCAL_BACKEND_UNCOMPRESSED_STORAGE_KEY = "synara:local-backend-uncompressed";

function readLocalBackendUncompressedOverride(): boolean {
  try {
    return window.localStorage?.getItem(LOCAL_BACKEND_UNCOMPRESSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Loopback alone is not enough: an SSH tunnel or local proxy also looks like 127.0.0.1, so browsers need the declared override. */
export function shouldDeclineCompressionForLocalBackend(input: {
  readonly constructedWithUrl: boolean;
  readonly socketUrl: string;
  readonly inWorkspaceFrame: boolean;
  readonly desktopWsUrl: string | null | undefined;
  readonly browserOverride: boolean;
}): boolean {
  if (input.constructedWithUrl || input.inWorkspaceFrame) return false;
  let url: URL;
  try {
    url = new URL(input.socketUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "ws:" || !LOOPBACK_HOSTNAMES.has(url.hostname)) return false;
  if (url.pathname.startsWith("/ws/remote/")) return false;
  if (input.desktopWsUrl) return input.desktopWsUrl === input.socketUrl;
  return input.browserOverride;
}

export function makeSocketUrl(explicitUrl: string | null, path: string): string {
  return resolveRpcUrl(rawSocketUrl(explicitUrl), path);
}

export function makeFeatureSocketUrl(
  explicitUrl: string | null,
  compatibility: WsBootstrapNegotiateResult,
  options: { readonly declineCompression?: boolean } = {},
): string {
  const url = new URL(makeSocketUrl(explicitUrl, WS_FEATURE_PATH));
  url.searchParams.set(WS_COMPATIBILITY_QUERY.clientBuild, APP_VERSION);
  url.searchParams.set(WS_COMPATIBILITY_QUERY.protocolEpoch, String(compatibility.protocolEpoch));
  url.searchParams.set(
    WS_COMPATIBILITY_QUERY.protocolRevision,
    String(compatibility.negotiatedRevision),
  );
  url.searchParams.set(WS_COMPATIBILITY_QUERY.serverInstanceId, compatibility.serverInstanceId);
  if (compatibility.remoteAttachmentId)
    url.searchParams.set("remoteAttachment", compatibility.remoteAttachmentId);
  else if (options.declineCompression)
    url.searchParams.set(WS_FEATURE_UNCOMPRESSED_QUERY.name, WS_FEATURE_UNCOMPRESSED_QUERY.value);
  return url.toString();
}

export function makeNegotiateHttpUrl(explicitUrl: string | null): string {
  const url = new URL(makeSocketUrl(explicitUrl, WS_NEGOTIATE_HTTP_PATH));
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.searchParams.set(WS_NEGOTIATE_QUERY.clientBuild, APP_VERSION);
  url.searchParams.set(WS_NEGOTIATE_QUERY.protocolEpoch, String(WS_PROTOCOL_EPOCH));
  url.searchParams.set(WS_NEGOTIATE_QUERY.minRevision, String(WS_PROTOCOL_MIN_REVISION));
  url.searchParams.set(WS_NEGOTIATE_QUERY.maxRevision, String(WS_PROTOCOL_MAX_REVISION));
  for (const capability of WS_CLIENT_REQUIRED_CAPABILITIES) {
    url.searchParams.append(WS_NEGOTIATE_QUERY.requiredCapability, capability);
  }
  return url.toString();
}

export class RemoteConnectionUnavailableError extends Error {
  constructor(readonly state: typeof RemoteConnectionUnavailable.Type.state) {
    super("Remote host negotiation unavailable");
    this.name = "RemoteConnectionUnavailableError";
  }
}

class RemoteNegotiationCooldownError extends Error {
  constructor(readonly retryAfterMs: number) {
    super("Remote host is waiting for its retry deadline");
  }
}

const NEGOTIATE_HTTP_TIMEOUT_MS = 5_000;

export async function negotiateOverHttp(
  explicitUrl: string | null,
  lifetimeSignal?: AbortSignal,
): Promise<WsBootstrapNegotiateResult | null> {
  // Browsers apply no default fetch timeout; a stalled connection would wedge the transport and skip the bootstrap fallback.
  const remote = new URL(rawSocketUrl(explicitUrl)).pathname.startsWith("/ws/remote/");
  const deadline = AbortSignal.timeout(remote ? 60_000 : NEGOTIATE_HTTP_TIMEOUT_MS);
  const signal = lifetimeSignal ? AbortSignal.any([lifetimeSignal, deadline]) : deadline;
  let response: Response;
  try {
    response = await fetch(makeNegotiateHttpUrl(explicitUrl), { cache: "no-store", signal });
  } catch {
    return null;
  }
  if (response.status === 426) {
    const body: unknown = await response.json().catch(() => null);
    const issue = Schema.decodeUnknownOption(WsCompatibilityError)(body);
    if (Option.isSome(issue)) throw issue.value;
    throw new Error("WebSocket negotiation was refused with an unreadable 426 response.");
  }
  if (remote && response.status === 409) {
    const body: unknown = await response.json().catch(() => null);
    const unavailable = Schema.decodeUnknownOption(RemoteConnectionUnavailable)(body);
    if (Option.isSome(unavailable)) {
      throw new RemoteConnectionUnavailableError(unavailable.value.state);
    }
    void response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.ok) {
    // Release the error body immediately so the legacy bootstrap is not held by a possibly stalled body.
    void response.body?.cancel().catch(() => undefined);
    if (remote && response.status === 503) {
      const retryAfter = response.headers.get("Retry-After");
      if (retryAfter && /^\d+$/.test(retryAfter)) {
        const retryAfterMs = Number(retryAfter) * 1_000;
        if (Number.isSafeInteger(retryAfterMs) && retryAfterMs > 0) {
          throw new RemoteNegotiationCooldownError(
            Math.min(retryAfterMs, MAX_REMOTE_RECONNECT_RETRY_MS),
          );
        }
      }
    }
    return null;
  }
  const body: unknown = await response.json().catch(() => null);
  const result = Schema.decodeUnknownOption(WsBootstrapNegotiateResult)(body);
  return Option.isSome(result) ? result.value : null;
}

// A 90s upgrade budget covers observed 45-60s stalls plus startup and transfer overhead.
const SOCKET_OPEN_TIMEOUT_MS = 90_000;
const SOCKET_SILENCE_TIMEOUT_MS = 180_000;
const FEATURE_CONNECTION_PROBE_TIMEOUT_MS = 180_000;
const MAX_STREAM_OVERFLOW_RETRIES = 8;
const SERVER_CONFIG_BOOT_SNAPSHOT_MAX_AGE_MS = 10_000;

interface ProtocolLayerHooks {
  readonly onProtocolFailure?: (error: unknown) => void;
  readonly openTimeoutMs?: number;
}

function makeProtocolLayer(url: string, hooks?: ProtocolLayerHooks) {
  const socketLayer = Socket.layerWebSocket(url, {
    openTimeout: hooks?.openTimeoutMs ?? SOCKET_OPEN_TIMEOUT_MS,
  }).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal));
  // JSON keeps the wire format symmetric with any server build; web and server are often built independently.
  return Layer.effect(RpcClient.Protocol)(
    RpcClient.Protocol.make(
      Effect.fnUntraced(function* (writeResponse) {
        const socket = yield* Socket.Socket;
        const serialization = yield* RpcSerialization.RpcSerialization;
        const parser = serialization.makeUnsafe();
        const write = yield* socket.writer;
        let currentError: RpcClientError.RpcClientError | undefined;
        let lastServerFrameAt: number | undefined;
        const reportFailure = (error: RpcClientError.RpcClientError) => {
          if (currentError) return Effect.void;
          currentError = error;
          hooks?.onProtocolFailure?.(error);
          return writeResponse({ _tag: "ClientProtocolError", error });
        };

        // The default pinger drops a connection after one missed 5s pong a blocked server cannot answer; any inbound frame proves liveness.
        yield* socket
          .runRaw(
            (message) => {
              lastServerFrameAt = performance.now();
              try {
                const responses = parser.decode(message) as Array<
                  Parameters<Parameters<RpcClient.Protocol["Service"]["run"]>[0]>[0]
                >;
                return Effect.forEach(
                  responses,
                  (response) =>
                    response._tag === "Defect"
                      ? // Effect broadcasts this frame to every in-flight RPC, so treat their delivery as unknown so mutations can reconcile it.
                        reportFailure(
                          new RpcClientError.RpcClientError({
                            reason: new RpcClientError.RpcClientDefect({
                              message: "Server sent a connection-wide RPC defect",
                              cause: undefined,
                            }),
                          }),
                        )
                      : writeResponse(response),
                  { discard: true },
                );
              } catch (cause) {
                return reportFailure(
                  new RpcClientError.RpcClientError({
                    reason: new RpcClientError.RpcClientDefect({
                      message: "Error decoding message",
                      cause,
                    }),
                  }),
                );
              }
            },
            {
              onOpen: Effect.sync(() => {
                lastServerFrameAt = performance.now();
              }),
            },
          )
          .pipe(
            Effect.flatMap(() =>
              reportFailure(
                new RpcClientError.RpcClientError({
                  reason: new Socket.SocketCloseError({ code: 1000 }),
                }),
              ),
            ),
            Effect.catchCause((cause) => {
              if (Cause.hasInterruptsOnly(cause)) return Effect.void;
              const error = Cause.squash(cause);
              return reportFailure(
                new RpcClientError.RpcClientError({
                  reason: Schema.is(Socket.SocketError)(error)
                    ? error.reason
                    : new RpcClientError.RpcClientDefect({
                        message: "Socket protocol failed",
                        cause: error,
                      }),
                }),
              );
            }),
            Effect.forkScoped,
          );
        const SOCKET_PING_INTERVAL_MS = 20_000;
        yield* Effect.gen(function* () {
          while (!currentError) {
            const elapsedMs =
              lastServerFrameAt === undefined
                ? 0
                : Math.max(0, performance.now() - lastServerFrameAt);
            const delayMs =
              lastServerFrameAt === undefined
                ? SOCKET_PING_INTERVAL_MS
                : Math.min(
                    SOCKET_PING_INTERVAL_MS,
                    Math.max(1_000, SOCKET_SILENCE_TIMEOUT_MS - elapsedMs),
                  );
            yield* Effect.sleep(delayMs);
            if (currentError) return;
            if (
              lastServerFrameAt !== undefined &&
              performance.now() - lastServerFrameAt >= SOCKET_SILENCE_TIMEOUT_MS
            ) {
              yield* reportFailure(
                new RpcClientError.RpcClientError({
                  reason: new Socket.SocketReadError({
                    cause: new Error("No server frames received for 180000ms"),
                  }),
                }),
              );
              return;
            }
            const encoded = parser.encode({ _tag: "Ping" });
            if (encoded !== undefined) {
              yield* write(encoded);
            }
          }
        }).pipe(Effect.ignore, Effect.forkScoped);
        return {
          send(request) {
            if (currentError) {
              // Only this pre-flight refusal proves a Request never reached the writer; in-flight calls keep unknown delivery.
              return Effect.fail(
                request._tag === "Request"
                  ? markRequestNotSent(
                      new RpcClientError.RpcClientError({ reason: currentError.reason }),
                    )
                  : currentError,
              );
            }
            const encoded = parser.encode(request);
            return encoded === undefined ? Effect.void : Effect.orDie(write(encoded));
          },
          supportsAck: true,
          supportsTransferables: false,
        };
      }),
    ),
  ).pipe(Layer.provide(Layer.mergeAll(socketLayer, RpcSerialization.layerJson)));
}

const MATES_METHOD_PREFIX = "mates.";
const MATES_HOST_UNAVAILABLE_MESSAGE = "Mates aren't available on this host.";

/** Pre-SynMate hosts answer mates.* with a connection-wide RPC defect that tears down every request, so refuse locally. */
export function matesRefusalForHost(
  method: string,
  capabilities: ReadonlyArray<string> | undefined,
): WsRpcError | null {
  if (!method.startsWith(MATES_METHOD_PREFIX)) return null;
  if (capabilities?.includes(WS_MATES_CAPABILITY)) return null;
  return new WsRpcError({
    message: MATES_HOST_UNAVAILABLE_MESSAGE,
    code: "FEATURE_UNAVAILABLE",
    retryable: false,
  });
}

const SWARM_METHOD_PREFIX = "swarm.";

export function swarmsRefusalForHost(
  method: string,
  capabilities: ReadonlyArray<string> | undefined,
): WsRpcError | null {
  if (!method.startsWith(SWARM_METHOD_PREFIX)) return null;
  if (capabilities?.includes(WS_SWARMS_CAPABILITY)) return null;
  return new WsRpcError({
    message: t("chat:swarm_hostUnavailable"),
    code: "FEATURE_UNAVAILABLE",
    retryable: false,
  });
}

const INBOX_RECAPS_METHOD_PREFIX = "inbox.recaps.";
const INBOX_RECAPS_HOST_UNAVAILABLE_MESSAGE = "Chat recaps are not available on this host.";

export function inboxRecapsRefusalForHost(
  method: string,
  capabilities: ReadonlyArray<string> | undefined,
): WsRpcError | null {
  if (!method.startsWith(INBOX_RECAPS_METHOD_PREFIX)) return null;
  if (capabilities?.includes(WS_INBOX_CHAT_RECAPS_CAPABILITY)) return null;
  return new WsRpcError({
    message: INBOX_RECAPS_HOST_UNAVAILABLE_MESSAGE,
    code: "FEATURE_UNAVAILABLE",
    retryable: false,
  });
}

const STORAGE_METHODS: ReadonlySet<string> = new Set([
  WS_METHODS.serverGetStorageUsage,
  WS_METHODS.serverGetWorktreeFolders,
  WS_METHODS.serverCleanStorage,
]);
const STORAGE_HOST_UNAVAILABLE_MESSAGE = "Update Synara on that computer to see its storage.";

export function storageRefusalForHost(
  method: string,
  capabilities: ReadonlyArray<string> | undefined,
): WsRpcError | null {
  if (!STORAGE_METHODS.has(method)) return null;
  if (capabilities?.includes(WS_STORAGE_USAGE_CAPABILITY)) return null;
  return new WsRpcError({
    message: STORAGE_HOST_UNAVAILABLE_MESSAGE,
    code: "FEATURE_UNAVAILABLE",
    retryable: false,
  });
}

function causeToError(cause: Cause.Cause<unknown>): Error {
  const error = Cause.squash(cause);
  return error instanceof Error ? error : new Error(String(error));
}

const STREAM_ADMISSION_ERROR_CODES = new Set([
  "STREAM_DUPLICATE_SUBSCRIPTION",
  "STREAM_CAPACITY_EXCEEDED",
  "THREAD_STREAM_CAPACITY_EXCEEDED",
  "THREAD_SNAPSHOT_NOT_FOUND",
  "WS_NEGOTIATION_REQUIRED",
  "WS_PROTOCOL_INCOMPATIBLE",
  "WS_CAPABILITIES_INCOMPATIBLE",
  // A file watcher failure is scoped to an optional panel; reconnecting every RPC stream cannot repair it.
  "PROJECT_FILE_WATCH_FAILED",
  // Snapshot-fence failures belong to one stream's read model; tearing down the socket interrupts unrelated requests and fixes nothing.
  "ORCHESTRATION_RESNAPSHOT_REQUIRED",
  "ORCHESTRATION_SNAPSHOT_STALLED",
  ORCHESTRATION_STREAM_OVERFLOW_CODE,
  "ORCHESTRATION_PROJECTION_STATE_INCOMPLETE",
  // A server refusing Tasks or SynMate does so for good; reconnecting the socket would only be refused again.
  TASKS_UNAVAILABLE_ERROR_CODE,
  "FEATURE_UNAVAILABLE",
  ...Object.values(ALTO_ACCESS_ERROR_CODES),
]);

const RESNAPSHOT_REQUIRED_ERROR_CODE = "ORCHESTRATION_RESNAPSHOT_REQUIRED";

// Snapshot faults clear only on server-side recovery; the stream must not die (the shell stream has no fallback) nor hammer the server.
const SNAPSHOT_FAULT_ERROR_CODES = new Set([
  "ORCHESTRATION_SNAPSHOT_STALLED",
  "ORCHESTRATION_PROJECTION_STATE_INCOMPLETE",
  RESNAPSHOT_REQUIRED_ERROR_CODE,
]);
export const SNAPSHOT_FAULT_RETRY_MS = 30_000;

export function getSnapshotFaultRetryDelayMs(cause: Cause.Cause<unknown>): number | null {
  for (const reason of cause.reasons) {
    if (!Cause.isFailReason(reason)) continue;
    const error = reason.error;
    if (!error || typeof error !== "object") continue;
    const code = "code" in error ? error.code : undefined;
    if (typeof code === "string" && SNAPSHOT_FAULT_ERROR_CODES.has(code)) {
      return SNAPSHOT_FAULT_RETRY_MS;
    }
  }
  return null;
}
const TERMINAL_COMPATIBILITY_ERROR_CODES = new Set([
  "WS_NEGOTIATION_REQUIRED",
  "WS_PROTOCOL_INCOMPATIBLE",
  "WS_CAPABILITIES_INCOMPATIBLE",
]);

export function isTerminalCompatibilityFailure(error: unknown): boolean {
  return (
    (Schema.is(WsCompatibilityError)(error) && error.retryable === false) ||
    (typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string" &&
      TERMINAL_COMPATIBILITY_ERROR_CODES.has(error.code))
  );
}

function isTerminalConnectionFailure(error: unknown): boolean {
  return error instanceof RemoteConnectionUnavailableError || isTerminalCompatibilityFailure(error);
}

/** Compare against the last successful identity: a failed reconnect clears the negotiation and would hide a server restore. */
export function serverIdentityChanged(
  lastKnownServerInstanceId: string | null,
  negotiatedServerInstanceId: string,
): boolean {
  return (
    lastKnownServerInstanceId !== null && lastKnownServerInstanceId !== negotiatedServerInstanceId
  );
}

export function getTerminalCompatibilityError(error: unknown): WsCompatibilityError | null {
  return Schema.is(WsCompatibilityError)(error) && error.retryable === false ? error : null;
}

export function shouldReconnectAfterStreamFailure(cause: Cause.Cause<unknown>): boolean {
  return !cause.reasons.some((reason) => {
    if (!Cause.isFailReason(reason)) return false;
    const error = reason.error;
    if (!error || typeof error !== "object") return false;
    const code = "code" in error ? error.code : undefined;
    return typeof code === "string" && STREAM_ADMISSION_ERROR_CODES.has(code);
  });
}

const RETRYABLE_STREAM_CAPACITY_ERROR_CODES = new Set([
  "STREAM_CAPACITY_EXCEEDED",
  "THREAD_STREAM_CAPACITY_EXCEEDED",
]);
const DEFAULT_STREAM_CAPACITY_RETRY_MS = 1_000;
const MAX_STREAM_CAPACITY_RETRY_MS = 10_000;
const INITIAL_UNEXPECTED_STREAM_COMPLETION_RETRY_MS = 100;
const MAX_UNEXPECTED_STREAM_COMPLETION_RETRY_MS = 5_000;
const STABLE_STREAM_LIFETIME_MS = 10_000;
const PROJECT_FILE_WATCH_FAILED_ERROR_CODE = "PROJECT_FILE_WATCH_FAILED";
const INITIAL_PROJECT_FILE_WATCH_RETRY_MS = 500;
const MAX_PROJECT_FILE_WATCH_RETRY_MS = 8_000;
export const MAX_PROJECT_FILE_WATCH_RETRY_ATTEMPTS = 5;

export function getProjectFileWatchRetryDelayMs(
  cause: Cause.Cause<unknown>,
  previousAttempts: number,
): number | null {
  if (previousAttempts >= MAX_PROJECT_FILE_WATCH_RETRY_ATTEMPTS) return null;
  for (const reason of cause.reasons) {
    if (!Cause.isFailReason(reason)) continue;
    const error = reason.error;
    if (!error || typeof error !== "object") continue;
    const code = "code" in error ? error.code : undefined;
    if (code !== PROJECT_FILE_WATCH_FAILED_ERROR_CODE) continue;
    return Math.min(
      INITIAL_PROJECT_FILE_WATCH_RETRY_MS * 2 ** previousAttempts,
      MAX_PROJECT_FILE_WATCH_RETRY_MS,
    );
  }
  return null;
}

/** The delay heals a dropped subscription without letting an immediately-completing stream spin the renderer's event loop. */
export function getUnexpectedStreamCompletionRetryDelayMs(attempt: number): number {
  const exponent = Math.max(0, Math.min(Math.trunc(attempt) - 1, 16));
  return Math.min(
    INITIAL_UNEXPECTED_STREAM_COMPLETION_RETRY_MS * 2 ** exponent,
    MAX_UNEXPECTED_STREAM_COMPLETION_RETRY_MS,
  );
}

export { getUnaryRpcCapacityRetryDelayMs, MAX_UNARY_RPC_CAPACITY_RETRY_ATTEMPTS };

/** Capacity rejections are retryable admission failures; retry in place rather than dropping the stream or reconnecting the socket. */
export function getStreamCapacityRetryDelayMs(cause: Cause.Cause<unknown>): number | null {
  for (const reason of cause.reasons) {
    if (!Cause.isFailReason(reason)) continue;
    const error = reason.error;
    if (!error || typeof error !== "object") continue;
    const code = "code" in error ? error.code : undefined;
    if (typeof code !== "string" || !RETRYABLE_STREAM_CAPACITY_ERROR_CODES.has(code)) continue;
    if ("retryable" in error && error.retryable === false) continue;
    const retryAfterMs = "retryAfterMs" in error ? error.retryAfterMs : undefined;
    return typeof retryAfterMs === "number" && retryAfterMs > 0
      ? retryAfterMs
      : DEFAULT_STREAM_CAPACITY_RETRY_MS;
  }
  return null;
}

const RETRYABLE_STREAM_DUPLICATE_ERROR_CODES = new Set([
  "STREAM_DUPLICATE_SUBSCRIPTION",
  "THREAD_STREAM_DUPLICATE_SUBSCRIPTION",
]);
const DEFAULT_STREAM_DUPLICATE_RETRY_MS = 250;
export const MAX_STREAM_DUPLICATE_RETRY_ATTEMPTS = 5;
const THREAD_SNAPSHOT_BOOTSTRAP_ERROR_CODE = "THREAD_SNAPSHOT_NOT_FOUND";
const DEFAULT_THREAD_SNAPSHOT_BOOTSTRAP_RETRY_MS = 100;
const MAX_THREAD_SNAPSHOT_BOOTSTRAP_RETRY_MS = 2_000;
export const MAX_THREAD_SNAPSHOT_BOOTSTRAP_RETRY_ATTEMPTS = 12;

/** A cancel then fast resubscribe races the server-side lease release, so retry in place to let the stale lease drain. */
export function getStreamDuplicateRetryDelayMs(
  cause: Cause.Cause<unknown>,
  previousAttempts: number,
): number | null {
  if (previousAttempts >= MAX_STREAM_DUPLICATE_RETRY_ATTEMPTS) return null;
  for (const reason of cause.reasons) {
    if (!Cause.isFailReason(reason)) continue;
    const error = reason.error;
    if (!error || typeof error !== "object") continue;
    const code = "code" in error ? error.code : undefined;
    if (typeof code !== "string" || !RETRYABLE_STREAM_DUPLICATE_ERROR_CODES.has(code)) continue;
    const retryAfterMs = "retryAfterMs" in error ? error.retryAfterMs : undefined;
    return typeof retryAfterMs === "number" && retryAfterMs > 0
      ? retryAfterMs
      : DEFAULT_STREAM_DUPLICATE_RETRY_MS;
  }
  return null;
}

/** A visible draft subscribes before thread.create is projected and hits THREAD_SNAPSHOT_NOT_FOUND; retry that race in place. */
export function getThreadSnapshotBootstrapRetryDelayMs(
  cause: Cause.Cause<unknown>,
  previousAttempts: number,
): number | null {
  if (previousAttempts >= MAX_THREAD_SNAPSHOT_BOOTSTRAP_RETRY_ATTEMPTS) return null;
  for (const reason of cause.reasons) {
    if (!Cause.isFailReason(reason)) continue;
    const error = reason.error;
    if (!error || typeof error !== "object") continue;
    const code = "code" in error ? error.code : undefined;
    if (code !== THREAD_SNAPSHOT_BOOTSTRAP_ERROR_CODE) continue;
    const retryAfterMs = "retryAfterMs" in error ? error.retryAfterMs : undefined;
    return typeof retryAfterMs === "number" && retryAfterMs > 0
      ? retryAfterMs
      : Math.min(
          MAX_THREAD_SNAPSHOT_BOOTSTRAP_RETRY_MS,
          DEFAULT_THREAD_SNAPSHOT_BOOTSTRAP_RETRY_MS * 2 ** previousAttempts,
        );
  }
  return null;
}

const DEFAULT_RESNAPSHOT_RETRY_MS = 250;
export const MAX_RESNAPSHOT_RETRY_ATTEMPTS = 2;

/** Few attempts on purpose: the server escalates a non-advancing fence to non-retryable STALLED on the repeat demand. */
export function getResnapshotRetryDelayMs(
  cause: Cause.Cause<unknown>,
  previousAttempts: number,
): number | null {
  if (previousAttempts >= MAX_RESNAPSHOT_RETRY_ATTEMPTS) return null;
  for (const reason of cause.reasons) {
    if (!Cause.isFailReason(reason)) continue;
    const error = reason.error;
    if (!error || typeof error !== "object") continue;
    const code = "code" in error ? error.code : undefined;
    if (code !== RESNAPSHOT_REQUIRED_ERROR_CODE) continue;
    if ("retryable" in error && error.retryable === false) continue;
    return DEFAULT_RESNAPSHOT_RETRY_MS;
  }
  return null;
}

export type StreamAdmissionRetry =
  | { readonly kind: "capacity"; readonly attempt: number; readonly delayMs: number }
  | { readonly kind: "duplicate"; readonly attempt: number; readonly delayMs: number }
  | { readonly kind: "thread-bootstrap"; readonly attempt: number; readonly delayMs: number }
  | { readonly kind: "resnapshot"; readonly attempt: number; readonly delayMs: number };

export function resolveStreamAdmissionRetry(
  cause: Cause.Cause<unknown>,
  capacityAttempts: number,
  duplicateAttempts: number,
  threadBootstrapAttempts = 0,
  resnapshotAttempts = 0,
): StreamAdmissionRetry | null {
  const capacityDelayMs = getStreamCapacityRetryDelayMs(cause);
  if (capacityDelayMs !== null) {
    return {
      kind: "capacity",
      attempt: capacityAttempts + 1,
      delayMs: capacityDelayMs,
    };
  }
  const duplicateDelayMs = getStreamDuplicateRetryDelayMs(cause, duplicateAttempts);
  if (duplicateDelayMs !== null) {
    return {
      kind: "duplicate",
      attempt: duplicateAttempts + 1,
      delayMs: duplicateDelayMs,
    };
  }
  const threadBootstrapDelayMs = getThreadSnapshotBootstrapRetryDelayMs(
    cause,
    threadBootstrapAttempts,
  );
  if (threadBootstrapDelayMs !== null) {
    return {
      kind: "thread-bootstrap",
      attempt: threadBootstrapAttempts + 1,
      delayMs: threadBootstrapDelayMs,
    };
  }
  const resnapshotDelayMs = getResnapshotRetryDelayMs(cause, resnapshotAttempts);
  if (resnapshotDelayMs === null) return null;
  return {
    kind: "resnapshot",
    attempt: resnapshotAttempts + 1,
    delayMs: resnapshotDelayMs,
  };
}

function getStreamFailureCode(cause: Cause.Cause<unknown>): string | null {
  for (const reason of cause.reasons) {
    if (!Cause.isFailReason(reason)) continue;
    const error = reason.error;
    if (!error || typeof error !== "object") continue;
    const code = "code" in error ? error.code : undefined;
    if (typeof code === "string") return code;
  }
  return null;
}

const THREAD_STREAM_KEY_PREFIX = "orchestration.thread:";

function threadIdFromStreamKey(key: string): string | null {
  return key.startsWith(THREAD_STREAM_KEY_PREFIX)
    ? key.slice(THREAD_STREAM_KEY_PREFIX.length)
    : null;
}

export function threadStreamInputsEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const leftEntries = Object.entries(left);
  if (leftEntries.length !== Object.keys(right).length) return false;
  return leftEntries.every(([key, value]) => (right as Record<string, unknown>)[key] === value);
}

export type WsShellStreamFailure = Omit<WsThreadStreamFailure, "threadId">;

export interface WsThreadStreamFailure {
  readonly threadId: string;
  readonly code: string | null;
  readonly error: Error;
}

function omitNullUserInputAnswers(input: unknown): unknown {
  if (!input || typeof input !== "object") {
    return input;
  }
  const command = input as { type?: unknown; answers?: unknown };
  if (command.type !== "thread.user-input.respond" || !command.answers) {
    return input;
  }
  if (typeof command.answers !== "object") {
    return input;
  }
  return {
    ...command,
    answers: Object.fromEntries(
      Object.entries(command.answers).filter(
        ([, answer]) => answer !== null && answer !== undefined,
      ),
    ),
  };
}

export function isServerLifecyclePushChannel(channel: string): boolean {
  return channel === WS_CHANNELS.serverWelcome || channel === WS_CHANNELS.serverMaintenanceUpdated;
}

export function shouldKeepServerLifecycleStream(activeChannels: ReadonlySet<string>): boolean {
  return (
    activeChannels.has(WS_CHANNELS.serverWelcome) ||
    activeChannels.has(WS_CHANNELS.serverMaintenanceUpdated)
  );
}

export class WsTransport {
  private readonly unaryRequestQueue = new RpcRequestQueue<WsRequestClass>(WS_REQUEST_CLASS_LIMITS);
  private readonly explicitUrl: string | null;
  private readonly productTurns = new ProductTurnObserver();
  private readonly analyticsMode: "local" | "remote";
  private readonly accessErrorListeners = new Map<WsPushChannel, Set<(error: unknown) => void>>();
  private readonly listeners = new Map<string, Set<(message: WsPush) => void>>();
  private readonly stateListeners = new Set<(state: WsTransportState) => void>();
  private readonly compatibilityListeners = new Set<(issue: WsCompatibilityError | null) => void>();
  private readonly compatibilityResultListeners = new Set<
    (compatibility: WsBootstrapNegotiateResult | null) => void
  >();
  private readonly shellStreamFailureListeners = new Set<(failure: WsShellStreamFailure) => void>();
  private readonly threadStreamFailureListeners = new Set<
    (failure: WsThreadStreamFailure) => void
  >();
  private readonly latestPushByChannel = new Map<string, WsPush>();
  private latestServerConfigSnapshot: ServerConfig | null = null;
  private latestServerConfigSnapshotAtMs = 0;
  private serverConfigStreamSettled = false;
  private latestServerSettingsSnapshot: ServerSettingsUpdatedPayload["settings"] | null = null;
  private readonly initialServerConfigWaiters = new Set<(config: ServerConfig | null) => void>();
  private readonly initialServerSettingsWaiters = new Set<
    (settings: ServerSettingsUpdatedPayload["settings"] | null) => void
  >();

  private resolveInitialServerConfigWaiters(config: ServerConfig | null): void {
    if (!this.initialServerConfigWaiters || this.initialServerConfigWaiters.size === 0) return;
    for (const resolve of this.initialServerConfigWaiters) {
      resolve(config);
    }
    this.initialServerConfigWaiters.clear();
  }

  private resolveInitialServerSettingsWaiters(
    settings: ServerSettingsUpdatedPayload["settings"] | null,
  ): void {
    if (!this.initialServerSettingsWaiters || this.initialServerSettingsWaiters.size === 0) return;
    for (const resolve of this.initialServerSettingsWaiters) {
      resolve(settings);
    }
    this.initialServerSettingsWaiters.clear();
  }

  getLatestServerConfigSnapshot(): ServerConfig | null {
    if (this.latestServerConfigSnapshot === null) return null;
    if (Date.now() - this.latestServerConfigSnapshotAtMs > SERVER_CONFIG_BOOT_SNAPSHOT_MAX_AGE_MS) {
      this.latestServerConfigSnapshot = null;
      return null;
    }
    return this.latestServerConfigSnapshot;
  }

  getLatestServerSettingsSnapshot(): ServerSettingsUpdatedPayload["settings"] | null {
    return this.latestServerSettingsSnapshot;
  }

  waitForInitialServerConfigSnapshot(timeoutMs = 1500): Promise<ServerConfig | null> | null {
    const snapshot = this.getLatestServerConfigSnapshot();
    if (snapshot !== null) {
      return Promise.resolve(snapshot);
    }
    if (
      this.disposed ||
      this.serverConfigStreamSettled ||
      !this.listeners.has(WS_CHANNELS.serverConfigUpdated)
    ) {
      return null;
    }
    return new Promise((resolve) => {
      const finish = (config: ServerConfig | null) => {
        window.clearTimeout(timer);
        this.initialServerConfigWaiters.delete(finish);
        resolve(config);
      };
      const timer = window.setTimeout(() => finish(null), timeoutMs);
      this.initialServerConfigWaiters.add(finish);
    });
  }

  waitForInitialServerSettingsSnapshot(
    timeoutMs = 1500,
  ): Promise<ServerSettingsUpdatedPayload["settings"] | null> | null {
    if (this.latestServerSettingsSnapshot !== null) {
      return Promise.resolve(this.latestServerSettingsSnapshot);
    }
    if (this.disposed || !this.listeners.has(WS_CHANNELS.serverSettingsUpdated)) {
      return null;
    }
    return new Promise((resolve) => {
      const finish = (settings: ServerSettingsUpdatedPayload["settings"] | null) => {
        window.clearTimeout(timer);
        this.initialServerSettingsWaiters.delete(finish);
        resolve(settings);
      };
      const timer = window.setTimeout(() => finish(null), timeoutMs);
      this.initialServerSettingsWaiters.add(finish);
    });
  }
  private sequence = 0;
  private sessionVersion = 0;
  private state: WsTransportState = "connecting";
  private openedAtMs = 0;
  private disposed = false;
  private readonly runtimeByClient = new WeakMap<
    RpcClientInstance,
    ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never>
  >();
  private runtime: ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never> | null = null;
  private clientScope: Scope.Closeable | null = null;
  // Aborted by dispose() so an in-flight negotiation cannot resurrect a runtime after teardown.
  private readonly lifetime = new AbortController();
  private clientPromise: Promise<RpcClientInstance>;
  private reconnectPromise: Promise<RpcClientInstance> | null = null;
  private reconnectFailures = 0;
  private remoteRetryNotBefore = 0;
  private readonly backendReady: Promise<void> | null;
  private backendStarting = false;
  private remoteRecoveryVersion = 0;
  private remoteConnectionPause: {
    readonly error: unknown;
    readonly resumed: Promise<void>;
    readonly resume: () => void;
  } | null = null;
  private readonly streamCleanups = new Map<string, () => void>();
  private readonly streamSettled = new Map<string, Promise<void>>();
  private readonly streamCapacityRetries = new Map<string, number>();
  private readonly streamDuplicateRetries = new Map<string, number>();
  private readonly streamThreadBootstrapRetries = new Map<string, number>();
  private readonly streamResnapshotRetries = new Map<string, number>();
  private readonly projectFileWatchRetries = new Map<string, number>();
  private readonly streamCapacityRetryTimers = new Map<string, number>();
  private readonly streamOverflowRetries = new Map<string, number>();
  private readonly streamCompletionRetries = new Map<string, number>();
  private readonly streamCompletionRetryTimers = new Map<string, number>();
  private readonly activeThreadStreamInputs = new Map<string, unknown>();
  private shellSubscribed = false;
  // An explicit subscribeShell needs a restart once the snapshot was delivered; before that the pending snapshot satisfies it.
  private shellSnapshotDelivered = false;
  private lastShellSequence: number | null = null;
  private serverConfigIncludesInitialSettings = false;
  private latestProviderStatuses: ServerProviderStatusesUpdatedPayload | null = null;
  private shellPrefetch: {
    items: OrchestrationShellStreamItem[];
    claimed: boolean;
    coalesceUntil?: number;
  } | null = null;
  private threadPrefetch: {
    threadId: string;
    input: unknown;
    items: OrchestrationThreadStreamItem[];
    claimed: boolean;
    expiryTimer: number | null;
  } | null = null;
  private prefetchDeliveryTimer: number | null = null;
  private prefetchCoalesceTimer: number | null = null;
  private readonly threadSubscriptions = new Map<string, unknown>();
  private readonly projectFileSubscriptions = new Map<string, ProjectFileChangeSubscription>();
  private readonly projectAgentSubscriptions = new Map<string, unknown>();
  private compatibility: WsBootstrapNegotiateResult | null = null;
  private compatibilityIssue: WsCompatibilityError | null = null;
  // Track the last server generation so reconnects across restarts still reset replayed push state after the negotiation cache clears.
  private lastServerInstanceId: string | null = null;
  private featureSessionCounter = 0;
  private currentFeatureSession: FeatureSession | null = null;
  private readonly protocolOpenTimeoutMs: number | undefined;
  private readonly declineCompression: boolean;
  private recovery: WsRecoveryState = createInitialWsRecoveryState();
  private recoveryEscalationTimer: number | null = null;
  private reconnectWakeController: AbortController | null = null;
  private readonly cleanupEnvironmentListeners: () => void;

  constructor(
    url?: string,
    private readonly options: {
      onGenerationChanged?: () => void;
      readonly protocolOpenTimeoutMs?: number;
    } = {},
  ) {
    this.explicitUrl = rawSocketUrl(url ?? null);
    this.declineCompression = shouldDeclineCompressionForLocalBackend({
      constructedWithUrl: url !== undefined,
      socketUrl: this.explicitUrl,
      inWorkspaceFrame: readWorkspaceFrame() !== undefined,
      desktopWsUrl: window.desktopBridge?.getWsUrl?.(),
      browserOverride: readLocalBackendUncompressedOverride(),
    });
    this.analyticsMode = new URL(this.explicitUrl).pathname.startsWith("/ws/remote/")
      ? "remote"
      : "local";
    this.protocolOpenTimeoutMs = options?.protocolOpenTimeoutMs;
    const wakeReconnect = () => {
      if (this.disposed || this.isRecoveryTripped()) return;
      if (this.reconnectWakeController && !this.reconnectWakeController.signal.aborted) {
        if (this.remoteRetryNotBefore > Date.now()) return;
        if (this.analyticsMode === "local") this.reconnectFailures = 0;
        this.reconnectWakeController.abort();
      }
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        wakeReconnect();
      }
    };
    const hasWindowEvents =
      typeof window !== "undefined" && typeof window.addEventListener === "function";
    const hasDocumentEvents =
      typeof document !== "undefined" && typeof document.addEventListener === "function";
    if (hasWindowEvents) window.addEventListener("online", wakeReconnect);
    if (hasDocumentEvents) document.addEventListener("visibilitychange", onVisibilityChange);
    this.cleanupEnvironmentListeners = () => {
      if (hasWindowEvents) window.removeEventListener("online", wakeReconnect);
      if (hasDocumentEvents) document.removeEventListener("visibilitychange", onVisibilityChange);
    };
    // The desktop opens its window before its backend listens; connecting earlier only fails and waits out a backoff step.
    this.backendReady =
      url === undefined
        ? (window.desktopBridge?.whenBackendReady?.().catch(() => undefined) ?? null)
        : null;
    if (this.backendReady) {
      this.backendStarting = true;
      void this.backendReady.then(() => {
        this.backendStarting = false;
      });
    }
    this.clientPromise = this.createSession().clientPromise;
    void this.clientPromise.catch((error) => {
      if (this.disposed || isTerminalConnectionFailure(error)) return;
      void this.reconnect().catch((reconnectError) => {
        if (!this.disposed && !isTerminalConnectionFailure(reconnectError)) {
          console.warn("WebSocket reconnect loop stopped unexpectedly", reconnectError);
        }
      });
    });
  }

  async request<T = unknown>(
    method: string,
    params?: unknown,
    options?: WsRequestOptions,
  ): Promise<T> {
    const activity = rendererRpcActivity(method, params);
    const productActivity = productRpcActivity(method, params);
    const startedAt = performance.now();
    if (activity) recordRendererActivity(activity, "started");
    try {
      const result = await this.requestInternal<T>(method, params, options);
      if (activity) recordRendererActivity(activity, "succeeded");
      if (productActivity)
        trackProductAnalytics({
          ...productActivity,
          outcome: "succeeded",
          mode: this.analyticsMode,
          ...(productActivity.event === "feature.used"
            ? {}
            : { durationMs: Math.round(performance.now() - startedAt) }),
        });
      return result;
    } catch (error) {
      const cancelled = options?.signal?.aborted === true;
      if (!cancelled) {
        recordFeedbackError(method, diagnosticIssueReason(error));
        if (activity) recordRendererActivity(activity, "failed");
      }
      if (
        this.analyticsMode === "remote" &&
        method === WS_METHODS.serverGetEnvironment &&
        error instanceof WsTransportRequestInterruptedError &&
        error.code === "WS_REQUEST_TIMEOUT"
      ) {
        trackProductAnalytics({ event: "remote.connection-timeout", outcome: "failed" });
      }
      if (productActivity) {
        trackProductAnalytics({
          ...productActivity,
          outcome: cancelled ? "cancelled" : "failed",
          mode: this.analyticsMode,
          ...(productActivity.event === "feature.used"
            ? {}
            : { durationMs: Math.round(performance.now() - startedAt) }),
          ...(cancelled || productActivity.event === "feature.used"
            ? {}
            : {
                reason:
                  error instanceof WsTransportRequestInterruptedError
                    ? error.code === "WS_REQUEST_TIMEOUT"
                      ? "timeout"
                      : "unreachable"
                    : "other",
              }),
        });
      }
      throw error;
    }
  }

  private async requestInternal<T = unknown>(
    method: string,
    params?: unknown,
    options?: WsRequestOptions,
  ): Promise<T> {
    if (this.disposed) throw new Error("Transport disposed");
    const requestOptions: WsRequestOptions =
      options?.timeoutMs === undefined ? { ...options, timeoutMs: REQUEST_TIMEOUT_MS } : options;
    // A database backup before an upgrade can hold the backend's startup for minutes, so the deadline starts once it is ready.
    const abortScope = makeRequestAbortScope(
      requestOptions,
      this.backendStarting ? this.backendReady : null,
    );
    let uncertainTurn: Extract<ClientOrchestrationCommand, { type: "thread.turn.start" }> | null =
      null;
    let queuedRequestClass: WsRequestClass | null = null;
    let sendAdmitted = false;
    try {
      if (method === ORCHESTRATION_WS_METHODS.unsubscribeShell) {
        this.shellSubscribed = false;
        this.lastShellSequence = null;
        this.dropShellPrefetch();
        await awaitWithAbort(this.stopStream("orchestration.shell"), abortScope.signal);
        return undefined as T;
      }
      if (method === ORCHESTRATION_WS_METHODS.unsubscribeThread) {
        const threadId = (params as { threadId: string }).threadId;
        if (this.threadPrefetch?.threadId === threadId) this.dropThreadPrefetch();
        this.threadSubscriptions.delete(threadId);
        await awaitWithAbort(
          this.stopStream(`orchestration.thread:${threadId}`),
          abortScope.signal,
        );
        return undefined as T;
      }

      if (method === ORCHESTRATION_WS_METHODS.subscribeShell) {
        if (this.claimShellPrefetch()) {
          return undefined as T;
        }
        const wasSubscribed = this.shellSubscribed;
        this.shellSubscribed = true;
        this.resetStreamCapacityRetry("orchestration.shell");
        this.resetStreamCompletionRetry("orchestration.shell");
        const client = await awaitWithAbort(this.getClient(), abortScope.signal);
        await this.startShellStream(client, wasSubscribed && this.shellSnapshotDelivered);
        return undefined as T;
      }
      if (method === ORCHESTRATION_WS_METHODS.subscribeThread) {
        const threadId = (params as { threadId: string }).threadId;
        if (this.claimThreadPrefetch(threadId, params)) {
          return undefined as T;
        }
        this.resetStreamCapacityRetry(`orchestration.thread:${threadId}`);
        this.resetStreamCompletionRetry(`orchestration.thread:${threadId}`);
        // Preserve the stored input identity so stale restart callbacks cannot supersede the newly requested stream.
        const existingInput = this.threadSubscriptions.get(threadId);
        const wasSubscribed = existingInput !== undefined;
        const input = threadStreamInputsEqual(existingInput, params) ? existingInput : params;
        this.threadSubscriptions.set(threadId, input);
        const client = await awaitWithAbort(this.getClient(), abortScope.signal);
        await this.startThreadStream(client, threadId, input as never, wasSubscribed);
        return undefined as T;
      }
      if (method === WS_METHODS.subscribeProjectAgentEvents) {
        const projectId = (params as { projectId: string }).projectId;
        const streamKey = `projectAgent.events:${projectId}`;
        this.resetStreamCapacityRetry(streamKey);
        this.resetStreamCompletionRetry(streamKey);
        this.projectAgentSubscriptions.set(projectId, params);
        const client = await awaitWithAbort(this.getClient(), abortScope.signal);
        // An unsubscribe during the connect wait already dropped the registration; only stream if this request is still registered.
        if (this.projectAgentSubscriptions.get(projectId) !== params) {
          return undefined as T;
        }
        this.startProjectAgentEventStream(client, projectId, params);
        return undefined as T;
      }

      // Take the slot before the client: a queued request holds no server lease and joins any reconnect while it waits.
      queuedRequestClass = STREAM_BACKED_REQUEST_METHODS.has(method)
        ? null
        : classifyWsRequest(method);
      const releaseSlot =
        queuedRequestClass === null
          ? undefined
          : await this.unaryRequestQueue
              .acquire(queuedRequestClass, {
                signal: abortScope.signal,
                maxWaitMs: UNARY_RPC_CAPACITY_QUEUE_WAIT_MS,
                // Waiting for a connection is not capacity: the limit expires only once the transport has been open a whole wait budget.
                canExpire: () =>
                  this.state === "open" &&
                  Date.now() - this.openedAtMs >= UNARY_RPC_CAPACITY_QUEUE_WAIT_MS,
              })
              .catch((error: unknown) => {
                throw error instanceof RpcRequestQueueWaitExpiredError && queuedRequestClass
                  ? makeWsRequestCapacityError(queuedRequestClass)
                  : error;
              });
      try {
        sendAdmitted = true;
        const client = await awaitWithAbort(this.getClient(), abortScope.signal);
        const matesRefusal = matesRefusalForHost(method, this.compatibility?.capabilities);
        if (matesRefusal) throw matesRefusal;
        const swarmsRefusal = swarmsRefusalForHost(method, this.compatibility?.capabilities);
        if (swarmsRefusal) throw swarmsRefusal;
        const inboxRecapsRefusal = inboxRecapsRefusalForHost(
          method,
          this.compatibility?.capabilities,
        );
        if (inboxRecapsRefusal) throw inboxRecapsRefusal;
        const storageRefusal = storageRefusalForHost(method, this.compatibility?.capabilities);
        if (storageRefusal) throw storageRefusal;
        if (
          method === ORCHESTRATION_WS_METHODS.settleTurnDispatch &&
          !this.compatibility?.capabilities.includes(WS_TURN_DISPATCH_SETTLEMENT_CAPABILITY)
        ) {
          throw new WsTransportRequestInterruptedError({
            message:
              "This server cannot check message delivery. Reconnect to an updated server and check the conversation before sending again.",
            code: "WS_TURN_SETTLEMENT_UNAVAILABLE",
            method,
            retryable: false,
          });
        }

        if (
          method === ORCHESTRATION_WS_METHODS.findProjectImportSessions &&
          !this.compatibility?.capabilities.includes(WS_PROJECT_IMPORT_LOOKUP_CAPABILITY)
        ) {
          throw new WsTransportRpcError({
            message: "Update the Synara host to search its importable conversations.",
          });
        }

        if (method === WS_METHODS.gitRunStackedAction) {
          return (await this.runRecoverableGitAction(client, params, abortScope.signal)) as T;
        }
        if (method === WS_METHODS.gitCreateDetachedWorktree) {
          return (await this.runWorktreeSetupStream(client, params, abortScope.signal)) as T;
        }
        if (method === WS_METHODS.projectsProvisionFromGitHub) {
          return (await this.runProjectProvisionStream(client, params, abortScope.signal)) as T;
        }

        const rpcInput =
          method === ORCHESTRATION_WS_METHODS.dispatchCommand
            ? (params as { command: unknown }).command
            : (params ?? {});
        const normalizedRpcInput = omitNullUserInputAnswers(rpcInput);
        if (
          method === ORCHESTRATION_WS_METHODS.dispatchCommand &&
          this.compatibility?.capabilities.includes(WS_TURN_DISPATCH_SETTLEMENT_CAPABILITY)
        ) {
          const command = normalizedRpcInput as ClientOrchestrationCommand;
          if (command.type === "thread.turn.start") uncertainTurn = command;
        }
        const call = (
          client as unknown as Record<
            string,
            (input: unknown) => Effect.Effect<unknown, WsTransportRpcError, never>
          >
        )[method];
        if (!call) throw new WsTransportRpcError({ message: `Unknown RPC method: ${method}` });
        const clientRuntime = this.getClientRuntime(client);
        const runOptions = abortScope.signal ? { signal: abortScope.signal } : undefined;
        let capacityAttempts = 0;
        while (true) {
          try {
            const result = (await clientRuntime.runPromise(
              call(normalizedRpcInput),
              runOptions,
            )) as T;
            this.noteApplicationSuccess(clientRuntime);
            return result;
          } catch (error) {
            // The server can still reject while it unwinds a cancelled request whose client slot is free; retry in place.
            const retryDelayMs = getUnaryRpcCapacityRetryDelayMs(error, capacityAttempts);
            if (retryDelayMs === null) throw error;
            capacityAttempts += 1;
            await delayMs(retryDelayMs, abortScope.signal);
          }
        }
      } finally {
        releaseSlot?.();
      }
    } catch (error) {
      let failure = error;
      if (abortScope.didTimeout() && queuedRequestClass !== null && !sendAdmitted) {
        failure = makeWsRequestCapacityError(queuedRequestClass);
      } else if (abortScope.didTimeout()) {
        failure = new WsTransportRequestInterruptedError({
          message: `WebSocket RPC ${method} timed out after ${requestOptions.timeoutMs}ms. The server did not finish this request in time. ${method === ORCHESTRATION_WS_METHODS.dispatchCommand ? "Check the result before retrying; the command may have been applied." : "Try again when the server responds."}`,
          code: "WS_REQUEST_TIMEOUT",
          method,
          ...(requestOptions.timeoutMs !== undefined && requestOptions.timeoutMs !== null
            ? { timeoutMs: requestOptions.timeoutMs }
            : {}),
          cause: error,
        });
      } else if (requestOptions.signal?.aborted) {
        failure = new WsTransportRequestInterruptedError({
          message: `WebSocket RPC ${method} was cancelled.`,
          code: "WS_REQUEST_ABORTED",
          method,
          cause: requestOptions.signal.reason ?? error,
        });
      } else {
        const transportFailure = classifyRpcTransportFailure(
          error,
          this.recovery.episodeRef ?? undefined,
        );
        if (transportFailure !== null) {
          recordRendererActivity("transport.reconnect", "started");
          failure = new WsTransportRequestInterruptedError({
            message: formatTransportFailureMessage(transportFailure.ref),
            code: "WS_REQUEST_RECONNECTED",
            method,
            retryable: transportFailure.delivery === "not_sent",
            delivery: transportFailure.delivery,
            cause: error,
          });
        } else if (
          isRuntimeInterruptFailure(error) ||
          Schema.is(RpcClientError.RpcClientError)(error)
        ) {
          recordRendererActivity("transport.reconnect", "started");
          failure = new WsTransportRequestInterruptedError({
            message: `WebSocket RPC ${method} was interrupted by a transport reconnect.`,
            code: "WS_REQUEST_RECONNECTED",
            method,
            cause: error,
            retryable: false,
            delivery: "unknown",
          });
        }
      }
      if (isRpcCapacityExceededError(failure)) {
        failure = new WsRpcError({
          message: t("common:synaraIsBusyTryAgain"),
          code: failure.code,
          retryable: failure.retryable !== false,
          retryAfterMs: getRpcCapacityRetryAfterMs(failure),
          cause: failure,
        });
      }
      if (
        uncertainTurn &&
        isRequestOutcomeUnknown(failure) &&
        !this.disposed &&
        !requestOptions.signal?.aborted
      ) {
        // Keep composer ownership and staged attachments until the server gives a durable verdict; a failed acknowledgement is not a failed send.
        const finishSettlement = trackWsTurnSettlement(uncertainTurn.threadId);
        try {
          return (await this.settleTurnDispatch(uncertainTurn, requestOptions.signal)) as T;
        } catch (settlementError) {
          if (!(settlementError instanceof WsTransportRpcError))
            trackReliabilityIssue("chat.settlement_unavailable");
          if (
            !(settlementError instanceof WsTransportRpcError) &&
            (this.lifetime.signal.aborted || requestOptions.signal?.aborted)
          ) {
            throw new WsTransportRequestInterruptedError({
              message:
                "Message delivery could not be checked. Reconnect and check the conversation before sending again.",
              code: "WS_TURN_SETTLEMENT_UNAVAILABLE",
              method: ORCHESTRATION_WS_METHODS.settleTurnDispatch,
              retryable: false,
              delivery: "unknown",
              cause: settlementError,
            });
          }
          throw settlementError;
        } finally {
          finishSettlement();
        }
      }
      throw failure;
    } finally {
      abortScope.cleanup();
    }
  }

  private async settleTurnDispatch(
    command: Extract<ClientOrchestrationCommand, { type: "thread.turn.start" }>,
    callerSignal?: AbortSignal,
  ): Promise<{ sequence: number }> {
    const signal = callerSignal
      ? AbortSignal.any([callerSignal, this.lifetime.signal])
      : this.lifetime.signal;
    let attempt = 0;
    for (;;) {
      signal.throwIfAborted();
      let result: OrchestrationSettleTurnDispatchResult;
      try {
        result = await this.request<OrchestrationSettleTurnDispatchResult>(
          ORCHESTRATION_WS_METHODS.settleTurnDispatch,
          { command },
          { signal },
        );
      } catch (error) {
        if (isTerminalConnectionFailure(error)) {
          // Refusing a fresh connection cannot settle a command already written to the previous one.
          throw new WsTransportRequestInterruptedError({
            message:
              "Message delivery could not be checked. Reconnect and check the conversation before sending again.",
            code: "WS_TURN_SETTLEMENT_UNAVAILABLE",
            method: ORCHESTRATION_WS_METHODS.settleTurnDispatch,
            retryable: false,
            delivery: "unknown",
            cause: error,
          });
        }
        if (
          signal.aborted ||
          (error instanceof WsTransportRequestInterruptedError &&
            error.code === "WS_TURN_SETTLEMENT_UNAVAILABLE")
        )
          throw error;
        if (this.isRecoveryTripped()) {
          throw new WsTransportRequestInterruptedError({
            message: `${this.trippedRecoveryError().message} Message delivery could not be checked. Reconnect and check the conversation before sending again.`,
            code: "WS_TURN_SETTLEMENT_UNAVAILABLE",
            method: ORCHESTRATION_WS_METHODS.settleTurnDispatch,
            retryable: false,
            delivery: "unknown",
            cause: error,
          });
        }
        // Repeating settlement is safe: it only reads or rejects the original identity, never starts it.
        await delayMs(Math.max(500, getReconnectRetryDelayMs(attempt++)), signal);
        continue;
      }
      if (result.status === "accepted") return { sequence: result.sequence };
      throw new WsTransportRpcError({ message: result.message });
    }
  }

  subscribe<C extends WsPushChannel>(
    channel: C,
    listener: PushListener<C>,
    options?: {
      readonly replayLatest?: boolean;
      readonly onAccessError?: ((error: unknown) => void) | undefined;
    },
  ): () => void {
    let channelListeners = this.listeners.get(channel);
    if (!channelListeners) {
      channelListeners = new Set<(message: WsPush) => void>();
      this.listeners.set(channel, channelListeners);
      this.startChannelStream(channel);
    }

    const wrappedListener = (message: WsPush) => listener(message as WsPushMessage<C>);
    channelListeners.add(wrappedListener);
    const onAccessError = options?.onAccessError;
    if (onAccessError) {
      const listeners =
        this.accessErrorListeners.get(channel) ?? new Set<(error: unknown) => void>();
      listeners.add(onAccessError);
      this.accessErrorListeners.set(channel, listeners);
    }

    if (options?.replayLatest) {
      const latest = this.latestPushByChannel.get(channel);
      if (latest) wrappedListener(latest);
    }

    return () => {
      if (onAccessError) this.accessErrorListeners.get(channel)?.delete(onAccessError);
      channelListeners?.delete(wrappedListener);
      if (channelListeners?.size === 0) {
        this.listeners.delete(channel);
        this.stopChannelStream(channel);
      }
    };
  }

  subscribeProjectFileChange(
    input: ProjectWatchFileInput,
    listener: (event: ProjectFileChangeEvent) => void,
  ): () => void {
    const key = projectFileChangeStreamKey(input);
    let subscription = this.projectFileSubscriptions.get(key);
    const isNewSubscription = subscription === undefined;
    if (!subscription) {
      subscription = { input, listeners: new Set() };
      this.projectFileSubscriptions.set(key, subscription);
    }
    subscription.listeners.add(listener);
    const desiredSubscription = subscription;
    if (isNewSubscription) {
      void this.getClient()
        .then((client) => this.startProjectFileChangeStream(client, key, desiredSubscription))
        .catch(() => undefined);
    }

    return () => {
      desiredSubscription.listeners.delete(listener);
      if (
        desiredSubscription.listeners.size > 0 ||
        this.projectFileSubscriptions.get(key) !== desiredSubscription
      ) {
        return;
      }
      this.projectFileSubscriptions.delete(key);
      void this.stopStream(key);
    };
  }

  getLatestPush<C extends WsPushChannel>(channel: C): WsPushMessage<C> | null {
    const latest = this.latestPushByChannel.get(channel);
    return latest ? (latest as WsPushMessage<C>) : null;
  }

  onStateChange(
    listener: (state: WsTransportState) => void,
    options?: { readonly replayCurrent?: boolean },
  ): () => void {
    this.stateListeners.add(listener);
    if (options?.replayCurrent) {
      listener(this.state);
    }

    return () => {
      this.stateListeners.delete(listener);
    };
  }

  getState(): WsTransportState {
    return this.state;
  }

  getCompatibility(): WsBootstrapNegotiateResult | null {
    return this.compatibility;
  }

  onCompatibilityChange(
    listener: (compatibility: WsBootstrapNegotiateResult | null) => void,
    options?: { readonly replayCurrent?: boolean },
  ): () => void {
    this.compatibilityResultListeners.add(listener);
    if (options?.replayCurrent) listener(this.compatibility);
    return () => {
      this.compatibilityResultListeners.delete(listener);
    };
  }

  onCompatibilityIssue(
    listener: (issue: WsCompatibilityError | null) => void,
    options?: { readonly replayCurrent?: boolean },
  ): () => void {
    this.compatibilityListeners.add(listener);
    if (options?.replayCurrent) listener(this.compatibilityIssue);
    return () => {
      this.compatibilityListeners.delete(listener);
    };
  }

  onThreadStreamFailure(listener: (failure: WsThreadStreamFailure) => void): () => void {
    this.threadStreamFailureListeners.add(listener);
    return () => {
      this.threadStreamFailureListeners.delete(listener);
    };
  }

  onShellStreamFailure(listener: (failure: WsShellStreamFailure) => void): () => void {
    this.shellStreamFailureListeners.add(listener);
    return () => {
      this.shellStreamFailureListeners.delete(listener);
    };
  }

  private emitThreadStreamFailure(failure: WsThreadStreamFailure): void {
    for (const listener of this.threadStreamFailureListeners) {
      try {
        listener(failure);
      } catch {
        // Listener errors must not break transport streams.
      }
    }
  }

  private emitShellStreamFailure(failure: WsShellStreamFailure): void {
    for (const listener of this.shellStreamFailureListeners) {
      try {
        listener(failure);
      } catch {
        // Listener errors must not break transport streams.
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.cleanupEnvironmentListeners?.();
    this.reconnectWakeController = null;
    this.unaryRequestQueue.close(new Error("Transport disposed"));
    this.clearRecoveryEscalationTimer();
    // Abort pending startup waits and negotiation before either can create a runtime this teardown will not see.
    this.lifetime.abort(new Error("Transport disposed"));
    this.setState("disposed");
    this.resetAllStreamCapacityRetries();
    this.resetAllStreamCompletionRetries();
    this.resetStartupPrefetch();
    for (const cleanup of this.streamCleanups.values()) cleanup();
    this.streamCleanups.clear();
    this.activeThreadStreamInputs.clear();
    this.projectFileSubscriptions.clear();
    this.projectAgentSubscriptions.clear();
    this.threadStreamFailureListeners.clear();
    this.shellStreamFailureListeners.clear();
    this.latestServerConfigSnapshot = null;
    this.serverConfigStreamSettled = false;
    this.latestServerSettingsSnapshot = null;
    this.resolveInitialServerConfigWaiters(null);
    this.resolveInitialServerSettingsWaiters(null);
    this.currentFeatureSession = null;
    // Dispose can race with connect promises; mark them handled so test and browser teardown stay quiet.
    void this.clientPromise.catch(() => undefined);
    void this.reconnectPromise?.catch(() => undefined);
    const resources = this.takeCurrentRuntime();
    if (resources) await this.closeRuntime(resources);
  }

  private async negotiateCompatibility(): Promise<WsBootstrapNegotiateResult> {
    const httpResult = await negotiateOverHttp(this.explicitUrl, this.lifetime.signal);
    if (httpResult) return httpResult;
    if (new URL(this.explicitUrl!).pathname.startsWith("/ws/remote/"))
      throw new Error("Remote host negotiation unavailable");
    // dispose() may have run mid-request and captured a null runtime, so building one here would strand it.
    if (this.disposed) {
      throw new Error("WebSocket transport was disposed during negotiation.");
    }
    const runtime = ManagedRuntime.make(
      makeProtocolLayer(makeSocketUrl(this.explicitUrl, WS_BOOTSTRAP_PATH)),
    );
    const clientScope = runtime.runSync(Scope.make());
    this.runtime = runtime;
    this.clientScope = clientScope;
    try {
      const bootstrapClient = await runtime.runPromise(
        Scope.provide(clientScope)(makeBootstrapRpcClient),
      );
      return await runtime.runPromise(
        bootstrapClient[WS_BOOTSTRAP_METHOD]({
          protocolEpoch: WS_PROTOCOL_EPOCH,
          minRevision: WS_PROTOCOL_MIN_REVISION,
          maxRevision: WS_PROTOCOL_MAX_REVISION,
          clientBuild: APP_VERSION,
          requiredCapabilities: [...WS_CLIENT_REQUIRED_CAPABILITIES],
        }),
      );
    } finally {
      await runtime.runPromise(Scope.close(clientScope, Exit.void)).catch(() => undefined);
      await runtime.dispose().catch(() => undefined);
      if (this.runtime === runtime) {
        this.runtime = null;
        this.clientScope = null;
      }
    }
  }

  private adoptNegotiation(compatibility: WsBootstrapNegotiateResult): void {
    if (serverIdentityChanged(this.lastServerInstanceId, compatibility.serverInstanceId)) {
      this.latestPushByChannel.clear();
      this.sequence = 0;
      this.lastShellSequence = null;
      this.latestProviderStatuses = null;
      this.options.onGenerationChanged?.();
    }
    this.lastServerInstanceId = compatibility.serverInstanceId;
    this.setCompatibility(compatibility);
    this.setCompatibilityIssue(null);
  }

  /** A cached negotiation skips the round trip; probe with a no-op RPC since a restarted server refuses the stale /ws upgrade (426). */
  private async probeFeatureConnection(
    client: RpcClientInstance,
    runtime: ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never>,
  ): Promise<void> {
    const probe = (
      client as unknown as Record<
        string,
        (input: unknown) => Effect.Effect<unknown, WsTransportRpcError>
      >
    )[ORCHESTRATION_WS_METHODS.unsubscribeShell];
    if (!probe) return;
    await runtime.runPromise(probe({}).pipe(Effect.timeout(FEATURE_CONNECTION_PROBE_TIMEOUT_MS)));
  }

  private createSession() {
    this.latestServerConfigSnapshot = null;
    this.serverConfigStreamSettled = false;
    this.latestServerSettingsSnapshot = null;
    this.resolveInitialServerConfigWaiters(null);
    this.resolveInitialServerSettingsWaiters(null);
    const sessionVersion = ++this.sessionVersion;
    const remoteRecoveryVersion = this.remoteRecoveryVersion;
    const analyticsEvent = sessionVersion === 1 ? "connection.connect" : "connection.reconnect";
    const startedAt = performance.now();
    const cachedCompatibility = this.compatibility?.remoteAttachmentId ? null : this.compatibility;
    const featureSession: FeatureSession = { id: ++this.featureSessionCounter, failed: false };
    const clientPromise = (async () => {
      if (this.backendReady) {
        await awaitWithAbort(this.backendReady, this.lifetime.signal);
        if (this.disposed) throw new Error("Transport disposed");
      }
      const compatibility = cachedCompatibility ?? (await this.negotiateCompatibility());
      if (this.disposed || this.sessionVersion !== sessionVersion) {
        throw new Error("WebSocket session superseded during compatibility negotiation.");
      }
      if (this.isRecoveryTripped()) throw this.trippedRecoveryError();

      this.currentFeatureSession = featureSession;
      const featureRuntime = ManagedRuntime.make(
        makeProtocolLayer(
          makeFeatureSocketUrl(this.explicitUrl, compatibility, {
            declineCompression: this.declineCompression,
          }),
          {
            ...(this.protocolOpenTimeoutMs !== undefined
              ? { openTimeoutMs: this.protocolOpenTimeoutMs }
              : {}),
            onProtocolFailure: (error) => {
              if (this.sessionVersion === sessionVersion) {
                this.noteProtocolFailure(featureSession, error);
              }
            },
          },
        ),
      );
      this.runtime = featureRuntime;
      const featureScope = featureRuntime.runSync(Scope.make());
      this.clientScope = featureScope;
      const client = await featureRuntime.runPromise(Scope.provide(featureScope)(makeRpcClient));
      this.runtimeByClient.set(client, featureRuntime);
      await this.probeFeatureConnection(client, featureRuntime);
      if (this.isRecoveryTripped()) throw this.trippedRecoveryError();
      if (!this.disposed && this.sessionVersion === sessionVersion) {
        if (featureSession.failed) {
          // A protocol failure after the candidate connected must not be adopted even though the socket still looks open.
          throw new Error("Recovery candidate failed before adoption.");
        }
        this.adoptNegotiation(compatibility);
        this.noteFeatureSessionAdopted();
        this.setState("open");
        if (this.analyticsMode === "remote") {
          trackProductAnalytics({
            event:
              sessionVersion === 1
                ? "remote.connection-succeeded"
                : "remote.reconnection-succeeded",
            outcome: "succeeded",
          });
        } else {
          trackProductAnalytics({
            event: analyticsEvent,
            outcome: "succeeded",
            mode: this.analyticsMode,
            durationMs: Math.round(performance.now() - startedAt),
          });
        }
      }
      return client;
    })().catch((error) => {
      if (!this.disposed && this.sessionVersion === sessionVersion) {
        const controllerRecovered = remoteRecoveryVersion !== this.remoteRecoveryVersion;
        if (error instanceof RemoteNegotiationCooldownError && !controllerRecovered) {
          this.remoteRetryNotBefore = Date.now() + error.retryAfterMs;
        }
        if (
          this.analyticsMode === "remote" &&
          isTerminalConnectionFailure(error) &&
          controllerRecovered
        ) {
          error = new Error("Remote host negotiation unavailable");
        }
        const compatibilityError = getTerminalCompatibilityError(error);
        const terminalState =
          error instanceof RemoteConnectionUnavailableError ? error.state : null;
        if (this.analyticsMode === "remote" && isTerminalConnectionFailure(error)) {
          let resume!: () => void;
          const resumed = new Promise<void>((resolve) => {
            resume = resolve;
          });
          this.remoteConnectionPause = { error, resumed, resume };
          this.clearRecoveryEscalationTimer();
        }
        trackProductAnalytics({
          event: analyticsEvent,
          outcome: "failed",
          mode: this.analyticsMode,
          durationMs: Math.round(performance.now() - startedAt),
          reason:
            compatibilityError || terminalState === "incompatible"
              ? "incompatible"
              : terminalState === "stopped"
                ? "not_accepting"
                : terminalState !== null
                  ? "pairing_required"
                  : "unreachable",
        });
        this.setCompatibility(null);
        if (compatibilityError) {
          this.setCompatibilityIssue(compatibilityError);
          this.setState("incompatible");
        } else {
          this.setState("closed");
        }
      }
      throw error;
    });
    return { clientPromise, featureSession };
  }

  resumeRemoteConnection(options?: { readonly automatic?: boolean }): void {
    if (this.disposed || this.analyticsMode !== "remote" || this.isRecoveryTripped()) return;
    const pause = this.remoteConnectionPause;
    // Controller liveness cannot repair this renderer's protocol: a 426 before remote prepare can leave an older relationship marked healthy.
    if (options?.automatic && (!pause || getTerminalCompatibilityError(pause.error))) return;
    this.remoteRecoveryVersion += 1;
    this.remoteRetryNotBefore = 0;
    if (!pause) {
      // An explicit retry already succeeded on the controller; wake a delayed negotiation without interrupting one in flight.
      this.reconnectFailures = 0;
      this.reconnectWakeController?.abort();
      return;
    }
    const resume = () => {
      if (this.disposed || this.remoteConnectionPause !== pause || this.isRecoveryTripped()) return;
      this.remoteConnectionPause = null;
      this.reconnectFailures = 0;
      this.setCompatibilityIssue(null);
      // A terminal candidate can still be disposing; start its successor before releasing bootstrap readers.
      void this.reconnect().catch(() => undefined);
      pause.resume();
    };
    if (this.reconnectPromise) void this.reconnectPromise.then(resume, resume);
    else resume();
  }

  async waitForRemoteConnectionRecovery(error: unknown): Promise<boolean> {
    if (this.analyticsMode !== "remote" || !isTerminalConnectionFailure(error)) return false;
    if (this.disposed) throw new Error("Transport disposed");
    const pause = this.remoteConnectionPause;
    if (pause) await awaitWithAbort(pause.resumed, this.lifetime.signal);
    if (this.disposed) throw new Error("Transport disposed");
    return true;
  }

  private async getClient(): Promise<RpcClientInstance> {
    if (this.remoteConnectionPause) throw this.remoteConnectionPause.error;
    if (this.isRecoveryTripped()) throw this.trippedRecoveryError();
    // Once recovery starts the last fulfilled client belongs to a detached runtime; new work must join the recovery promise.
    if (this.reconnectPromise) return this.reconnectPromise;
    try {
      return await this.clientPromise;
    } catch (error) {
      if (this.disposed) throw new Error("Transport disposed", { cause: error });
      if (this.isRecoveryTripped()) throw this.trippedRecoveryError();
      if (isTerminalConnectionFailure(error)) throw error;
      return this.reconnect();
    }
  }

  private getClientRuntime(
    client: RpcClientInstance,
  ): ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never> {
    const runtime = this.runtimeByClient.get(client);
    if (!runtime) {
      throw new Error("Missing runtime for WebSocket RPC client");
    }
    return runtime;
  }

  private takeCurrentRuntime(): {
    readonly runtime: ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never>;
    readonly clientScope: Scope.Closeable | null;
  } | null {
    const runtime = this.runtime;
    this.currentFeatureSession = null;
    if (!runtime) return null;
    const clientScope = this.clientScope;
    this.runtime = null;
    this.clientScope = null;
    return { runtime, clientScope };
  }

  private async closeRuntime(resources: {
    readonly runtime: ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never>;
    readonly clientScope: Scope.Closeable | null;
  }): Promise<void> {
    if (resources.clientScope) {
      await resources.runtime
        .runPromise(Scope.close(resources.clientScope, Exit.void))
        .catch(() => undefined);
    }
    await resources.runtime.dispose().catch(() => undefined);
  }

  private trippedRecoveryError(): WsTransportRpcError {
    const ref = this.recovery.episodeRef;
    return new WsTransportRpcError({
      message:
        ref === null ? TRIPPED_RECOVERY_MESSAGE : `${TRIPPED_RECOVERY_MESSAGE} (ref: ${ref})`,
    });
  }

  private isRecoveryTripped(): boolean {
    return isWsRecoveryTripped(this.recovery);
  }

  /** Ordering-sensitive steps run synchronously; recovery itself is scheduled out of the Effect fiber that is about to be disposed. */
  private noteProtocolFailure(session: FeatureSession, error: unknown): void {
    if (
      this.disposed ||
      this.isRecoveryTripped() ||
      this.currentFeatureSession !== session ||
      session.failed
    )
      return;
    const failure = classifyRpcTransportFailure(error);
    if (failure === null) return;
    session.failed = true;
    if (this.state !== "open") this.setCompatibility(null);

    const reconnectPromise = this.reconnectPromise;
    const step = wsRecoveryOnProtocolFailure(this.recovery, {
      sessionId: session.id,
      isDefect: failure.reason.tag === "RpcClientDefect",
      reconnectInFlight: reconnectPromise !== null,
      defectThreshold: DEFECT_CIRCUIT_BREAKER_THRESHOLD,
    });
    this.recovery = step.state;
    if (step.decision === "ignore") return;
    if (step.decision === "trip") {
      this.tripRecovery(failure);
      return;
    }

    if (reconnectPromise !== null) {
      // A close can arrive after stream restoration's last check; retry only if this candidate is still current once that settles.
      void reconnectPromise.then(
        () => this.scheduleProtocolRecovery(session, failure),
        () => undefined,
      );
      return;
    }

    this.scheduleProtocolRecovery(session, failure);
  }

  private scheduleProtocolRecovery(session: FeatureSession, failure: RpcTransportFailure): void {
    if (this.disposed || this.currentFeatureSession !== session || !session.failed) return;
    const step = wsRecoveryOnScheduled(this.recovery, {
      sessionId: session.id,
      episodeRef: failure.ref,
      now: Date.now(),
    });
    if (!step.scheduled) return;
    this.recovery = step.state;
    console.warn(
      "[ws-transport] protocol failure",
      describeTransportFailureForDiagnostics(failure),
    );
    const episodeRef = failure.ref;
    queueMicrotask(() => this.runScheduledRecovery(episodeRef));
  }

  private runScheduledRecovery(episodeRef: string): void {
    if (this.disposed) return;
    const step = wsRecoveryOnScheduledRunStart(this.recovery, {
      episodeRef,
      currentSessionId: this.currentFeatureSession?.id,
    });
    if (!step.start) return;
    this.recovery = step.state;
    // A single probe may stay pending longer than the diagnostic threshold, so log on the episode's clock.
    this.clearRecoveryEscalationTimer();
    const firstFailureAt = step.firstFailureAt ?? Date.now();
    this.recoveryEscalationTimer = window.setTimeout(
      () => {
        this.recoveryEscalationTimer = null;
        if (this.recovery.episodeRef === episodeRef) this.maybeLogRecoveryEscalation();
      },
      Math.max(0, RECOVERY_ESCALATION_LOG_MS - (Date.now() - firstFailureAt)),
    );
    void this.reconnect()
      .catch((error) => {
        if (this.disposed || this.isRecoveryTripped() || isTerminalConnectionFailure(error)) {
          return;
        }
        console.warn("[ws-transport] recovery attempt failed", {
          ref: this.recovery.episodeRef,
        });
      })
      .finally(() => {
        if (this.recovery.episodeRef === episodeRef) this.clearRecoveryEscalationTimer();
      });
  }

  private noteFeatureSessionAdopted(): void {
    this.clearRecoveryEscalationTimer();
    // tripped is terminal and only a new transport leaves it; enforced here so no adoption path can revive it.
    this.recovery = wsRecoveryOnSessionAdopted(this.recovery);
  }

  private noteApplicationSuccess(
    runtime: ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never>,
  ): void {
    if (this.disposed || runtime !== this.runtime || this.currentFeatureSession?.failed !== false)
      return;
    this.recovery = wsRecoveryOnApplicationSuccess(this.recovery);
  }

  private clearRecoveryEscalationTimer(): void {
    if (this.recoveryEscalationTimer === null) return;
    window.clearTimeout(this.recoveryEscalationTimer);
    this.recoveryEscalationTimer = null;
  }

  private maybeLogRecoveryEscalation(): void {
    if (this.disposed) return;
    const step = wsRecoveryOnEscalationCheck(this.recovery, {
      now: Date.now(),
      thresholdMs: RECOVERY_ESCALATION_LOG_MS,
    });
    if (!step.log) return;
    this.recovery = step.state;
    this.clearRecoveryEscalationTimer();
    console.warn("[ws-transport] connection recovery is still running", {
      ref: step.episodeRef,
      durationMs: Date.now() - step.firstFailureAt,
    });
  }

  private tripRecovery(failure: RpcTransportFailure): void {
    if (this.disposed) return;
    const step = wsRecoveryOnTripped(this.recovery, failure.ref);
    if (!step.tripped) return;
    this.recovery = step.state;
    this.clearRecoveryEscalationTimer();
    // Invalidate detached stream continuations before cancelling the runtime so a terminal breaker schedules no retry from teardown.
    this.sessionVersion += 1;
    this.resetAllStreamCapacityRetries();
    this.resetAllStreamCompletionRetries();
    this.resetStartupPrefetch();
    for (const cleanup of this.streamCleanups.values()) cleanup();
    this.streamCleanups.clear();
    this.activeThreadStreamInputs.clear();
    console.warn(
      "[ws-transport] protocol recovery stopped after repeated defects",
      describeTransportFailureForDiagnostics(failure),
    );
    const resources = this.takeCurrentRuntime();
    if (resources) {
      void this.closeRuntime(resources).catch(() => undefined);
    }
    this.setState("closed");
  }

  private reconnect(): Promise<RpcClientInstance> {
    if (this.disposed) return Promise.reject(new Error("Transport disposed"));
    if (this.remoteConnectionPause) return Promise.reject(this.remoteConnectionPause.error);
    if (this.isRecoveryTripped()) return Promise.reject(this.trippedRecoveryError());
    if (this.reconnectPromise) return this.reconnectPromise;

    this.sessionVersion += 1;
    const oldResources = this.takeCurrentRuntime();
    this.resetAllStreamCapacityRetries();
    this.resetAllStreamCompletionRetries();
    this.resetStartupPrefetch();
    for (const cleanup of this.streamCleanups.values()) cleanup();
    this.streamCleanups.clear();
    this.activeThreadStreamInputs.clear();

    this.setState("connecting");

    const reconnectPromise = (async () => {
      // Await old runtime disposal: un-awaited teardown can leave retry fibers running against an already replaced socket.
      if (oldResources) await this.closeRuntime(oldResources);
      return this.openReconnectSession();
    })().finally(() => {
      this.reconnectPromise = null;
    });
    this.reconnectPromise = reconnectPromise;
    return reconnectPromise;
  }

  private setState(state: WsTransportState): void {
    if (this.state === state) return;
    this.state = state;
    if (state === "open") this.openedAtMs = Date.now();
    for (const listener of this.stateListeners) {
      try {
        listener(state);
      } catch {}
    }
  }

  private streamRetryMap(field: StreamRetryField): Map<string, number> {
    switch (field) {
      case "capacity":
        return this.streamCapacityRetries;
      case "duplicate":
        return this.streamDuplicateRetries;
      case "threadBootstrap":
        return this.streamThreadBootstrapRetries;
      case "resnapshot":
        return this.streamResnapshotRetries;
      case "projectFileWatch":
        return this.projectFileWatchRetries;
      case "overflow":
        return this.streamOverflowRetries;
      case "completion":
        return this.streamCompletionRetries;
      case "admissionTimer":
        return this.streamCapacityRetryTimers;
      case "completionTimer":
        return this.streamCompletionRetryTimers;
    }
  }

  private resetStreamRetries(key: string, reset: StreamRetryReset): void {
    resetStreamRetryKey((field) => this.streamRetryMap(field), key, reset, clearWindowTimeout);
  }

  private clearStreamCapacityRetryTimer(key: string): void {
    const timeoutId = this.streamCapacityRetryTimers.get(key);
    if (timeoutId === undefined) return;
    window.clearTimeout(timeoutId);
    this.streamCapacityRetryTimers.delete(key);
  }

  private resetStreamCapacityRetry(key: string): void {
    this.resetStreamRetries(key, "admission");
  }

  private resetAllStreamCapacityRetries(): void {
    resetAllStreamRetries((field) => this.streamRetryMap(field), "admission", clearWindowTimeout);
  }

  private clearStreamCompletionRetryTimer(key: string): void {
    const timeoutId = this.streamCompletionRetryTimers.get(key);
    if (timeoutId === undefined) return;
    window.clearTimeout(timeoutId);
    this.streamCompletionRetryTimers.delete(key);
  }

  private resetStreamCompletionRetry(key: string): void {
    this.resetStreamRetries(key, "completion");
  }

  private resetAllStreamCompletionRetries(): void {
    resetAllStreamRetries((field) => this.streamRetryMap(field), "completion", clearWindowTimeout);
  }

  private scheduleUnexpectedStreamCompletionReconnect(
    key: string,
    streamSessionVersion: number,
    streamStartedAt: number,
    restart: () => void,
  ): void {
    if (this.disposed || this.isRecoveryTripped() || this.sessionVersion !== streamSessionVersion)
      return;

    // Streams send an initial snapshot, so an event does not prove health; only a stream alive for a meaningful interval resets backoff.
    const streamLifetimeMs = performance.now() - streamStartedAt;
    const previousAttempt =
      streamLifetimeMs >= STABLE_STREAM_LIFETIME_MS
        ? 0
        : (this.streamCompletionRetries.get(key) ?? 0);
    const attempt = previousAttempt + 1;
    this.streamCompletionRetries.set(key, attempt);
    this.clearStreamCompletionRetryTimer(key);

    const timeoutId = window.setTimeout(() => {
      if (this.streamCompletionRetryTimers.get(key) !== timeoutId) return;
      this.streamCompletionRetryTimers.delete(key);
      if (
        this.disposed ||
        this.sessionVersion !== streamSessionVersion ||
        this.streamCleanups.has(key)
      ) {
        return;
      }

      // An infinite subscription completing usually means a zombie socket; reopening on the same client can complete forever.
      void this.reconnect().catch((error) => {
        if (!this.disposed && !this.isRecoveryTripped() && !this.streamCleanups.has(key)) {
          console.warn("WebSocket RPC stream reconnect failed", error);
          restart();
        }
      });
    }, getUnexpectedStreamCompletionRetryDelayMs(attempt));
    this.streamCompletionRetryTimers.set(key, timeoutId);
  }

  private setCompatibilityIssue(issue: WsCompatibilityError | null): void {
    if (this.compatibilityIssue === issue) return;
    this.compatibilityIssue = issue;
    for (const listener of this.compatibilityListeners) {
      try {
        listener(issue);
      } catch {}
    }
  }

  private setCompatibility(compatibility: WsBootstrapNegotiateResult | null): void {
    if (this.compatibility === compatibility) return;
    this.compatibility = compatibility;
    for (const listener of this.compatibilityResultListeners) {
      try {
        listener(compatibility);
      } catch {}
    }
  }

  private async openReconnectSession(): Promise<RpcClientInstance> {
    for (;;) {
      if (this.disposed) throw new Error("Transport disposed");
      if (this.isRecoveryTripped()) throw this.trippedRecoveryError();
      this.maybeLogRecoveryEscalation();
      this.setState("connecting");
      const delayMs =
        this.analyticsMode === "remote"
          ? Math.max(
              getReconnectRetryDelayMs(this.reconnectFailures, MAX_REMOTE_RECONNECT_RETRY_MS),
              this.remoteRetryNotBefore - Date.now(),
            )
          : getReconnectRetryDelayMs(this.reconnectFailures);
      this.reconnectFailures += 1;
      this.recovery = wsRecoveryOnReconnectAttempt(this.recovery);
      const wakeController = new AbortController();
      this.reconnectWakeController = wakeController;
      try {
        await delayWithAbort(
          delayMs,
          AbortSignal.any([this.lifetime.signal, wakeController.signal]),
        );
      } catch (error) {
        if (this.lifetime.signal.aborted) throw error;
      } finally {
        if (this.reconnectWakeController === wakeController) {
          this.reconnectWakeController = null;
        }
      }

      const session = this.createSession();
      this.clientPromise = session.clientPromise;
      try {
        const client = await session.clientPromise;
        for (const channel of this.listeners.keys()) {
          this.startChannelStream(channel as WsPushChannel);
        }
        if (this.shellSubscribed) {
          await this.startShellStream(client);
        }
        for (const threadId of this.threadSubscriptions.keys()) {
          const input = this.refreshThreadSubscriptionInput(threadId);
          if (input === undefined) continue;
          await this.startThreadStream(client, threadId, input);
        }
        for (const [key, subscription] of this.projectFileSubscriptions) {
          this.startProjectFileChangeStream(client, key, subscription);
        }
        for (const [projectId, params] of this.projectAgentSubscriptions) {
          this.startProjectAgentEventStream(client, projectId, params);
        }
        // A completed probe and stream restore reset backoff even if a close lands at this boundary; the defect budget needs an RPC success.
        this.reconnectFailures = 0;
        if (isWsRecoveryCandidateFailed(this.recovery, session.featureSession.id)) {
          throw new Error("Recovery candidate failed during stream restore.");
        }
        return client;
      } catch (error) {
        const failedResources = this.takeCurrentRuntime();
        if (failedResources) await this.closeRuntime(failedResources);
        if (this.disposed) throw new Error("Transport disposed", { cause: error });
        if (this.isRecoveryTripped()) throw this.trippedRecoveryError();
        if (isTerminalConnectionFailure(error)) throw error;
      }
    }
  }

  private emit<C extends WsPushChannel>(channel: C, data: WsPushMessage<C>["data"]): void {
    try {
      if (channel === ORCHESTRATION_WS_CHANNELS.domainEvent) {
        this.productTurns.observe(data as OrchestrationEvent, this.analyticsMode);
      } else if (channel === ORCHESTRATION_WS_CHANNELS.threadEvent) {
        const item = data as OrchestrationThreadStreamItem;
        if (item.kind === "event") this.productTurns.observe(item.event, this.analyticsMode);
      }
    } catch {}
    const message = {
      type: "push" as const,
      sequence: ++this.sequence,
      channel,
      data,
    } as WsPush;
    // Only replay-state server.* channels use getLatestPush; skip caching high-volume transient streams.
    if (channel.startsWith("server.")) {
      this.latestPushByChannel.set(channel, message);
    }
    const listeners = this.listeners.get(channel);
    if (!listeners) return;
    for (const listener of listeners) {
      try {
        listener(message);
      } catch {
        // Listener errors must not break transport streams.
      }
    }
  }

  private startChannelStream(channel: WsPushChannel): void {
    if (this.disposed || this.isRecoveryTripped()) return;
    const requestedSessionVersion = this.sessionVersion;
    void this.getClient()
      .then((client) => {
        if (
          this.disposed ||
          this.isRecoveryTripped() ||
          this.sessionVersion !== requestedSessionVersion ||
          !this.listeners.has(channel)
        ) {
          return;
        }
        const restartChannel = () => {
          if (this.listeners.has(channel)) {
            this.startChannelStream(channel);
          }
        };

        if (isServerLifecyclePushChannel(channel)) {
          this.startLifecycleStream(client);
        } else if (channel === WS_CHANNELS.serverConfigUpdated) {
          const supportsCompact =
            this.compatibility?.capabilities.includes(WS_COMPACT_WIRE_CAPABILITY) === true;
          const wantsInitialSettings =
            supportsCompact && this.listeners.has(WS_CHANNELS.serverSettingsUpdated);
          this.serverConfigIncludesInitialSettings = wantsInitialSettings;
          this.startStream(
            client,
            "server.config",
            client[WS_METHODS.subscribeServerConfig](
              wantsInitialSettings ? { includeInitialSettings: true } : {},
            ),
            (event: ServerConfigStreamEvent) => {
              if (event.type === "snapshot") {
                this.serverConfigStreamSettled = true;
                this.latestServerConfigSnapshot = event.config;
                this.latestServerConfigSnapshotAtMs = Date.now();
                this.latestProviderStatuses = { providers: event.config.providers };
                this.resolveInitialServerConfigWaiters(event.config);
                this.emit(WS_CHANNELS.serverConfigUpdated, {
                  issues: event.config.issues,
                  providers: event.config.providers,
                });
                if (this.listeners.has(WS_CHANNELS.serverProviderStatusesUpdated)) {
                  this.emit(WS_CHANNELS.serverProviderStatusesUpdated, {
                    providers: event.config.providers,
                  });
                }
              } else if (event.type === "configUpdated") {
                this.serverConfigStreamSettled = true;
                this.latestServerConfigSnapshot = null;
                this.resolveInitialServerConfigWaiters(null);
                this.emit(WS_CHANNELS.serverConfigUpdated, event.payload);
              } else if (event.type === "providerStatuses") {
                this.latestProviderStatuses = event.payload;
                if (this.listeners.has(WS_CHANNELS.serverProviderStatusesUpdated)) {
                  this.emit(WS_CHANNELS.serverProviderStatusesUpdated, event.payload);
                }
              } else if (event.type === "settingsUpdated") {
                this.latestServerSettingsSnapshot = event.payload.settings;
                this.resolveInitialServerSettingsWaiters(event.payload.settings);
                if (this.listeners.has(WS_CHANNELS.serverSettingsUpdated)) {
                  this.emit(WS_CHANNELS.serverSettingsUpdated, event.payload);
                }
              }
            },
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.serverProviderStatusesUpdated) {
          if (this.listeners.has(WS_CHANNELS.serverConfigUpdated)) {
            if (this.latestProviderStatuses) {
              this.emit(WS_CHANNELS.serverProviderStatusesUpdated, this.latestProviderStatuses);
            }
            return;
          }
          this.startStream(
            client,
            "server.providers",
            client[WS_METHODS.subscribeServerProviderStatuses]({}),
            (payload: ServerProviderStatusesUpdatedPayload) =>
              this.emit(WS_CHANNELS.serverProviderStatusesUpdated, payload),
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.serverSettingsUpdated) {
          const supportsCompact =
            this.compatibility?.capabilities.includes(WS_COMPACT_WIRE_CAPABILITY) === true;
          if (this.listeners.has(WS_CHANNELS.serverConfigUpdated) && supportsCompact) {
            if (this.latestServerSettingsSnapshot) {
              this.emit(WS_CHANNELS.serverSettingsUpdated, {
                settings: this.latestServerSettingsSnapshot,
              });
              return;
            }
            if (
              this.serverConfigIncludesInitialSettings ||
              !this.streamCleanups.has("server.config")
            ) {
              return;
            }
          }
          this.startStream(
            client,
            "server.settings",
            client[WS_METHODS.subscribeServerSettings]({}),
            (payload: ServerSettingsUpdatedPayload) => {
              this.latestServerSettingsSnapshot = payload.settings;
              this.resolveInitialServerSettingsWaiters(payload.settings);
              this.emit(WS_CHANNELS.serverSettingsUpdated, payload);
            },
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.serverKeepAwakeUpdated) {
          this.startStream(
            client,
            "server.keep-awake",
            client[WS_METHODS.subscribeServerKeepAwake]({}),
            (payload: ServerKeepAwakeUpdatedPayload) =>
              this.emit(WS_CHANNELS.serverKeepAwakeUpdated, payload),
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.terminalEvent) {
          this.startStream(
            client,
            "terminal.events",
            client[WS_METHODS.subscribeTerminalEvents]({}),
            (event: TerminalEvent) => this.emit(WS_CHANNELS.terminalEvent, event),
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.projectDevServerEvent) {
          this.startStream(
            client,
            "project.devServers",
            client[WS_METHODS.subscribeProjectDevServerEvents]({}),
            (event: ProjectDevServerEvent) => this.emit(WS_CHANNELS.projectDevServerEvent, event),
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.automationEvent) {
          this.startStream(
            client,
            "automation.events",
            client[WS_METHODS.subscribeAutomationEvents]({}),
            (event: AutomationStreamEvent) => this.emit(WS_CHANNELS.automationEvent, event),
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.matesEvent) {
          if (!this.compatibility?.capabilities.includes(WS_MATES_CAPABILITY)) return;
          this.startStream(
            client,
            "mates.events",
            client[WS_METHODS.subscribeMatesEvents]({}),
            (event: MateStreamEvent) => this.emit(WS_CHANNELS.matesEvent, event),
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.inboxRecapsEvent) {
          if (!this.compatibility?.capabilities.includes(WS_INBOX_CHAT_RECAPS_CAPABILITY)) return;
          this.startStream(
            client,
            "inbox.recaps.events",
            client[WS_METHODS.subscribeInboxRecapsEvents]({}),
            (event: ChatRecapStreamEvent) => this.emit(WS_CHANNELS.inboxRecapsEvent, event),
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.canvasEvent) {
          if (!this.compatibility?.capabilities.includes(WS_CANVAS_LIBRARY_CAPABILITY)) return;
          this.startStream(
            client,
            "canvas.events",
            client[WS_METHODS.subscribeCanvasEvents]({}),
            (event: CanvasStreamEvent) => this.emit(WS_CHANNELS.canvasEvent, event),
            restartChannel,
          );
        } else if (channel === WS_CHANNELS.todoEvent) {
          this.startStream(
            client,
            "todo.events",
            client[WS_METHODS.subscribeTodoEvents]({}),
            (event: TodoStreamEvent) => this.emit(WS_CHANNELS.todoEvent, event),
            restartChannel,
          );
        } else if (channel === DEVICE_WS_CHANNELS.event) {
          this.startStream(
            client,
            "device.events",
            client[DEVICE_WS_METHODS.subscribeEvents]({}),
            (event: DeviceEvent) => this.emit(DEVICE_WS_CHANNELS.event, event),
            restartChannel,
          );
        } else if (channel === COMPUTER_WS_CHANNELS.event) {
          this.startStream(
            client,
            "computer.events",
            client[COMPUTER_WS_METHODS.subscribeEvents]({}),
            (event: ComputerEvent) => this.emit(COMPUTER_WS_CHANNELS.event, event),
            restartChannel,
          );
        } else if (channel === ORCHESTRATION_WS_CHANNELS.domainEvent) {
          this.startStream(
            client,
            "orchestration.domain",
            client[WS_METHODS.subscribeOrchestrationDomainEvents]({}),
            (event: OrchestrationEvent) => this.emit(ORCHESTRATION_WS_CHANNELS.domainEvent, event),
            restartChannel,
          );
        }
      })
      .catch((error) => {
        if (
          !this.disposed &&
          !this.isRecoveryTripped() &&
          this.sessionVersion === requestedSessionVersion &&
          this.listeners.has(channel) &&
          !isTerminalConnectionFailure(error)
        ) {
          console.warn("WebSocket RPC channel failed to start", error);
          window.setTimeout(() => this.startChannelStream(channel), 500);
        }
      });
  }

  private stopChannelStream(channel: WsPushChannel): void {
    if (isServerLifecyclePushChannel(channel)) {
      if (!this.shouldKeepLifecycleStream()) this.stopStream("server.lifecycle");
    } else if (channel === WS_CHANNELS.serverConfigUpdated) {
      this.serverConfigIncludesInitialSettings = false;
      this.stopStream("server.config");
      if (this.listeners.has(WS_CHANNELS.serverProviderStatusesUpdated)) {
        this.startChannelStream(WS_CHANNELS.serverProviderStatusesUpdated);
      }
      if (this.listeners.has(WS_CHANNELS.serverSettingsUpdated)) {
        this.startChannelStream(WS_CHANNELS.serverSettingsUpdated);
      }
    } else if (channel === WS_CHANNELS.serverProviderStatusesUpdated)
      this.stopStream("server.providers");
    else if (channel === WS_CHANNELS.serverSettingsUpdated) this.stopStream("server.settings");
    else if (channel === WS_CHANNELS.serverKeepAwakeUpdated) this.stopStream("server.keep-awake");
    else if (channel === WS_CHANNELS.terminalEvent) this.stopStream("terminal.events");
    else if (channel === WS_CHANNELS.projectDevServerEvent) this.stopStream("project.devServers");
    else if (channel === WS_CHANNELS.automationEvent) this.stopStream("automation.events");
    else if (channel === WS_CHANNELS.canvasEvent) this.stopStream("canvas.events");
    else if (channel === WS_CHANNELS.todoEvent) this.stopStream("todo.events");
    else if (channel === WS_CHANNELS.matesEvent) this.stopStream("mates.events");
    else if (channel === WS_CHANNELS.inboxRecapsEvent) this.stopStream("inbox.recaps.events");
    else if (channel === DEVICE_WS_CHANNELS.event) this.stopStream("device.events");
    else if (channel === COMPUTER_WS_CHANNELS.event) this.stopStream("computer.events");
    else if (channel === ORCHESTRATION_WS_CHANNELS.domainEvent)
      this.stopStream("orchestration.domain");
  }

  private shouldKeepLifecycleStream(): boolean {
    return shouldKeepServerLifecycleStream(new Set(this.listeners.keys()));
  }

  private startLifecycleStream(client: RpcClientInstance): void {
    if (this.disposed || !this.shouldKeepLifecycleStream()) return;
    const restartLifecycle = () => {
      if (!this.shouldKeepLifecycleStream()) return;
      void this.getClient()
        .then((nextClient) => this.startLifecycleStream(nextClient))
        .catch((error) => console.warn("WebSocket RPC lifecycle stream failed to restart", error));
    };
    this.startStream(
      client,
      "server.lifecycle",
      client[WS_METHODS.subscribeServerLifecycle]({}),
      (event: ServerLifecycleStreamEvent) => {
        if (event.type === "welcome") {
          this.emit(WS_CHANNELS.serverWelcome, event.payload);
        } else if (event.type === "maintenance") {
          this.emit(WS_CHANNELS.serverMaintenanceUpdated, event);
        }
      },
      restartLifecycle,
    );
  }

  private async startShellStream(
    client: RpcClientInstance,
    forceRestart = false,
    options?: { readonly resetCursor?: boolean },
  ): Promise<void> {
    if (this.disposed || !this.shellSubscribed) return;
    if (options?.resetCursor === true) {
      this.lastShellSequence = null;
    }
    if (forceRestart) {
      // Restart the shell stream so a fresh fence lands for the caller's current subscription generation.
      const sessionVersion = this.sessionVersion;
      await this.stopStream("orchestration.shell", { resetCapacityRetry: false });
      if (this.disposed || this.sessionVersion !== sessionVersion || !this.shellSubscribed) {
        return;
      }
    }
    const restartShell = () => {
      if (!this.shellSubscribed) return;
      void this.getClient()
        .then((nextClient) => this.startShellStream(nextClient))
        .catch((error) => console.warn("WebSocket RPC shell stream failed to restart", error));
    };
    if (!this.streamCleanups.has("orchestration.shell")) {
      this.shellSnapshotDelivered = false;
    }
    const restartAfterOverflow = () => {
      void this.getClient()
        .then((nextClient) => this.startShellStream(nextClient, true, { resetCursor: true }))
        .catch((error) => console.warn("WebSocket RPC shell stream failed to restart", error));
    };
    const supportsCompact =
      this.compatibility?.capabilities.includes(WS_COMPACT_WIRE_CAPABILITY) === true;
    const supportsResume =
      this.compatibility?.capabilities.includes(WS_SHELL_RESUME_CAPABILITY) === true;
    const canResume = supportsResume && this.lastShellSequence !== null;
    const shellInput = {
      ...(canResume ? { afterSequence: this.lastShellSequence!, batchReplay: true } : {}),
      ...(supportsCompact ? { compact: true } : {}),
    };
    const shellDecoder = supportsCompact ? createCompactShellStreamDecoder() : null;
    this.startStream(
      client,
      "orchestration.shell",
      client[ORCHESTRATION_WS_METHODS.subscribeShell](shellInput),
      (wireEvent: OrchestrationShellWireStreamItem) => {
        const event: OrchestrationShellStreamItem = shellDecoder
          ? shellDecoder.decode(wireEvent)
          : (wireEvent as OrchestrationShellStreamItem);
        const prefetch = this.shellPrefetch;
        if (prefetch) {
          // The shell can arrive while the bundle is still evaluating; that time already counts toward the thread-snapshot wait.
          prefetch.coalesceUntil ??= performance.now() + STARTUP_PREFETCH_COALESCE_WAIT_MS;
          if (event.kind === "snapshot") {
            prefetch.items = [event];
          } else if (prefetch.items.length < STARTUP_PREFETCH_MAX_HELD_ITEMS) {
            prefetch.items.push(event);
          } else {
            this.dropShellPrefetch();
            if (!prefetch.claimed) {
              this.shellSubscribed = false;
              this.lastShellSequence = null;
              void this.stopStream("orchestration.shell");
              return;
            }
            this.shellSnapshotDelivered = true;
            restartAfterOverflow();
            return;
          }
          if (prefetch.claimed && prefetch.items.length > 0) {
            this.deliverClaimedPrefetches(false);
          }
          return;
        }
        if (event.kind === "snapshot") {
          this.shellSnapshotDelivered = true;
          this.lastShellSequence = event.snapshot.snapshotSequence;
        } else if (event.kind === "replay") {
          this.shellSnapshotDelivered = true;
          this.lastShellSequence = Math.max(this.lastShellSequence ?? 0, event.highWaterSequence);
        } else {
          this.lastShellSequence = Math.max(this.lastShellSequence ?? 0, event.sequence);
        }
        this.emit(ORCHESTRATION_WS_CHANNELS.shellEvent, event);
      },
      restartShell,
    );
  }

  prefetchStartupStreams(threadId: string | null): void {
    if (this.disposed || this.shellSubscribed) return;
    this.shellSubscribed = true;
    this.shellPrefetch = { items: [], claimed: false };
    const shell = this.shellPrefetch;
    this.resetStreamCapacityRetry("orchestration.shell");
    this.resetStreamCompletionRetry("orchestration.shell");
    let threadInput: unknown;
    if (threadId !== null && !this.threadSubscriptions.has(threadId)) {
      threadInput = buildThreadSubscribeInput(ThreadId.makeUnsafe(threadId));
      this.threadSubscriptions.set(threadId, threadInput);
      this.threadPrefetch = {
        threadId,
        input: threadInput,
        items: [],
        claimed: false,
        expiryTimer: window.setTimeout(() => {
          if (this.threadPrefetch?.threadId !== threadId || this.threadPrefetch.claimed) return;
          this.releaseUnclaimedThreadPrefetch();
        }, STARTUP_THREAD_PREFETCH_EXPIRY_MS),
      };
    }
    void this.getClient()
      .then((client) =>
        Promise.all([
          this.startShellStream(client),
          threadId !== null && this.threadPrefetch?.threadId === threadId
            ? this.startThreadStream(client, threadId, threadInput)
            : Promise.resolve(),
        ]),
      )
      .catch(() => {
        if (this.shellPrefetch === shell && !shell.claimed) {
          this.dropShellPrefetch();
          this.shellSubscribed = false;
          void this.stopStream("orchestration.shell");
        }
        if (this.threadPrefetch?.input === threadInput) this.releaseUnclaimedThreadPrefetch();
      });
  }

  private claimShellPrefetch(): boolean {
    const prefetch = this.shellPrefetch;
    if (!prefetch || prefetch.claimed) return false;
    if (!this.shellSubscribed || !this.streamCleanups.has("orchestration.shell")) {
      this.dropShellPrefetch();
      return false;
    }
    prefetch.claimed = true;
    this.schedulePrefetchDelivery();
    return true;
  }

  private claimThreadPrefetch(threadId: string, params: unknown): boolean {
    const prefetch = this.threadPrefetch;
    if (!prefetch || prefetch.claimed || prefetch.threadId !== threadId) return false;
    const key = `orchestration.thread:${threadId}`;
    if (
      !threadStreamInputsEqual(prefetch.input, params) ||
      this.threadSubscriptions.get(threadId) !== prefetch.input ||
      !this.streamCleanups.has(key)
    ) {
      this.dropThreadPrefetch();
      return false;
    }
    prefetch.claimed = true;
    this.schedulePrefetchDelivery();
    return true;
  }

  private clearPrefetchTimers(): void {
    if (this.prefetchDeliveryTimer != null) {
      window.clearTimeout(this.prefetchDeliveryTimer);
      this.prefetchDeliveryTimer = null;
    }
    if (this.prefetchCoalesceTimer != null) {
      window.clearTimeout(this.prefetchCoalesceTimer);
      this.prefetchCoalesceTimer = null;
    }
  }

  private releaseUnclaimedThreadPrefetch(): void {
    const prefetch = this.threadPrefetch;
    if (!prefetch || prefetch.claimed) return;
    this.dropThreadPrefetch();
    this.threadSubscriptions.delete(prefetch.threadId);
    void this.stopStream(`orchestration.thread:${prefetch.threadId}`);
  }

  private resetStartupPrefetch(): void {
    // Speculative streams lose their expiry timer on reconnect and must not become permanent subscriptions.
    if (this.shellPrefetch && !this.shellPrefetch.claimed) this.shellSubscribed = false;
    this.releaseUnclaimedThreadPrefetch();
    this.clearPrefetchTimers();
    this.shellPrefetch = null;
    this.dropThreadPrefetch();
  }

  private dropShellPrefetch(): void {
    this.shellPrefetch = null;
    this.clearPrefetchTimers();
    if (this.threadPrefetch?.claimed && this.threadPrefetch.items.length) {
      this.schedulePrefetchDelivery();
    }
  }

  private dropThreadPrefetch(): void {
    const prefetch = this.threadPrefetch;
    if (!prefetch) return;
    if (prefetch.expiryTimer != null) window.clearTimeout(prefetch.expiryTimer);
    this.threadPrefetch = null;
    if (this.shellPrefetch?.claimed && this.shellPrefetch.items.length) {
      this.schedulePrefetchDelivery();
    }
  }

  // The shell and thread subscribe calls of one startup land in the same task, so delivering together hydrates in one render.
  private schedulePrefetchDelivery(): void {
    if (this.prefetchDeliveryTimer != null) return;
    this.prefetchDeliveryTimer = window.setTimeout(() => {
      this.prefetchDeliveryTimer = null;
      this.deliverClaimedPrefetches(false);
    }, 0);
  }

  private deliverClaimedPrefetches(force = false): void {
    if (this.disposed) return;
    const shell = this.shellPrefetch;
    const thread = this.threadPrefetch;

    // Wait for the claimed shell snapshot before retiring the buffer, or shell and thread split into two renders.
    if (shell?.claimed && shell.items.length === 0 && !force) {
      return;
    }
    if (
      shell?.claimed &&
      shell.items.length > 0 &&
      thread?.claimed &&
      thread.items.length === 0 &&
      !(
        shell.items[0]?.kind === "snapshot" &&
        shell.items[0].snapshot.threads?.some((row) => row.id === thread.threadId) === false
      ) &&
      !force
    ) {
      if (this.prefetchCoalesceTimer == null) {
        const remaining = (shell.coalesceUntil ?? 0) - performance.now();
        if (remaining <= 0) return this.deliverClaimedPrefetches(true);
        this.prefetchCoalesceTimer = window.setTimeout(() => {
          this.prefetchCoalesceTimer = null;
          this.deliverClaimedPrefetches(true);
        }, remaining);
      }
      return;
    }
    if (this.prefetchCoalesceTimer != null) {
      window.clearTimeout(this.prefetchCoalesceTimer);
      this.prefetchCoalesceTimer = null;
    }

    if (shell?.claimed && (shell.items.length > 0 || force)) {
      this.shellPrefetch = null;
      if (this.shellSubscribed) {
        for (const item of shell.items) {
          if (item.kind === "snapshot") {
            this.shellSnapshotDelivered = true;
            this.lastShellSequence = item.snapshot.snapshotSequence;
          } else if (item.kind === "replay") {
            this.lastShellSequence = Math.max(this.lastShellSequence ?? 0, item.highWaterSequence);
          } else {
            this.lastShellSequence = Math.max(this.lastShellSequence ?? 0, item.sequence);
          }
          this.emit(ORCHESTRATION_WS_CHANNELS.shellEvent, item);
        }
      }
    }
    if (thread?.claimed && (thread.items.length > 0 || force)) {
      this.dropThreadPrefetch();
      if (this.threadSubscriptions.get(thread.threadId) === thread.input) {
        for (const item of thread.items) this.emit(ORCHESTRATION_WS_CHANNELS.threadEvent, item);
      }
    }
  }

  /** Restarts must not replay the subscribe-time input: a cursorless one would request full snapshots forever, a cleared cursor would be resent. */
  private refreshThreadSubscriptionInput(threadId: string): unknown {
    if (!this.threadSubscriptions.has(threadId)) return undefined;
    const existingInput = this.threadSubscriptions.get(threadId);
    const rebuiltInput: unknown = buildThreadSubscribeInput(ThreadId.makeUnsafe(threadId));
    const input = threadStreamInputsEqual(existingInput, rebuiltInput)
      ? existingInput
      : rebuiltInput;
    this.threadSubscriptions.set(threadId, input);
    return input;
  }

  private async startThreadStream(
    client: RpcClientInstance,
    threadId: string,
    input: unknown,
    forceRestart = false,
  ): Promise<void> {
    const key = `orchestration.thread:${threadId}`;
    if (this.disposed || this.threadSubscriptions.get(threadId) !== input) {
      return;
    }
    if (
      !forceRestart &&
      this.streamCleanups.has(key) &&
      this.activeThreadStreamInputs.get(key) === input
    ) {
      return;
    }
    const sessionVersion = this.sessionVersion;
    await this.stopStream(key, { resetCapacityRetry: false });
    if (
      this.disposed ||
      this.sessionVersion !== sessionVersion ||
      this.threadSubscriptions.get(threadId) !== input
    ) {
      return;
    }
    const restartThread = () => {
      const desiredInput = this.refreshThreadSubscriptionInput(threadId);
      if (desiredInput === undefined) return;
      void this.getClient()
        .then((nextClient) => this.startThreadStream(nextClient, threadId, desiredInput))
        .catch((error) => console.warn("WebSocket RPC thread stream failed to restart", error));
    };
    this.activeThreadStreamInputs.set(key, input);
    const supportsCompact =
      this.compatibility?.capabilities.includes(WS_COMPACT_WIRE_CAPABILITY) === true;
    const wireInput =
      supportsCompact && input && typeof input === "object"
        ? { ...(input as Record<string, unknown>), compact: true }
        : input;
    const threadDecoder = supportsCompact
      ? createCompactThreadStreamDecoder(ThreadId.makeUnsafe(threadId))
      : null;
    this.startStream(
      client,
      key,
      client[ORCHESTRATION_WS_METHODS.subscribeThread](wireInput as never),
      (wireEvent: OrchestrationThreadWireStreamItem) => {
        const event: OrchestrationThreadStreamItem = threadDecoder
          ? threadDecoder.decode(wireEvent)
          : (wireEvent as OrchestrationThreadStreamItem);
        const prefetch = this.threadPrefetch;
        if (prefetch?.threadId === threadId && prefetch.input === input) {
          if (event.kind === "snapshot") {
            prefetch.items = [event];
          } else if (prefetch.items.length < STARTUP_PREFETCH_MAX_HELD_ITEMS) {
            prefetch.items.push(event);
          } else {
            if (!prefetch.claimed) {
              this.releaseUnclaimedThreadPrefetch();
              return;
            }
            const held = prefetch.items;
            this.dropThreadPrefetch();
            for (const item of held) this.emit(ORCHESTRATION_WS_CHANNELS.threadEvent, item);
            this.emit(ORCHESTRATION_WS_CHANNELS.threadEvent, event);
            return;
          }
          if (prefetch.claimed && prefetch.items.length > 0) {
            if (!this.shellPrefetch?.claimed || this.shellPrefetch.items.length > 0) {
              this.deliverClaimedPrefetches(true);
            }
          }
          return;
        }
        this.emit(ORCHESTRATION_WS_CHANNELS.threadEvent, event);
      },
      restartThread,
    );
  }

  private startProjectFileChangeStream(
    client: RpcClientInstance,
    key: string,
    subscription: ProjectFileChangeSubscription,
  ): void {
    if (
      this.disposed ||
      this.projectFileSubscriptions.get(key) !== subscription ||
      !this.compatibility?.capabilities.includes(WS_PROJECT_FILE_WATCH_CAPABILITY)
    ) {
      return;
    }
    const restart = () => {
      if (this.projectFileSubscriptions.get(key) !== subscription) return;
      void this.getClient()
        .then((nextClient) => this.startProjectFileChangeStream(nextClient, key, subscription))
        .catch(() => undefined);
    };
    this.startStream<ProjectFileChangeEvent>(
      client,
      key,
      client[WS_METHODS.projectsSubscribeFileChange](subscription.input),
      (event) => {
        for (const subscribedListener of subscription.listeners) {
          try {
            subscribedListener(event);
          } catch {}
        }
      },
      restart,
    );
  }

  private startStream<T>(
    client: RpcClientInstance,
    key: string,
    stream: unknown,
    listener: (event: T) => void,
    restart?: (() => void) | undefined,
  ): void {
    if (this.disposed || this.isRecoveryTripped() || this.streamCleanups.has(key)) return;
    this.resetStreamRetries(key, "streamStart");
    const streamSessionVersion = this.sessionVersion;
    const streamStartedAt = performance.now();
    const runnableStream = stream as Stream.Stream<T, WsTransportRpcError, never>;
    let resolveSettled: () => void = settleNothing;
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    const cancel = this.getClientRuntime(client).runCallback(
      Stream.runForEach(runnableStream, (event) =>
        Effect.sync(() => {
          this.resetStreamRetries(key, "streamEvent");
          listener(event);
        }),
      ),
      {
        onExit: (exit) => {
          if (this.streamSettled.get(key) === settled) {
            this.streamSettled.delete(key);
          }
          resolveSettled();
          const wasReplacedOrStopped = this.streamCleanups.get(key) !== cancel;
          if (!wasReplacedOrStopped) {
            this.streamCleanups.delete(key);
            this.activeThreadStreamInputs.delete(key);
          }
          if (
            wasReplacedOrStopped ||
            this.disposed ||
            this.isRecoveryTripped() ||
            this.sessionVersion !== streamSessionVersion
          ) {
            return;
          }
          if (Exit.isSuccess(exit) && restart) {
            this.scheduleUnexpectedStreamCompletionReconnect(
              key,
              streamSessionVersion,
              streamStartedAt,
              restart,
            );
            return;
          }
          if (Exit.isFailure(exit)) {
            this.resetStreamRetries(key, "streamFailure");
            // Deliver access changes even after the initial list succeeded; a local refusal must never reconnect other streams or replay a write.
            const channel =
              key === "mates.events"
                ? WS_CHANNELS.matesEvent
                : key === "inbox.recaps.events"
                  ? WS_CHANNELS.inboxRecapsEvent
                  : null;
            if (channel) {
              const code = getStreamFailureCode(exit.cause);
              if (Object.values(ALTO_ACCESS_ERROR_CODES).some((value) => value === code)) {
                const error = Cause.squash(exit.cause);
                for (const notify of this.accessErrorListeners.get(channel) ?? []) notify(error);
                return;
              }
            }
          }
          if (restart && Exit.isFailure(exit)) {
            const admissionRetry = resolveStreamAdmissionRetry(
              exit.cause,
              this.streamCapacityRetries.get(key) ?? 0,
              this.streamDuplicateRetries.get(key) ?? 0,
              this.streamThreadBootstrapRetries.get(key) ?? 0,
              this.streamResnapshotRetries.get(key) ?? 0,
            );
            if (admissionRetry !== null) {
              const retries =
                admissionRetry.kind === "capacity"
                  ? this.streamCapacityRetries
                  : admissionRetry.kind === "duplicate"
                    ? this.streamDuplicateRetries
                    : admissionRetry.kind === "thread-bootstrap"
                      ? this.streamThreadBootstrapRetries
                      : this.streamResnapshotRetries;
              retries.set(key, admissionRetry.attempt);
              if (admissionRetry.kind === "resnapshot") {
                if (key === "orchestration.shell") this.lastShellSequence = null;
                const threadId = threadIdFromStreamKey(key);
                if (threadId !== null) {
                  clearThreadDetailResumeCursor(ThreadId.makeUnsafe(threadId));
                }
              }
              this.clearStreamCapacityRetryTimer(key);
              const timeoutId = window.setTimeout(
                () => {
                  if (this.streamCapacityRetryTimers.get(key) !== timeoutId) return;
                  this.streamCapacityRetryTimers.delete(key);
                  if (!this.disposed && !this.streamCleanups.has(key)) {
                    restart();
                  }
                },
                Math.min(
                  admissionRetry.delayMs * admissionRetry.attempt,
                  MAX_STREAM_CAPACITY_RETRY_MS,
                ),
              );
              this.streamCapacityRetryTimers.set(key, timeoutId);
              return;
            }

            if (getStreamFailureCode(exit.cause) === ORCHESTRATION_STREAM_OVERFLOW_CODE) {
              const attempt =
                performance.now() - streamStartedAt >= STABLE_STREAM_LIFETIME_MS
                  ? 0
                  : (this.streamOverflowRetries.get(key) ?? 0);
              if (attempt < MAX_STREAM_OVERFLOW_RETRIES) {
                this.streamOverflowRetries.set(key, attempt + 1);
                const delay = Math.min(16_000, 250 * 2 ** Math.min(attempt, 6));
                this.clearStreamCapacityRetryTimer(key);
                const timeoutId = window.setTimeout(() => {
                  if (this.streamCapacityRetryTimers.get(key) !== timeoutId) return;
                  this.streamCapacityRetryTimers.delete(key);
                  if (
                    !this.disposed &&
                    this.sessionVersion === streamSessionVersion &&
                    !this.streamCleanups.has(key)
                  )
                    restart();
                }, delay);
                this.streamCapacityRetryTimers.set(key, timeoutId);
                return;
              }
            }

            const previousFileWatchAttempts =
              performance.now() - streamStartedAt >= STABLE_STREAM_LIFETIME_MS
                ? 0
                : (this.projectFileWatchRetries.get(key) ?? 0);
            const fileWatchRetryDelayMs = getProjectFileWatchRetryDelayMs(
              exit.cause,
              previousFileWatchAttempts,
            );
            if (fileWatchRetryDelayMs !== null) {
              this.projectFileWatchRetries.set(key, previousFileWatchAttempts + 1);
              this.clearStreamCapacityRetryTimer(key);
              const timeoutId = window.setTimeout(() => {
                if (this.streamCapacityRetryTimers.get(key) !== timeoutId) return;
                this.streamCapacityRetryTimers.delete(key);
                if (!this.disposed && !this.streamCleanups.has(key)) {
                  restart();
                }
              }, fileWatchRetryDelayMs);
              this.streamCapacityRetryTimers.set(key, timeoutId);
              return;
            }
          }
          if (restart && Exit.isFailure(exit) && shouldReconnectAfterStreamFailure(exit.cause)) {
            window.setTimeout(
              () => {
                if (
                  !this.disposed &&
                  this.sessionVersion === streamSessionVersion &&
                  !this.streamCleanups.has(key)
                ) {
                  void this.reconnect()
                    .then(() => restart())
                    .catch((error) => {
                      if (!this.disposed) {
                        console.warn("WebSocket RPC stream reconnect failed", error);
                      }
                    });
                }
              },
              Cause.hasInterruptsOnly(exit.cause) ? 0 : 500,
            );
            return;
          }
          if (Exit.isFailure(exit) && !this.disposed && !Cause.hasInterruptsOnly(exit.cause)) {
            const rawError = causeToError(exit.cause);
            const failure = classifyRpcTransportFailure(
              rawError,
              this.recovery.episodeRef ?? undefined,
            );
            const error =
              failure === null ? rawError : new Error(formatTransportFailureMessage(failure.ref));
            if (failure === null) {
              console.warn("WebSocket RPC stream failed", rawError);
            } else {
              console.warn(
                "[ws-transport] stream failed",
                describeTransportFailureForDiagnostics(failure),
              );
            }
            const threadId = threadIdFromStreamKey(key);
            if (threadId !== null && this.threadSubscriptions.has(threadId)) {
              this.emitThreadStreamFailure({
                threadId,
                code: getStreamFailureCode(exit.cause),
                error,
              });
            }
            if (
              key === "orchestration.shell" &&
              getStreamFailureCode(exit.cause) === ORCHESTRATION_STREAM_OVERFLOW_CODE
            ) {
              // Retry updates resets the router's shell sequence, and a replay cannot initialize that empty state.
              this.lastShellSequence = null;
              this.emitShellStreamFailure({ code: ORCHESTRATION_STREAM_OVERFLOW_CODE, error });
            }
            // Snapshot faults clear only when the server heals; keep a slow in-place retry for streams with no route fallback (the shell).
            if (restart && getSnapshotFaultRetryDelayMs(exit.cause) !== null) {
              this.clearStreamCapacityRetryTimer(key);
              const timeoutId = window.setTimeout(() => {
                if (this.streamCapacityRetryTimers.get(key) !== timeoutId) return;
                this.streamCapacityRetryTimers.delete(key);
                if (!this.disposed && !this.streamCleanups.has(key)) {
                  restart();
                }
              }, SNAPSHOT_FAULT_RETRY_MS);
              this.streamCapacityRetryTimers.set(key, timeoutId);
            }
          }
        },
      },
    );
    this.streamCleanups.set(key, cancel);
    this.streamSettled.set(key, settled);
  }

  async unsubscribeProjectAgentEvents(projectId: string): Promise<void> {
    this.projectAgentSubscriptions.delete(projectId);
    await this.stopStream(`projectAgent.events:${projectId}`);
  }

  /** The restart closure keeps unexpected-completion and admission retries running through startStream. */
  private startProjectAgentEventStream(
    client: RpcClientInstance,
    projectId: string,
    params: unknown,
  ): void {
    const streamKey = `projectAgent.events:${projectId}`;
    this.startStream<ProjectAgentStreamEvent>(
      client,
      streamKey,
      client[WS_METHODS.subscribeProjectAgentEvents](params as never),
      (event) => this.emit(WS_CHANNELS.projectAgentEvent, event),
      () => {
        if (!this.projectAgentSubscriptions.has(projectId)) return;
        void this.getClient().then((nextClient) => {
          if (!this.projectAgentSubscriptions.has(projectId)) return;
          this.startProjectAgentEventStream(nextClient, projectId, params);
        });
      },
    );
  }

  private stopStream(
    key: string,
    options?: { readonly resetCapacityRetry?: boolean },
  ): Promise<void> {
    this.resetStreamRetries(
      key,
      options?.resetCapacityRetry !== false ? "stop" : "stopKeepingAdmission",
    );
    this.activeThreadStreamInputs.delete(key);
    const cleanup = this.streamCleanups.get(key);
    const settled = this.streamSettled.get(key) ?? Promise.resolve();
    if (!cleanup) return settled;
    this.streamCleanups.delete(key);
    cleanup();
    return settled;
  }

  private async runRecoverableGitAction(
    initialClient: RpcClientInstance,
    params: unknown,
    callerSignal?: AbortSignal,
  ): Promise<GitRunStackedActionResult> {
    const canRecover = this.compatibility?.capabilities.includes(WS_GIT_ACTION_RECOVERY_CAPABILITY);
    const command = canRecover ? { ...(params as object), recoverable: true } : params;
    const signal = callerSignal
      ? AbortSignal.any([callerSignal, this.lifetime.signal])
      : this.lifetime.signal;
    let client = initialClient;
    let resume = false;
    let attempt = 0;
    for (;;) {
      signal.throwIfAborted();
      try {
        if (resume) {
          client = await awaitWithAbort(this.getClient(), signal);
          // An older server would ignore `resume` and execute the mutation again.
          if (!this.compatibility?.capabilities.includes(WS_GIT_ACTION_RECOVERY_CAPABILITY)) {
            throw new WsTransportRpcError({
              message:
                "This server cannot recover the Git action. Check the repository status before trying again.",
            });
          }
        }
        return await this.runGitActionStream(
          client,
          resume ? { ...(command as object), resume: true } : command,
          signal,
        );
      } catch (error) {
        if (
          !canRecover ||
          signal.aborted ||
          this.disposed ||
          !(isRuntimeInterruptFailure(error) || Schema.is(RpcClientError.RpcClientError)(error))
        ) {
          throw error;
        }
        resume = true;
        await delayMs(Math.max(500, getReconnectRetryDelayMs(attempt++)), signal);
      }
    }
  }

  private async runGitActionStream(
    client: RpcClientInstance,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<GitRunStackedActionResult> {
    let result: GitRunStackedActionResult | null = null;
    try {
      await this.getClientRuntime(client).runPromise(
        Stream.runForEach(client[WS_METHODS.gitRunStackedAction](params as never), (event) =>
          Effect.sync(() => {
            this.emit(WS_CHANNELS.gitActionProgress, event as GitActionProgressEvent);
            if ((event as GitActionProgressEvent).kind === "action_finished") {
              result = (event as Extract<GitActionProgressEvent, { kind: "action_finished" }>)
                .result;
            }
          }),
        ),
        signal ? { signal } : undefined,
      );
    } catch (error) {
      if (!result) throw error;
    }
    if (!result) throw new Error("Git action stream completed without a final result.");
    return result;
  }

  private async runWorktreeSetupStream(
    client: RpcClientInstance,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<GitCreateDetachedWorktreeResult> {
    let result: GitCreateDetachedWorktreeResult | null = null;
    await this.getClientRuntime(client).runPromise(
      Stream.runForEach(client[WS_METHODS.gitCreateDetachedWorktree](params as never), (event) =>
        Effect.sync(() => {
          const progressEvent = event as GitWorktreeSetupProgressEvent;
          this.emit(WS_CHANNELS.gitWorktreeSetupProgress, progressEvent);
          if (progressEvent.kind === "completed") {
            result = progressEvent.result;
          }
        }),
      ),
      signal ? { signal } : undefined,
    );
    if (!result) throw new Error("Worktree creation completed without a final result.");
    return result;
  }

  private async runProjectProvisionStream(
    client: RpcClientInstance,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<GitHubProjectProvisionResult> {
    let result: GitHubProjectProvisionResult | null = null;
    await this.getClientRuntime(client).runPromise(
      Stream.runForEach(client[WS_METHODS.projectsProvisionFromGitHub](params as never), (event) =>
        Effect.sync(() => {
          const progressEvent = event as GitHubProjectProvisionProgressEvent;
          this.emit(WS_CHANNELS.projectProvisionProgress, progressEvent);
          if (progressEvent.kind === "completed") {
            result = progressEvent.result;
          }
        }),
      ),
      signal ? { signal } : undefined,
    );
    if (!result) throw new Error("Project provisioning completed without a final result.");
    return result;
  }
}
