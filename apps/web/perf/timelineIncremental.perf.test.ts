// Perf probe: the per-flush transcript derivation ChatView re-runs on every
// store flush (100 ms trailing throttle) while an answer streams into a long
// thread. Compares the full derivation against the incremental one that reuses
// the settled prefix, on the same synthetic, production-shaped transcript the
// SYNA-52 audit measured.
//   SYNARA_PERF=1 bunx vitest run perf/timelineIncremental.perf.test.ts
// Guard: the incremental derivation must stay several times cheaper than the
// full one at 5k and 12k messages, which is the regression this exists to catch.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { MessageId, ThreadId, TurnId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  computeStableMessagesTimelineRows,
  deriveMessagesTimelineRows,
  deriveMessagesTimelineRowsIncremental,
  deriveTurnTimingByTurnId,
  type MessagesTimelineRowsCache,
  type MessagesTimelineRowsInput,
  type StableMessagesTimelineRowsState,
} from "../src/components/chat/MessagesTimeline.logic";
import { deriveWorkLogEntries } from "../src/session-logic";
import type { AppState } from "../src/storeState";
import { makeActivity, makeState, makeThread } from "../src/storeTestFixtures";
import { getThreadFromState } from "../src/threadDerivation";
import { deriveTimelineEntries } from "../src/workLog";
import type { ChatMessage } from "../src/types";

const ENABLED = process.env.SYNARA_PERF === "1";
const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;
function time<T>(run: () => T, iterations = 25): { ms: number; value: T } {
  let value = run();
  for (let index = 0; index < 5; index += 1) value = run();
  const samples: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const startedAt = performance.now();
    value = run();
    samples.push(performance.now() - startedAt);
  }
  return { ms: median(samples), value };
}

const isoAt = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString();
function text(index: number): string {
  if (index % 10 === 0) {
    return `## Result ${index}\n\n- one\n- two\n- three\n\n\`\`\`ts\nexport const x${index} = ${index};\n\`\`\`\n`;
  }
  if (index % 7 === 0)
    return Array.from(
      { length: 12 },
      (_, paragraph) => `Paragraph ${paragraph} for row ${index}.`,
    ).join("\n\n");
  return `Assistant response ${index}. Representative transcript text for row ${index}.`;
}

function buildThread(count: number) {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < count; index += 1) {
    const role = index % 2 === 0 ? "user" : "assistant";
    const id = MessageId.makeUnsafe(`m-${index}`);
    messages.push({
      id,
      role,
      text: role === "user" ? `Request ${index}: inspect rendering and tools.` : text(index),
      createdAt: isoAt(index * 2),
      ...(role === "assistant" ? { completedAt: isoAt(index * 2 + 1) } : {}),
      turnId: role === "assistant" ? TurnId.makeUnsafe(`turn-${Math.floor(index / 2)}`) : null,
      streaming: false,
    } as ChatMessage);
  }
  const activities = [];
  for (let index = 20; index < count; index += 20) {
    activities.push(
      makeActivity({
        id: `a-${index}`,
        createdAt: isoAt(index * 2 + 1),
        kind: "tool.completed",
        summary: `Inspected ${index} files`,
        tone: "tool",
        sequence: index,
        turnId: `turn-${Math.floor(index / 2)}`,
      }),
    );
  }
  return makeThread({ id: ThreadId.makeUnsafe("thread-1"), messages, activities });
}

// The store's view after one streaming delta lands on the last message: the
// per-thread message record and id array both change identity.
function applyDelta(state: AppState, delta: number): AppState {
  const threadId = ThreadId.makeUnsafe("thread-1");
  const byId = state.messageByThreadId![threadId]!;
  const ids = state.messageIdsByThreadId![threadId]!;
  const lastId = ids[ids.length - 1]!;
  const last = byId[lastId]!;
  const nextMessage = { ...last, text: last.text + ` delta ${delta}` } as ChatMessage;
  return {
    ...state,
    messageByThreadId: {
      ...state.messageByThreadId,
      [threadId]: { ...byId, [lastId]: nextMessage },
    },
    messageIdsByThreadId: { ...state.messageIdsByThreadId, [threadId]: ids.slice() },
  };
}

describe.skipIf(!ENABLED)("timeline derivation perf", () => {
  it("derives only the live tail of a long transcript", () => {
    const report: Record<string, unknown>[] = [];
    for (const count of [5000, 12000]) {
      const base = buildThread(count);
      let state = makeState(base);
      const threadId = ThreadId.makeUnsafe("thread-1");
      const thread = getThreadFromState(state, threadId)!;
      const workLog = deriveWorkLogEntries(
        thread.activities,
        thread.latestTurn?.turnId ?? undefined,
        {
          activeTurnId: null,
          activeTurnStartedAt: null,
        } as never,
      );
      const entries = deriveTimelineEntries(
        thread.messages,
        thread.proposedPlans,
        workLog as never,
      );
      const timing = deriveTurnTimingByTurnId({
        turnDiffSummaries: thread.turnDiffSummaries,
        latestTurn: thread.latestTurn,
        activities: thread.activities,
      });
      const input: MessagesTimelineRowsInput = {
        timelineEntries: entries,
        isWorking: true,
        worktreeSetup: null,
        worktreeSetupOpen: false,
        activeTurnInProgress: true,
        collapseFinishedTurns: true,
        activeTurnId: TurnId.makeUnsafe(`turn-${Math.floor((count - 1) / 2)}`),
        activeTurnStartedAt: isoAt(count * 2),
        turnDiffSummaryByAssistantMessageId: new Map(),
        revertTurnCountByUserMessageId: new Map(),
        turnTimingByTurnId: timing,
      };

      // A transcript flush supplies a new entry array, even when its prefix is shared.
      const nextFlush = () => ({ ...input, timelineEntries: [...input.timelineEntries] });
      const full = time(() => deriveMessagesTimelineRows(nextFlush()));
      let cache = deriveMessagesTimelineRowsIncremental(nextFlush(), null, "perf").cache;
      const incremental = time(() => {
        const derivation = deriveMessagesTimelineRowsIncremental(nextFlush(), cache, "perf");
        cache = derivation.cache;
        return derivation.rows;
      });
      expect(incremental.value).toEqual(full.value);
      expect(cache).not.toBeNull();

      // Whole per-flush chain, the way ChatView runs it on each store flush.
      let baselineState = state;
      let streamingState = state;
      let chainCache: MessagesTimelineRowsCache | null = null;
      const chainInput = (state: AppState): MessagesTimelineRowsInput => {
        const current = getThreadFromState(state, threadId)!;
        const currentWorkLog = deriveWorkLogEntries(
          current.activities,
          current.latestTurn?.turnId ?? undefined,
          { activeTurnId: null, activeTurnStartedAt: null } as never,
        );
        const currentEntries = deriveTimelineEntries(
          current.messages,
          current.proposedPlans,
          currentWorkLog as never,
        );
        return {
          ...input,
          timelineEntries: currentEntries,
          turnTimingByTurnId: deriveTurnTimingByTurnId({
            turnDiffSummaries: current.turnDiffSummaries,
            latestTurn: current.latestTurn,
            activities: current.activities,
          }),
        };
      };
      const before = time(() => {
        baselineState = applyDelta(baselineState, 1);
        return deriveMessagesTimelineRows(chainInput(baselineState));
      });
      const after = time(() => {
        streamingState = applyDelta(streamingState, 1);
        const derivation = deriveMessagesTimelineRowsIncremental(
          chainInput(streamingState),
          chainCache,
          "perf",
        );
        chainCache = derivation.cache;
        return derivation.rows;
      });
      let stableState: StableMessagesTimelineRowsState = { byId: new Map(), result: [] };
      const stableMs = time(() => {
        stableState = computeStableMessagesTimelineRows(full.value, stableState);
      });

      report.push({
        messages: count,
        entries: entries.length,
        rowsOut: full.value.length,
        fullRowsMs: full.ms,
        incrementalRowsMs: incremental.ms,
        rowSpeedup: Math.round((full.ms / incremental.ms) * 10) / 10,
        chainBeforeMs: before.ms,
        chainAfterMs: after.ms,
        chainSpeedup: Math.round((before.ms / after.ms) * 10) / 10,
        stableRowsMs: stableMs.ms,
      });
    }
    const outPath = process.env.SYNARA_PERF_OUT ?? "/tmp/perf/timeline-incremental.json";
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.table(report);
    for (const row of report) {
      expect(row.rowSpeedup as number).toBeGreaterThan(4);
    }
  }, 300_000);
});
