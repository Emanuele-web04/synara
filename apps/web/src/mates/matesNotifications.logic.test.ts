import {
  ProjectId,
  ThreadId,
  TurnId,
  type Mate,
  type MateDelegation,
  type HubWorkItem,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { resolveVisibleToastThreadIds } from "../components/ui/toastRouteVisibility";
import { shouldShowThreadNotificationToast } from "../notifications/taskCompletion.logic";
import {
  mateCompletionNotice,
  matesNewlyWaiting,
  matesSpokeWithoutTurn,
  mateWaitReason,
  isMateOnScreen,
  matesPageForThread,
  matesPageSearch,
  turnStartedOpenWork,
} from "./matesNotifications.logic";
import { EMPTY_MATES_DATA, matesPageThreadIdsAt, type MatesData } from "./matesState.logic";

const main = {
  id: ProjectId.makeUnsafe("mate-main"),
  kind: "main",
  name: "SynMate",
  threadId: ThreadId.makeUnsafe("thread-main"),
  status: "idle",
} as Mate;
const qa = {
  id: ProjectId.makeUnsafe("mate-qa"),
  kind: "mate",
  name: "QA",
  threadId: ThreadId.makeUnsafe("thread-qa"),
  status: "idle",
} as Mate;

const delegation = (overrides: Partial<MateDelegation>): MateDelegation =>
  ({
    id: "d1",
    fromMateId: main.id,
    fromThreadId: main.threadId,
    toMateId: qa.id,
    toThreadId: qa.threadId,
    brief: "Review the change",
    state: "sent",
    settledAt: null,
    ...overrides,
  }) as MateDelegation;

const task = (state: HubWorkItem["state"], overrides: Partial<HubWorkItem> = {}) => ({
  mateId: qa.id,
  task: {
    id: "w1",
    title: "Test multiply",
    state,
    workerThreadId: ThreadId.makeUnsafe("thread-worker"),
    ...overrides,
  } as HubWorkItem,
});

const data = (overrides: Partial<MatesData>): MatesData => ({
  ...EMPTY_MATES_DATA,
  mates: [main, qa],
  ...overrides,
});

describe("where a mate's notification opens", () => {
  it("opens SynMate without ?mate, any other mate with it, a task's thread in the task pane", () => {
    expect(matesPageSearch(main)).toEqual({});
    expect(matesPageSearch(qa)).toEqual({ mate: qa.id });
    const world = data({ tasks: [task("waiting")] });
    expect(matesPageForThread(world, "thread-main")).toEqual({});
    expect(matesPageForThread(world, "thread-qa")).toEqual({ mate: qa.id });
    expect(matesPageForThread(world, "thread-worker")).toEqual({
      mate: qa.id,
      task: "thread-worker",
    });
    expect(matesPageForThread(world, "thread-user")).toBeNull();
  });

  it("knows whether the mate's chat is on screen", () => {
    const world = data({});
    const page = (search: Record<string, string>) =>
      matesPageThreadIdsAt(world, { pathname: "/mates", search });
    expect(isMateOnScreen(main, page({}))).toBe(true);
    expect(isMateOnScreen(qa, page({}))).toBe(false);
    expect(isMateOnScreen(qa, page({ mate: qa.id }))).toBe(true);
    expect(isMateOnScreen(main, page({ mate: qa.id }))).toBe(false);
    expect(
      isMateOnScreen(qa, matesPageThreadIdsAt(world, { pathname: "/", search: { mate: qa.id } })),
    ).toBe(false);
  });

  it("takes a ?mate that names a removed mate as SynMate's chat, which the page shows", () => {
    const page = matesPageThreadIdsAt(data({}), {
      pathname: "/mates",
      search: { mate: "mate-removed" },
    });
    expect(isMateOnScreen(main, page)).toBe(true);
    expect(isMateOnScreen(qa, page)).toBe(false);
  });
});

describe("a task open in the Mates page's task pane", () => {
  it("counts as on screen, so its thread's toasts stay quiet there and nowhere else", () => {
    const world = data({ tasks: [task("working")] });
    const visible = (pathname: string) =>
      resolveVisibleToastThreadIds({
        activeThreadId: null,
        splitView: null,
        rightDockRendered: true,
        pageThreadIds: matesPageThreadIdsAt(world, {
          pathname,
          search: { mate: qa.id, task: "thread-worker" },
        }),
      });
    const worker = ThreadId.makeUnsafe("thread-worker");
    expect(
      shouldShowThreadNotificationToast({ threadId: worker, visibleThreadIds: visible("/mates") }),
    ).toBe(false);
    expect(
      shouldShowThreadNotificationToast({
        threadId: qa.threadId,
        visibleThreadIds: visible("/mates"),
      }),
    ).toBe(false);
    expect(
      shouldShowThreadNotificationToast({ threadId: worker, visibleThreadIds: visible("/") }),
    ).toBe(true);
  });
});

const turnA = TurnId.makeUnsafe("turn-a");
const turnB = TurnId.makeUnsafe("turn-b");

describe("turnStartedOpenWork", () => {
  it("holds the turn that sent a hand-off still open, then lets its recap through", () => {
    const sent = delegation({ fromTurnId: turnA });
    expect(turnStartedOpenWork(data({ delegations: [sent] }), main, turnA)).toBe(true);
    // The receiving mate is not held by work handed to it.
    expect(turnStartedOpenWork(data({ delegations: [sent] }), qa, turnA)).toBe(false);
    const settled = delegation({
      fromTurnId: turnA,
      state: "completed",
      settledAt: "2026-11-05T10:00:00.000Z",
    });
    expect(turnStartedOpenWork(data({ delegations: [settled] }), main, turnA)).toBe(false);
  });

  it("holds the turn that started a task while that task is unfinished", () => {
    const started = (state: HubWorkItem["state"]) => task(state, { delegationTurnId: turnA });
    expect(turnStartedOpenWork(data({ tasks: [started("queued")] }), qa, turnA)).toBe(true);
    expect(turnStartedOpenWork(data({ tasks: [started("waiting")] }), qa, turnA)).toBe(true);
    expect(turnStartedOpenWork(data({ tasks: [started("completed")] }), qa, turnA)).toBe(false);
    expect(turnStartedOpenWork(data({ tasks: [started("working")] }), main, turnA)).toBe(false);
  });

  it("lets a recap or a plain answer through while unrelated work runs", () => {
    const world = data({
      tasks: [task("working", { delegationTurnId: turnA })],
      delegations: [delegation({ fromTurnId: turnA })],
    });
    // Turn B (task A's recap, or an answer to "status?") started nothing still open.
    expect(turnStartedOpenWork(world, qa, turnB)).toBe(false);
    expect(turnStartedOpenWork(world, main, turnB)).toBe(false);
  });

  it("holds every turn on work from a host that does not say which turn started it", () => {
    expect(turnStartedOpenWork(data({ tasks: [task("working")] }), qa, turnB)).toBe(true);
    expect(turnStartedOpenWork(data({ delegations: [delegation({})] }), main, turnB)).toBe(true);
  });
});

describe("mateCompletionNotice", () => {
  it("keeps a mate's task quiet: its mate speaks for it", () => {
    const world = data({ tasks: [task("completed", { delegationTurnId: turnA })] });
    expect(mateCompletionNotice(world, "thread-worker", turnB)).toEqual({ kind: "quiet" });
  });

  it("notifies as the mate for its chat, unless the turn left its own work open", () => {
    const world = data({ tasks: [task("working", { delegationTurnId: turnA })] });
    expect(mateCompletionNotice(world, "thread-qa", turnA)).toEqual({ kind: "quiet" });
    expect(mateCompletionNotice(world, "thread-qa", turnB)).toEqual({ kind: "mate", mate: qa });
  });

  it("leaves every other thread to the generic notification", () => {
    expect(mateCompletionNotice(data({}), "thread-user", turnA)).toEqual({ kind: "thread" });
  });
});

describe("matesNewlyWaiting", () => {
  it("lists mates that moved into waiting, not those already waiting or new to the window", () => {
    const previous = new Map<string, Mate["status"]>([
      [main.id, "working"],
      [qa.id, "waiting"],
    ]);
    const now = [{ ...main, status: "waiting" } as Mate, { ...qa, status: "waiting" } as Mate];
    expect(matesNewlyWaiting(previous, now).map((mate) => mate.name)).toEqual(["SynMate"]);
    expect(matesNewlyWaiting(new Map(), now)).toEqual([]);
  });
});

const at = (minute: number) => `2026-12-10T10:${String(minute).padStart(2, "0")}:00.000Z`;

describe("matesSpokeWithoutTurn", () => {
  const turn = (state: "running" | "completed", completedMinute: number | null) => ({
    state,
    requestedAt: at(0),
    completedAt: completedMinute === null ? null : at(completedMinute),
  });

  it("lists a mate whose new word came after its chat's last turn ended (Synara's recap)", () => {
    const previous = new Map<string, string | null>([[qa.id, at(1)]]);
    const spoke = [{ ...qa, lastSpokeAt: at(9) } as Mate];
    expect(matesSpokeWithoutTurn(previous, spoke, () => turn("completed", 5))).toEqual(spoke);
  });

  it("ignores a turn's own reply, a running turn, an unchanged word and a mate first seen now", () => {
    const previous = new Map<string, string | null>([[qa.id, at(1)]]);
    // A turn's reply is written before that turn completes: its completion notifies.
    expect(
      matesSpokeWithoutTurn(previous, [{ ...qa, lastSpokeAt: at(4) } as Mate], () =>
        turn("completed", 5),
      ),
    ).toEqual([]);
    expect(
      matesSpokeWithoutTurn(previous, [{ ...qa, lastSpokeAt: at(9) } as Mate], () =>
        turn("running", null),
      ),
    ).toEqual([]);
    expect(
      matesSpokeWithoutTurn(previous, [{ ...qa, lastSpokeAt: at(1) } as Mate], () =>
        turn("completed", 0),
      ),
    ).toEqual([]);
    expect(
      matesSpokeWithoutTurn(new Map(), [{ ...qa, lastSpokeAt: at(9) } as Mate], () =>
        turn("completed", 5),
      ),
    ).toEqual([]);
    // Unknown chat turn: never guessed.
    expect(
      matesSpokeWithoutTurn(previous, [{ ...qa, lastSpokeAt: at(9) } as Mate], () => null),
    ).toEqual([]);
  });
});

describe("mateWaitReason", () => {
  it("names a Start first, then an approval, a question, a waiting task", () => {
    const waitingStart = delegation({ state: "awaiting-start" });
    expect(mateWaitReason(data({ delegations: [waitingStart] }), qa, undefined)).toEqual({
      kind: "start",
      brief: "Review the change",
    });
    expect(mateWaitReason(data({}), qa, { hasPendingApprovals: true })).toEqual({
      kind: "approval",
    });
    expect(mateWaitReason(data({}), qa, { hasPendingUserInput: true })).toEqual({
      kind: "question",
    });
    expect(mateWaitReason(data({ tasks: [task("waiting")] }), qa, undefined)).toEqual({
      kind: "task",
      title: "Test multiply",
      threadId: "thread-worker",
    });
    expect(mateWaitReason(data({}), qa, undefined)).toEqual({ kind: "unknown" });
  });
});
