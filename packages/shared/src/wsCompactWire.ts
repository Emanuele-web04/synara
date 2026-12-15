// FILE: wsCompactWire.ts
// Purpose: Lossless, capability-gated compact wire codec and stateful delta/patch stream encoders
//          for Synara's orchestration shell and thread WebSocket streams.
// Layer: Shared wire protocol utility (pure TypeScript; browser, Node, and Bun safe)
// Exports: createCompactShellStreamEncoder, createCompactShellStreamDecoder,
//          createCompactThreadStreamEncoder, createCompactThreadStreamDecoder,
//          compactShellSnapshot, expandShellSnapshot,
//          compactThreadDetailSnapshot, expandThreadDetailSnapshot

import type {
  OrchestrationEvent,
  OrchestrationShellSnapshot,
  OrchestrationShellStreamEvent,
  OrchestrationShellStreamItem,
  OrchestrationShellWireStreamItem,
  OrchestrationThreadDetailSnapshot,
  OrchestrationThreadShell,
  OrchestrationThreadStreamItem,
  OrchestrationThreadWireStreamItem,
  ThreadId,
} from "@synara/contracts";

type JsonObject = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Pure JS helpers (no Node-only dependencies so browser & desktop share code)
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const objA = a as JsonObject;
  const objB = b as JsonObject;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i]!;
    if (!Object.prototype.hasOwnProperty.call(objB, k)) return false;
    if (!deepEqual(objA[k], objB[k])) return false;
  }
  return true;
}

function isEmptyPlainObject(value: unknown): boolean {
  return isPlainObject(value) && Object.keys(value).length === 0;
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxEntries) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
  map.set(key, value);
}

// ---------------------------------------------------------------------------
// Static key dictionaries (1-char and $-prefixed codes never clash with schema keys)
// ---------------------------------------------------------------------------

const THREAD_SHELL_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["id", "a"],
  ["projectId", "b"],
  ["title", "c"],
  ["modelSelection", "d"],
  ["runtimeMode", "e"],
  ["interactionMode", "f"],
  ["envMode", "g"],
  ["branch", "h"],
  ["worktreePath", "i"],
  ["workingDirectory", "j"],
  ["associatedWorktreePath", "k"],
  ["associatedWorktreeBranch", "l"],
  ["associatedWorktreeRef", "m"],
  ["createBranchFlowCompleted", "n"],
  ["isPinned", "o"],
  ["parentThreadId", "p"],
  ["creationSource", "q"],
  ["sourceThreadId", "r"],
  ["sourceTurnId", "s"],
  ["gatewayOperationId", "t"],
  ["gatewayOperationIndex", "u"],
  ["subagentAgentId", "v"],
  ["subagentNickname", "w"],
  ["subagentRole", "x"],
  ["forkSourceThreadId", "y"],
  ["forkSourceMessageId", "z"],
  ["sidechatSourceThreadId", "A"],
  ["sidechatContext", "B"],
  ["sidechatLastActivityAt", "C"],
  ["sidechatExpiredAt", "D"],
  ["lastKnownPr", "E"],
  ["pullRequests", "F"],
  ["latestTurn", "G"],
  ["latestUserMessageAt", "H"],
  ["latestHumanMessageAt", "I"],
  ["hasPendingApprovals", "J"],
  ["hasPendingUserInput", "K"],
  ["hasActionableProposedPlan", "L"],
  ["createdAt", "M"],
  ["updatedAt", "N"],
  ["archivedAt", "O"],
  ["settledAt", "P"],
  ["usageLimitRecoverySource", "Q"],
  ["usageLimitRecovery", "R"],
  ["usageLimitRecoveryCancelledAt", "S"],
  ["usageLimitRecoveryCancelledTurnId", "T"],
  ["usageLimitRecoveryLastResetAt", "U"],
  ["snoozedUntil", "V"],
  ["snoozeReminderAt", "W"],
  ["handoff", "X"],
  ["isProjectImport", "Y"],
  ["claudeCacheReview", "Z"],
  ["goal", "$a"],
  ["goalStartedAt", "$b"],
  ["goalPausedAt", "$c"],
  ["session", "$d"],
  ["pendingBackgroundTaskCount", "$e"],
  ["latestReplyPreview", "$f"],
  // Detail-only thread arrays
  ["messages", "$g"],
  ["proposedPlans", "$h"],
  ["activities", "$i"],
  ["checkpoints", "$j"],
  ["pinnedMessages", "$k"],
  ["pendingInteractions", "$l"],
];

const THREAD_SHELL_DEFAULTS: ReadonlyArray<readonly [string, unknown]> = [
  ["worktreePath", null],
  ["workingDirectory", null],
  ["associatedWorktreePath", null],
  ["associatedWorktreeBranch", null],
  ["associatedWorktreeRef", null],
  ["createBranchFlowCompleted", false],
  ["isPinned", false],
  ["parentThreadId", null],
  ["creationSource", null],
  ["sourceThreadId", null],
  ["sourceTurnId", null],
  ["gatewayOperationId", null],
  ["gatewayOperationIndex", null],
  ["subagentAgentId", null],
  ["subagentNickname", null],
  ["subagentRole", null],
  ["forkSourceThreadId", null],
  ["sidechatSourceThreadId", null],
  ["sidechatContext", null],
  ["sidechatLastActivityAt", null],
  ["sidechatExpiredAt", null],
  ["lastKnownPr", null],
  ["pullRequests", []],
  ["hasPendingApprovals", false],
  ["hasPendingUserInput", false],
  ["hasActionableProposedPlan", false],
  ["archivedAt", null],
  ["settledAt", null],
  ["usageLimitRecoverySource", null],
  ["usageLimitRecovery", null],
  ["usageLimitRecoveryCancelledAt", null],
  ["usageLimitRecoveryCancelledTurnId", null],
  ["usageLimitRecoveryLastResetAt", null],
  ["snoozedUntil", null],
  ["snoozeReminderAt", null],
  ["handoff", null],
  ["goal", ""],
  ["goalStartedAt", null],
  ["goalPausedAt", null],
  ["pendingBackgroundTaskCount", 0],
];

const SESSION_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["threadId", "a"],
  ["status", "b"],
  ["providerName", "c"],
  ["runtimeMode", "d"],
  ["activeTurnId", "e"],
  ["lastError", "f"],
  ["updatedAt", "g"],
  ["orchestrationStatus", "h"],
  ["providerSessionId", "i"],
  ["providerInstanceId", "j"],
];

const LATEST_TURN_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["turnId", "a"],
  ["state", "b"],
  ["requestedAt", "c"],
  ["startedAt", "d"],
  ["completedAt", "e"],
  ["assistantMessageId", "f"],
  ["sourceProposedPlan", "g"],
];

const MESSAGE_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["id", "a"],
  ["role", "b"],
  ["text", "c"],
  ["textSegments", "d"],
  ["turnId", "e"],
  ["streaming", "f"],
  ["source", "g"],
  ["createdAt", "h"],
  ["updatedAt", "i"],
  ["attachments", "j"],
  ["asyncUserInput", "k"],
];

const TEXT_SEGMENT_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["sequence", "a"],
  ["startedAt", "b"],
  ["endedAt", "c"],
  ["text", "d"],
];

const ACTIVITY_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["id", "a"],
  ["tone", "b"],
  ["kind", "c"],
  ["summary", "d"],
  ["payload", "e"],
  ["turnId", "f"],
  ["sequence", "g"],
  ["createdAt", "h"],
];

const CHECKPOINT_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["turnId", "a"],
  ["checkpointTurnCount", "b"],
  ["checkpointRef", "c"],
  ["status", "d"],
  ["files", "e"],
  ["assistantMessageId", "f"],
  ["completedAt", "g"],
];

const EVENT_TYPE_TO_SHORT: Record<string, string> = {
  "thread.message-sent": "ms",
  "thread.activity-appended": "aa",
  "thread.session-set": "ss",
  "thread.turn-diff-completed": "td",
  "thread.turn-start-requested": "ts",
  "thread.proposed-plan-upserted": "pp",
  "thread.meta-updated": "mu",
};

const SHORT_TO_EVENT_TYPE: Record<string, string> = Object.fromEntries(
  Object.entries(EVENT_TYPE_TO_SHORT).map(([k, v]) => [v, k]),
);

const MESSAGE_SENT_PAYLOAD_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["threadId", "a"],
  ["messageId", "b"],
  ["role", "c"],
  ["text", "d"],
  ["turnId", "e"],
  ["streaming", "f"],
  ["source", "g"],
  ["createdAt", "h"],
  ["updatedAt", "i"],
  ["attachments", "j"],
  ["segmentStartedAt", "k"],
  ["segmentSequence", "l"],
  ["asyncUserInput", "m"],
];

interface KeyCodec {
  readonly toShort: ReadonlyMap<string, string>;
  readonly toLong: ReadonlyMap<string, string>;
}

function buildKeyCodec(entries: ReadonlyArray<readonly [string, string]>): KeyCodec {
  const toShort = new Map<string, string>();
  const toLong = new Map<string, string>();
  for (const [longKey, shortKey] of entries) {
    toShort.set(longKey, shortKey);
    toLong.set(shortKey, longKey);
  }
  return { toShort, toLong };
}

const THREAD_SHELL_CODEC = buildKeyCodec(THREAD_SHELL_KEY_MAP);
const SESSION_CODEC = buildKeyCodec(SESSION_KEY_MAP);
const LATEST_TURN_CODEC = buildKeyCodec(LATEST_TURN_KEY_MAP);
const MESSAGE_CODEC = buildKeyCodec(MESSAGE_KEY_MAP);
const TEXT_SEGMENT_CODEC = buildKeyCodec(TEXT_SEGMENT_KEY_MAP);
const ACTIVITY_CODEC = buildKeyCodec(ACTIVITY_KEY_MAP);
const CHECKPOINT_CODEC = buildKeyCodec(CHECKPOINT_KEY_MAP);
const MESSAGE_SENT_PAYLOAD_CODEC = buildKeyCodec(MESSAGE_SENT_PAYLOAD_KEY_MAP);

const ABSENT_MARKER = "$u";
const ESCAPED_KEY_PREFIX = "\\";

function matchesDefault(value: unknown, defaultValue: unknown): boolean {
  if (Array.isArray(defaultValue)) {
    return Array.isArray(value) && value.length === 0;
  }
  return Object.is(value, defaultValue);
}

function cloneDefault(defaultValue: unknown): unknown {
  return Array.isArray(defaultValue) ? [] : defaultValue;
}

function encodeMappedObject(
  input: JsonObject,
  codec: KeyCodec,
  defaults?: ReadonlyArray<readonly [string, unknown]>,
  reservedShortKeys?: ReadonlySet<string>,
): JsonObject {
  const out: JsonObject = {};
  const defaultMap = defaults ? new Map(defaults) : null;
  const absentDefaults: string[] = [];

  if (defaults) {
    for (const [longKey] of defaults) {
      if (!Object.prototype.hasOwnProperty.call(input, longKey)) {
        absentDefaults.push(codec.toShort.get(longKey) ?? longKey);
      }
    }
  }

  for (const key of Object.keys(input)) {
    const val = input[key];
    if (val === undefined) continue;
    if (defaultMap && defaultMap.has(key) && matchesDefault(val, defaultMap.get(key))) {
      continue;
    }
    const shortKey = codec.toShort.get(key);
    if (shortKey !== undefined) {
      out[shortKey] = val;
    } else if (
      codec.toLong.has(key) ||
      key === ABSENT_MARKER ||
      key.startsWith(ESCAPED_KEY_PREFIX) ||
      reservedShortKeys?.has(key)
    ) {
      out[`${ESCAPED_KEY_PREFIX}${key}`] = val;
    } else {
      out[key] = val;
    }
  }

  if (absentDefaults.length > 0) {
    out[ABSENT_MARKER] = absentDefaults;
  }
  return out;
}

function decodeMappedObject(
  input: JsonObject,
  codec: KeyCodec,
  defaults?: ReadonlyArray<readonly [string, unknown]>,
  ignoreShortKeys?: ReadonlySet<string>,
): JsonObject {
  const out: JsonObject = {};
  const absentRaw = input[ABSENT_MARKER];
  const absentSet = Array.isArray(absentRaw) ? new Set<string>(absentRaw as string[]) : null;

  for (const key of Object.keys(input)) {
    if (key === ABSENT_MARKER || ignoreShortKeys?.has(key)) continue;
    const val = input[key];
    if (key.startsWith(ESCAPED_KEY_PREFIX)) {
      out[key.slice(ESCAPED_KEY_PREFIX.length)] = val;
    } else {
      const longKey = codec.toLong.get(key);
      out[longKey ?? key] = val;
    }
  }

  if (defaults) {
    for (const [longKey, defaultVal] of defaults) {
      if (Object.prototype.hasOwnProperty.call(out, longKey)) continue;
      const shortKey = codec.toShort.get(longKey) ?? longKey;
      if (absentSet && absentSet.has(shortKey)) continue;
      out[longKey] = cloneDefault(defaultVal);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sub-object compactors (session, latestTurn, message, activity, checkpoint)
// ---------------------------------------------------------------------------

function compactSession(session: unknown, threadId: string): unknown {
  if (!isPlainObject(session)) return session;
  const copy: JsonObject = { ...session };
  let threadIdMatches = false;
  if (copy.threadId === threadId) {
    delete copy.threadId;
    threadIdMatches = true;
  }
  const encoded = encodeMappedObject(copy, SESSION_CODEC, undefined, SESSION_RESERVED);
  if (threadIdMatches) encoded.$tid = 1;
  return encoded;
}

const SESSION_RESERVED = new Set(["$tid"]);

function expandSession(raw: unknown, threadId: string): unknown {
  if (!isPlainObject(raw)) return raw;
  const decoded = decodeMappedObject(raw, SESSION_CODEC, undefined, SESSION_RESERVED);
  if (raw.$tid === 1) decoded.threadId = threadId;
  return decoded;
}

function compactLatestTurn(turn: unknown): unknown {
  if (!isPlainObject(turn)) return turn;
  return encodeMappedObject(turn, LATEST_TURN_CODEC);
}

function expandLatestTurn(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  return decodeMappedObject(raw, LATEST_TURN_CODEC);
}

const MESSAGE_RESERVED = new Set(["$ts", "$tu"]);
const MESSAGE_DEFAULTS: ReadonlyArray<readonly [string, unknown]> = [
  ["streaming", false],
  ["source", "native"],
];

function compactMessage(msg: unknown): unknown {
  if (!isPlainObject(msg)) return msg;
  const copy: JsonObject = { ...msg };
  let textFromSegments = false;
  let updatedMatchesCreated = false;

  if (Array.isArray(copy.textSegments) && copy.textSegments.length > 0) {
    const segments = copy.textSegments;
    if (typeof copy.text === "string") {
      let joined = "";
      let allString = true;
      for (const seg of segments) {
        if (!isPlainObject(seg) || typeof seg.text !== "string") {
          allString = false;
          break;
        }
        joined += seg.text;
      }
      if (allString && joined === copy.text) {
        delete copy.text;
        textFromSegments = true;
      }
    }
    copy.textSegments = segments.map((seg) =>
      isPlainObject(seg) ? encodeMappedObject(seg, TEXT_SEGMENT_CODEC) : seg,
    );
  }
  if (typeof copy.createdAt === "string" && copy.updatedAt === copy.createdAt) {
    delete copy.updatedAt;
    updatedMatchesCreated = true;
  }

  const encoded = encodeMappedObject(copy, MESSAGE_CODEC, MESSAGE_DEFAULTS, MESSAGE_RESERVED);
  if (textFromSegments) encoded.$ts = 1;
  if (updatedMatchesCreated) encoded.$tu = 1;
  return encoded;
}

function expandMessage(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const decoded = decodeMappedObject(raw, MESSAGE_CODEC, MESSAGE_DEFAULTS, MESSAGE_RESERVED);
  if (Array.isArray(decoded.textSegments)) {
    decoded.textSegments = decoded.textSegments.map((seg) =>
      isPlainObject(seg) ? decodeMappedObject(seg, TEXT_SEGMENT_CODEC) : seg,
    );
  }
  if (raw.$ts === 1 && Array.isArray(decoded.textSegments)) {
    let joined = "";
    for (const seg of decoded.textSegments) {
      if (isPlainObject(seg) && typeof seg.text === "string") {
        joined += seg.text;
      }
    }
    decoded.text = joined;
  }
  if (raw.$tu === 1 && typeof decoded.createdAt === "string") {
    decoded.updatedAt = decoded.createdAt;
  }
  return decoded;
}

interface ActivityStreamState {
  readonly toolInputsByCallId: Map<string, unknown>;
  readonly detailByActivityId: Map<string, string>;
}

const MAX_TRACKED_TOOL_INPUTS = 256;
const MAX_TRACKED_ACTIVITY_DETAILS = 64;
const ACTIVITY_OUTER_RESERVED = new Set(["$ir", "$dd"]);

function compactActivity(activity: unknown, state: ActivityStreamState): unknown {
  if (!isPlainObject(activity)) return activity;
  const copy: JsonObject = { ...activity };
  let toolInputRef = false;
  let detailDelta: string | undefined;

  if (isPlainObject(copy.payload)) {
    const payload = copy.payload;
    const nextPayload: JsonObject = { ...payload };

    if (
      typeof payload.toolCallId === "string" &&
      Object.prototype.hasOwnProperty.call(payload, "input")
    ) {
      const existing = state.toolInputsByCallId.get(payload.toolCallId);
      if (existing !== undefined && deepEqual(existing, payload.input)) {
        delete nextPayload.input;
        toolInputRef = true;
      } else {
        setBoundedMap(
          state.toolInputsByCallId,
          payload.toolCallId,
          payload.input,
          MAX_TRACKED_TOOL_INPUTS,
        );
      }
    }

    if (typeof activity.id === "string" && typeof payload.detail === "string") {
      const prevDetail = state.detailByActivityId.get(activity.id);
      if (
        prevDetail !== undefined &&
        prevDetail.length > 0 &&
        payload.detail.startsWith(prevDetail)
      ) {
        delete nextPayload.detail;
        detailDelta = payload.detail.slice(prevDetail.length);
      }
      setBoundedMap(
        state.detailByActivityId,
        activity.id,
        payload.detail,
        MAX_TRACKED_ACTIVITY_DETAILS,
      );
    }

    copy.payload = nextPayload;
  }
  const encoded = encodeMappedObject(copy, ACTIVITY_CODEC, undefined, ACTIVITY_OUTER_RESERVED);
  if (toolInputRef) encoded.$ir = 1;
  if (detailDelta !== undefined) encoded.$dd = detailDelta;
  return encoded;
}

function expandActivity(raw: unknown, state: ActivityStreamState): unknown {
  if (!isPlainObject(raw)) return raw;
  const decoded = decodeMappedObject(raw, ACTIVITY_CODEC, undefined, ACTIVITY_OUTER_RESERVED);
  if (isPlainObject(decoded.payload)) {
    const nextPayload: JsonObject = { ...decoded.payload };

    if (typeof nextPayload.toolCallId === "string") {
      if (raw.$ir === 1) {
        const cached = state.toolInputsByCallId.get(nextPayload.toolCallId);
        if (cached !== undefined) {
          nextPayload.input = cached;
        }
      } else if (Object.prototype.hasOwnProperty.call(nextPayload, "input")) {
        setBoundedMap(
          state.toolInputsByCallId,
          nextPayload.toolCallId,
          nextPayload.input,
          MAX_TRACKED_TOOL_INPUTS,
        );
      }
    }

    if (typeof decoded.id === "string") {
      if (typeof raw.$dd === "string") {
        const prevDetail = state.detailByActivityId.get(decoded.id) ?? "";
        const fullDetail = prevDetail + raw.$dd;
        nextPayload.detail = fullDetail;
        setBoundedMap(
          state.detailByActivityId,
          decoded.id,
          fullDetail,
          MAX_TRACKED_ACTIVITY_DETAILS,
        );
      } else if (typeof nextPayload.detail === "string") {
        setBoundedMap(
          state.detailByActivityId,
          decoded.id,
          nextPayload.detail,
          MAX_TRACKED_ACTIVITY_DETAILS,
        );
      }
    }

    decoded.payload = nextPayload;
  }
  return decoded;
}

function compactCheckpoint(cp: unknown): unknown {
  if (!isPlainObject(cp)) return cp;
  return encodeMappedObject(cp, CHECKPOINT_CODEC);
}

function expandCheckpoint(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  return decodeMappedObject(raw, CHECKPOINT_CODEC);
}

// ---------------------------------------------------------------------------
// Thread shell & snapshot compaction
// ---------------------------------------------------------------------------

function compactThreadShellObject(
  thread: JsonObject,
  activityState?: ActivityStreamState,
): JsonObject {
  const copy: JsonObject = { ...thread };
  const threadId = typeof copy.id === "string" ? copy.id : "";
  if (isPlainObject(copy.session)) {
    copy.session = compactSession(copy.session, threadId);
  }
  if (isPlainObject(copy.latestTurn)) {
    copy.latestTurn = compactLatestTurn(copy.latestTurn);
  }
  if (Array.isArray(copy.messages)) {
    copy.messages = copy.messages.map(compactMessage);
  }
  if (Array.isArray(copy.activities)) {
    const state = activityState ?? {
      toolInputsByCallId: new Map<string, unknown>(),
      detailByActivityId: new Map<string, string>(),
    };
    copy.activities = copy.activities.map((a) => compactActivity(a, state));
  }
  if (Array.isArray(copy.checkpoints)) {
    copy.checkpoints = copy.checkpoints.map(compactCheckpoint);
  }
  return encodeMappedObject(copy, THREAD_SHELL_CODEC, THREAD_SHELL_DEFAULTS);
}

function expandThreadShellObject(raw: JsonObject, activityState?: ActivityStreamState): JsonObject {
  const decoded = decodeMappedObject(raw, THREAD_SHELL_CODEC, THREAD_SHELL_DEFAULTS);
  const threadId = typeof decoded.id === "string" ? decoded.id : "";
  if (isPlainObject(decoded.session)) {
    decoded.session = expandSession(decoded.session, threadId);
  }
  if (isPlainObject(decoded.latestTurn)) {
    decoded.latestTurn = expandLatestTurn(decoded.latestTurn);
  }
  if (Array.isArray(decoded.messages)) {
    decoded.messages = decoded.messages.map(expandMessage);
  }
  if (Array.isArray(decoded.activities)) {
    const state = activityState ?? {
      toolInputsByCallId: new Map<string, unknown>(),
      detailByActivityId: new Map<string, string>(),
    };
    decoded.activities = decoded.activities.map((a) => expandActivity(a, state));
  }
  if (Array.isArray(decoded.checkpoints)) {
    decoded.checkpoints = decoded.checkpoints.map(expandCheckpoint);
  }
  return decoded;
}

export function compactShellSnapshot(snapshot: OrchestrationShellSnapshot): JsonObject {
  const raw = snapshot as unknown as JsonObject;
  const out: JsonObject = {
    s: raw.snapshotSequence,
    p: raw.projects,
    t: Array.isArray(raw.threads)
      ? raw.threads.map((t) => (isPlainObject(t) ? compactThreadShellObject(t) : t))
      : raw.threads,
    u: raw.updatedAt,
  };
  if (Object.prototype.hasOwnProperty.call(raw, "spaces")) {
    out.sp = raw.spaces;
  }
  for (const key of Object.keys(raw)) {
    if (
      key !== "snapshotSequence" &&
      key !== "projects" &&
      key !== "threads" &&
      key !== "updatedAt" &&
      key !== "spaces"
    ) {
      out[`+${key}`] = raw[key];
    }
  }
  return out;
}

export function expandShellSnapshot(compact: JsonObject): OrchestrationShellSnapshot {
  const out: JsonObject = {
    snapshotSequence: compact.s,
    projects: compact.p,
    threads: Array.isArray(compact.t)
      ? compact.t.map((t) => (isPlainObject(t) ? expandThreadShellObject(t) : t))
      : compact.t,
    updatedAt: compact.u,
  };
  if (Object.prototype.hasOwnProperty.call(compact, "sp")) {
    out.spaces = compact.sp;
  }
  for (const key of Object.keys(compact)) {
    if (key.startsWith("+")) {
      out[key.slice(1)] = compact[key];
    }
  }
  return out as unknown as OrchestrationShellSnapshot;
}

export function compactThreadDetailSnapshot(
  snapshot: OrchestrationThreadDetailSnapshot,
  activityState?: ActivityStreamState,
): JsonObject {
  const raw = snapshot as unknown as JsonObject;
  const out: JsonObject = {
    s: raw.snapshotSequence,
    t: isPlainObject(raw.thread) ? compactThreadShellObject(raw.thread, activityState) : raw.thread,
  };
  if (Object.prototype.hasOwnProperty.call(raw, "historyRevisionSequence")) {
    out.h = raw.historyRevisionSequence;
  }
  for (const key of Object.keys(raw)) {
    if (key !== "snapshotSequence" && key !== "thread" && key !== "historyRevisionSequence") {
      out[`+${key}`] = raw[key];
    }
  }
  return out;
}

export function expandThreadDetailSnapshot(
  compact: JsonObject,
  activityState?: ActivityStreamState,
): OrchestrationThreadDetailSnapshot {
  const out: JsonObject = {
    snapshotSequence: compact.s,
    thread: isPlainObject(compact.t)
      ? expandThreadShellObject(compact.t, activityState)
      : compact.t,
  };
  if (Object.prototype.hasOwnProperty.call(compact, "h")) {
    out.historyRevisionSequence = compact.h;
  }
  for (const key of Object.keys(compact)) {
    if (key.startsWith("+")) {
      out[key.slice(1)] = compact[key];
    }
  }
  return out as unknown as OrchestrationThreadDetailSnapshot;
}

// ---------------------------------------------------------------------------
// Sparse object diffing for shell updates (thread-upserted / project-upserted)
// ---------------------------------------------------------------------------

interface SparseObjectPatch {
  readonly set?: JsonObject;
  readonly del?: ReadonlyArray<string>;
}

function diffMappedObject(prev: JsonObject, next: JsonObject, codec?: KeyCodec): SparseObjectPatch {
  const set: JsonObject = {};
  const del: string[] = [];
  let hasSet = false;
  const toKey = (k: string): string => {
    if (!codec) return k;
    const short = codec.toShort.get(k);
    if (short !== undefined) return short;
    if (codec.toLong.has(k) || k.startsWith(ESCAPED_KEY_PREFIX)) {
      return `${ESCAPED_KEY_PREFIX}${k}`;
    }
    return k;
  };

  for (const key of Object.keys(next)) {
    if (!Object.prototype.hasOwnProperty.call(prev, key) || !deepEqual(prev[key], next[key])) {
      set[toKey(key)] = next[key];
      hasSet = true;
    }
  }
  for (const key of Object.keys(prev)) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) {
      del.push(toKey(key));
    }
  }
  return {
    ...(hasSet ? { set } : {}),
    ...(del.length > 0 ? { del } : {}),
  };
}

function applyMappedPatch(
  prev: JsonObject,
  patch: SparseObjectPatch,
  codec?: KeyCodec,
): JsonObject {
  const out: JsonObject = { ...prev };
  const fromKey = (k: string): string => {
    if (!codec) return k;
    if (k.startsWith(ESCAPED_KEY_PREFIX)) return k.slice(ESCAPED_KEY_PREFIX.length);
    return codec.toLong.get(k) ?? k;
  };
  if (patch.del) {
    for (const k of patch.del) {
      delete out[fromKey(k)];
    }
  }
  if (patch.set) {
    for (const k of Object.keys(patch.set)) {
      out[fromKey(k)] = patch.set[k];
    }
  }
  return out;
}

function diffThreadShell(prev: JsonObject, next: JsonObject): JsonObject {
  const patch: JsonObject = {};
  const set: JsonObject = {};
  const del: string[] = [];
  let hasSet = false;

  const toKey = (k: string): string => {
    const short = THREAD_SHELL_CODEC.toShort.get(k);
    if (short !== undefined) return short;
    if (THREAD_SHELL_CODEC.toLong.has(k) || k.startsWith(ESCAPED_KEY_PREFIX)) {
      return `${ESCAPED_KEY_PREFIX}${k}`;
    }
    return k;
  };

  for (const key of Object.keys(next)) {
    const prevVal = prev[key];
    const nextVal = next[key];
    if (Object.prototype.hasOwnProperty.call(prev, key) && deepEqual(prevVal, nextVal)) {
      continue;
    }
    if (key === "session" && isPlainObject(prevVal) && isPlainObject(nextVal)) {
      const sub = diffMappedObject(prevVal, nextVal, SESSION_CODEC);
      patch.ses = sub;
      continue;
    }
    if (key === "latestTurn" && isPlainObject(prevVal) && isPlainObject(nextVal)) {
      const sub = diffMappedObject(prevVal, nextVal, LATEST_TURN_CODEC);
      patch.lt = sub;
      continue;
    }
    set[toKey(key)] = nextVal;
    hasSet = true;
  }

  for (const key of Object.keys(prev)) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) {
      del.push(toKey(key));
    }
  }

  if (hasSet) patch.set = set;
  if (del.length > 0) patch.del = del;
  return patch;
}

function applyThreadShellPatch(prev: JsonObject, patch: JsonObject): JsonObject {
  const out = applyMappedPatch(
    prev,
    {
      ...(isPlainObject(patch.set) ? { set: patch.set } : {}),
      ...(Array.isArray(patch.del) ? { del: patch.del as string[] } : {}),
    },
    THREAD_SHELL_CODEC,
  );
  if (isPlainObject(patch.ses) && isPlainObject(prev.session)) {
    out.session = applyMappedPatch(prev.session, patch.ses as SparseObjectPatch, SESSION_CODEC);
  }
  if (isPlainObject(patch.lt) && isPlainObject(prev.latestTurn)) {
    out.latestTurn = applyMappedPatch(
      prev.latestTurn,
      patch.lt as SparseObjectPatch,
      LATEST_TURN_CODEC,
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stateful Shell Stream Encoder & Decoder
// ---------------------------------------------------------------------------

export interface CompactShellStreamEncoder {
  readonly encode: (item: OrchestrationShellStreamItem) => OrchestrationShellWireStreamItem;
}

export interface CompactShellStreamDecoder {
  readonly decode: (item: OrchestrationShellWireStreamItem) => OrchestrationShellStreamItem;
  readonly seedFromSnapshot: (snapshot: OrchestrationShellSnapshot) => void;
}

export function createCompactShellStreamEncoder(): CompactShellStreamEncoder {
  const threadsById = new Map<string, JsonObject>();
  const projectsById = new Map<string, JsonObject>();

  const encodeEvent = (event: OrchestrationShellStreamEvent): JsonObject => {
    switch (event.kind) {
      case "thread-upserted": {
        const nextThread = event.thread as unknown as JsonObject;
        const id = String(event.thread.id);
        const prevThread = threadsById.get(id);
        threadsById.set(id, nextThread);
        if (prevThread) {
          return {
            t: "tp",
            s: event.sequence,
            id,
            p: diffThreadShell(prevThread, nextThread),
          };
        }
        return {
          t: "tu",
          s: event.sequence,
          v: compactThreadShellObject(nextThread),
        };
      }
      case "thread-removed": {
        threadsById.delete(String(event.threadId));
        return { t: "tr", s: event.sequence, id: event.threadId };
      }
      case "project-upserted": {
        const nextProject = event.project as unknown as JsonObject;
        const id = String(event.project.id);
        const prevProject = projectsById.get(id);
        projectsById.set(id, nextProject);
        if (prevProject) {
          return {
            t: "pp",
            s: event.sequence,
            id,
            p: diffMappedObject(prevProject, nextProject),
          };
        }
        return { t: "pu", s: event.sequence, v: nextProject };
      }
      case "project-removed": {
        projectsById.delete(String(event.projectId));
        return { t: "pr", s: event.sequence, id: event.projectId };
      }
      default:
        return { t: "raw", v: event };
    }
  };

  return {
    encode(item: OrchestrationShellStreamItem): OrchestrationShellWireStreamItem {
      if (item.kind === "snapshot") {
        threadsById.clear();
        projectsById.clear();
        for (const thread of item.snapshot.threads) {
          threadsById.set(String(thread.id), thread as unknown as JsonObject);
        }
        for (const project of item.snapshot.projects) {
          projectsById.set(String(project.id), project as unknown as JsonObject);
        }
        return {
          kind: "c",
          d: { t: "sn", v: compactShellSnapshot(item.snapshot) } as unknown as never,
        };
      }
      if (item.kind === "replay") {
        return {
          kind: "c",
          d: {
            t: "rp",
            h: item.highWaterSequence,
            e: item.events.map(encodeEvent),
          } as unknown as never,
        };
      }
      return {
        kind: "c",
        d: encodeEvent(item) as unknown as never,
      };
    },
  };
}

export function createCompactShellStreamDecoder(): CompactShellStreamDecoder {
  const threadsById = new Map<string, JsonObject>();
  const projectsById = new Map<string, JsonObject>();

  const seedFromSnapshot = (snapshot: OrchestrationShellSnapshot): void => {
    threadsById.clear();
    projectsById.clear();
    for (const thread of snapshot.threads) {
      threadsById.set(String(thread.id), thread as unknown as JsonObject);
    }
    for (const project of snapshot.projects) {
      projectsById.set(String(project.id), project as unknown as JsonObject);
    }
  };

  const decodeEvent = (entry: JsonObject): OrchestrationShellStreamEvent => {
    switch (entry.t) {
      case "tp": {
        const id = String(entry.id);
        const prev = threadsById.get(id);
        if (!prev) {
          throw new Error(`Compact shell stream missing base thread ${id} for patch`);
        }
        const next = applyThreadShellPatch(prev, entry.p as JsonObject);
        threadsById.set(id, next);
        return {
          kind: "thread-upserted",
          sequence: entry.s as number,
          thread: next as unknown as OrchestrationThreadShell,
        } as OrchestrationShellStreamEvent;
      }
      case "tu": {
        const next = expandThreadShellObject(entry.v as JsonObject);
        threadsById.set(String(next.id), next);
        return {
          kind: "thread-upserted",
          sequence: entry.s as number,
          thread: next as unknown as OrchestrationThreadShell,
        } as OrchestrationShellStreamEvent;
      }
      case "tr": {
        threadsById.delete(String(entry.id));
        return {
          kind: "thread-removed",
          sequence: entry.s as number,
          threadId: entry.id as ThreadId,
        } as OrchestrationShellStreamEvent;
      }
      case "pp": {
        const id = String(entry.id);
        const prev = projectsById.get(id);
        if (!prev) {
          throw new Error(`Compact shell stream missing base project ${id} for patch`);
        }
        const next = applyMappedPatch(prev, entry.p as SparseObjectPatch);
        projectsById.set(id, next);
        return {
          kind: "project-upserted",
          sequence: entry.s as number,
          project: next,
        } as unknown as OrchestrationShellStreamEvent;
      }
      case "pu": {
        const next = entry.v as JsonObject;
        projectsById.set(String(next.id), next);
        return {
          kind: "project-upserted",
          sequence: entry.s as number,
          project: next,
        } as unknown as OrchestrationShellStreamEvent;
      }
      case "pr": {
        projectsById.delete(String(entry.id));
        return {
          kind: "project-removed",
          sequence: entry.s as number,
          projectId: entry.id,
        } as unknown as OrchestrationShellStreamEvent;
      }
      case "raw":
        return entry.v as OrchestrationShellStreamEvent;
      default:
        throw new Error(`Unknown compact shell event tag: ${String(entry.t)}`);
    }
  };

  return {
    seedFromSnapshot,
    decode(item: OrchestrationShellWireStreamItem): OrchestrationShellStreamItem {
      if (item.kind !== "c") {
        if (item.kind === "snapshot") {
          seedFromSnapshot(item.snapshot);
        }
        return item;
      }
      const d = item.d as JsonObject;
      if (d.t === "sn") {
        const snapshot = expandShellSnapshot(d.v as JsonObject);
        seedFromSnapshot(snapshot);
        return { kind: "snapshot", snapshot };
      }
      if (d.t === "rp") {
        const events = (d.e as JsonObject[]).map(decodeEvent);
        return {
          kind: "replay",
          events,
          highWaterSequence: d.h as number,
        } as OrchestrationShellStreamItem;
      }
      return decodeEvent(d);
    },
  };
}

// ---------------------------------------------------------------------------
// Stateful Thread Stream Encoder & Decoder
// ---------------------------------------------------------------------------

const MAX_TRACKED_STREAMING_MESSAGES = 32;
const MESSAGE_SENT_RESERVED = new Set(["$tid", "$tc", "$tu", "$ta"]);

interface ThreadStreamCodecState {
  readonly threadId: string;
  readonly activity: ActivityStreamState;
  readonly streamingTextByMessageId: Map<string, string>;
}

function createThreadStreamState(threadId: ThreadId): ThreadStreamCodecState {
  return {
    threadId: String(threadId),
    activity: {
      toolInputsByCallId: new Map<string, unknown>(),
      detailByActivityId: new Map<string, string>(),
    },
    streamingTextByMessageId: new Map<string, string>(),
  };
}

function compactThreadEvent(event: OrchestrationEvent, state: ThreadStreamCodecState): JsonObject {
  const raw = event as unknown as JsonObject;
  const out: JsonObject = {
    s: raw.sequence,
    i: raw.eventId,
    o: raw.occurredAt,
    y: EVENT_TYPE_TO_SHORT[String(raw.type)] ?? raw.type,
  };

  if (raw.aggregateKind !== "thread") out.ak = raw.aggregateKind;
  if (raw.aggregateId !== state.threadId) out.ai = raw.aggregateId;
  if (raw.commandId !== null) out.cm = raw.commandId;
  if (raw.causationEventId !== null) out.ca = raw.causationEventId;
  if (raw.correlationId === raw.commandId && raw.commandId !== null) {
    out.cc = 1;
  } else if (raw.correlationId !== null) {
    out.co = raw.correlationId;
  }
  if (!isEmptyPlainObject(raw.metadata)) out.m = raw.metadata;

  if (raw.type === "thread.message-sent" && isPlainObject(raw.payload)) {
    const p: JsonObject = { ...raw.payload };
    let tidMatch = false;
    let createdMatch = false;
    let updatedMatch = false;
    let textMatchesAccumulated = false;

    if (p.threadId === state.threadId) {
      delete p.threadId;
      tidMatch = true;
    }
    if (p.createdAt === raw.occurredAt) {
      delete p.createdAt;
      createdMatch = true;
    }
    if (p.updatedAt === raw.occurredAt) {
      delete p.updatedAt;
      updatedMatch = true;
    }
    if (p.role === "assistant" && typeof p.messageId === "string" && typeof p.text === "string") {
      if (p.streaming === true) {
        const prev = state.streamingTextByMessageId.get(p.messageId) ?? "";
        setBoundedMap(
          state.streamingTextByMessageId,
          p.messageId,
          prev + p.text,
          MAX_TRACKED_STREAMING_MESSAGES,
        );
      } else if (p.streaming === false) {
        const accumulated = state.streamingTextByMessageId.get(p.messageId);
        state.streamingTextByMessageId.delete(p.messageId);
        if (accumulated !== undefined && p.text === accumulated) {
          delete p.text;
          textMatchesAccumulated = true;
        }
      }
    }

    const encodedPayload = encodeMappedObject(
      p,
      MESSAGE_SENT_PAYLOAD_CODEC,
      undefined,
      MESSAGE_SENT_RESERVED,
    );
    if (tidMatch) encodedPayload.$tid = 1;
    if (createdMatch) encodedPayload.$tc = 1;
    if (updatedMatch) encodedPayload.$tu = 1;
    if (textMatchesAccumulated) encodedPayload.$ta = 1;
    out.p = encodedPayload;
  } else if (raw.type === "thread.activity-appended" && isPlainObject(raw.payload)) {
    const p = raw.payload;
    const compactP: JsonObject = {
      a: compactActivity(p.activity, state.activity),
    };
    if (p.threadId !== state.threadId) {
      compactP.tid = p.threadId;
    }
    for (const k of Object.keys(p)) {
      if (k !== "threadId" && k !== "activity") {
        compactP[`+${k}`] = p[k];
      }
    }
    out.p = compactP;
  } else {
    out.p = raw.payload;
  }

  return out;
}

function expandThreadEvent(compact: JsonObject, state: ThreadStreamCodecState): OrchestrationEvent {
  const type = SHORT_TO_EVENT_TYPE[String(compact.y)] ?? String(compact.y);
  const commandId = Object.prototype.hasOwnProperty.call(compact, "cm") ? compact.cm : null;
  const correlationId =
    compact.cc === 1
      ? commandId
      : Object.prototype.hasOwnProperty.call(compact, "co")
        ? compact.co
        : null;
  const occurredAt = compact.o;

  let payload: unknown;
  if (type === "thread.message-sent" && isPlainObject(compact.p)) {
    const rawP = compact.p;
    const decoded = decodeMappedObject(
      rawP,
      MESSAGE_SENT_PAYLOAD_CODEC,
      undefined,
      MESSAGE_SENT_RESERVED,
    );
    if (rawP.$tid === 1) decoded.threadId = state.threadId;
    if (rawP.$tc === 1) decoded.createdAt = occurredAt;
    if (rawP.$tu === 1) decoded.updatedAt = occurredAt;

    if (decoded.role === "assistant" && typeof decoded.messageId === "string") {
      if (decoded.streaming === true && typeof decoded.text === "string") {
        const prev = state.streamingTextByMessageId.get(decoded.messageId) ?? "";
        setBoundedMap(
          state.streamingTextByMessageId,
          decoded.messageId,
          prev + decoded.text,
          MAX_TRACKED_STREAMING_MESSAGES,
        );
      } else if (decoded.streaming === false) {
        const accumulated = state.streamingTextByMessageId.get(decoded.messageId);
        state.streamingTextByMessageId.delete(decoded.messageId);
        if (rawP.$ta === 1) {
          if (accumulated === undefined) {
            throw new Error(
              `Compact thread stream missing accumulated text for message ${decoded.messageId}`,
            );
          }
          decoded.text = accumulated;
        }
      }
    }
    payload = decoded;
  } else if (type === "thread.activity-appended" && isPlainObject(compact.p)) {
    const rawP = compact.p;
    const decodedP: JsonObject = {
      threadId: Object.prototype.hasOwnProperty.call(rawP, "tid") ? rawP.tid : state.threadId,
      activity: expandActivity(rawP.a, state.activity),
    };
    for (const k of Object.keys(rawP)) {
      if (k.startsWith("+")) {
        decodedP[k.slice(1)] = rawP[k];
      }
    }
    payload = decodedP;
  } else {
    payload = compact.p;
  }

  return {
    sequence: compact.s,
    eventId: compact.i,
    aggregateKind: Object.prototype.hasOwnProperty.call(compact, "ak") ? compact.ak : "thread",
    aggregateId: Object.prototype.hasOwnProperty.call(compact, "ai") ? compact.ai : state.threadId,
    occurredAt,
    commandId,
    causationEventId: Object.prototype.hasOwnProperty.call(compact, "ca") ? compact.ca : null,
    correlationId,
    metadata: Object.prototype.hasOwnProperty.call(compact, "m") ? compact.m : {},
    type,
    payload,
  } as unknown as OrchestrationEvent;
}

export interface CompactThreadStreamEncoder {
  readonly encode: (item: OrchestrationThreadStreamItem) => OrchestrationThreadWireStreamItem;
}

export interface CompactThreadStreamDecoder {
  readonly decode: (item: OrchestrationThreadWireStreamItem) => OrchestrationThreadStreamItem;
}

export function createCompactThreadStreamEncoder(threadId: ThreadId): CompactThreadStreamEncoder {
  const state = createThreadStreamState(threadId);
  return {
    encode(item: OrchestrationThreadStreamItem): OrchestrationThreadWireStreamItem {
      switch (item.kind) {
        case "snapshot":
          return {
            kind: "c",
            d: {
              t: "sn",
              v: compactThreadDetailSnapshot(item.snapshot, state.activity),
            } as unknown as never,
          };
        case "preview":
          return {
            kind: "c",
            d: {
              t: "pv",
              v: compactThreadDetailSnapshot(item.snapshot, state.activity),
            } as unknown as never,
          };
        case "event":
          return {
            kind: "c",
            d: {
              t: "ev",
              v: compactThreadEvent(item.event, state),
            } as unknown as never,
          };
        case "replay":
          return {
            kind: "c",
            d: {
              t: "rp",
              e: item.events.map((event) => compactThreadEvent(event, state)),
            } as unknown as never,
          };
      }
    },
  };
}

export function createCompactThreadStreamDecoder(threadId: ThreadId): CompactThreadStreamDecoder {
  const state = createThreadStreamState(threadId);
  return {
    decode(item: OrchestrationThreadWireStreamItem): OrchestrationThreadStreamItem {
      if (item.kind !== "c") return item;
      const d = item.d as JsonObject;
      switch (d.t) {
        case "sn":
          return {
            kind: "snapshot",
            snapshot: expandThreadDetailSnapshot(d.v as JsonObject, state.activity),
          };
        case "pv":
          return {
            kind: "preview",
            snapshot: expandThreadDetailSnapshot(d.v as JsonObject, state.activity),
          };
        case "ev":
          return {
            kind: "event",
            event: expandThreadEvent(d.v as JsonObject, state),
          };
        case "rp":
          return {
            kind: "replay",
            events: (d.e as JsonObject[]).map((e) => expandThreadEvent(e, state)),
          };
        default:
          throw new Error(`Unknown compact thread item tag: ${String(d.t)}`);
      }
    },
  };
}
