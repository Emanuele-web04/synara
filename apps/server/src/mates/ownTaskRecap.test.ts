import { describe, expect, it } from "vitest";

import { MATE_REPORT_MESSAGE_PREFIX } from "@synara/contracts";

import {
  evaluateOwnTaskRecap,
  OWN_RECAP_FALLBACK_MESSAGE_PREFIX,
  ownRecapFallbackMessageId,
  type OwnRecapItem,
  type OwnRecapMessage,
  type OwnRecapTurn,
  ownRecapMessageId,
  ownRecapSourceMessageId,
  OWN_RECAP_MESSAGE_PREFIX,
} from "./ownTaskRecap.ts";

const T0 = Date.parse("2026-12-10T10:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1_000).toISOString();

const item = (overrides: Partial<OwnRecapItem> = {}): OwnRecapItem => ({
  id: "task-a",
  title: "Fix the picker",
  state: "idle",
  delegationTurnId: "turn-user",
  updatedAt: at(100),
  sourceMessageId: "message-user",
  ...overrides,
});

const turn = (overrides: Partial<OwnRecapTurn> = {}): OwnRecapTurn => ({
  turnId: "turn-user",
  pendingMessageId: "message-user",
  state: "completed",
  requestedAt: at(0),
  ...overrides,
});

const reply = (overrides: Partial<OwnRecapMessage> = {}): OwnRecapMessage => ({
  role: "assistant",
  text: "Started a task for the fix; I'll report here when it ends.",
  turnId: "turn-user",
  createdAt: at(5),
  ...overrides,
});

const evaluate = (input: {
  items?: readonly OwnRecapItem[];
  turns?: readonly OwnRecapTurn[];
  messages?: readonly OwnRecapMessage[];
  delegatedTurnIds?: ReadonlySet<string>;
  recapMode?: "request" | "task";
  sessionActiveTurnId?: string | null;
  nowSeconds?: number;
}) =>
  evaluateOwnTaskRecap({
    items: input.items ?? [item()],
    turns: input.turns ?? [turn()],
    messages: input.messages ?? [reply()],
    delegatedTurnIds: input.delegatedTurnIds ?? new Set(),
    recapMode: input.recapMode ?? "request",
    sessionActiveTurnId: input.sessionActiveTurnId ?? null,
    nowMs: T0 + (input.nowSeconds ?? 200) * 1_000,
  });

describe("evaluateOwnTaskRecap", () => {
  it("owes the user a word once a task ended after the mate last spoke, after the grace", () => {
    const [group] = evaluate({});
    expect(group).toMatchObject({
      sourceMessageId: "message-user",
      spoken: false,
      mustSpeak: true,
      attempt: 0,
      due: true,
    });
    expect(group!.ended.map((entry) => entry.id)).toEqual(["task-a"]);
    expect(group!.nextMessageId).toBe(
      ownRecapMessageId({ sourceMessageId: "message-user", endedIds: ["task-a"], attempt: 0 }),
    );
  });

  it("waits out the grace so the Hub's own wake goes first", () => {
    expect(evaluate({ nowSeconds: 130 })[0]).toMatchObject({ mustSpeak: true, due: false });
  });

  it("counts a visible reply from the Hub wake after the task ended as spoken", () => {
    const wake = turn({
      turnId: "turn-wake",
      pendingMessageId: "message-wake",
      requestedAt: at(110),
      hubWake: true,
    });
    const groups = evaluate({
      turns: [turn(), wake],
      messages: [
        reply(),
        reply({ turnId: "turn-wake", text: "Fix is in: PR #12.", createdAt: at(120) }),
      ],
    });
    expect(groups[0]).toMatchObject({ spoken: true, mustSpeak: false, due: false });
  });

  it("keeps the recap owed through unrelated replies and distinguishes similar URLs", () => {
    const outcomeLink = "https://github.com/acme/app/pull/12";
    const chat = turn({
      turnId: "turn-chat",
      pendingMessageId: "message-chat",
      requestedAt: at(110),
    });
    const evaluateReply = (text: string) =>
      evaluate({
        items: [item({ outcomeLinks: [outcomeLink] })],
        turns: [turn(), chat],
        messages: [reply({ turnId: "turn-chat", text, createdAt: at(120) })],
      })[0];
    expect(evaluateReply("It's Tuesday.")).toMatchObject({ spoken: false, due: true });
    expect(evaluateReply(`The other fix is in ${outcomeLink}3.`)).toMatchObject({ spoken: false });
    expect(evaluateReply(`The picker fix is in [PR #12](${outcomeLink}).`)).toMatchObject({
      spoken: true,
      due: false,
    });
  });

  it("does not count a SILENT wake, or a reply from a turn that started before the task ended", () => {
    const wake = turn({
      turnId: "turn-wake",
      pendingMessageId: "message-wake",
      requestedAt: at(110),
    });
    const chat = turn({
      turnId: "turn-chat",
      pendingMessageId: "message-chat",
      requestedAt: at(90),
    });
    const [group] = evaluate({
      turns: [turn(), chat, wake],
      messages: [
        reply(),
        reply({ turnId: "turn-chat", text: "Sure, it's on main.", createdAt: at(105) }),
        reply({ turnId: "turn-wake", text: "SILENT", createdAt: at(120) }),
      ],
    });
    expect(group).toMatchObject({ spoken: false, mustSpeak: true, due: true });
  });

  it("does not count a SILENT reply with trailing punctuation, which the transcript hides", () => {
    const wake = turn({
      turnId: "turn-wake",
      pendingMessageId: "message-wake",
      requestedAt: at(110),
    });
    for (const text of ["SILENT.", "silent!", " Silent… "]) {
      const [group] = evaluate({
        turns: [turn(), wake],
        messages: [reply(), reply({ turnId: "turn-wake", text, createdAt: at(120) })],
      });
      expect(group).toMatchObject({ spoken: false, mustSpeak: true, due: true });
    }
  });

  it("lets the mate stay silent while another task of the request still runs, unless one failed", () => {
    const running = item({
      id: "task-b",
      title: "Write tests",
      state: "working",
      updatedAt: at(50),
    });
    expect(evaluate({ items: [item(), running] })[0]).toMatchObject({
      mustSpeak: false,
      due: false,
    });
    expect(evaluate({ items: [item({ state: "failed" }), running] })[0]).toMatchObject({
      mustSpeak: true,
      due: true,
    });
  });

  it("groups tasks by the user message, and per task in per-task recap mode", () => {
    const other = item({ id: "task-b", sourceMessageId: "message-other", updatedAt: at(150) });
    expect(evaluate({ items: [item(), other] }).map((group) => group.sourceMessageId)).toEqual([
      "message-user",
      "message-other",
    ]);
    const sibling = item({ id: "task-b", updatedAt: at(100) });
    expect(evaluate({ items: [item(), sibling] })).toHaveLength(1);
    expect(evaluate({ items: [item(), sibling], recapMode: "task" })).toHaveLength(2);
  });

  it("never starts over a running turn", () => {
    expect(evaluate({ sessionActiveTurnId: "turn-x" })[0]).toMatchObject({ due: false });
    expect(
      evaluate({
        turns: [turn(), turn({ turnId: null, pendingMessageId: "queued", state: "pending" })],
      })[0],
    ).toMatchObject({ due: false });
  });

  it("starts at most two recap turns for one set of ended tasks", () => {
    const first = ownRecapMessageId({
      sourceMessageId: "message-user",
      endedIds: ["task-a"],
      attempt: 0,
    });
    const second = ownRecapMessageId({
      sourceMessageId: "message-user",
      endedIds: ["task-a"],
      attempt: 1,
    });
    const recap = (id: string, turnId: string) =>
      turn({ turnId, pendingMessageId: id, requestedAt: at(170) });
    const once = evaluate({ turns: [turn(), recap(first, "turn-r1")] })[0]!;
    expect(once).toMatchObject({ attempt: 1, due: true, nextMessageId: second });
    expect(
      evaluate({ turns: [turn(), recap(first, "turn-r1"), recap(second, "turn-r2")] })[0],
    ).toMatchObject({ attempt: 2, due: false });
  });

  it("asks the server to write the message itself once both recap turns stayed silent", () => {
    const recap = (attempt: number, state: OwnRecapTurn["state"] = "completed") =>
      turn({
        turnId: `turn-r${attempt}`,
        pendingMessageId: ownRecapMessageId({
          sourceMessageId: "message-user",
          endedIds: ["task-a"],
          attempt,
        }),
        requestedAt: at(170 + attempt),
        state,
      });
    const silent = (turnId: string) => reply({ text: "SILENT", turnId, createdAt: at(180) });
    // One silent recap turn: another turn, not the fallback.
    expect(
      evaluate({ turns: [turn(), recap(0)], messages: [reply(), silent("turn-r0")] })[0],
    ).toMatchObject({ due: true, fallbackDue: false });
    // The second recap turn still running: wait for it.
    expect(
      evaluate({ turns: [turn(), recap(0), recap(1, "running")], nowSeconds: 400 })[0],
    ).toMatchObject({ due: false, fallbackDue: false });
    const both = evaluate({
      turns: [turn(), recap(0), recap(1, "error")],
      messages: [reply(), silent("turn-r0")],
      nowSeconds: 400,
    })[0]!;
    expect(both).toMatchObject({ attempt: 2, due: false, fallbackDue: true });
    expect(both.fallbackMessageId).toBe(
      ownRecapFallbackMessageId({ sourceMessageId: "message-user", endedIds: ["task-a"] }),
    );
    // Once written, the message is a visible reply after the task ended: nothing is owed.
    const written = evaluate({
      turns: [turn(), recap(0), recap(1)],
      messages: [
        reply(),
        reply({
          id: both.fallbackMessageId,
          text: "Fix the picker ended: PR #3.",
          turnId: null,
          createdAt: at(420),
        }),
      ],
      nowSeconds: 500,
    })[0]!;
    expect(written).toMatchObject({ spoken: true, due: false, fallbackDue: false });
  });

  it("lets a fallback message settle only the group it describes", () => {
    const taskA = item({ id: "task-a", delegationTurnId: "turn-user", updatedAt: at(100) });
    const taskB = item({ id: "task-b", delegationTurnId: "turn-user", updatedAt: at(110) });
    const recaps = ["task-a", "task-b"].flatMap((taskId) =>
      [0, 1].map((attempt) =>
        turn({
          turnId: `turn-${taskId}-r${attempt}`,
          pendingMessageId: ownRecapMessageId({
            sourceMessageId: "message-user",
            endedIds: [taskId],
            attempt,
          }),
          requestedAt: at(170 + attempt),
        }),
      ),
    );
    const before = evaluate({
      items: [taskA, taskB],
      turns: [turn(), ...recaps],
      recapMode: "task",
      nowSeconds: 400,
    });
    expect(before.map((group) => group.fallbackDue)).toEqual([true, true]);
    // The sweep wrote the fallback for the first group only (no turn, so its own time counts).
    const after = evaluate({
      items: [taskA, taskB],
      turns: [turn(), ...recaps],
      messages: [
        reply(),
        reply({
          id: before[0]!.fallbackMessageId,
          text: "Fix the picker ended: PR #3.",
          turnId: null,
          createdAt: at(420),
        }),
      ],
      recapMode: "task",
      nowSeconds: 500,
    });
    expect(after.map((group) => [group.ended[0]!.id, group.spoken, group.fallbackDue])).toEqual([
      ["task-a", true, false],
      ["task-b", false, true],
    ]);
  });

  it("lets a recap turn's reply settle only the group its report named", () => {
    const taskA = item({ id: "task-a", delegationTurnId: "turn-user", updatedAt: at(100) });
    const taskB = item({ id: "task-b", delegationTurnId: "turn-user", updatedAt: at(110) });
    const before = evaluate({
      items: [taskA, taskB],
      recapMode: "task",
      nowSeconds: 400,
    });
    expect(before.map((group) => group.due)).toEqual([true, true]);
    // The sweep started a recap turn for the first group only, and the mate answered it.
    const recapA = turn({
      turnId: "turn-recap-a",
      pendingMessageId: before[0]!.nextMessageId,
      requestedAt: at(410),
    });
    const after = evaluate({
      items: [taskA, taskB],
      turns: [turn(), recapA],
      messages: [
        reply(),
        reply({
          text: "Fix the picker is done: PR #3.",
          turnId: "turn-recap-a",
          createdAt: at(415),
        }),
      ],
      recapMode: "task",
      nowSeconds: 500,
    });
    expect(after.map((group) => [group.ended[0]!.id, group.spoken, group.due])).toEqual([
      ["task-a", true, false],
      ["task-b", false, true],
    ]);
  });

  it("gives a follow-up's new completion of the same task its own recap", () => {
    const first = item({ workerCompletion: { turnId: "worker-first", at: at(100) } });
    const recapped = evaluate({ items: [first], nowSeconds: 400 })[0]!;
    // That completion was recapped (its recap turn answered).
    const turns = [
      turn(),
      turn({
        turnId: "turn-recap",
        pendingMessageId: recapped.nextMessageId,
        requestedAt: at(410),
      }),
    ];
    const messages = [
      reply(),
      reply({ text: "Fix the picker is done.", turnId: "turn-recap", createdAt: at(415) }),
    ];
    expect(evaluate({ items: [first], turns, messages, nowSeconds: 500 })[0]!.spoken).toBe(true);
    // A follow-up in the task's chat reuses the record: a new admission, a new completion.
    const again = item({
      updatedAt: at(700),
      workerCompletion: { turnId: "worker-followup", at: at(700) },
    });
    const next = evaluate({ items: [again], turns, messages, nowSeconds: 1_000 })[0]!;
    expect(next.spoken).toBe(false);
    expect(next.due).toBe(true);
    expect(next.attempt).toBe(0);
    expect(next.nextMessageId).not.toBe(recapped.nextMessageId);
  });

  it("keeps legacy fallbacks and stopped recaps scoped to the completion they belonged to", () => {
    const old = item({ workerCompletion: { turnId: "worker-first", at: at(100) } });
    const next = item({
      updatedAt: at(300),
      workerCompletion: { turnId: "worker-followup", at: at(300) },
    });
    const legacy = { sourceMessageId: "message-user", endedIds: ["task-a"] };
    const fallback = reply({
      id: ownRecapFallbackMessageId(legacy),
      turnId: null,
      createdAt: at(190),
    });
    const stopped = turn({
      turnId: "stopped-recap",
      pendingMessageId: ownRecapMessageId({ ...legacy, attempt: 0 }),
      requestedAt: at(160),
      state: "interrupted",
      stoppedByUser: true,
    });
    expect(evaluate({ items: [old], messages: [fallback] })[0]).toMatchObject({ spoken: true });
    expect(evaluate({ items: [old], turns: [stopped] })[0]).toMatchObject({ declined: true });
    expect(
      evaluate({ items: [old], turns: [{ ...stopped, stoppedByUser: false }] })[0],
    ).toMatchObject({
      attempt: 1,
      due: true,
      nextMessageId: ownRecapMessageId({ ...legacy, attempt: 1 }),
    });
    expect(
      evaluate({ items: [next], messages: [fallback], turns: [stopped], nowSeconds: 400 })[0],
    ).toMatchObject({ spoken: false, declined: false, attempt: 0, due: true });
  });

  it("starts afresh when another task of the request ends later", () => {
    const first = ownRecapMessageId({
      sourceMessageId: "message-user",
      endedIds: ["task-a"],
      attempt: 0,
    });
    const recapTurn = turn({ turnId: "turn-r1", pendingMessageId: first, requestedAt: at(170) });
    const next = item({ id: "task-b", updatedAt: at(300) });
    const [group] = evaluate({
      items: [item(), next],
      turns: [turn(), recapTurn],
      messages: [reply(), reply({ turnId: "turn-r1", text: "PR #12 is up.", createdAt: at(180) })],
      nowSeconds: 400,
    });
    expect(group).toMatchObject({ attempt: 0, due: true });
    expect(group!.ended.map((entry) => entry.id)).toEqual(["task-a", "task-b"]);
  });

  it("leaves delegated work, cancelled tasks and old history alone", () => {
    expect(evaluate({ delegatedTurnIds: new Set(["turn-user"]) })).toEqual([]);
    expect(evaluate({ items: [item({ state: "cancelled" })] })).toEqual([]);
    expect(evaluate({ nowSeconds: 100 + 61 * 60 })).toEqual([]);
  });
});

describe("ownRecapMessageId", () => {
  it("is stable for a set of tasks in any order and names the user message", () => {
    const left = ownRecapMessageId({
      sourceMessageId: "message:with:colons",
      endedIds: ["b", "a"],
      attempt: 1,
    });
    expect(left).toBe(
      ownRecapMessageId({
        sourceMessageId: "message:with:colons",
        endedIds: ["a", "b"],
        attempt: 1,
      }),
    );
    expect(left.startsWith(OWN_RECAP_MESSAGE_PREFIX)).toBe(true);
    expect(ownRecapSourceMessageId(left)).toBe("message:with:colons");
    expect(
      ownRecapSourceMessageId(
        ownRecapMessageId({ sourceMessageId: null, endedIds: ["a"], attempt: 0 }),
      ),
    ).toBeNull();
    expect(ownRecapSourceMessageId("mates:report:abc")).toBeNull();
  });

  it("gives the fallback message an id the web shows, fixed per set of tasks", () => {
    const id = ownRecapFallbackMessageId({ sourceMessageId: "m", endedIds: ["b", "a"] });
    expect(id).toBe(ownRecapFallbackMessageId({ sourceMessageId: "m", endedIds: ["a", "b"] }));
    expect(id.startsWith(OWN_RECAP_FALLBACK_MESSAGE_PREFIX)).toBe(true);
    // The web hides report-prefixed messages; this one is for the user.
    expect(id.startsWith(MATE_REPORT_MESSAGE_PREFIX)).toBe(false);
  });

  it("never reports a task the user stopped, and still reports its finished siblings", () => {
    expect(evaluate({ items: [item({ stopped: true })] })).toEqual([]);
    const [group] = evaluate({
      items: [
        item({ id: "task-a", stopped: true }),
        item({ id: "task-b", state: "completed", updatedAt: at(90) }),
      ],
    });
    expect(group).toMatchObject({ mustSpeak: true, due: true });
    expect(group!.ended.map((entry) => entry.id)).toEqual(["task-b"]);
    expect(group!.open).toEqual([]);
  });

  it("takes a recap turn the user stopped as declined: no further turn and no fallback", () => {
    const first = ownRecapMessageId({
      sourceMessageId: "message-user",
      endedIds: ["task-a"],
      attempt: 0,
    });
    const recap = turn({
      turnId: "turn-recap-1",
      pendingMessageId: first,
      state: "interrupted",
      requestedAt: at(170),
    });
    const [declined] = evaluate({
      turns: [turn(), { ...recap, stoppedByUser: true }],
      nowSeconds: 400,
    });
    expect(declined).toMatchObject({
      declined: true,
      mustSpeak: false,
      due: false,
      fallbackDue: false,
    });
    const second = turn({
      turnId: "turn-recap-2",
      pendingMessageId: ownRecapMessageId({
        sourceMessageId: "message-user",
        endedIds: ["task-a"],
        attempt: 1,
      }),
      state: "completed",
      requestedAt: at(300),
    });
    expect(
      evaluate({
        turns: [turn(), recap, { ...second, stoppedByUser: true }],
        nowSeconds: 400,
      })[0],
    ).toMatchObject({ declined: true, attempt: 2, fallbackDue: false });
    // A recap turn interrupted by anything else (a crash, a restart) still counts as a try.
    expect(evaluate({ turns: [turn(), recap], nowSeconds: 400 })[0]).toMatchObject({
      declined: false,
      attempt: 1,
      due: true,
    });
  });
});
