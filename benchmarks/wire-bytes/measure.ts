// FILE: measure.ts
// Purpose: Measure real wire bytes (sent + received) across Synara's WS, Remote TLS, SSH, and Electron IPC channels.
// Usage: bun benchmarks/wire-bytes/measure.ts [--out=benchmarks/wire-bytes/after.json] [--compare=benchmarks/wire-bytes/baseline.json]

import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import v8 from "node:v8";

import {
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationEvent,
  type OrchestrationMessage,
  type OrchestrationShellSnapshot,
  type OrchestrationShellStreamItem,
  type OrchestrationThreadActivity,
  type OrchestrationThreadDetailSnapshot,
  type OrchestrationThreadShell,
  type OrchestrationThreadStreamItem,
  type ServerConfig,
  type ServerProviderStatus,
  type ServerSettingsView,
} from "../../packages/contracts/src/index.ts";
import {
  createCompactShellStreamDecoder,
  createCompactShellStreamEncoder,
  createCompactThreadStreamDecoder,
  createCompactThreadStreamEncoder,
} from "../../packages/shared/src/wsCompactWire.ts";
import WebSocket, { WebSocketServer } from "../../apps/server/node_modules/ws/wrapper.mjs";

import {
  createContextMenuIconWireCache,
  createContextMenuIconWireSender,
  createNotificationIconWireCache,
  createNotificationIconWireSender,
  encodeClipboardPngForIpc,
  encodeVoiceTranscriptionForIpc,
  hashBytesHex,
  sliceTightUint8Array,
} from "../../apps/desktop/src/ipcWireCodec.ts";
import { shouldDeferProjectionReconcileForActiveLiveStream } from "../../apps/web/src/threadDetailCatchupPolicy.ts";
import { SSH_TRUSTED_WS_PER_MESSAGE_DEFLATE } from "../../apps/server/src/hostConnections/sshTrustedProtocol.ts";
import {
  initializeRemoteTlsIdentity,
  remoteTlsAnchor,
} from "../../apps/server/src/remoteTransport/certificates.ts";
import {
  connectRemoteTls,
  connectRemoteWebSocket,
  REMOTE_INNER_RPC_PATH,
  RemoteTlsServer,
} from "../../apps/server/src/remoteTransport/tunnel.ts";

// ---------------------------------------------------------------------------
// Deterministic pseudo-random data generators for realistic Synara payloads
// ---------------------------------------------------------------------------

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const VOCAB_NOUNS = [
  "transport",
  "snapshot",
  "sequence",
  "cursor",
  "envelope",
  "channel",
  "session",
  "projection",
  "worktree",
  "buffer",
  "socket",
  "header",
  "handler",
  "stream",
  "checkpoint",
  "activity",
  "payload",
  "schema",
  "client",
  "server",
  "tunnel",
  "relay",
  "window",
  "frame",
  "decoder",
  "encoder",
  "cache",
  "sqlite",
  "index",
  "worker",
  "lease",
  "fence",
  "replay",
  "delta",
  "patch",
  "thread",
  "project",
  "provider",
  "runtime",
  "adapter",
  "registry",
  "broker",
  "preview",
  "thumbnail",
  "icon",
  "clipboard",
  "voice",
  "audio",
  "margin",
  "budget",
  "timeout",
  "backoff",
  "jitter",
  "retry",
  "handshake",
  "certificate",
  "anchor",
  "token",
];

const VOCAB_VERBS = [
  "validates",
  "forwards",
  "coalesces",
  "reconciles",
  "hydrates",
  "serializes",
  "allocates",
  "truncates",
  "preserves",
  "negotiates",
  "terminates",
  "refreshes",
  "subscribes",
  "dispatches",
  "computes",
  "appends",
  "compacts",
  "deduplicates",
  "restores",
  "schedules",
  "streams",
  "acks",
  "verifies",
  "resolves",
  "guards",
  "bounds",
  "drains",
  "flushes",
  "batches",
  "isolates",
];

const VOCAB_ADJS = [
  "incremental",
  "authoritative",
  "bounded",
  "opaque",
  "loopback",
  "encrypted",
  "durable",
  "monotonic",
  "canonical",
  "sparse",
  "deterministic",
  "legacy",
  "versioned",
  "compact",
  "active",
  "archived",
  "pending",
  "settled",
  "transient",
  "local",
  "remote",
  "paired",
];

let proseSeq = 0;

function makeProse(rng: () => number, targetChars: number): string {
  const parts: string[] = [];
  let len = 0;
  while (len < targetChars) {
    proseSeq += 1;
    const adj = VOCAB_ADJS[Math.floor(rng() * VOCAB_ADJS.length)]!;
    const n1 = VOCAB_NOUNS[Math.floor(rng() * VOCAB_NOUNS.length)]!;
    const verb = VOCAB_VERBS[Math.floor(rng() * VOCAB_VERBS.length)]!;
    const n2 = VOCAB_NOUNS[Math.floor(rng() * VOCAB_NOUNS.length)]!;
    const n3 = VOCAB_NOUNS[Math.floor(rng() * VOCAB_NOUNS.length)]!;
    const lineNum = 10 + Math.floor(rng() * 4800);
    const idHex = Math.floor(rng() * 0xffffff)
      .toString(16)
      .padStart(6, "0");
    const sentence =
      proseSeq % 3 === 0
        ? `In \`apps/server/src/${n1}/${n2}.ts:${lineNum}\`, the ${adj} ${n1} ${verb} ${n3}_${idHex} before flushing ${Math.floor(rng() * 64) + 1} KiB.\n`
        : `The ${adj} ${n1} ${verb} each ${n2} into ${n3} (${idHex}) while keeping compatibility with revision ${1 + (proseSeq % 5)}. `;
    parts.push(sentence);
    len += sentence.length;
  }
  return parts.join("").slice(0, targetChars);
}

function makeFakeJpeg(rng: () => number, bytes: number): Buffer {
  // JPEG SOI + APP0 header + incompressible pseudo-random DCT payload + EOI
  const buf = Buffer.allocUnsafe(bytes);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  for (let i = 4; i < bytes - 2; i += 1) {
    buf[i] = Math.floor(rng() * 256);
  }
  buf[bytes - 2] = 0xff;
  buf[bytes - 1] = 0xd9;
  return buf;
}

function makeFakeWav(rng: () => number, audioBytes: number): Buffer {
  const total = 44 + audioBytes;
  const buf = Buffer.allocUnsafe(total);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(total - 8, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(24_000, 24);
  buf.writeUInt32LE(48_000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(audioBytes, 40);
  for (let i = 44; i < total; i += 1) {
    buf[i] = Math.floor(rng() * 256);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Realistic Synara domain fixtures (matching exact production wire shapes)
// ---------------------------------------------------------------------------

const BASE_ISO = "2026-12-15T12:00:00.000Z";

function isoOffset(seconds: number): string {
  return new Date(Date.parse(BASE_ISO) + seconds * 1000).toISOString();
}

function buildThreadShell(
  index: number,
  projectId: ProjectId,
  archived: boolean,
  rng: () => number,
): OrchestrationThreadShell {
  const threadId = ThreadId.makeUnsafe(`thread-${String(index).padStart(4, "0")}-a1b2c3d4e5f6`);
  const turnId = TurnId.makeUnsafe(`turn-${String(index).padStart(4, "0")}-latest`);
  const createdAt = isoOffset(-86400 * (index + 1));
  const updatedAt = isoOffset(-60 * index);
  return {
    id: threadId,
    projectId,
    title: `Implement wire protocol optimization pass #${index} for streaming sync`,
    modelSelection: {
      provider: index % 3 === 0 ? "codex" : "claudeAgent",
      model: index % 3 === 0 ? "gpt-5.4" : "claude-opus-4-6",
      options: { reasoningEffort: "high" },
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: index % 4 === 0 ? "worktree" : "local",
    branch: index % 4 === 0 ? `synara/feature-${index}` : "main",
    worktreePath: index % 4 === 0 ? `/Users/dev/.synara/worktrees/${index}/repo` : null,
    workingDirectory: null,
    associatedWorktreePath: null,
    associatedWorktreeBranch: null,
    associatedWorktreeRef: null,
    createBranchFlowCompleted: false,
    isPinned: index < 3,
    parentThreadId: null,
    creationSource: null,
    sourceThreadId: null,
    sourceTurnId: null,
    gatewayOperationId: null,
    gatewayOperationIndex: null,
    subagentAgentId: null,
    subagentNickname: null,
    subagentRole: null,
    forkSourceThreadId: null,
    sidechatSourceThreadId: null,
    sidechatContext: null,
    sidechatLastActivityAt: null,
    sidechatExpiredAt: null,
    lastKnownPr: null,
    pullRequests: [],
    latestTurn: {
      turnId,
      state: index === 0 ? "running" : "completed",
      requestedAt: isoOffset(-60 * index - 20),
      startedAt: isoOffset(-60 * index - 19),
      completedAt: index === 0 ? null : updatedAt,
      assistantMessageId: MessageId.makeUnsafe(`msg-${index}-assistant-final`),
      sourceProposedPlan: null,
    },
    latestUserMessageAt: isoOffset(-60 * index - 20),
    latestHumanMessageAt: isoOffset(-60 * index - 20),
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    createdAt,
    updatedAt,
    archivedAt: archived ? updatedAt : null,
    settledAt: archived ? updatedAt : null,
    usageLimitRecoverySource: null,
    usageLimitRecovery: null,
    usageLimitRecoveryCancelledAt: null,
    usageLimitRecoveryCancelledTurnId: null,
    usageLimitRecoveryLastResetAt: null,
    snoozedUntil: null,
    snoozeReminderAt: null,
    handoff: null,
    goal: "",
    goalStartedAt: null,
    goalPausedAt: null,
    session: {
      threadId,
      status: index === 0 ? "running" : "ready",
      providerName: index % 3 === 0 ? "codex" : "claudeAgent",
      runtimeMode: "full-access",
      activeTurnId: index === 0 ? turnId : null,
      lastError: null,
      updatedAt,
    },
    pendingBackgroundTaskCount: 0,
    ...(!archived ? { latestReplyPreview: makeProse(rng, 200) } : {}),
  } as unknown as OrchestrationThreadShell;
}

function buildShellSnapshot(rng: () => number): OrchestrationShellSnapshot {
  const projects = Array.from({ length: 8 }, (_, index) => ({
    id: ProjectId.makeUnsafe(`project-${index}-workspace`),
    title: `synara-workspace-${index}`,
    workspaceRoot: `/Users/dev/code/synara-workspace-${index}`,
    defaultModelSelection: {
      provider: "claudeAgent",
      model: "claude-opus-4-6",
    },
    scripts: [
      {
        id: "dev",
        name: "Dev",
        command: "bun run dev",
        icon: "play",
        runOnWorktreeCreate: false,
      },
    ],
    spaceId: index < 4 ? "space-work" : "space-personal",
    createdAt: isoOffset(-1_000_000),
    updatedAt: isoOffset(-3600),
  }));
  const threads = Array.from({ length: 180 }, (_, index) =>
    buildThreadShell(index, projects[index % projects.length]!.id, index >= 60, rng),
  );
  return {
    snapshotSequence: 42_000,
    spaces: [
      {
        id: "space-work",
        name: "Work",
        icon: "briefcase",
        color: null,
        order: 0,
        createdAt: isoOffset(-1_000_000),
        updatedAt: isoOffset(-1000),
      },
      {
        id: "space-personal",
        name: "Personal",
        icon: "home",
        color: null,
        order: 1,
        createdAt: isoOffset(-1_000_000),
        updatedAt: isoOffset(-1000),
      },
    ],
    projects,
    threads,
    updatedAt: BASE_ISO,
  } as unknown as OrchestrationShellSnapshot;
}

function buildBigThreadSnapshot(
  rng: () => number,
  messageCount = 240,
  activityCount = 360,
): OrchestrationThreadDetailSnapshot {
  const projectId = ProjectId.makeUnsafe("project-0-workspace");
  const threadShell = buildThreadShell(0, projectId, false, rng);
  const messages: OrchestrationMessage[] = [];
  for (let i = 0; i < messageCount; i += 1) {
    const isAssistant = i % 2 === 1;
    const turnId = TurnId.makeUnsafe(`turn-${Math.floor(i / 2)}`);
    const createdAt = isoOffset(-10_000 + i * 25);
    const updatedAt = isoOffset(-10_000 + i * 25 + 12);
    if (isAssistant) {
      const seg1 = makeProse(rng, 700);
      const seg2 = makeProse(rng, 900);
      const fullText = seg1 + seg2;
      messages.push({
        id: MessageId.makeUnsafe(`msg-${i}-assistant`),
        role: "assistant",
        text: fullText,
        textSegments: [
          {
            sequence: 0,
            startedAt: createdAt,
            endedAt: isoOffset(-10_000 + i * 25 + 5),
            text: seg1,
          },
          {
            sequence: 1,
            startedAt: isoOffset(-10_000 + i * 25 + 6),
            endedAt: updatedAt,
            text: seg2,
          },
        ],
        turnId,
        streaming: false,
        source: "native",
        createdAt,
        updatedAt,
      } as unknown as OrchestrationMessage);
    } else {
      messages.push({
        id: MessageId.makeUnsafe(`msg-${i}-user`),
        role: "user",
        text: makeProse(rng, 220),
        turnId,
        streaming: false,
        source: "native",
        createdAt,
        updatedAt: createdAt,
      } as unknown as OrchestrationMessage);
    }
  }
  const activities: OrchestrationThreadActivity[] = Array.from(
    { length: activityCount },
    (_, i) => {
      const turnId = TurnId.makeUnsafe(`turn-${Math.floor(i / 3)}`);
      return {
        id: EventId.makeUnsafe(`activity-${i}-tool`),
        tone: "tool",
        kind: i % 3 === 0 ? "tool.started" : i % 3 === 1 ? "tool.updated" : "tool.completed",
        summary:
          i % 2 === 0
            ? "Read apps/server/src/wsRpc.ts"
            : "Edit apps/server/src/remoteTransport/tunnel.ts",
        payload: {
          itemType: "tool",
          toolName: i % 2 === 0 ? "Read" : "Edit",
          toolCallId: `toolu_01ABC${String(Math.floor(i / 3)).padStart(6, "0")}`,
          input: {
            file_path: "/Users/dev/code/synara/apps/server/src/wsRpc.ts",
            old_string: makeProse(rng, 200),
            new_string: makeProse(rng, 200),
          },
          status: i % 3 === 2 ? "completed" : "inProgress",
        },
        turnId,
        sequence: 10_000 + i,
        createdAt: isoOffset(-10_000 + i * 15),
      } as unknown as OrchestrationThreadActivity;
    },
  );
  const checkpoints = Array.from({ length: 24 }, (_, i) => ({
    turnId: TurnId.makeUnsafe(`turn-${i * 5}`),
    checkpointTurnCount: i + 1,
    checkpointRef: `refs/synara/checkpoints/turn-${i * 5}`,
    status: "ready",
    files: [
      { path: "apps/server/src/wsRpc.ts", kind: "modified", additions: 42, deletions: 18 },
      { path: "apps/web/src/wsTransport.ts", kind: "modified", additions: 27, deletions: 9 },
    ],
    assistantMessageId: MessageId.makeUnsafe(`msg-${i * 10 + 1}-assistant`),
    completedAt: isoOffset(-9000 + i * 300),
  }));
  return {
    snapshotSequence: 42_000,
    historyRevisionSequence: 42_000,
    thread: {
      ...threadShell,
      messages,
      proposedPlans: [],
      activities,
      checkpoints,
      pinnedMessages: [],
      pendingInteractions: [],
    },
    updatedAt: BASE_ISO,
  } as unknown as OrchestrationThreadDetailSnapshot;
}

function buildProviderStatuses(): ReadonlyArray<ServerProviderStatus> {
  const drivers = [
    "claudeAgent",
    "codex",
    "opencode",
    "cursor",
    "pi",
    "antigravity",
    "grok",
  ] as const;
  return drivers.map((driver, idx) => ({
    provider: driver,
    instanceId: driver,
    driver,
    displayName: driver,
    enabled: idx < 4,
    status: "ready",
    available: idx < 4,
    installed: idx < 5,
    availability: idx < 4 ? "available" : "unavailable",
    authStatus: idx < 4 ? "authenticated" : "unauthenticated",
    authType: "oauth",
    authLabel: "Personal Account",
    accountEmail: "dev@example.com",
    voiceTranscriptionAvailable: driver === "codex",
    supportsAutoRuntimeMode: true,
    version: "2.4.1",
    checkedAt: BASE_ISO,
    versionAdvisory: {
      status: "current",
      currentVersion: "2.4.1",
      latestVersion: "2.4.1",
      latestVersionKnowable: true,
      updateCommand: null,
      canUpdate: false,
      checkedAt: BASE_ISO,
      message: null,
    },
  })) as unknown as ReadonlyArray<ServerProviderStatus>;
}

function buildServerConfig(providers: ReadonlyArray<ServerProviderStatus>): ServerConfig {
  const keybindings = Array.from({ length: 48 }, (_, i) => ({
    command: `workspace.action.${i}`,
    shortcut: {
      key: String.fromCharCode(97 + (i % 26)),
      metaKey: true,
      shiftKey: i % 2 === 0,
      ctrlKey: false,
      altKey: false,
    },
    when: null,
  }));
  return {
    cwd: "/Users/dev/code/synara",
    homeDir: "/Users/dev",
    chatWorkspaceRoot: "/Users/dev/code/synara",
    studioWorkspaceRoot: "/Users/dev/.synara/studio",
    groupsWorkspaceRoot: "/Users/dev/.synara/groups",
    worktreesDir: "/Users/dev/.synara/worktrees",
    keybindingsConfigPath: "/Users/dev/.synara/keybindings.json",
    keybindings,
    defaultKeybindings: keybindings,
    issues: [],
    providers,
    availableEditors: ["cursor", "vscode", "zed"],
    designCanvas: { access: "granted" },
    artifacts: { access: "granted", scope: "user-1", signedIn: true, canManage: true },
  } as unknown as ServerConfig;
}

function buildServerSettings(): ServerSettingsView {
  return {
    theme: "dark",
    defaultModelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
    defaultRuntimeMode: "full-access",
    defaultInteractionMode: "default",
    providers: {
      claudeAgent: { enabled: true, defaultModel: "claude-opus-4-6" },
      codex: { enabled: true, defaultModel: "gpt-5.4" },
      opencode: { enabled: true },
      cursor: { enabled: false },
    },
    telemetryEnabled: false,
    autoUpdate: true,
    keepAwakeMode: "off",
  } as unknown as ServerSettingsView;
}

function buildClaudeTurnWorkload(
  rng: () => number,
  threadId: ThreadId,
  baseSeq: number,
  baseShell: OrchestrationThreadShell,
): {
  readonly threadEvents: ReadonlyArray<OrchestrationEvent>;
  readonly shellUpdates: ReadonlyArray<OrchestrationShellStreamItem>;
} {
  const turnId = TurnId.makeUnsafe("turn-live-claude-001");
  const messageId = MessageId.makeUnsafe("msg-live-claude-001");
  const reasoningId = EventId.makeUnsafe("activity-reasoning-001");
  const events: OrchestrationEvent[] = [];
  let seq = baseSeq;

  // 1. 30 cumulative reasoning previews (every 250ms over 7.5s, growing up to 7,500 chars)
  let accumulatedReasoning = "";
  for (let i = 0; i < 30; i += 1) {
    seq += 1;
    accumulatedReasoning += makeProse(rng, 250);
    const ts = isoOffset(i * 0.25);
    const cmdId = `provider:claudeAgent:turn-live-claude-001:reasoning:${i}`;
    events.push({
      sequence: seq,
      eventId: EventId.makeUnsafe(`evt-reason-${seq}`),
      aggregateKind: "thread",
      aggregateId: threadId,
      occurredAt: ts,
      commandId: cmdId,
      causationEventId: null,
      correlationId: cmdId,
      metadata: {},
      type: "thread.activity-appended",
      payload: {
        threadId,
        activity: {
          id: reasoningId,
          tone: "info",
          kind: "task.progress",
          summary: "Thinking",
          payload: {
            itemType: "reasoning",
            status: "inProgress",
            detail: accumulatedReasoning,
          },
          turnId,
          sequence: seq,
          createdAt: isoOffset(0),
        },
      },
    } as unknown as OrchestrationEvent);
  }

  // 2. 4 tool calls (started + updated + completed = 12 activity events)
  for (let t = 0; t < 4; t += 1) {
    const toolInput = {
      file_path: `/Users/dev/code/synara/apps/server/src/module-${t}.ts`,
      old_string: makeProse(rng, 500),
      new_string: makeProse(rng, 500),
    };
    for (const stage of ["tool.started", "tool.updated", "tool.completed"] as const) {
      seq += 1;
      const ts = isoOffset(8 + t + (stage === "tool.completed" ? 0.5 : 0));
      const cmdId = `provider:claudeAgent:tool:${t}:${stage}`;
      events.push({
        sequence: seq,
        eventId: EventId.makeUnsafe(`evt-tool-${seq}`),
        aggregateKind: "thread",
        aggregateId: threadId,
        occurredAt: ts,
        commandId: cmdId,
        causationEventId: null,
        correlationId: cmdId,
        metadata: {},
        type: "thread.activity-appended",
        payload: {
          threadId,
          activity: {
            id: EventId.makeUnsafe(`act-tool-${t}-${stage}`),
            tone: "tool",
            kind: stage,
            summary: `Edit module-${t}.ts`,
            payload: {
              itemType: "tool",
              toolName: "Edit",
              toolCallId: `toolu_live_${t}`,
              input: toolInput,
              status: stage === "tool.completed" ? "completed" : "inProgress",
            },
            turnId,
            sequence: seq,
            createdAt: ts,
          },
        },
      } as unknown as OrchestrationEvent);
    }
  }

  // 3. 120 assistant text delta batches (40ms batches, ~85 chars each = ~10.2 KB reply)
  let fullReply = "";
  for (let d = 0; d < 120; d += 1) {
    seq += 1;
    const chunk = makeProse(rng, 85);
    fullReply += chunk;
    const ts = isoOffset(13 + d * 0.04);
    const cmdId = `provider:claudeAgent:assistant-delta:${d}`;
    events.push({
      sequence: seq,
      eventId: EventId.makeUnsafe(`evt-delta-${seq}`),
      aggregateKind: "thread",
      aggregateId: threadId,
      occurredAt: ts,
      commandId: cmdId,
      causationEventId: null,
      correlationId: cmdId,
      metadata: {},
      type: "thread.message-sent",
      payload: {
        threadId,
        messageId,
        role: "assistant",
        text: chunk,
        turnId,
        streaming: true,
        source: "native",
        createdAt: ts,
        updatedAt: ts,
      },
    } as unknown as OrchestrationEvent);
  }

  // 4. Final assistant completion event (resends full text)
  seq += 1;
  const finishTs = isoOffset(18);
  const completeCmdId = "provider:claudeAgent:assistant-complete:0";
  events.push({
    sequence: seq,
    eventId: EventId.makeUnsafe(`evt-complete-${seq}`),
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt: finishTs,
    commandId: completeCmdId,
    causationEventId: null,
    correlationId: completeCmdId,
    metadata: {},
    type: "thread.message-sent",
    payload: {
      threadId,
      messageId,
      role: "assistant",
      text: fullReply,
      turnId,
      streaming: false,
      source: "native",
      createdAt: finishTs,
      updatedAt: finishTs,
    },
  } as unknown as OrchestrationEvent);

  // 5. 6 shell thread-upserted updates emitted across the turn
  const shellUpdates: OrchestrationShellStreamItem[] = Array.from({ length: 6 }, (_, i) => ({
    kind: "thread-upserted" as const,
    sequence: baseSeq + (i + 1) * 25,
    thread: {
      ...baseShell,
      updatedAt: isoOffset(i * 3),
      session: baseShell.session
        ? {
            ...baseShell.session,
            status: i === 5 ? "ready" : "running",
            activeTurnId: i === 5 ? null : turnId,
            updatedAt: isoOffset(i * 3),
          }
        : null,
      latestTurn: baseShell.latestTurn
        ? {
            ...baseShell.latestTurn,
            state: i === 5 ? "completed" : "running",
            completedAt: i === 5 ? finishTs : null,
          }
        : null,
      latestReplyPreview: i === 5 ? fullReply.slice(0, 200) : baseShell.latestReplyPreview,
    },
  })) as unknown as OrchestrationShellStreamItem[];

  return { threadEvents: events, shellUpdates };
}

// ---------------------------------------------------------------------------
// Wire byte-counting TCP proxy & transport runners
// ---------------------------------------------------------------------------

interface ByteCounts {
  readonly sentBytes: number;
  readonly receivedBytes: number;
  readonly totalBytes: number;
}

interface TcpCountingProxy {
  readonly port: number;
  readonly reset: () => void;
  readonly counts: () => ByteCounts;
  readonly close: () => Promise<void>;
}

async function startTcpCountingProxy(targetPort: number): Promise<TcpCountingProxy> {
  let clientToServer = 0;
  let serverToClient = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((clientSocket) => {
    sockets.add(clientSocket);
    const upstream = net.connect({ host: "127.0.0.1", port: targetPort });
    sockets.add(upstream);
    clientSocket.on("data", (chunk) => {
      clientToServer += chunk.length;
      upstream.write(chunk);
    });
    upstream.on("data", (chunk) => {
      serverToClient += chunk.length;
      clientSocket.write(chunk);
    });
    const teardown = () => {
      clientSocket.destroy();
      upstream.destroy();
      sockets.delete(clientSocket);
      sockets.delete(upstream);
    };
    clientSocket.on("error", teardown);
    upstream.on("error", teardown);
    clientSocket.on("close", teardown);
    upstream.on("close", teardown);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP proxy address");
  return {
    port: address.port,
    reset() {
      clientToServer = 0;
      serverToClient = 0;
    },
    counts() {
      return {
        sentBytes: clientToServer,
        receivedBytes: serverToClient,
        totalBytes: clientToServer + serverToClient,
      };
    },
    async close() {
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface RpcFrameExchange {
  readonly direction: "c2s" | "s2c";
  readonly payload: string;
}

async function measureOverLocalWs(
  frames: ReadonlyArray<RpcFrameExchange>,
  serverDeflate: boolean | object,
  clientDeflate: boolean | object,
): Promise<ByteCounts> {
  let serverSocket: WebSocket | null = null;
  let serverReadyResolve!: () => void;
  const serverReady = new Promise<void>((r) => {
    serverReadyResolve = r;
  });
  const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    maxPayload: 32 * 1024 * 1024,
    perMessageDeflate: serverDeflate,
  });
  wss.on("connection", (ws) => {
    serverSocket = ws;
    serverReadyResolve();
  });
  await once(wss, "listening");
  const addr = wss.address();
  if (!addr || typeof addr === "string") throw new Error("Expected TCP");
  const proxy = await startTcpCountingProxy(addr.port);

  try {
    const client = new WebSocket(`ws://127.0.0.1:${proxy.port}`, {
      maxPayload: 32 * 1024 * 1024,
      perMessageDeflate: clientDeflate,
    });
    await Promise.all([once(client, "open"), serverReady]);
    proxy.reset();

    await replayFrames(client, serverSocket!, frames);
    const counts = proxy.counts();
    client.terminate();
    serverSocket!.terminate();
    return counts;
  } finally {
    await proxy.close();
    for (const c of wss.clients) c.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
}

async function measureOverRemoteTls(
  frames: ReadonlyArray<RpcFrameExchange>,
  mode: "paired-desktop" | "ios",
): Promise<ByteCounts> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "synara-wire-bench-"));
  const identity = await initializeRemoteTlsIdentity(
    path.join(tmpDir, "identity.json"),
    "wire-bench-host",
  );
  let innerServer: WebSocket | null = null;
  let innerReadyResolve!: () => void;
  const innerReady = new Promise<void>((r) => {
    innerReadyResolve = r;
  });
  const tunnel = new RemoteTlsServer({
    identity,
    accept: (socket) => {
      innerServer = socket;
      innerReadyResolve();
    },
  });
  const outerWss = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    perMessageDeflate: false,
  });
  outerWss.on("connection", (socket) => tunnel.accept(socket));
  await once(outerWss, "listening");
  const addr = outerWss.address();
  if (!addr || typeof addr === "string") throw new Error("Expected TCP");
  const proxy = await startTcpCountingProxy(addr.port);

  try {
    const outer = new WebSocket(`ws://127.0.0.1:${proxy.port}`, { perMessageDeflate: false });
    await once(outer, "open");
    let innerClient: WebSocket;
    if (mode === "paired-desktop") {
      innerClient = await connectRemoteWebSocket(
        outer,
        remoteTlsAnchor(identity),
        REMOTE_INNER_RPC_PATH,
      );
    } else {
      // Match RemoteTLSSocket.swift’s inner SwiftNIO handshake. Neither peer
      // reuses the compression dictionary across messages.
      const secure = await connectRemoteTls(outer, remoteTlsAnchor(identity));
      innerClient = new WebSocket(
        `ws://host-wire-bench-host.synara.invalid${REMOTE_INNER_RPC_PATH}`,
        {
          createConnection: () => secure,
          maxPayload: 32 * 1024 * 1024,
          perMessageDeflate: { clientNoContextTakeover: true, serverNoContextTakeover: true },
        },
      );
      await once(innerClient, "open");
    }
    await innerReady;
    // Wait a tick for handshake frames to drain before resetting counters
    await new Promise((r) => setTimeout(r, 15));
    proxy.reset();

    await replayFrames(innerClient, innerServer!, frames);
    const counts = proxy.counts();
    innerClient.terminate();
    innerServer!.terminate();
    outer.terminate();
    return counts;
  } finally {
    await proxy.close();
    tunnel.close();
    for (const c of outerWss.clients) c.terminate();
    await new Promise<void>((resolve) => outerWss.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function replayFrames(
  client: WebSocket,
  server: WebSocket,
  frames: ReadonlyArray<RpcFrameExchange>,
): Promise<void> {
  const sendAndAwait = (sender: WebSocket, receiver: WebSocket, payload: string) =>
    new Promise<void>((resolve, reject) => {
      const onMsg = (data: WebSocket.RawData) => {
        const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
        if (text !== payload) {
          reject(new Error(`Frame mismatch: expected ${payload.length}B, got ${text.length}B`));
          return;
        }
        resolve();
      };
      receiver.once("message", onMsg);
      sender.send(payload, (err) => {
        if (err) {
          receiver.off("message", onMsg);
          reject(err);
        }
      });
    });

  for (const frame of frames) {
    if (frame.direction === "c2s") {
      await sendAndAwait(client, server, frame.payload);
    } else {
      await sendAndAwait(server, client, frame.payload);
    }
  }
  // Allow final TCP chunks to flush through the proxy
  await new Promise((r) => setTimeout(r, 10));
}

// ---------------------------------------------------------------------------
// Effect RPC JSON frame helpers (matches RpcSerialization.layerJson wire format)
// ---------------------------------------------------------------------------

function rpcRequest(id: string, tag: string, payload: unknown): RpcFrameExchange {
  return {
    direction: "c2s",
    payload: JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }),
  };
}

function rpcChunk(requestId: string, values: ReadonlyArray<unknown>): RpcFrameExchange {
  return {
    direction: "s2c",
    payload: JSON.stringify({ _tag: "Chunk", requestId, values }),
  };
}

function rpcAck(requestId: string): RpcFrameExchange {
  return {
    direction: "c2s",
    payload: JSON.stringify({ _tag: "Ack", requestId }),
  };
}

function rpcExit(requestId: string, value: unknown): RpcFrameExchange {
  return {
    direction: "s2c",
    payload: JSON.stringify({ _tag: "Exit", requestId, exit: { _tag: "Success", value } }),
  };
}

const RPC_PING: RpcFrameExchange = { direction: "c2s", payload: JSON.stringify({ _tag: "Ping" }) };
const RPC_PONG: RpcFrameExchange = { direction: "s2c", payload: JSON.stringify({ _tag: "Pong" }) };

// ---------------------------------------------------------------------------
// Channel 1-4 frame builders (exercises real production codecs & policies)
// ---------------------------------------------------------------------------

function buildIdleFrames(
  config: ServerConfig,
  providers: ReadonlyArray<ServerProviderStatus>,
  settings: ServerSettingsView,
  shellSnapshot: OrchestrationShellSnapshot,
  mode: "optimized" | "legacy-ios",
): ReadonlyArray<RpcFrameExchange> {
  const frames: RpcFrameExchange[] = [];
  if (mode === "legacy-ios") {
    // Legacy iOS/iPadOS clients do not send compact: true or includeInitialSettings,
    // keeping 100% backwards-compatible payloads while benefiting from transport compression.
    frames.push(rpcRequest("1", "server.subscribeConfig", {}));
    frames.push(rpcChunk("1", [{ type: "snapshot", config }]));
    frames.push(rpcAck("1"));

    frames.push(rpcRequest("2", "server.subscribeProviderStatuses", {}));
    frames.push(rpcChunk("2", [{ providers }]));
    frames.push(rpcAck("2"));

    frames.push(rpcRequest("3", "server.subscribeSettings", {}));
    frames.push(rpcChunk("3", [{ settings }]));
    frames.push(rpcAck("3"));

    for (let i = 0; i < 3; i += 1) {
      frames.push(RPC_PING, RPC_PONG);
    }

    frames.push(rpcChunk("1", [{ type: "providerStatuses", payload: { providers } }]));
    frames.push(rpcAck("1"));
    frames.push(rpcChunk("2", [{ providers }]));
    frames.push(rpcAck("2"));

    frames.push(rpcChunk("1", [{ type: "settingsUpdated", payload: { settings } }]));
    frames.push(rpcAck("1"));
    frames.push(rpcChunk("3", [{ settings }]));
    frames.push(rpcAck("3"));

    // Keep the recorded legacy workload, including its full shell snapshot.
    frames.push(rpcRequest("4", "orchestration.subscribeShell", {}));
    frames.push(rpcChunk("4", [{ kind: "snapshot", snapshot: shellSnapshot }]));
    frames.push(rpcAck("4"));
    frames.push(rpcRequest("5", "server.subscribeConfig", {}));
    frames.push(rpcChunk("5", [{ type: "snapshot", config }]));
    frames.push(rpcAck("5"));
    frames.push(rpcRequest("6", "server.subscribeProviderStatuses", {}));
    frames.push(rpcChunk("6", [{ providers }]));
    frames.push(rpcAck("6"));
    frames.push(rpcRequest("7", "server.subscribeSettings", {}));
    frames.push(rpcChunk("7", [{ settings }]));
    frames.push(rpcAck("7"));
    return frames;
  }

  // Optimized WsTransport: single server.subscribeConfig({ includeInitialSettings: true })
  // delivers config + providers + initial & live settings with zero duplicate streams.
  frames.push(rpcRequest("1", "server.subscribeConfig", { includeInitialSettings: true }));
  frames.push(
    rpcChunk("1", [
      { type: "snapshot", config },
      { type: "settingsUpdated", payload: { settings } },
    ]),
  );
  frames.push(rpcAck("1"));

  // 60s idle: 3 Ping/Pong cycles (every 20s)
  for (let i = 0; i < 3; i += 1) {
    frames.push(RPC_PING, RPC_PONG);
  }

  // 1 provider status refresh (delivered once on server.config)
  frames.push(rpcChunk("1", [{ type: "providerStatuses", payload: { providers } }]));
  frames.push(rpcAck("1"));

  // 1 settings update (delivered once on server.config)
  frames.push(rpcChunk("1", [{ type: "settingsUpdated", payload: { settings } }]));
  frames.push(rpcAck("1"));

  // 1 reconnect: shell resumes from afterSequence with batchReplay + compact instead of full snapshot,
  // and server.config re-opens as one stream (not three).
  const shellEncoder = createCompactShellStreamEncoder();
  const shellDecoder = createCompactShellStreamDecoder();
  const replayItem: OrchestrationShellStreamItem = {
    kind: "replay",
    events: [],
    highWaterSequence: shellSnapshot.snapshotSequence,
  };
  const wireReplay = shellEncoder.encode(replayItem);
  if (!isDeepStrictEqual(shellDecoder.decode(JSON.parse(JSON.stringify(wireReplay))), replayItem)) {
    throw new Error("Compact shell replay failed lossless round-trip check");
  }
  frames.push(
    rpcRequest("4", "orchestration.subscribeShell", {
      afterSequence: shellSnapshot.snapshotSequence,
      batchReplay: true,
      compact: true,
    }),
  );
  frames.push(rpcChunk("4", [wireReplay]));
  frames.push(rpcAck("4"));
  frames.push(rpcRequest("5", "server.subscribeConfig", { includeInitialSettings: true }));
  frames.push(
    rpcChunk("5", [
      { type: "snapshot", config },
      { type: "settingsUpdated", payload: { settings } },
    ]),
  );
  frames.push(rpcAck("5"));

  return frames;
}

function buildStreamingTurnFrames(
  threadEvents: ReadonlyArray<OrchestrationEvent>,
  shellSnapshot: OrchestrationShellSnapshot,
  shellUpdates: ReadonlyArray<OrchestrationShellStreamItem>,
  midTurnDetailSnapshot: OrchestrationThreadDetailSnapshot,
  mode: "optimized" | "legacy-ios",
): ReadonlyArray<RpcFrameExchange> {
  const frames: RpcFrameExchange[] = [];
  if (mode === "legacy-ios") {
    for (const event of threadEvents) {
      const item: OrchestrationThreadStreamItem = { kind: "event", event };
      frames.push(rpcChunk("10", [item]));
      frames.push(rpcAck("10"));
    }
    for (const update of shellUpdates) {
      frames.push(rpcChunk("11", [update]));
      frames.push(rpcAck("11"));
    }
    for (let r = 0; r < 3; r += 1) {
      const reqId = String(20 + r);
      frames.push(
        rpcRequest(reqId, "orchestration.getThreadDetailSnapshot", {
          threadId: midTurnDetailSnapshot.thread.id,
        }),
      );
      frames.push(rpcExit(reqId, midTurnDetailSnapshot));
    }
    return frames;
  }

  // Compact thread stream: envelope compaction + prefix-delta reasoning + tool-input dedup +
  // completion text elision. Verified 100% lossless via decoder.
  const threadEncoder = createCompactThreadStreamEncoder(midTurnDetailSnapshot.thread.id);
  const threadDecoder = createCompactThreadStreamDecoder(midTurnDetailSnapshot.thread.id);
  for (const event of threadEvents) {
    const item: OrchestrationThreadStreamItem = { kind: "event", event };
    const wire = threadEncoder.encode(item);
    const decoded = threadDecoder.decode(JSON.parse(JSON.stringify(wire)));
    if (!isDeepStrictEqual(decoded, item)) {
      throw new Error(`Compact thread event ${event.sequence} failed lossless round-trip check`);
    }
    frames.push(rpcChunk("10", [wire]));
    frames.push(rpcAck("10"));
  }

  // Compact shell stream: sparse field-level patches against baseline shell snapshot
  const shellEncoder = createCompactShellStreamEncoder();
  const shellDecoder = createCompactShellStreamDecoder();
  shellDecoder.decode(
    JSON.parse(JSON.stringify(shellEncoder.encode({ kind: "snapshot", snapshot: shellSnapshot }))),
  );
  for (const update of shellUpdates) {
    const wire = shellEncoder.encode(update);
    const decoded = shellDecoder.decode(JSON.parse(JSON.stringify(wire)));
    if (!isDeepStrictEqual(decoded, update)) {
      throw new Error("Compact shell patch failed lossless round-trip check");
    }
    frames.push(rpcChunk("11", [wire]));
    frames.push(rpcAck("11"));
  }

  // Verify live-streaming reconcile deferral policy suppresses mid-turn full snapshots
  // while the live detail stream is actively delivering deltas.
  for (let r = 0; r < 3; r += 1) {
    const nowMs = (r + 1) * 4_500;
    const deferred = shouldDeferProjectionReconcileForActiveLiveStream({
      hasSnapshot: true,
      hasRepairPending: false,
      draftAwaitingProjection: false,
      lastLiveEventAt: nowMs - 100,
      nowMs,
      liveWindowMs: 1_500,
      lastProjectionReconciledAt: null,
      deferralAnchorAt: 4_500,
      maxIntervalMs: 36_000,
    });
    if (!deferred) {
      const reqId = String(20 + r);
      frames.push(
        rpcRequest(reqId, "orchestration.getThreadDetailSnapshot", {
          threadId: midTurnDetailSnapshot.thread.id,
        }),
      );
      frames.push(rpcExit(reqId, midTurnDetailSnapshot));
    }
  }

  return frames;
}

function buildBigThreadOpenFrames(
  bigThreadSnapshot: OrchestrationThreadDetailSnapshot,
  mode: "optimized" | "legacy-ios",
): ReadonlyArray<RpcFrameExchange> {
  if (mode === "legacy-ios") {
    return [
      rpcRequest("30", "orchestration.subscribeThread", {
        threadId: bigThreadSnapshot.thread.id,
      }),
      rpcChunk("30", [{ kind: "snapshot", snapshot: bigThreadSnapshot }]),
      rpcAck("30"),
    ];
  }
  const encoder = createCompactThreadStreamEncoder(bigThreadSnapshot.thread.id);
  const decoder = createCompactThreadStreamDecoder(bigThreadSnapshot.thread.id);
  const item: OrchestrationThreadStreamItem = { kind: "snapshot", snapshot: bigThreadSnapshot };
  const wire = encoder.encode(item);
  const decoded = decoder.decode(JSON.parse(JSON.stringify(wire)));
  if (!isDeepStrictEqual(decoded, item)) {
    throw new Error("Compact big-thread snapshot failed lossless round-trip check");
  }
  return [
    rpcRequest("30", "orchestration.subscribeThread", {
      threadId: bigThreadSnapshot.thread.id,
      compact: true,
    }),
    rpcChunk("30", [wire]),
    rpcAck("30"),
  ];
}

function buildRemoteSnapshotFrames(
  shellSnapshot: OrchestrationShellSnapshot,
  shellUpdates: ReadonlyArray<OrchestrationShellStreamItem>,
  mode: "optimized" | "legacy-ios",
): ReadonlyArray<RpcFrameExchange> {
  if (mode === "legacy-ios") {
    const frames: RpcFrameExchange[] = [
      rpcRequest("40", "orchestration.subscribeShell", {}),
      rpcChunk("40", [{ kind: "snapshot", snapshot: shellSnapshot }]),
      rpcAck("40"),
    ];
    for (let i = 0; i < 15; i += 1) {
      const update = shellUpdates[i % shellUpdates.length]!;
      frames.push(rpcChunk("40", [update]));
      frames.push(rpcAck("40"));
    }
    return frames;
  }

  const encoder = createCompactShellStreamEncoder();
  const decoder = createCompactShellStreamDecoder();
  const snapItem: OrchestrationShellStreamItem = { kind: "snapshot", snapshot: shellSnapshot };
  const wireSnap = encoder.encode(snapItem);
  if (!isDeepStrictEqual(decoder.decode(JSON.parse(JSON.stringify(wireSnap))), snapItem)) {
    throw new Error("Compact shell snapshot failed lossless round-trip check");
  }
  const frames: RpcFrameExchange[] = [
    rpcRequest("40", "orchestration.subscribeShell", { compact: true }),
    rpcChunk("40", [wireSnap]),
    rpcAck("40"),
  ];
  for (let i = 0; i < 15; i += 1) {
    const update = shellUpdates[i % shellUpdates.length]!;
    const wireUpdate = encoder.encode(update);
    if (!isDeepStrictEqual(decoder.decode(JSON.parse(JSON.stringify(wireUpdate))), update)) {
      throw new Error("Compact shell delta failed lossless round-trip check");
    }
    frames.push(rpcChunk("40", [wireUpdate]));
    frames.push(rpcAck("40"));
  }
  return frames;
}

// ---------------------------------------------------------------------------
// Channel 5: Electron IPC (v8.serialize = Electron Mojo IPC structured clone)
// ---------------------------------------------------------------------------

interface ElectronIpcBreakdown {
  readonly computerPreviewFrames30: number;
  readonly browserCapturePreview10Ticks: number;
  readonly voiceTranscription2MB: number;
  readonly clipboardWriteImage400KB: number;
  readonly contextMenu5Opens: number;
  readonly notifications5Pushes: number;
  readonly totalBytes: number;
}

function measureElectronIpc(rng: () => number): ElectronIpcBreakdown {
  // 1. computerPreview.frame: 30 frames packed in 64 KiB socket chunks, sliced via sliceTightUint8Array
  let computerPreviewFrames30 = 0;
  for (let batch = 0; batch < 10; batch += 1) {
    const socketChunk = Buffer.allocUnsafe(65_536);
    let offset = 0;
    for (let f = 0; f < 3; f += 1) {
      const jpeg = makeFakeJpeg(rng, 18_000);
      socketChunk.writeUInt32LE(jpeg.length, offset);
      jpeg.copy(socketChunk, offset + 4);
      const sliced = sliceTightUint8Array(
        socketChunk.subarray(offset + 4, offset + 4 + jpeg.length),
      );
      if (!Buffer.from(sliced).equals(jpeg)) throw new Error("Frame slice mismatch");
      computerPreviewFrames30 += v8.serialize({
        windowId: 101,
        seq: batch * 3 + f + 1,
        jpeg: sliced,
      }).byteLength;
      offset += 4 + jpeg.length;
    }
  }

  // 2. desktop:browser-capture-preview: 10 ticks @ 2 Hz (8 identical static + 2 changed)
  // Uses capturePreviewWire binary frame + hash unchanged-frame deduplication.
  const previewJpegA = makeFakeJpeg(rng, 140_000);
  const previewJpegB = makeFakeJpeg(rng, 142_000);
  const previewSequence = [
    previewJpegA,
    previewJpegA,
    previewJpegA,
    previewJpegA,
    previewJpegA,
    previewJpegB,
    previewJpegB,
    previewJpegB,
    previewJpegB,
    previewJpegB,
  ];
  let browserCapturePreview10Ticks = 0;
  let lastHash: string | undefined;
  let lastDecoded: Uint8Array | null = null;
  for (const jpeg of previewSequence) {
    const hash = hashBytesHex(jpeg);
    const reqBytes = v8.serialize({ threadId: "thread-0", tabId: "tab-0", lastHash }).byteLength;
    const wireResp =
      lastHash === hash
        ? { kind: "unchanged" as const }
        : { kind: "frame" as const, hash, jpeg: sliceTightUint8Array(jpeg) };
    browserCapturePreview10Ticks += reqBytes + v8.serialize(wireResp).byteLength;
    if (wireResp.kind === "frame") {
      lastHash = wireResp.hash;
      lastDecoded = wireResp.jpeg;
    }
    if (!lastDecoded || !Buffer.from(lastDecoded).equals(jpeg)) {
      throw new Error("Preview frame mismatch");
    }
  }

  // 3. desktop:server-transcribe-voice: 2 MB WAV sent as tight binary Uint8Array via preload codec
  const wav = makeFakeWav(rng, 2 * 1024 * 1024 - 44);
  const voiceWire = encodeVoiceTranscriptionForIpc({
    audioBase64: wav.toString("base64"),
    mimeType: "audio/wav",
    sampleRateHz: 24_000,
    durationMs: 43_000,
    cwd: "/tmp",
    provider: "codex",
  });
  if (!voiceWire.audioBytes || !Buffer.from(voiceWire.audioBytes).equals(wav)) {
    throw new Error("Voice WAV binary encode mismatch");
  }
  const voiceTranscription2MB = v8.serialize(voiceWire).byteLength;

  // 4. desktop:clipboard-write-image: 400 KB PNG sent as tight binary Uint8Array via preload codec
  const clipPng = makeFakeJpeg(rng, 400_000);
  const clipWire = encodeClipboardPngForIpc(`data:image/png;base64,${clipPng.toString("base64")}`);
  if (!(clipWire instanceof Uint8Array) || !Buffer.from(clipWire).equals(clipPng)) {
    throw new Error("Clipboard PNG binary encode mismatch");
  }
  const clipboardWriteImage400KB = v8.serialize(clipWire).byteLength;

  // 5. desktop:context-menu: 5 right-clicks on a 14-item menu with 8 icons via cached binary sender/receiver
  const menuRawIcons = Array.from({ length: 8 }, (_, i) => makeFakeJpeg(rng, 3_600 + i * 100));
  const menuIcons = menuRawIcons.map((buf) => `data:image/png;base64,${buf.toString("base64")}`);
  const menuSender = createContextMenuIconWireSender();
  const menuCache = createContextMenuIconWireCache((bytes) => Buffer.from(bytes));
  let contextMenu5Opens = 0;
  for (let open = 0; open < 5; open += 1) {
    const items = Array.from({ length: 14 }, (_, idx) => ({
      id: `item-${idx}`,
      label: `Action ${idx}`,
      ...(idx < 8 ? { icon: `icon-name-${idx}`, iconDataUrl: menuIcons[idx] } : {}),
    }));
    const wireItems = menuSender.encode(items);
    contextMenu5Opens += v8.serialize(wireItems).byteLength;
    for (let idx = 0; idx < 8; idx += 1) {
      const resolved = menuCache.resolve(wireItems[idx]!);
      if (!resolved || !resolved.equals(menuRawIcons[idx]!)) {
        throw new Error("Context menu icon cache mismatch");
      }
    }
  }

  // 6. desktop:notifications-show: 5 notifications reusing a 40 KB mascot icon via cached binary sender/receiver
  const mascotBytes = makeFakeJpeg(rng, 40_000);
  const mascotIcon = `data:image/png;base64,${mascotBytes.toString("base64")}`;
  const notifSender = createNotificationIconWireSender();
  const notifCache = createNotificationIconWireCache((bytes) => Buffer.from(bytes), 512 * 1024);
  let notifications5Pushes = 0;
  for (let n = 0; n < 5; n += 1) {
    const wireNotif = notifSender.encode({
      title: "Turn completed",
      body: `Finished task #${n}`,
      threadId: "thread-0000-a1b2c3d4e5f6",
      icon: mascotIcon,
    });
    notifications5Pushes += v8.serialize(wireNotif).byteLength;
    const resolved = notifCache.resolve(wireNotif);
    if (!resolved || !resolved.equals(mascotBytes)) {
      throw new Error("Notification icon cache mismatch");
    }
  }

  return {
    computerPreviewFrames30,
    browserCapturePreview10Ticks,
    voiceTranscription2MB,
    clipboardWriteImage400KB,
    contextMenu5Opens,
    notifications5Pushes,
    totalBytes:
      computerPreviewFrames30 +
      browserCapturePreview10Ticks +
      voiceTranscription2MB +
      clipboardWriteImage400KB +
      contextMenu5Opens +
      notifications5Pushes,
  };
}

// ---------------------------------------------------------------------------
// Runner & formatting
// ---------------------------------------------------------------------------

interface ChannelMetrics {
  readonly localWs: ByteCounts;
  readonly remotePairedDesktop: ByteCounts;
  readonly remoteIos: ByteCounts;
  readonly sshHost: ByteCounts;
}

interface BenchmarkReport {
  readonly version: 1;
  readonly recordedAt: string;
  readonly channels: {
    readonly idle: ChannelMetrics;
    readonly streamingClaudeTurn: ChannelMetrics;
    readonly openingBigThread: ChannelMetrics;
    readonly remoteSnapshot: ChannelMetrics;
  };
  readonly electronIpc: ElectronIpcBreakdown;
  readonly totals: {
    readonly localWs: number;
    readonly remotePairedDesktop: number;
    readonly remoteIos: number;
    readonly sshHost: number;
    readonly electronIpc: number;
    readonly grandTotal: number;
  };
}

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function fmtDelta(before: number, after: number): string {
  const pct = before === 0 ? 0 : ((after - before) / before) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

async function measureChannel(
  optimizedFrames: ReadonlyArray<RpcFrameExchange>,
  legacyIosFrames: ReadonlyArray<RpcFrameExchange>,
): Promise<ChannelMetrics> {
  const [localWs, remotePairedDesktop, remoteIos, sshHost] = await Promise.all([
    measureOverLocalWs(optimizedFrames, false, false),
    measureOverRemoteTls(optimizedFrames, "paired-desktop"),
    measureOverRemoteTls(legacyIosFrames, "ios"),
    measureOverLocalWs(
      optimizedFrames,
      SSH_TRUSTED_WS_PER_MESSAGE_DEFLATE,
      SSH_TRUSTED_WS_PER_MESSAGE_DEFLATE,
    ),
  ]);
  return { localWs, remotePairedDesktop, remoteIos, sshHost };
}

async function main(): Promise<void> {
  const rng = makeRng(0x51a4a2026);
  const providers = buildProviderStatuses();
  const config = buildServerConfig(providers);
  const settings = buildServerSettings();
  const shellSnapshot = buildShellSnapshot(rng);
  const bigThreadSnapshot = buildBigThreadSnapshot(rng, 240, 360);
  const midTurnSnapshot = buildBigThreadSnapshot(rng, 100, 140);
  const { threadEvents, shellUpdates } = buildClaudeTurnWorkload(
    rng,
    bigThreadSnapshot.thread.id,
    42_000,
    shellSnapshot.threads[0]!,
  );

  // Sanity-verify fixtures round-trip identically through JSON
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(shellSnapshot)), shellSnapshot)) {
    throw new Error("Shell snapshot fixture failed JSON round-trip check");
  }

  const idle = await measureChannel(
    buildIdleFrames(config, providers, settings, shellSnapshot, "optimized"),
    buildIdleFrames(config, providers, settings, shellSnapshot, "legacy-ios"),
  );
  const streamingClaudeTurn = await measureChannel(
    buildStreamingTurnFrames(
      threadEvents,
      shellSnapshot,
      shellUpdates,
      midTurnSnapshot,
      "optimized",
    ),
    buildStreamingTurnFrames(
      threadEvents,
      shellSnapshot,
      shellUpdates,
      midTurnSnapshot,
      "legacy-ios",
    ),
  );
  const openingBigThread = await measureChannel(
    buildBigThreadOpenFrames(bigThreadSnapshot, "optimized"),
    buildBigThreadOpenFrames(bigThreadSnapshot, "legacy-ios"),
  );
  const remoteSnapshot = await measureChannel(
    buildRemoteSnapshotFrames(shellSnapshot, shellUpdates, "optimized"),
    buildRemoteSnapshotFrames(shellSnapshot, shellUpdates, "legacy-ios"),
  );
  const electronIpc = measureElectronIpc(rng);

  const sumTransport = (key: keyof ChannelMetrics) =>
    idle[key].totalBytes +
    streamingClaudeTurn[key].totalBytes +
    openingBigThread[key].totalBytes +
    remoteSnapshot[key].totalBytes;

  const totals = {
    localWs: sumTransport("localWs"),
    remotePairedDesktop: sumTransport("remotePairedDesktop"),
    remoteIos: sumTransport("remoteIos"),
    sshHost: sumTransport("sshHost"),
    electronIpc: electronIpc.totalBytes,
    grandTotal:
      sumTransport("localWs") +
      sumTransport("remotePairedDesktop") +
      sumTransport("remoteIos") +
      sumTransport("sshHost") +
      electronIpc.totalBytes,
  };

  const report: BenchmarkReport = {
    version: 1,
    recordedAt: new Date().toISOString(),
    channels: {
      idle,
      streamingClaudeTurn,
      openingBigThread,
      remoteSnapshot,
    },
    electronIpc,
    totals,
  };

  const outPath = argument("out");
  if (outPath) {
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  const comparePath = argument("compare");
  const baseline = comparePath
    ? (JSON.parse(await fs.readFile(comparePath, "utf8")) as BenchmarkReport)
    : null;

  console.log("\n=== Synara Wire Byte-Count Benchmark ===\n");
  const rows: Array<[string, number, number | null]> = [
    [
      "idle (Local WS)",
      idle.localWs.totalBytes,
      baseline?.channels.idle.localWs.totalBytes ?? null,
    ],
    [
      "idle (Remote Paired Desktop)",
      idle.remotePairedDesktop.totalBytes,
      baseline?.channels.idle.remotePairedDesktop.totalBytes ?? null,
    ],
    [
      "idle (Remote iOS)",
      idle.remoteIos.totalBytes,
      baseline?.channels.idle.remoteIos.totalBytes ?? null,
    ],
    [
      "idle (SSH Host)",
      idle.sshHost.totalBytes,
      baseline?.channels.idle.sshHost.totalBytes ?? null,
    ],
    [
      "streaming Claude turn (Local WS)",
      streamingClaudeTurn.localWs.totalBytes,
      baseline?.channels.streamingClaudeTurn.localWs.totalBytes ?? null,
    ],
    [
      "streaming Claude turn (Remote Paired Desktop)",
      streamingClaudeTurn.remotePairedDesktop.totalBytes,
      baseline?.channels.streamingClaudeTurn.remotePairedDesktop.totalBytes ?? null,
    ],
    [
      "streaming Claude turn (Remote iOS)",
      streamingClaudeTurn.remoteIos.totalBytes,
      baseline?.channels.streamingClaudeTurn.remoteIos.totalBytes ?? null,
    ],
    [
      "streaming Claude turn (SSH Host)",
      streamingClaudeTurn.sshHost.totalBytes,
      baseline?.channels.streamingClaudeTurn.sshHost.totalBytes ?? null,
    ],
    [
      "opening big thread (Local WS)",
      openingBigThread.localWs.totalBytes,
      baseline?.channels.openingBigThread.localWs.totalBytes ?? null,
    ],
    [
      "opening big thread (Remote Paired Desktop)",
      openingBigThread.remotePairedDesktop.totalBytes,
      baseline?.channels.openingBigThread.remotePairedDesktop.totalBytes ?? null,
    ],
    [
      "opening big thread (Remote iOS)",
      openingBigThread.remoteIos.totalBytes,
      baseline?.channels.openingBigThread.remoteIos.totalBytes ?? null,
    ],
    [
      "opening big thread (SSH Host)",
      openingBigThread.sshHost.totalBytes,
      baseline?.channels.openingBigThread.sshHost.totalBytes ?? null,
    ],
    [
      "remote snapshot + deltas (Local WS)",
      remoteSnapshot.localWs.totalBytes,
      baseline?.channels.remoteSnapshot.localWs.totalBytes ?? null,
    ],
    [
      "remote snapshot + deltas (Remote Paired Desktop)",
      remoteSnapshot.remotePairedDesktop.totalBytes,
      baseline?.channels.remoteSnapshot.remotePairedDesktop.totalBytes ?? null,
    ],
    [
      "remote snapshot + deltas (Remote iOS)",
      remoteSnapshot.remoteIos.totalBytes,
      baseline?.channels.remoteSnapshot.remoteIos.totalBytes ?? null,
    ],
    [
      "remote snapshot + deltas (SSH Host)",
      remoteSnapshot.sshHost.totalBytes,
      baseline?.channels.remoteSnapshot.sshHost.totalBytes ?? null,
    ],
    [
      "Electron IPC (all 6 channels)",
      electronIpc.totalBytes,
      baseline?.electronIpc.totalBytes ?? null,
    ],
    ["TOTAL (all channels)", totals.grandTotal, baseline?.totals.grandTotal ?? null],
  ];

  if (baseline) {
    console.log("| Channel | Before | After | Delta |");
    console.log("| --- | ---: | ---: | ---: |");
    for (const [label, after, before] of rows) {
      console.log(
        `| ${label} | ${fmtBytes(before!)} | ${fmtBytes(after)} | ${fmtDelta(before!, after)} |`,
      );
    }
  } else {
    console.log("| Channel | Baseline Bytes |");
    console.log("| --- | ---: |");
    for (const [label, bytes] of rows) {
      console.log(`| ${label} | ${fmtBytes(bytes)} (${bytes.toLocaleString("en-US")} B) |`);
    }
  }
  console.log("\nElectron IPC breakdown:");
  console.log(
    `  computerPreview.frame (30 frames):      ${fmtBytes(electronIpc.computerPreviewFrames30)}`,
  );
  console.log(
    `  browser-capture-preview (10 ticks):     ${fmtBytes(electronIpc.browserCapturePreview10Ticks)}`,
  );
  console.log(
    `  server-transcribe-voice (2 MB WAV):     ${fmtBytes(electronIpc.voiceTranscription2MB)}`,
  );
  console.log(
    `  clipboard-write-image (400 KB PNG):     ${fmtBytes(electronIpc.clipboardWriteImage400KB)}`,
  );
  console.log(
    `  context-menu (5 opens, 8 icons):        ${fmtBytes(electronIpc.contextMenu5Opens)}`,
  );
  console.log(
    `  notifications-show (5 pushes):          ${fmtBytes(electronIpc.notifications5Pushes)}`,
  );
}

await main();
