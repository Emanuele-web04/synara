import { MessageId, OrchestrationProposedPlanId, TurnId } from "@synara/contracts";
import { describe, expect, it } from "vitest";
import type { TurnDiffSummary } from "~/types";
import {
  deriveMessagesTimelineRows,
  deriveMessagesTimelineRowsIncremental,
  type MessagesTimelineRow,
  type MessagesTimelineRowsCache,
  type MessagesTimelineRowsInput,
  type TurnTiming,
} from "./MessagesTimeline.logic";
import { deriveTimelineEntries, type TimelineEntry, type WorkLogEntry } from "~/workLog";
type MessageEntry = Extract<TimelineEntry, { kind: "message" }>;
const isoAt = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
const isMessageEntry = (entry: TimelineEntry | undefined): entry is MessageEntry =>
  entry?.kind === "message";
const isUserMessage = (entry: TimelineEntry | undefined): entry is MessageEntry =>
  isMessageEntry(entry) && entry.message.role === "user";
const isAssistantMessage = (entry: TimelineEntry | undefined): entry is MessageEntry =>
  isMessageEntry(entry) && entry.message.role === "assistant";
const isMessageRow = (
  row: MessagesTimelineRow,
): row is Extract<MessagesTimelineRow, { kind: "message" }> => row.kind === "message";
const messageEntry = (
  id: string,
  createdAt: string,
  role: "user" | "assistant",
  opts: { text?: string; streaming?: boolean; turnId?: string; completedAt?: string } = {},
): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "message",
  createdAt,
  message: {
    id: MessageId.makeUnsafe(id),
    role,
    text: opts.text ?? (role === "user" ? "ask" : "reply"),
    createdAt,
    streaming: opts.streaming ?? false,
    ...(opts.turnId ? { turnId: TurnId.makeUnsafe(opts.turnId) } : {}),
    ...(opts.completedAt ? { completedAt: opts.completedAt } : {}),
  } as TimelineEntry extends { message: infer M } ? M : never,
});
const userEntry = (id: string, createdAt: string, turnId?: string): TimelineEntry =>
  messageEntry(id, createdAt, "user", turnId === undefined ? {} : { turnId });
const assistantEntry = (
  id: string,
  createdAt: string,
  opts: { turnId?: string; text?: string; streaming?: boolean; completedAt?: string } = {},
): TimelineEntry => messageEntry(id, createdAt, "assistant", opts);
const workLog = (
  id: string,
  createdAt: string,
  label: string,
  extra: Omit<Partial<WorkLogEntry>, "id" | "createdAt" | "label" | "tone"> & {
    tone?: WorkLogEntry["tone"];
  } = {},
): WorkLogEntry => ({ id, createdAt, label, ...extra, tone: extra.tone ?? "tool" });
const workEntry = (
  id: string,
  createdAt: string,
  label: string,
  extra: {
    tone?: WorkLogEntry["tone"];
    turnId?: string;
    backgroundTaskCompletion?: WorkLogEntry["backgroundTaskCompletion"];
  } = {},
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
    ...(extra.backgroundTaskCompletion
      ? { backgroundTaskCompletion: extra.backgroundTaskCompletion }
      : {}),
  },
});
const wakeEntry = (id: string, createdAt: string): TimelineEntry =>
  workEntry(id, createdAt, "Background task finished", {
    tone: "info",
    backgroundTaskCompletion: {
      taskId: "task-1",
      taskType: "scan",
      description: "scan repo",
      outcome: "finished",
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
const settledThread = (turns: number): TimelineEntry[] =>
  Array.from({ length: turns }, (_, index) => settledTurn(index, index * 10)).flat();
/** A live turn appended after `settledThread`: request, work, streaming answer. */
const liveTail = (seconds: number, text = "partial"): TimelineEntry[] => [
  userEntry("live-u", isoAt(seconds), "turn-live"),
  workEntry("live-w", isoAt(seconds + 1), "Reading", { turnId: "turn-live" }),
  assistantEntry("live-a", isoAt(seconds + 2), { turnId: "turn-live", text, streaming: true }),
];
const transcript = (turns = 4, seconds = 40): TimelineEntry[] => [
  ...settledThread(turns),
  ...liveTail(seconds),
];
const streamingReply = (createdAt: string, text: string): TimelineEntry =>
  assistantEntry("live-a", createdAt, { turnId: "turn-live", text, streaming: true });
const replaceTail = (entries: TimelineEntry[], reply: TimelineEntry): TimelineEntry[] => [
  ...entries.slice(0, -1),
  reply,
];
const updateEntry = (
  entries: TimelineEntry[],
  id: string,
  update: (entry: TimelineEntry) => TimelineEntry,
): TimelineEntry[] => entries.map((entry) => (entry.id === id ? update(entry) : entry));
const editMessageText = (entries: TimelineEntry[], id: string, text: string): TimelineEntry[] =>
  updateEntry(entries, id, (entry) =>
    isMessageEntry(entry) ? { ...entry, message: { ...entry.message, text } } : entry,
  );
const editWorkLabel = (entries: TimelineEntry[], id: string, label: string): TimelineEntry[] =>
  updateEntry(entries, id, (entry) =>
    isMessageEntry(entry) || entry.kind !== "work"
      ? entry
      : { ...entry, entry: { ...entry.entry, label } },
  );
const expectRow = (rows: MessagesTimelineRow[], predicate: (row: MessagesTimelineRow) => boolean) =>
  expect(rows.some(predicate)).toBe(true);
const expectNoRow = (
  rows: MessagesTimelineRow[],
  predicate: (row: MessagesTimelineRow) => boolean,
) => expect(rows.some(predicate)).toBe(false);
const hasWorkLabel = (rows: MessagesTimelineRow[], label: string): boolean =>
  rows.some((row) =>
    row.kind === "work"
      ? row.groupedEntries.some((entry) => entry.label === label)
      : isMessageRow(row) &&
        row.collapsedTurnItems?.some((item) => item.kind === "work" && item.entry.label === label),
  );
const hasTurnHeader = (rows: MessagesTimelineRow[], id: string): boolean =>
  rows.some(
    (row) => isMessageRow(row) && row.message.id === MessageId.makeUnsafe(id) && row.turnHeader,
  );
const expectDuration = (rows: MessagesTimelineRow[], id: string, at: string) =>
  expect(rows.find((row) => row.id === id)).toMatchObject({ durationStart: at });
const turnDiff = (
  turnId: string,
  completedAt: string,
  files: Array<{ path: string; additions: number; deletions: number }>,
): TurnDiffSummary =>
  ({ turnId: TurnId.makeUnsafe(turnId), completedAt, files, status: "ready" }) as TurnDiffSummary;
const idleInput = {
  isWorking: false,
  activeTurnInProgress: false,
  activeTurnId: null,
  activeTurnStartedAt: null,
};
const workingInput = (turnId: string, startedAt: string) => ({
  isWorking: true,
  activeTurnInProgress: true,
  activeTurnId: TurnId.makeUnsafe(turnId),
  activeTurnStartedAt: startedAt,
});
const baseInput: Omit<MessagesTimelineRowsInput, "timelineEntries"> = {
  ...workingInput("turn-live", isoAt(22)),
  worktreeSetup: null,
  worktreeSetupOpen: false,
  collapseFinishedTurns: true,
  turnDiffSummaryByAssistantMessageId: new Map(),
  revertTurnCountByUserMessageId: new Map(),
};
type InputOverrides = Partial<Omit<MessagesTimelineRowsInput, "timelineEntries">>;
const withDiff = (id: string, summary: TurnDiffSummary): InputOverrides => ({
  turnDiffSummaryByAssistantMessageId: new Map([[MessageId.makeUnsafe(id), summary]]),
});
const withRevert = (id: string, count: number): InputOverrides => ({
  revertTurnCountByUserMessageId: new Map([[MessageId.makeUnsafe(id), count]]),
});
const withTiming = (id: string, timing: TurnTiming): InputOverrides => ({
  turnTimingByTurnId: new Map([[TurnId.makeUnsafe(id), timing]]),
});
const referenceRows = (entries: TimelineEntry[], overrides: InputOverrides = {}) =>
  deriveMessagesTimelineRows({ ...baseInput, ...overrides, timelineEntries: entries });
/**
 * Feeds one transcript through the incremental derivation, asserting at every
 * flush that it reproduces the full derivation row for row.
 */
function harness(scopeKey = "thread-1") {
  let cache: MessagesTimelineRowsCache | null = null;
  let hits = 0;
  let misses = 0;
  const flush = (entries: TimelineEntry[], overrides: InputOverrides = {}) => {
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
  };
  return { flush, cache: () => cache, stats: () => ({ hits, misses }) };
}
function settledHarness(turns = 4, seconds = 40) {
  const entries = transcript(turns, seconds);
  const test = harness();
  return { entries, test, before: test.flush(entries) };
}
type PrefixInvalidation = {
  name: string;
  mutate?: (entries: TimelineEntry[]) => TimelineEntry[];
  overrides?: InputOverrides;
  verify?: (rows: MessagesTimelineRow[]) => void;
};
describe("deriveMessagesTimelineRowsIncremental", () => {
  it("reuses the settled prefix while the live answer streams", () => {
    const entries = [...settledThread(6), ...liveTail(60)];
    const test = harness();
    const first = test.flush(entries);
    expect(first.cache).not.toBeNull();
    for (let chunk = 1; chunk <= 5; chunk += 1) {
      const next = test.flush(replaceTail(entries, streamingReply(isoAt(62), `partial ${chunk}`)));
      expect(next.cache).toBe(first.cache);
      expect(test.stats().hits).toBe(chunk);
      expect(next.cache?.rows).toBe(first.cache?.rows);
      expect(next.rows.slice(0, first.cache!.rows.length)).toEqual(first.cache!.rows);
      expectRow(next.rows, (row) => isMessageRow(row) && row.message.text === `partial ${chunk}`);
    }
  });
  const summaryOnA2 = turnDiff("turn-2", isoAt(24), [
    { path: "src/app.ts", additions: 3, deletions: 1 },
  ]);
  const prefixInvalidations: PrefixInvalidation[] = [
    {
      name: "keeps a settled row a tool event mutates after it settled",
      mutate: (entries) => editWorkLabel(entries, "entry-w-1-a", "Inspected 12 files"),
      verify: (rows) => expect(hasWorkLabel(rows, "Inspected 12 files")).toBe(true),
    },
    {
      name: "drops the prefix when a settled message is edited",
      mutate: (entries) => editMessageText(entries, "entry-u-2", "edited ask"),
    },
    {
      name: "drops the prefix when a settled message is deleted",
      mutate: (entries) => entries.filter((entry) => entry.id !== "entry-a-1-narration"),
    },
    {
      name: "drops the prefix when a turn diff summary lands on a settled answer",
      overrides: withDiff("a-2", summaryOnA2),
      verify: (rows) =>
        expectRow(rows, (row) => isMessageRow(row) && row.assistantTurnDiffSummary === summaryOnA2),
    },
    {
      name: "drops the prefix when a revert count changes",
      overrides: withRevert("u-2", 2),
      verify: (rows) => expectRow(rows, (row) => isMessageRow(row) && row.revertTurnCount === 2),
    },
    {
      name: "drops the prefix when a settled turn's timing changes",
      overrides: withTiming("turn-2", {
        startedAt: isoAt(20),
        completedAt: isoAt(24),
        interrupted: true,
        stoppedByUser: true,
      }),
    },
  ];
  for (const { name, mutate, overrides, verify } of prefixInvalidations) {
    it(name, () => {
      const { entries, test, before } = settledHarness();
      const after = test.flush(mutate ? mutate(entries) : entries, overrides);
      expect(after.cache).not.toBe(before.cache);
      verify?.(after.rows);
    });
  }
  it("updates a settled reply's duration when a late SDK event moves its Monitor wake", () => {
    const wakeReply = assistantEntry("monitor-answer", isoAt(11), {
      turnId: "monitor-reply",
      completedAt: isoAt(15),
    });
    const messages = [...settledThread(1), wakeReply, ...liveTail(30)].flatMap((entry) =>
      entry.kind === "message" ? [entry.message] : [],
    );
    const monitor = workLog("monitor-notice", isoAt(8), "CI checks", {
      tone: "info",
      monitorNotification: {
        taskId: "ci",
        name: "CI checks",
        output: "Checks passed",
        outcome: "completed",
      },
    });
    const completion = workLog("sdk-notice", isoAt(7), "CI checks completed", {
      tone: "info",
      backgroundTaskCompletion: {
        taskId: "ci",
        taskType: "monitor",
        description: "CI checks",
        outcome: "finished",
      },
    });
    const test = harness();
    const before = test.flush(deriveTimelineEntries(messages, [], [monitor]));
    expect(before.cache).not.toBeNull();
    expectDuration(before.rows, "monitor-answer", isoAt(8));
    const nextEntries = deriveTimelineEntries(messages, [], [completion, monitor]);
    expect(nextEntries.find((entry) => entry.id === monitor.id)?.createdAt).toBe(isoAt(7));
    const after = test.flush(nextEntries);
    expect(after.cache).not.toBe(before.cache);
    expectDuration(after.rows, "monitor-answer", isoAt(7));
  });
  it("leaves no chrome on a settled row once the summary maps empty", () => {
    const entries = transcript();
    const test = harness();
    const summary = turnDiff("turn-1", isoAt(14), [
      { path: "src/one.ts", additions: 2, deletions: 0 },
    ]);
    const populated = test.flush(entries, {
      ...withDiff("a-1", summary),
      ...withRevert("u-1", 1),
    });
    expectRow(
      populated.rows,
      (row) => isMessageRow(row) && row.assistantTurnDiffSummary === summary,
    );
    const emptied = test.flush(entries);
    expectNoRow(
      emptied.rows,
      (row) => isMessageRow(row) && row.assistantTurnDiffSummary !== undefined,
    );
    expectNoRow(emptied.rows, (row) => isMessageRow(row) && row.revertTurnCount !== undefined);
    expect(emptied.cache).not.toBe(populated.cache);
  });
  it("drops the cache when the scope changes", () => {
    const input: MessagesTimelineRowsInput = { ...baseInput, timelineEntries: transcript(3, 30) };
    const first = deriveMessagesTimelineRowsIncremental(input, null, "thread-a");
    expect(first.cache).not.toBeNull();
    const second = deriveMessagesTimelineRowsIncremental(input, first.cache, "thread-b");
    expect(second.cache).not.toBe(first.cache);
    expect(second.rows).toEqual(deriveMessagesTimelineRows(input));
    const third = deriveMessagesTimelineRowsIncremental(input, second.cache, "thread-b");
    expect(third.cache).toBe(second.cache);
  });
  it("moves the boundary when a new request ends the live turn", () => {
    const entries = transcript();
    const test = harness();
    test.flush(entries);
    const settled = replaceTail(
      entries,
      assistantEntry("live-a", isoAt(62), { turnId: "turn-live", completedAt: isoAt(63) }),
    );
    const done = test.flush(settled, idleInput);
    const nextRequest = [...settled, userEntry("u-next", isoAt(70), "turn-next")];
    const second = test.flush(nextRequest, idleInput);
    expect(second.cache?.settledCount).toBe(nextRequest.length - 1);
    expect(second.cache).not.toBe(done.cache);
    const third = test.flush(
      [
        ...nextRequest,
        assistantEntry("next-a", isoAt(71), { turnId: "turn-next", streaming: true }),
      ],
      workingInput("turn-next", isoAt(71)),
    );
    expect(third.cache?.settledCount).toBe(nextRequest.length - 1);
    expect(third.cache).not.toBe(second.cache);
  });
  it("folds a woken response only once it has an answer", () => {
    const entries = [...settledThread(3), wakeEntry("wake", isoAt(30))];
    const test = harness();
    const wokenInput = workingInput("turn-3", isoAt(31));
    const waiting = test.flush(entries, wokenInput);
    const answering = test.flush(
      [
        ...entries,
        assistantEntry("woken-a", isoAt(32), { turnId: "turn-3", text: "go", streaming: true }),
      ],
      wokenInput,
    );
    expect(answering.cache).not.toBe(waiting.cache);
    const settledAnswerEntries = [
      ...entries,
      assistantEntry("woken-a", isoAt(32), {
        turnId: "turn-3",
        text: "go",
        completedAt: isoAt(33),
      }),
    ];
    const settledAnswer = test.flush(settledAnswerEntries, wokenInput);
    expect(hasTurnHeader(settledAnswer.rows, "woken-a")).toBe(
      hasTurnHeader(referenceRows(settledAnswerEntries, wokenInput), "woken-a"),
    );
  });
  it("handles a background task waking a new response", () => {
    const entries = [...settledThread(3), wakeEntry("wake", isoAt(30))];
    const test = harness();
    test.flush(entries, idleInput);
    test.flush(
      [
        ...entries,
        assistantEntry("woken-a", isoAt(32), {
          turnId: "turn-3",
          text: "resumed",
          streaming: true,
        }),
      ],
      workingInput("turn-3", isoAt(32)),
    );
  });
  const foldCases: Array<[string, TimelineEntry[], InputOverrides, string]> = [
    [
      "keeps finished turns expanded when folding is off",
      transcript(4, 40),
      { collapseFinishedTurns: false },
      isoAt(62),
    ],
    [
      "derives conversation-only rows without folding",
      [...settledThread(3), planEntry("plan", isoAt(14), "turn-1"), ...liveTail(30)],
      { conversationOnly: true },
      isoAt(32),
    ],
  ];
  for (const [name, entries, overrides, replyAt] of foldCases) {
    it(name, () => {
      const test = harness();
      test.flush(entries, overrides);
      test.flush(replaceTail(entries, streamingReply(replyAt, "more")), overrides);
    });
  }
  it("never reuses rows across transcripts", () => {
    const first = transcript(3, 30);
    const other = transcript(3, 30);
    const test = harness();
    const cached = test.flush(first);
    expect(test.flush(other).rows).toEqual(referenceRows(other));
    const scoped = harness("thread-2");
    expect(scoped.flush(other).rows).toEqual(
      cached.rows.length > 0 ? scoped.flush(other).rows : [],
    );
  });
  it("keeps a queued request out of the prefix while the live turn runs", () => {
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
    const second = test.flush([
      ...entries.slice(0, -2),
      assistantEntry("live-a", isoAt(32), { turnId: "turn-live", text: "going", streaming: true }),
      entries.at(-1)!,
    ]);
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
      entry: workLog("visual-entry", isoAt(24), "Visual", {
        tone: "info",
        turnId: TurnId.makeUnsafe("turn-2"),
        inlineVisual: {
          visualId,
          title: "Visual",
          height: 100,
          byteLength: 20,
          sha256: "a".repeat(64),
        },
      }),
    };
    const entries = [...settledThread(3), visual, userEntry("u-live", isoAt(30), "turn-live")];
    const tailReply = (text: string) =>
      assistantEntry("late-answer", isoAt(31), { turnId: "turn-2", text });
    const isVisual = (row: MessagesTimelineRow) => row.kind === "inline-visual";
    const test = harness();
    expectRow(test.flush([...entries, tailReply("No embed")]).rows, isVisual);
    const embed = ["```synara-visual", visualId, "```"].join("\n");
    expectNoRow(test.flush([...entries, tailReply(embed)]).rows, isVisual);
    expectRow(test.flush([...entries, tailReply("No embed")]).rows, isVisual);
  });
  it("rebuilds the settled fold when the latest answer leaves the tail", () => {
    const entries = transcript(3, 30);
    const test = harness();
    const first = test.flush(entries);
    expect(test.flush(entries.slice(0, -1)).cache).not.toBe(first.cache);
  });
  it("carries a worktree setup card on a reused prefix", () => {
    const entries = transcript(3, 30);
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
    expect(test.flush([]).rows).toEqual(referenceRows([]));
    expect(test.flush([]).cache).toBeNull();
  });
});
// Deterministic churn: every flush must match the full derivation row for row.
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
      const maps = {
        turnDiffSummaryByAssistantMessageId: diffs,
        revertTurnCountByUserMessageId: reverts,
        turnTimingByTurnId: timings,
      };
      const test = harness(`seed-${seed}`);
      const activeInput = () =>
        liveTurnId === null
          ? { ...idleInput, ...maps }
          : { ...workingInput(liveTurnId, isoAt(clock)), ...maps };
      for (let step = 0; step < 60; step += 1) {
        const roll = random();
        if (liveTurnId === null && roll < 0.35) {
          liveTurnId = `turn-${turnIndex}`;
          turnIndex += 1;
          clock += 10;
          entries = [...entries, userEntry(`u-${liveTurnId}`, isoAt(clock), liveTurnId)];
        } else if (liveTurnId !== null && roll < 0.55) {
          const live = entries.at(-1);
          if (isAssistantMessage(live)) {
            entries = replaceTail(entries, {
              ...live,
              message: { ...live.message, text: `${live.message.text}x` },
            });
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
          entries = entries.map((entry) =>
            isAssistantMessage(entry) && entry.message.streaming === true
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
          const settledMessage = entries.find(isUserMessage);
          if (settledMessage) {
            diffs.set(
              settledMessage.message.id,
              turnDiff("turn-0", isoAt(1), [
                { path: `src/${step}.ts`, additions: step, deletions: 0 },
              ]),
            );
            reverts.set(settledMessage.message.id, step % 3);
          }
        } else if (roll < 0.94) {
          const target = entries.find(isUserMessage);
          if (target) entries = editMessageText(entries, target.id, `edited ${step}`);
        } else {
          const removable = entries.findIndex(
            (entry) => isMessageEntry(entry) && entry.id.includes("narration"),
          );
          if (removable >= 0) entries = entries.filter((_, index) => index !== removable);
        }
        test.flush(entries, activeInput());
      }
      expect(test.stats().hits).toBeGreaterThan(0);
      expect(test.stats().misses).toBeGreaterThan(0);
    });
  }
});
describe("deriveMessagesTimelineRowsIncremental steered turns", () => {
  // A native steer is a user message inside the turn it steers.
  const steerEntry = (id: string, createdAt: string, turnId: string): TimelineEntry => {
    const entry = userEntry(id, createdAt, turnId);
    return isMessageEntry(entry)
      ? { ...entry, message: { ...entry.message, startsNewTurn: false, dispatchMode: "steer" } }
      : entry;
  };
  const steeredTurn = (
    steer: TimelineEntry = steerEntry("steer-u", isoAt(26), "turn-x"),
  ): TimelineEntry[] => [
    ...settledThread(2),
    userEntry("x-u", isoAt(20), "turn-x"),
    workEntry("x-w-a", isoAt(21), "Inspected files", { turnId: "turn-x" }),
    assistantEntry("x-a", isoAt(22), { turnId: "turn-x", completedAt: isoAt(23) }),
    steer,
    workEntry("x-w-b", isoAt(27), "Ran tests", { turnId: "turn-x" }),
  ];

  it("keeps a stopped steered turn in one range so no stop marker appears on a cache hit", () => {
    const entries = steeredTurn();
    const overrides: InputOverrides = {
      ...idleInput,
      ...withTiming("turn-x", {
        startedAt: isoAt(20),
        completedAt: isoAt(28),
        interrupted: true,
        stoppedByUser: true,
      }),
    };
    const test = harness();
    const first = test.flush(entries, overrides);
    const second = test.flush([...entries], overrides);
    expect(test.stats()).toEqual({ hits: 1, misses: 1 });
    expect(second.cache?.settledCount).toBe(settledThread(2).length);
    expect(second.rows).toEqual(first.rows);
  });

  // Real steers are unbound; one saved before `startsNewTurn` existed has only its dispatch mode.
  const unboundSteers: Array<[string, Record<string, unknown>]> = [
    ["an unbound steer", { startsNewTurn: false, dispatchMode: "steer" }],
    ["a steer saved before startsNewTurn existed", { dispatchMode: "steer" }],
  ];
  for (const [name, steerFields] of unboundSteers) {
    it(`keeps a stopped turn in one range across ${name}`, () => {
      const steer = userEntry("steer-u", isoAt(26));
      const entries = steeredTurn(
        isMessageEntry(steer) ? { ...steer, message: { ...steer.message, ...steerFields } } : steer,
      );
      const overrides: InputOverrides = {
        ...idleInput,
        ...withTiming("turn-x", {
          startedAt: isoAt(20),
          completedAt: isoAt(28),
          interrupted: true,
          stoppedByUser: true,
        }),
      };
      const test = harness();
      test.flush(entries, overrides);
      const second = test.flush([...entries], overrides);
      expect(test.stats()).toEqual({ hits: 1, misses: 1 });
      expect(second.cache?.settledCount).toBe(settledThread(2).length);
    });
  }

  it("keeps the live steered turn's opening request in the tail", () => {
    const entries = [
      ...steeredTurn(),
      assistantEntry("x-live", isoAt(28), { turnId: "turn-x", text: "partial", streaming: true }),
    ];
    const overrides: InputOverrides = workingInput("turn-x", isoAt(20));
    const test = harness();
    test.flush(entries, overrides);
    const next = test.flush(
      replaceTail(
        entries,
        assistantEntry("x-live", isoAt(28), {
          turnId: "turn-x",
          text: "partial 2",
          streaming: true,
        }),
      ),
      overrides,
    );
    expect(test.stats()).toEqual({ hits: 1, misses: 1 });
    expect(next.cache?.settledCount).toBe(settledThread(2).length);
  });
});
