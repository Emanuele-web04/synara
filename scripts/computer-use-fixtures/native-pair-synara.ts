import { randomUUID } from "node:crypto";
import { mkdtemp, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  ClientOrchestrationCommand,
  CodexModelSelection,
  COMPUTER_WS_METHODS,
  isToolLifecycleItemType,
  ORCHESTRATION_WS_METHODS,
  ProjectId,
  ThreadId,
  WS_METHODS,
  type OrchestrationThread,
  type ServerConfig,
} from "@synara/contracts";
import {
  SYNARA_PACKAGED_DESKTOP_FLAVORS,
  synaraDesktopIdentity,
} from "@synara/shared/desktopIdentity";
import { SYNARA_MCP_SERVER_NAME } from "@synara/shared/mcpConnectors";
import { type Effect, Schema } from "effect";
import {
  canonicalSynaraComputerToolName,
  qualifiedSynaraComputerToolName,
} from "../../apps/server/src/agentGateway/computerToolPermission.ts";
import {
  collectComputerRun,
  prepareComputerRunDiagnostics,
  type DiagnosticToolCaller,
} from "./measurement.ts";
import type { NativeArmTrace, PreActionObservation } from "./native-pair-types.ts";
import { connectPackagedOwner } from "./packaged-client.ts";

interface TrialOptions {
  cdpPort: number;
  instanceHome: string;
  workspace: string;
  model: string;
  effort: string;
  prompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Capture only numeric counters, protocol event names and tool identities from
 * the same bounded diagnostic pages used by the packaged measurement harness. */
async function measure(
  trace: NativeArmTrace,
  diagnostics: DiagnosticToolCaller,
  thread: OrchestrationThread,
  runStartedAt: string,
  dispatchToTerminalObservationMs: number | null,
  options: TrialOptions,
) {
  const turn = thread.latestTurn;
  if (!turn) {
    trace.issues.push("turn-not-observed");
    return;
  }
  const starts = new Map<string, { at: number; sequence: number }>();
  const terminals = new Map<
    string,
    { at: number; sequence: number; kind: string; state: unknown }
  >();
  const observations = new Map<number, PreActionObservation>();
  const toolStartSequences = new Map<string, number>();
  const nativeCallIds = new Set<string>();
  const foreignCallIds = new Set<string>();
  let lastObserved = -Infinity;
  const read: DiagnosticToolCaller = async (name, args) => {
    const page = await diagnostics(name, args);
    if (name === "synara_read_thread_runtime_events") {
      const rows = record(page).events;
      if (Array.isArray(rows))
        for (const value of rows) {
          const row = record(value);
          if (
            row.turnId !== turn.turnId ||
            typeof row.eventId !== "string" ||
            typeof row.sequence !== "number"
          )
            continue;
          const at = typeof row.createdAt === "string" ? Date.parse(row.createdAt) : NaN;
          if (Number.isFinite(at)) lastObserved = Math.max(lastObserved, at);
          const payload = record(record(row.detail).payload);
          if (row.type === "turn.started") {
            starts.set(row.eventId, { at, sequence: row.sequence });
            if (
              (typeof payload.model === "string" && payload.model !== options.model) ||
              (typeof payload.effort === "string" && payload.effort !== options.effort)
            )
              trace.issues.push("provider-selection-mismatch");
          }
          if (
            row.type === "item.completed" &&
            (payload.itemType === "reasoning" || payload.itemType === "assistant_message")
          ) {
            observations.set(row.sequence, { ms: at, kind: payload.itemType });
          }
          if (row.type === "thread.token-usage.updated") {
            const usage = record(payload.usage);
            const sample: PreActionObservation = { ms: at, kind: "usage" };
            for (const key of [
              "lastInputTokens",
              "lastCachedInputTokens",
              "lastOutputTokens",
            ] as const) {
              if (!Object.hasOwn(usage, key)) continue;
              const value = usage[key];
              sample[key] =
                typeof value === "number" && Number.isSafeInteger(value) && value >= 0
                  ? value
                  : null;
            }
            observations.set(row.sequence, sample);
          }
          if (payload.itemType === "mcp_tool_call" || payload.itemType === "dynamic_tool_call") {
            const data = record(payload.data);
            const item = record(data.item ?? data);
            const server = item.server ?? item.serverName ?? item.namespace;
            const qualified = qualifiedSynaraComputerToolName(
              item.toolName ?? item.tool ?? item.name,
            );
            const native =
              server === SYNARA_MCP_SERVER_NAME ||
              server === `mcp__${SYNARA_MCP_SERVER_NAME}` ||
              (server === undefined && qualified);
            for (const id of [row.itemId, item.callId, item.toolCallId]) {
              if (typeof id === "string") {
                if (row.type === "item.started") {
                  toolStartSequences.set(
                    id,
                    Math.min(toolStartSequences.get(id) ?? Infinity, row.sequence),
                  );
                }
                if (native) nativeCallIds.add(id);
                else if (server !== undefined) foreignCallIds.add(id);
              }
            }
          }
          if (row.type === "turn.completed" || row.type === "turn.aborted") {
            terminals.set(row.eventId, {
              at,
              sequence: row.sequence,
              kind: row.type,
              state: payload.state,
            });
          }
        }
    }
    return page;
  };
  const measured = await collectComputerRun(read, {
    threadId: thread.id,
    turnId: turn.turnId,
    runStartedAt,
  });
  trace.issues.push(...measured.issues);
  const activities = thread.activities.filter(
    (a) =>
      a.turnId === turn.turnId &&
      [
        "approval.requested",
        "approval.resolved",
        "user-input.requested",
        "user-input.resolved",
      ].includes(a.kind),
  );
  trace.approvalRequestsObserved = activities.filter((a) => a.kind === "approval.requested").length;
  if (
    measured.threadFresh &&
    !measured.issues.some((issue) =>
      [
        "other-turn-in-fresh-thread",
        "usage-counter-reset",
        "usage-baseline-missing-or-redacted",
        "turn-usage-not-observed",
        "cache-usage-exceeds-input",
        "cumulative-usage-missing-or-redacted",
        "runtime-retention-gap",
      ].includes(issue),
    )
  ) {
    trace.inputTokens = measured.usage?.inputTokens ?? null;
    trace.cachedInputTokens = measured.usage?.cachedInputTokens ?? null;
    trace.outputTokens = measured.usage?.outputTokens ?? null;
  }
  if (starts.size !== 1) {
    trace.issues.push("provider-start-missing-or-ambiguous");
    return;
  }
  const { at: start, sequence: startSequence } = [...starts.values()][0]!;
  trace.turns =
    measured.threadFresh && !measured.issues.includes("other-turn-in-fresh-thread") ? 1 : null;
  const event = (at: number, kind: string, extra: { tool?: string; status?: string } = {}) => {
    if (Number.isFinite(at) && at >= start) trace.events.push({ ms: at - start, kind, ...extra });
    else trace.issues.push("invalid-provider-event-time");
  };
  event(start, "turn.started");
  for (const sample of observations.values()) {
    if (sample.kind !== "usage") event(sample.ms, "item.completed");
  }
  let firstNativeSequence = Infinity;
  for (const call of measured.calls) {
    const native = canonicalSynaraComputerToolName(call.tool);
    const owned = nativeCallIds.has(call.callId) && !foreignCallIds.has(call.callId);
    const tool =
      owned && native ? native : isToolLifecycleItemType(call.tool) ? call.tool : "other_tool";
    if (native && owned && !native.startsWith("computer_browser_")) {
      // An unmatched start alias leaves the boundary unknown, including for equal timestamp receipts.
      firstNativeSequence = Math.min(
        firstNativeSequence,
        (call.startedAt ? toolStartSequences.get(call.callId) : undefined) ?? 0,
      );
    }
    if (native && !owned) trace.issues.push("computer-tool-server-unconfirmed");
    if (call.startedAt) event(Date.parse(call.startedAt), "tool.started", { tool });
    if (call.completedAt)
      event(Date.parse(call.completedAt), "tool.completed", {
        tool,
        ...(["inProgress", "completed", "failed", "declined"].includes(call.status ?? "")
          ? { status: call.status! }
          : {}),
      });
  }
  if (
    trace.turns === 1 &&
    Number.isFinite(firstNativeSequence) &&
    firstNativeSequence > startSequence &&
    !trace.issues.includes("runtime-retention-gap") &&
    !trace.issues.includes("session-start-coverage-unproven") &&
    !trace.issues.includes("computer-tool-server-unconfirmed")
  ) {
    const eligible = [...observations]
      .filter(([sequence]) => sequence > startSequence && sequence < firstNativeSequence)
      .sort(([a], [b]) => a - b);
    if (eligible.every(([, sample]) => Number.isFinite(sample.ms) && sample.ms >= start)) {
      trace.beforeFirstNativeCall = eligible.map(([, sample]) => ({
        ...sample,
        ms: sample.ms - start,
      }));
    }
  }
  for (const activity of activities) event(Date.parse(activity.createdAt), activity.kind);
  const terminal = [...terminals.values()][0];
  if (
    terminals.size === 1 &&
    terminal &&
    terminal.at >= start &&
    terminal.sequence > startSequence
  ) {
    trace.providerWallMs = terminal.at - start;
    event(terminal.at, terminal.kind);
    const confirmed =
      (turn.state === "completed" && terminal.state === "completed") ||
      (turn.state === "error" && terminal.state === "failed") ||
      (turn.state === "interrupted" &&
        (terminal.kind === "turn.aborted" ||
          terminal.state === "interrupted" ||
          terminal.state === "cancelled"));
    if (confirmed || turn.state === "error" || turn.state === "interrupted")
      trace.terminal = turn.state;
    if (!confirmed) trace.issues.push("provider-terminal-state-unconfirmed");
    else if (trace.turns === 1 && !measured.issues.includes("runtime-retention-gap"))
      trace.dispatchToTerminalObservationMs = dispatchToTerminalObservationMs;
  } else {
    trace.issues.push("provider-terminal-missing-or-ambiguous");
    event(lastObserved, "provider.last-observed");
  }
  trace.events.sort((a, b) => a.ms - b.ms);
}

export async function runSynaraTrial(options: TrialOptions): Promise<NativeArmTrace> {
  const trace: NativeArmTrace = {
    terminal: "unobserved",
    beforeFirstNativeCall: null,
    dispatchToTerminalObservationMs: null,
    providerWallMs: null,
    turns: null,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    approvalRequestsObserved: null,
    events: [],
    issues: [],
  };
  const { signal } = options;
  if (signal?.aborted) {
    trace.terminal = "operator-interrupted";
    trace.issues.push("operator-interrupted");
    return trace;
  }
  const modelSelection = Schema.decodeUnknownSync(CodexModelSelection)({
    provider: "codex",
    instanceId: "codex",
    model: options.model,
    options: { reasoningEffort: options.effort },
  });
  if (!options.prompt.trim() || !Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0)
    throw new Error("Invalid Synara trial prompt or timeout.");
  const client = await connectPackagedOwner(options.cdpPort).catch(() => null);
  if (!client) {
    trace.terminal = signal?.aborted ? "operator-interrupted" : "setup-failed";
    trace.issues.push(signal?.aborted ? "operator-interrupted" : "owner-connection-failed");
    return trace;
  }
  const threadId = ThreadId.makeUnsafe(randomUUID());
  const projectId = ProjectId.makeUnsafe(randomUUID());
  const title = `Native fixture ${threadId.slice(0, 8)}`;
  const dispatch = (type: string, body: Record<string, unknown>) =>
    client.run(
      client.api[ORCHESTRATION_WS_METHODS.dispatchCommand](
        Schema.decodeUnknownSync(ClientOrchestrationCommand)({
          type,
          commandId: randomUUID(),
          createdAt: new Date().toISOString(),
          ...body,
        }),
      ),
    );
  const diagnostics: DiagnosticToolCaller = (name, args) =>
    client.run(
      client.api[WS_METHODS.serverReadThreadDiagnostics]({
        ...args,
        source: name === "synara_read_thread_events" ? "events" : "runtime",
        threadId,
      }),
    );
  let latest: OrchestrationThread | null = null;
  let waiting = false;
  const waitForTerminal = async (
    deadline: number,
    pollingSignal?: AbortSignal,
  ): Promise<boolean> => {
    do {
      pollingSignal?.throwIfAborted();
      const snapshot = await client.run(
        client.api[ORCHESTRATION_WS_METHODS.getThreadDetailSnapshot]({ threadId }),
      );
      if (snapshot?.thread.id === threadId) latest = snapshot.thread;
      const turn = latest?.latestTurn;
      if (turn && turn.state !== "running" && !latest?.session?.activeTurnId) return true;
      const pending = Boolean(latest?.hasPendingApprovals || latest?.hasPendingUserInput);
      if (pending && !waiting)
        console.error(`Operator input requested in Synara thread “${title}”.`);
      waiting = pending;
      const remaining = deadline - performance.now();
      if (remaining > 0)
        await delay(Math.min(350, remaining), undefined, { signal: pollingSignal });
    } while (performance.now() < deadline);
    return false;
  };
  let stage = "instance-isolation";
  let attemptedGrant = false;
  let attemptedDispatch = false;
  let settled = false;
  let dispatchToTerminalObservationMs: number | null = null;
  let runStartedAt = "";
  try {
    const config = await client.run(
      client.api[WS_METHODS.serverGetConfig]({}) as Effect.Effect<ServerConfig, unknown>,
    );
    const home = await realpath(options.instanceHome);
    const userHome = await realpath(homedir());
    if (
      home !== (await realpath(dirname(config.worktreesDir))) ||
      home === userHome ||
      (["development", ...SYNARA_PACKAGED_DESKTOP_FLAVORS] as const).some(
        (flavor) => home === join(userHome, synaraDesktopIdentity(flavor).defaultHomeDirectoryName),
      )
    )
      throw new Error("Expected an isolated fixture instance.");
    stage = "project-create";
    const workspaceParent = await realpath(options.workspace);
    signal?.throwIfAborted();
    const workspace = await mkdtemp(join(workspaceParent, "synara-trial-"));
    signal?.throwIfAborted();
    await dispatch("project.create", { projectId, title, workspaceRoot: workspace });
    stage = "thread-create";
    signal?.throwIfAborted();
    runStartedAt = new Date().toISOString();
    await dispatch("thread.create", {
      projectId,
      threadId,
      title,
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    stage = "diagnostics-preflight";
    await prepareComputerRunDiagnostics(diagnostics, { threadId, runStartedAt });
    stage = "grant";
    signal?.throwIfAborted();
    attemptedGrant = true;
    const grant = await client.run(
      client.api[COMPUTER_WS_METHODS.setControlEnabled]({ threadId, enabled: true }),
    );
    if (!grant.enabled || grant.generation === undefined)
      throw new Error("Computer control grant unavailable.");
    stage = "turn-dispatch";
    signal?.throwIfAborted();
    attemptedDispatch = true;
    const dispatchedAt = performance.now();
    await dispatch("thread.turn.start", {
      threadId,
      modelSelection,
      message: { messageId: randomUUID(), role: "user", text: options.prompt, attachments: [] },
      runtimeMode: "approval-required",
      interactionMode: "default",
      enableComputerControl: true,
      computerControlMode: "chat",
      computerControlGeneration: grant.generation,
    });
    stage = "provider-observation";
    settled = await waitForTerminal(dispatchedAt + options.timeoutMs, signal);
    if (settled) dispatchToTerminalObservationMs = Math.round(performance.now() - dispatchedAt);
    else {
      signal?.throwIfAborted();
      trace.issues.push(waiting ? "operator-input-timeout" : "provider-turn-timeout");
    }
  } catch {
    trace.issues.push(signal?.aborted ? "operator-interrupted" : `${stage}-failed`);
  } finally {
    if (attemptedGrant) {
      try {
        const result = await client.run(
          client.api[COMPUTER_WS_METHODS.setControlEnabled]({ threadId, enabled: false }),
        );
        if (result.enabled) trace.issues.push("control-revocation-unconfirmed");
      } catch {
        trace.issues.push("control-revocation-unconfirmed");
      }
    }
    if (attemptedDispatch && !settled) {
      await dispatch("thread.turn.interrupt", { threadId }).catch(() =>
        trace.issues.push("turn-interrupt-failed"),
      );
      // Confirm teardown even when the operator stopped the trial.
      settled = await waitForTerminal(performance.now() + 15_000).catch(() => false);
      if (!settled) trace.issues.push("turn-stop-unconfirmed");
    }
    if (latest)
      await measure(
        trace,
        diagnostics,
        latest,
        runStartedAt,
        dispatchToTerminalObservationMs,
        options,
      ).catch(() => trace.issues.push("diagnostics-collection-failed"));
    else if (attemptedDispatch) trace.issues.push("turn-not-observed");
    await client.close().catch(() => trace.issues.push("owner-close-failed"));
  }
  if (trace.issues.includes("operator-interrupted")) trace.terminal = "operator-interrupted";
  trace.issues = [...new Set(trace.issues)];
  return trace;
}
