import { canonicalSynaraComputerToolName } from "../../apps/server/src/agentGateway/computerToolPermission.ts";

export interface PreActionObservation {
  ms: number;
  kind: "assistant_message" | "reasoning" | "usage";
  lastInputTokens?: number | null;
  lastCachedInputTokens?: number | null;
  lastOutputTokens?: number | null;
}

// Only metadata from the benchmark's own fresh provider turn belongs in the trace.
export interface NativeArmTrace {
  terminal: string;
  /** Runner monotonic clock, from prompt handoff to the first confirmed terminal receipt. */
  dispatchToTerminalObservationMs: number | null;
  providerWallMs: number | null;
  turns: number | null;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  approvalRequestsObserved: number | null;
  events: Array<{ ms: number; kind: string; tool?: string; status?: string }>;
  issues: string[];
  /** Synara operator trace only. Null when the fresh turn or first native call cannot be proven. */
  beforeFirstNativeCall?: PreActionObservation[] | null;
}

/** The judging packet contains only metrics shared by the two arms. */
export function blindNativeTrace(trace: NativeArmTrace, adapterElapsedMs: number) {
  return {
    terminal: trace.terminal,
    adapterElapsedMs,
    dispatchToTerminalObservationMs: trace.dispatchToTerminalObservationMs,
    providerWallMs: trace.providerWallMs,
    turns: trace.turns,
    inputTokens: trace.inputTokens,
    cachedInputTokens: trace.cachedInputTokens,
    outputTokens: trace.outputTokens,
    approvalRequestsObserved: trace.approvalRequestsObserved,
    issueCount: trace.issues.length,
    events: trace.events.map(({ ms, kind, status }) => ({ ms, kind, status })),
  };
}

/** These counts describe outer calls. An observed later invocation does not reveal why it was made. */
export function observedNativeToolCalls(trace: NativeArmTrace, arm: "synara" | "codex") {
  const unknown = {
    onlyExpectedToolFamilyObserved: false,
    failedOuterCallsObserved: null,
    failedCallsWithLaterSameToolStart: null,
    repeatedOuterCallsObserved: null,
    internalRetries: null,
  };
  const wall = trace.providerWallMs;
  if (
    trace.issues.length ||
    trace.turns !== 1 ||
    trace.terminal !== "completed" ||
    wall === null ||
    !Number.isFinite(wall)
  )
    return unknown;

  const turnStarts = trace.events.filter((e) => e.kind === "turn.started");
  const turnEnds = trace.events.filter(
    (e) => e.kind === "turn.completed" || e.kind === "turn.aborted",
  );
  if (
    turnStarts.length !== 1 ||
    turnStarts[0]?.ms !== 0 ||
    turnEnds.length !== 1 ||
    turnEnds[0]?.kind !== "turn.completed" ||
    turnEnds[0].ms !== wall
  )
    return unknown;

  const tools = new Map<string, { starts: number[]; ends: { ms: number; failed: boolean }[] }>();
  let previous = 0;
  for (const { kind, ms, tool, status } of trace.events) {
    if (!Number.isFinite(ms) || ms < previous || ms > wall) return unknown;
    previous = ms;
    if (kind !== "tool.started" && kind !== "tool.completed") continue;
    if (
      !tool ||
      (arm === "codex"
        ? tool !== "cua_repl.js"
        : canonicalSynaraComputerToolName(tool) !== tool || tool.startsWith("computer_browser_"))
    )
      return unknown;
    let calls = tools.get(tool);
    if (!calls) {
      calls = { starts: [], ends: [] };
      tools.set(tool, calls);
    }
    if (kind === "tool.started") {
      if (status !== undefined && status !== "inProgress" && status !== "in_progress")
        return unknown;
      calls.starts.push(ms);
    } else {
      if (status !== "completed" && status !== "failed" && status !== "declined") return unknown;
      calls.ends.push({ ms, failed: status === "failed" });
    }
  }
  if (!tools.size) return unknown;
  let completed = 0;
  let failed = 0;
  let followed = 0;
  let tied = false;
  for (const { starts, ends } of tools.values()) {
    const lastStart = starts.at(-1);
    if (
      lastStart === undefined ||
      starts.length !== ends.length ||
      ends.some((end, i) => end.ms < starts[i]!)
    )
      return unknown;
    // At the last start timestamp, a failure can belong to a different call
    // only if at least two calls were still unfinished at that timestamp.
    const unfinishedAtLastStart = ends.filter((end) => end.ms >= lastStart).length;
    completed += ends.length;
    for (const end of ends) {
      if (!end.failed) continue;
      failed++;
      if (end.ms < lastStart) followed++;
      else if (end.ms === lastStart && unfinishedAtLastStart > 1) tied = true;
    }
  }
  return {
    onlyExpectedToolFamilyObserved: true,
    failedOuterCallsObserved: failed,
    failedCallsWithLaterSameToolStart: tied ? null : followed,
    repeatedOuterCallsObserved: completed === 1 ? 0 : null,
    internalRetries: null,
  };
}
