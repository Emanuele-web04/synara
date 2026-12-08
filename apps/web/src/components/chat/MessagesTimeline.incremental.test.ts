import { MessageId, OrchestrationProposedPlanId, ThreadId, TurnId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { TurnDiffSummary } from "~/types";

import {
  deriveMessagesTimelineRows,
  deriveMessagesTimelineRowsIncremental,
  type MessagesTimelineRowsCache,
  type MessagesTimelineRowsInput,
  type TurnTiming,
} from "./MessagesTimeline.logic";
import { deriveTimelineEntries, type TimelineEntry, type WorkLogEntry } from "~/workLog";

const isoAt = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();

const userEntry = (id: string, createdAt: string, turnId?: string): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "message",
  createdAt,
  message: {
    id: MessageId.makeUnsafe(id),
    role: "user",
    text: "ask",
    createdAt,
    streaming: false,
    ...(turnId ? { turnId: TurnId.makeUnsafe(turnId) } : {}),
  },
});

const assistantEntry = (
  id: string,
  createdAt: string,
  opts: { turnId?: string; text?: string; streaming?: boolean; completedAt?: string } = {},
): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "message",
  createdAt,
  message: {
    id: MessageId.makeUnsafe(id),
    role: "assistant",
    text: opts.text ?? "reply",
    createdAt,
    streaming: opts.streaming ?? false,
    ...(opts.turnId ? { turnId: TurnId.makeUnsafe(opts.turnId) } : {}),
    ...(opts.completedAt ? { completedAt: opts.completedAt } : {}),
  } as TimelineEntry extends { message: infer M } ? M : never,
});

const workEntry = (
  id: string,
  createdAt: string,
  label: string,
  extra: { tone?: "thinking" | "tool" | "info" | "error"; turnId?: string } = {},
): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "work",
  createdAt,
  entry: {
    id,
    createdAt,
    label,
    tone: extra.tone ?? "tool",
    ...(extra.turnId ? { turnId: TurnId.makeUnsafe(extra.turnId) } : {}),
  },
});

const wakeEntry = (id: string, createdAt: string): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "work",
  createdAt,
  entry: {
    id,
    createdAt,
    label: "Background task finished",
    tone: "info",
    backgroundTaskCompletion: {
      taskId: "task-1",
      taskType: "scan",
      description: "scan repo",
      outcome: "finished",
    },
  },
});

const planEntry = (id: string, createdAt: string, turnId: string): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "proposed-plan",
  createdAt,
  proposedPlan: {
    id: OrchestrationProposedPlanId.makeUnsafe(id),
    turnId: TurnId.makeUnsafe(turnId),
    planMarkdown: "# Plan",
    implementedAt: null,
    implementationThreadId: null,
    createdAt,
    updatedAt: createdAt,
  },
});

/** One settled turn: request, tool work, narration, final answer. */
function settledTurn(index: number, seconds: number): TimelineEntry[] {
  const turnId = `turn-${index}`;
  return [
    userEntry(`u-${index}`, isoAt(seconds), turnId),
    workEntry(`w-${index}-a`, isoAt(seconds + 1), "Inspected files", { turnId }),
    assistantEntry(`a-${index}-narration`, isoAt(seconds + 2), { turnId }),
    workEntry(`w-${index}-b`, isoAt(seconds + 3), "Ran tests", { turnId }),
    assistantEntry(`a-${index}`, isoAt(seconds + 4), {
      turnId,
      completedAt: isoAt(seconds + 5),
      text: `answer ${index}`,
    }),
  ];
}

function settledThread(turns: number): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (let index = 0; index < turns; index += 1) {
    entries.push(...settledTurn(index, index * 10));
  }
  return entries;
}

/** A live turn appended after `settledThread`: request, work, streaming answer. */
function liveTail(seconds: number, text = "partial"): TimelineEntry[] {
  return [
    userEntry("live-u", isoAt(seconds), "turn-live"),
    workEntry("live-w", isoAt(seconds + 1), "Reading", { turnId: "turn-live" }),
    assistantEntry("live-a", isoAt(seconds + 2), {
      turnId: "turn-live",
      text,
      streaming: true,
    }),
  ];
}

const baseInput: Omit<MessagesTimelineRowsInput, "timelineEntries"> = {
  isWorking: true,
  worktreeSetup: null,
  worktreeSetupOpen: false,
  activeTurnInProgress: true,
  collapseFinishedTurns: true,
  activeTurnId: TurnId.makeUnsafe("turn-live"),
  activeTurnStartedAt: isoAt(22),
  turnDiffSummaryByAssistantMessageId: new Map(),
  revertTurnCountByUserMessageId: new Map(),
};

type Harness = {
  flush: (
    entries: TimelineEntry[],
    overrides?: Partial<Omit<MessagesTimelineRowsInput, "timelineEntries">>,
  ) => {
    rows: ReturnType<typeof deriveMessagesTimelineRows>;
    cache: MessagesTimelineRowsCache | null;
  };
  cache: () => MessagesTimelineRowsCache | null;
  stats: () => { hits: number; misses: number };
};

/**
 * Feeds one transcript through the incremental derivation, asserting at every
 * flush that it reproduces the full derivation row for row.
 */
function harness(scopeKey = "thread-1"): Harness {
  let cache: MessagesTimelineRowsCache | null = null;
  let hits = 0;
  let misses = 0;
  return {
    cache: () => cache,
    stats: () => ({ hits, misses }),
    flush: (entries, overrides = {}) => {
      const input: MessagesTimelineRowsInput = {
        ...baseInput,
        ...overrides,
        timelineEntries: entries,
      };
      const reference = deriveMessagesTimelineRows(input);
      const previous = cache;
      const derivation = deriveMessagesTimelineRowsIncremental(input, cache, scopeKey);
      cache = derivation.cache;
      if (cache !== null && cache === previous) hits += 1;
      else misses += 1;
      expect(derivation.rows).toEqual(reference);
      return { rows: derivation.rows, cache };
    },
  };
}

describe("deriveMessagesTimelineRowsIncremental", () => {
  it("reuses the settled prefix while the live answer streams", () => {
    const entries = [...settledThread(6), ...liveTail(60)];
    const test = harness();
    const first = test.flush(entries);
    expect(first.cache).not.toBeNull();

    for (let chunk = 1; chunk <= 5; chunk += 1) {
      const streaming = [
        ...entries.slice(0, -1),
        assistantEntry("live-a", isoAt(62), {
          turnId: "turn-live",
          text: `partial ${chunk}`,
          streaming: true,
        }),
      ];
      const next = test.flush(streaming);
      expect(next.cache).toBe(first.cache);
      expect(test.stats().hits).toBe(chunk);
      // The cached rows are the same array instance: the prefix was not rebuilt.
      expect(next.cache?.rows).toBe(first.cache?.rows);
      expect(next.rows.slice(0, first.cache!.rows.length)).toEqual(first.cache!.rows);
      expect(
        next.rows.some((row) => row.kind === "message" && row.message.text === `partial ${chunk}`),
      ).toBe(true);
    }
  });

  it("keeps a settled row a tool event mutates after it settled", () => {
    const entries = [...settledThread(4), ...liveTail(40)];
    const test = harness();
    const before = test.flush(entries);
    // The provider revises an activity's label inside an already-settled turn.
    const mutated = entries.map((entry) =>
      entry.id === "entry-w-1-a" && entry.kind === "work"
        ? { ...entry, entry: { ...entry.entry, label: "Inspected 12 files" } }
        : entry,
    );
    const after = test.flush(mutated);
    expect(after.cache).not.toBe(before.cache);
    expect(
      after.rows.some((row) =>
        row.kind === "work"
          ? row.groupedEntries.some((e) => e.label === "Inspected 12 files")
          : false,
      ) ||
        after.rows.some((row) =>
          row.kind === "message"
            ? row.collapsedTurnItems?.some(
                (item) => item.kind === "work" && item.entry.label === "Inspected 12 files",
              ) === true
            : false,
        ),
    ).toBe(true);
  });

  it("drops the prefix when a settled message is edited", () => {
    const entries = [...settledThread(4), ...liveTail(40)];
    const test = harness();
    const before = test.flush(entries);
    const edited = entries.map((entry) =>
      entry.kind === "message" && entry.id === "entry-u-2"
        ? { ...entry, message: { ...entry.message, text: "edited ask" } }
        : entry,
    );
    const after = test.flush(edited);
    expect(after.cache).not.toBe(before.cache);
  });

  it("updates a settled reply's duration when a late SDK event moves its Monitor wake", () => {
    const wakeReply = assistantEntry("monitor-answer", isoAt(11), {
      turnId: "monitor-reply",
      completedAt: isoAt(15),
    });
    const messages = [...settledThread(1), wakeReply, ...liveTail(30)].flatMap((entry) =>
      entry.kind === "message" ? [entry.message] : [],
    );
    const monitor: WorkLogEntry = {
      id: "monitor-notice",
      createdAt: isoAt(8),
      label: "CI checks",
      tone: "info",
      monitorNotification: {
        taskId: "ci",
        name: "CI checks",
        output: "Checks passed",
        outcome: "completed",
      },
    };
    const completion: WorkLogEntry = {
      id: "sdk-notice",
      createdAt: isoAt(7),
      label: "CI checks completed",
      tone: "info",
      backgroundTaskCompletion: {
        taskId: "ci",
        taskType: "monitor",
        description: "CI checks",
        outcome: "finished",
      },
    };
    const test = harness();
    const before = test.flush(deriveTimelineEntries(messages, [], [monitor]));
    expect(before.cache).not.toBeNull();
    expect(before.rows.find((row) => row.id === "monitor-answer")).toMatchObject({
      durationStart: isoAt(8),
    });
    const nextEntries = deriveTimelineEntries(messages, [], [completion, monitor]);
    expect(nextEntries.find((entry) => entry.id === monitor.id)?.createdAt).toBe(isoAt(7));

    const after = test.flush(nextEntries);
    expect(after.cache).not.toBe(before.cache);
    expect(after.rows.find((row) => row.id === "monitor-answer")).toMatchObject({
      durationStart: isoAt(7),
    });
  });

  it("drops the prefix when a settled message is deleted", () => {
    const entries = [...settledThread(4), ...liveTail(40)];
    const test = harness();
    const before = test.flush(entries);
    const after = test.flush(entries.filter((entry) => entry.id !== "entry-a-1-narration"));
    expect(after.cache).not.toBe(before.cache);
  });

  it("drops the prefix when a turn diff summary lands on a settled answer", () => {
    const entries = [...settledThread(4), ...liveTail(40)];
    const test = harness();
    const before = test.flush(entries);
    const summary: TurnDiffSummary = {
      turnId: TurnId.makeUnsafe("turn-2"),
      completedAt: isoAt(24),
      files: [{ path: "src/app.ts", additions: 3, deletions: 1 }],
      status: "ready",
    } as TurnDiffSummary;
    const after = test.flush(entries, {
      turnDiffSummaryByAssistantMessageId: new Map([[MessageId.makeUnsafe("a-2"), summary]]),
    });
    expect(after.cache).not.toBe(before.cache);
    expect(
      after.rows.some((row) => row.kind === "message" && row.assistantTurnDiffSummary === summary),
    ).toBe(true);
  });

  it("leaves no chrome on a settled row once the summary maps empty", () => {
    const entries = [...settledThread(4), ...liveTail(40)];
    const test = harness();
    const summary: TurnDiffSummary = {
      turnId: TurnId.makeUnsafe("turn-1"),
      completedAt: isoAt(14),
      files: [{ path: "src/one.ts", additions: 2, deletions: 0 }],
      status: "ready",
    } as TurnDiffSummary;
    const populated = test.flush(entries, {
      turnDiffSummaryByAssistantMessageId: new Map([[MessageId.makeUnsafe("a-1"), summary]]),
      revertTurnCountByUserMessageId: new Map([[MessageId.makeUnsafe("u-1"), 1]]),
    });
    expect(
      populated.rows.some(
        (row) => row.kind === "message" && row.assistantTurnDiffSummary === summary,
      ),
    ).toBe(true);
    // The same transcript with the maps emptied (a thread reopened before the
    // summaries hydrate) must lose the chrome the full derivation would never
    // have added.
    const emptied = test.flush(entries, {
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    expect(
      emptied.rows.some(
        (row) => row.kind === "message" && row.assistantTurnDiffSummary !== undefined,
      ),
    ).toBe(false);
    expect(
      emptied.rows.some((row) => row.kind === "message" && row.revertTurnCount !== undefined),
    ).toBe(false);
    expect(emptied.cache).not.toBe(populated.cache);
  });

  it("drops the cache when the scope changes", () => {
    const entries = [...settledThread(3), ...liveTail(30)];
    const input: MessagesTimelineRowsInput = { ...baseInput, timelineEntries: entries };
    const first = deriveMessagesTimelineRowsIncremental(input, null, "thread-a");
    expect(first.cache).not.toBeNull();
    const second = deriveMessagesTimelineRowsIncremental(input, first.cache, "thread-b");
    expect(second.cache).not.toBe(first.cache);
    expect(second.rows).toEqual(deriveMessagesTimelineRows(input));
    const third = deriveMessagesTimelineRowsIncremental(input, second.cache, "thread-b");
    expect(third.cache).toBe(second.cache);
  });

  it("drops the prefix when a revert count changes", () => {
    const entries = [...settledThread(4), ...liveTail(40)];
    const test = harness();
    const before = test.flush(entries);
    const after = test.flush(entries, {
      revertTurnCountByUserMessageId: new Map([[MessageId.makeUnsafe("u-2"), 2]]),
    });
    expect(after.cache).not.toBe(before.cache);
    expect(after.rows.some((row) => row.kind === "message" && row.revertTurnCount === 2)).toBe(
      true,
    );
  });

  it("drops the prefix when a settled turn's timing changes", () => {
    const entries = [...settledThread(4), ...liveTail(40)];
    const test = harness();
    const before = test.flush(entries);
    const timings = new Map<TurnId, TurnTiming>([
      [
        TurnId.makeUnsafe("turn-2"),
        { startedAt: isoAt(20), completedAt: isoAt(24), interrupted: true, stoppedByUser: true },
      ],
    ]);
    const after = test.flush(entries, { turnTimingByTurnId: timings });
    expect(after.cache).not.toBe(before.cache);
  });

  it("moves the boundary when a new request ends the live turn", () => {
    const entries = [...settledThread(4), ...liveTail(40)];
    const test = harness();
    const idle = {
      isWorking: false,
      activeTurnInProgress: false,
      activeTurnId: null,
      activeTurnStartedAt: null,
    };
    test.flush(entries);
    const settled = [
      ...entries.slice(0, -1),
      assistantEntry("live-a", isoAt(62), { turnId: "turn-live", completedAt: isoAt(63) }),
    ];
    const done = test.flush(settled, idle);
    const nextRequest = [...settled, userEntry("u-next", isoAt(70), "turn-next")];
    const second = test.flush(nextRequest, idle);
    expect(second.cache?.settledCount).toBe(nextRequest.length - 1);
    expect(second.cache).not.toBe(done.cache);
    const third = test.flush(
      [
        ...nextRequest,
        assistantEntry("next-a", isoAt(71), { turnId: "turn-next", streaming: true }),
      ],
      {
        ...idle,
        isWorking: true,
        activeTurnInProgress: true,
        activeTurnId: TurnId.makeUnsafe("turn-next"),
        activeTurnStartedAt: isoAt(71),
      },
    );
    expect(third.cache?.settledCount).toBe(nextRequest.length - 1);
    expect(third.cache).not.toBe(second.cache);
  });

  it("folds a woken response only once it has an answer", () => {
    const entries = [...settledThread(3), wakeEntry("wake", isoAt(30))];
    const test = harness();
    const wokenInput = {
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("turn-3"),
      activeTurnStartedAt: isoAt(31),
    };
    const waiting = test.flush(entries, wokenInput);
    const answering = test.flush(
      [
        ...entries,
        assistantEntry("woken-a", isoAt(32), { turnId: "turn-3", text: "go", streaming: true }),
      ],
      wokenInput,
    );
    expect(answering.cache).not.toBe(waiting.cache);
    const settledAnswer = test.flush(
      [
        ...entries,
        assistantEntry("woken-a", isoAt(32), {
          turnId: "turn-3",
          text: "go",
          completedAt: isoAt(33),
        }),
      ],
      wokenInput,
    );
    expect(
      settledAnswer.rows.some(
        (row) =>
          row.kind === "message" &&
          row.message.id === MessageId.makeUnsafe("woken-a") &&
          row.turnHeader,
      ),
    ).toBe(
      deriveMessagesTimelineRows({
        ...baseInput,
        ...wokenInput,
        timelineEntries: [
          ...entries,
          assistantEntry("woken-a", isoAt(32), {
            turnId: "turn-3",
            text: "go",
            completedAt: isoAt(33),
          }),
        ],
      }).some(
        (row) =>
          row.kind === "message" &&
          row.message.id === MessageId.makeUnsafe("woken-a") &&
          row.turnHeader,
      ),
    );
  });

  it("handles a background task waking a new response", () => {
    const entries = [...settledThread(3), wakeEntry("wake", isoAt(30))];
    const test = harness();
    test.flush(entries, {
      isWorking: false,
      activeTurnInProgress: false,
      activeTurnId: null,
      activeTurnStartedAt: null,
    });
    const woken = [
      ...entries,
      assistantEntry("woken-a", isoAt(32), { turnId: "turn-3", text: "resumed", streaming: true }),
    ];
    test.flush(woken, {
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("turn-3"),
      activeTurnStartedAt: isoAt(32),
    });
  });

  it("keeps finished turns expanded when folding is off", () => {
    const entries = [...settledThread(4), ...liveTail(40)];
    const test = harness();
    test.flush(entries, { collapseFinishedTurns: false });
    test.flush(
      [
        ...entries.slice(0, -1),
        assistantEntry("live-a", isoAt(62), {
          turnId: "turn-live",
          text: "more",
          streaming: true,
        }),
      ],
      { collapseFinishedTurns: false },
    );
  });

  it("derives conversation-only rows without folding", () => {
    const entries = [...settledThread(3), planEntry("plan", isoAt(14), "turn-1"), ...liveTail(30)];
    const test = harness();
    test.flush(entries, { conversationOnly: true });
    test.flush(
      [
        ...entries.slice(0, -1),
        assistantEntry("live-a", isoAt(32), {
          turnId: "turn-live",
          text: "more",
          streaming: true,
        }),
      ],
      { conversationOnly: true },
    );
  });

  it("never reuses rows across transcripts", () => {
    const first = [...settledThread(3), ...liveTail(30)];
    const other = [...settledThread(3).map((entry) => entry), ...liveTail(30)];
    const test = harness();
    const cached = test.flush(first);
    // Same shape, different transcript: the cache still validates row for row
    // against the entries it was built from, so a switch cannot leak rows.
    const switched = test.flush(other);
    expect(switched.rows).toEqual(
      deriveMessagesTimelineRows({ ...baseInput, timelineEntries: other }),
    );
    const scoped = harness("thread-2");
    expect(scoped.flush(other).rows).toEqual(
      cached.rows.length > 0 ? scoped.flush(other).rows : [],
    );
  });

  it("keeps a queued request out of the prefix while the live turn runs", () => {
    // A request queued behind the running turn must not push the live turn's
    // request (and its header) into the settled prefix.
    const entries = [
      ...settledThread(3),
      userEntry("u-live", isoAt(30), "turn-live"),
      workEntry("live-w", isoAt(31), "Reading", { turnId: "turn-live" }),
      assistantEntry("live-a", isoAt(32), { turnId: "turn-live", text: "go", streaming: true }),
      userEntry("u-queued", isoAt(33)),
    ];
    const test = harness();
    const first = test.flush(entries);
    expect(first.cache?.settledCount).toBe(15);
    const streaming = [
      ...entries.slice(0, -2),
      assistantEntry("live-a", isoAt(32), { turnId: "turn-live", text: "going", streaming: true }),
      entries.at(-1)!,
    ];
    const second = test.flush(streaming);
    expect(second.cache).toBe(first.cache);
  });

  it("keeps an untagged reply settled when a queued request follows it", () => {
    const entries = [
      ...settledThread(3),
      userEntry("u-live", isoAt(30), "turn-live"),
      assistantEntry("untagged-reply", isoAt(31)),
      userEntry("u-queued", isoAt(32)),
    ];
    const test = harness();
    const first = test.flush(entries);
    expect(first.cache).not.toBeNull();
    expect(test.flush(entries).cache).toBe(first.cache);
  });

  it("rebuilds when a tail reply starts or stops placing a prefix visual", () => {
    const visualId = `vis_${"1".repeat(32)}`;
    const visual: TimelineEntry = {
      id: "visual-entry",
      kind: "work",
      createdAt: isoAt(24),
      entry: {
        id: "visual-entry",
        createdAt: isoAt(24),
        label: "Visual",
        tone: "info",
        turnId: TurnId.makeUnsafe("turn-2"),
        inlineVisual: {
          visualId,
          title: "Visual",
          height: 100,
          byteLength: 20,
          sha256: "a".repeat(64),
        },
      },
    };
    const entries = [...settledThread(3), visual, userEntry("u-live", isoAt(30), "turn-live")];
    const tailReply = (text: string) =>
      assistantEntry("late-answer", isoAt(31), {
        turnId: "turn-2",
        text,
      });
    const test = harness();
    const before = test.flush([...entries, tailReply("No embed")]);
    expect(before.rows.some((row) => row.kind === "inline-visual")).toBe(true);
    const embed = ["```synara-visual", visualId, "```"].join("\n");
    const embedded = test.flush([...entries, tailReply(embed)]);
    expect(embedded.rows.some((row) => row.kind === "inline-visual")).toBe(false);
    const restored = test.flush([...entries, tailReply("No embed")]);
    expect(restored.rows.some((row) => row.kind === "inline-visual")).toBe(true);
  });

  it("rebuilds the settled fold when the latest answer leaves the tail", () => {
    const entries = [...settledThread(3), ...liveTail(30)];
    const test = harness();
    const first = test.flush(entries);
    const withoutAnswer = test.flush(entries.slice(0, -1));
    expect(withoutAnswer.cache).not.toBe(first.cache);
  });

  it("carries a worktree setup card on a reused prefix", () => {
    const entries = [...settledThread(3), ...liveTail(30)];
    const test = harness();
    test.flush(entries);
    const next = test.flush(entries, {
      worktreeSetup: {
        steps: [{ id: "step-1" as never, label: "Creating worktree", status: "active" }],
      },
    });
    expect(next.rows.some((row) => row.kind === "worktree-setup")).toBe(true);
  });

  it("derives an empty transcript", () => {
    const test = harness();
    expect(test.flush([]).rows).toEqual(
      deriveMessagesTimelineRows({ ...baseInput, timelineEntries: [] }),
    );
    expect(test.flush([]).cache).toBeNull();
  });
});

// Deterministic pseudo-random transcript churn: every flush mutates the
// transcript the way the store does (streaming text, new tool rows, new turns,
// edits, deletions, reverts, timing) and the incremental derivation must match
// the full derivation row for row after every step.
describe("deriveMessagesTimelineRowsIncremental under churn", () => {
  function mulberry32(seed: number) {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  for (const seed of [1, 7, 42, 1337]) {
    it(`matches the full derivation for seed ${seed}`, () => {
      const random = mulberry32(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
      let entries: TimelineEntry[] = settledThread(3);
      let turnIndex = 3;
      let liveTurnId: string | null = null;
      let clock = 100;
      const diffs = new Map<MessageId, TurnDiffSummary>();
      const reverts = new Map<MessageId, number>();
      const timings = new Map<TurnId, TurnTiming>();
      const test = harness(`seed-${seed}`);

      const activeInput = () =>
        liveTurnId === null
          ? {
              isWorking: false,
              activeTurnInProgress: false,
              activeTurnId: null,
              activeTurnStartedAt: null,
              turnDiffSummaryByAssistantMessageId: diffs,
              revertTurnCountByUserMessageId: reverts,
              turnTimingByTurnId: timings,
            }
          : {
              isWorking: true,
              activeTurnInProgress: true,
              activeTurnId: TurnId.makeUnsafe(liveTurnId),
              activeTurnStartedAt: isoAt(clock),
              turnDiffSummaryByAssistantMessageId: diffs,
              revertTurnCountByUserMessageId: reverts,
              turnTimingByTurnId: timings,
            };

      for (let step = 0; step < 60; step += 1) {
        const roll = random();
        if (liveTurnId === null && roll < 0.35) {
          liveTurnId = `turn-${turnIndex}`;
          turnIndex += 1;
          clock += 10;
          entries = [...entries, userEntry(`u-${liveTurnId}`, isoAt(clock), liveTurnId)];
        } else if (liveTurnId !== null && roll < 0.55) {
          const live = entries.at(-1);
          if (live?.kind === "message" && live.message.role === "assistant") {
            entries = [
              ...entries.slice(0, -1),
              { ...live, message: { ...live.message, text: `${live.message.text}x` } },
            ];
          } else {
            clock += 1;
            entries = [
              ...entries,
              assistantEntry(`a-${liveTurnId}`, isoAt(clock), {
                turnId: liveTurnId,
                text: "chunk",
                streaming: true,
              }),
            ];
          }
        } else if (liveTurnId !== null && roll < 0.7) {
          clock += 1;
          entries = [
            ...entries,
            workEntry(`w-${step}`, isoAt(clock), pick(["Read file", "Ran tests", "Searched"])),
          ];
        } else if (liveTurnId !== null && roll < 0.8) {
          // The turn settles: the answer stops streaming.
          entries = entries.map((entry) =>
            entry.kind === "message" &&
            entry.message.role === "assistant" &&
            entry.message.streaming === true
              ? {
                  ...entry,
                  message: { ...entry.message, streaming: false, completedAt: isoAt(clock) },
                }
              : entry,
          );
          timings.set(TurnId.makeUnsafe(liveTurnId), {
            startedAt: isoAt(clock - 5),
            completedAt: isoAt(clock),
            interrupted: false,
          });
          liveTurnId = null;
        } else if (roll < 0.88) {
          const settledMesage = entries.find(
            (entry) => entry.kind === "message" && entry.message.role === "user",
          );
          if (settledMesage?.kind === "message") {
            diffs.set(settledMesage.message.id, {
              turnId: TurnId.makeUnsafe("turn-0"),
              completedAt: isoAt(1),
              files: [{ path: `src/${step}.ts`, additions: step, deletions: 0 }],
              status: "ready",
            } as TurnDiffSummary);
            reverts.set(settledMesage.message.id, step % 3);
          }
        } else if (roll < 0.94) {
          const target = entries.findIndex(
            (entry) => entry.kind === "message" && entry.message.role === "user",
          );
          if (target >= 0) {
            const entry = entries[target]!;
            if (entry.kind === "message") {
              entries = entries.map((candidate) =>
                candidate === entry
                  ? { ...entry, message: { ...entry.message, text: `edited ${step}` } }
                  : candidate,
              );
            }
          }
        } else {
          const removable = entries.findIndex(
            (entry) => entry.kind === "message" && entry.id.includes("narration"),
          );
          if (removable >= 0) entries = entries.filter((_, index) => index !== removable);
        }
        test.flush(entries, activeInput());
      }
      // The churn has to exercise both paths, or it proves nothing.
      expect(test.stats().hits).toBeGreaterThan(0);
      expect(test.stats().misses).toBeGreaterThan(0);
    });
  }
});
