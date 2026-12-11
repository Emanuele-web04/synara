import {
  ProjectId,
  ThreadId,
  type Mate,
  type MateDelegation,
  type HubWorkItem,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  mateHasOpenWork,
  matesNewlyWaiting,
  mateWaitReason,
  isMateOnScreen,
  matesPageForThread,
  matesPageSearch,
} from "./matesNotifications.logic";
import { EMPTY_MATES_DATA, type MatesData } from "./matesState.logic";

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
    expect(isMateOnScreen(main, "")).toBe(true);
    expect(isMateOnScreen(qa, "")).toBe(false);
    expect(isMateOnScreen(qa, qa.id)).toBe(true);
    expect(isMateOnScreen(qa, null)).toBe(false);
  });
});

describe("mateHasOpenWork", () => {
  it("holds a mate's turn while a hand-off it sent is open, then lets its recap through", () => {
    expect(mateHasOpenWork(data({ delegations: [delegation({})] }), main)).toBe(true);
    // The receiving mate is not held by work handed to it.
    expect(mateHasOpenWork(data({ delegations: [delegation({})] }), qa)).toBe(false);
    const settled = delegation({ state: "completed", settledAt: "2026-11-05T10:00:00.000Z" });
    expect(mateHasOpenWork(data({ delegations: [settled] }), main)).toBe(false);
  });

  it("holds a mate's turn while one of its tasks is unfinished", () => {
    expect(mateHasOpenWork(data({ tasks: [task("queued")] }), qa)).toBe(true);
    expect(mateHasOpenWork(data({ tasks: [task("waiting")] }), qa)).toBe(true);
    expect(mateHasOpenWork(data({ tasks: [task("completed")] }), qa)).toBe(false);
    expect(mateHasOpenWork(data({ tasks: [task("working")] }), main)).toBe(false);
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
