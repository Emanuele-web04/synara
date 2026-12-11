import { ThreadId, TurnId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { initialState, type AppState } from "../storeState";
import type { SidebarThreadSummary } from "../types";
import {
  countDelegatedThreadStatuses,
  createDelegatedThreadsSelector,
  delegatedThreadElapsedMs,
  delegatedWaveElapsedMs,
  resolveDelegatedThreadStatus,
} from "./delegatedThreads";

const creatorId = ThreadId.makeUnsafe("creator");
const turn = (
  state: "running" | "completed" | "interrupted" | "error",
  startedAt: string,
  completedAt: string | null = null,
) => ({
  turnId: TurnId.makeUnsafe(`turn-${startedAt}`),
  state,
  requestedAt: startedAt,
  startedAt,
  completedAt,
  assistantMessageId: null,
});

function summary(id: string, overrides: Partial<SidebarThreadSummary> = {}): SidebarThreadSummary {
  return {
    id: ThreadId.makeUnsafe(id),
    title: id,
    createdAt: "2026-12-01T10:00:00.000Z",
    creationSource: "synara_mcp",
    sourceThreadId: creatorId,
    session: { status: "ready" },
    latestTurn: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasLiveTailWork: false,
    ...overrides,
  } as SidebarThreadSummary;
}

const stateWith = (summaries: ReadonlyArray<SidebarThreadSummary>): AppState => ({
  ...initialState,
  sidebarThreadSummaryById: Object.fromEntries(summaries.map((entry) => [entry.id, entry])),
});

describe("resolveDelegatedThreadStatus", () => {
  it("reads a thread waiting on an answer its session can still take as needing the reader", () => {
    const running = turn("running", "2026-12-01T10:00:00.000Z");
    expect(
      resolveDelegatedThreadStatus(
        summary("a", {
          session: { status: "running" } as SidebarThreadSummary["session"],
          latestTurn: running,
          hasPendingApprovals: true,
        }),
      ),
    ).toBe("needsYou");
    // A closed session cannot take the answer: the request no longer blocks anything.
    expect(
      resolveDelegatedThreadStatus(
        summary("b", {
          session: { status: "closed" } as SidebarThreadSummary["session"],
          latestTurn: turn("interrupted", "2026-12-01T10:00:00.000Z", "2026-12-01T10:01:00.000Z"),
          hasPendingUserInput: true,
        }),
      ),
    ).toBe("stopped");
  });

  it("maps the thread's own run state", () => {
    expect(
      resolveDelegatedThreadStatus(
        summary("a", {
          session: { status: "running" } as SidebarThreadSummary["session"],
          latestTurn: turn("running", "2026-12-01T10:00:00.000Z"),
        }),
      ),
    ).toBe("running");
    expect(
      resolveDelegatedThreadStatus(
        summary("b", {
          latestTurn: turn("completed", "2026-12-01T10:00:00.000Z", "2026-12-01T10:00:52.000Z"),
        }),
      ),
    ).toBe("done");
    expect(
      resolveDelegatedThreadStatus(
        summary("c", {
          latestTurn: turn("error", "2026-12-01T10:00:00.000Z", "2026-12-01T10:00:05.000Z"),
        }),
      ),
    ).toBe("failed");
    expect(resolveDelegatedThreadStatus(summary("d"))).toBeNull();
    expect(resolveDelegatedThreadStatus(undefined)).toBeNull();
  });
});

describe("elapsed time", () => {
  const nowMs = Date.parse("2026-12-01T10:01:48.000Z");
  const running = {
    summary: summary("a", { latestTurn: turn("running", "2026-12-01T10:00:00.000Z") }),
    status: "running" as const,
  };
  const done = {
    summary: summary("b", {
      latestTurn: turn("completed", "2026-12-01T10:00:30.000Z", "2026-12-01T10:01:22.000Z"),
    }),
    status: "done" as const,
  };

  it("runs to now while active and stops at completion after", () => {
    expect(delegatedThreadElapsedMs(running, nowMs)).toBe(108_000);
    expect(delegatedThreadElapsedMs(done, nowMs)).toBe(52_000);
    expect(delegatedThreadElapsedMs({ summary: undefined, status: null }, nowMs)).toBeNull();
  });

  it("spans the wave from its first start to its last end", () => {
    expect(delegatedWaveElapsedMs([running, done], nowMs)).toBe(108_000);
    expect(delegatedWaveElapsedMs([done], nowMs)).toBe(52_000);
    expect(delegatedWaveElapsedMs([], nowMs)).toBeNull();
  });
});

describe("countDelegatedThreadStatuses", () => {
  it("lists non-zero counts, what needs the reader first", () => {
    expect(countDelegatedThreadStatuses(["done", "running", null, "needsYou", "running"])).toEqual([
      { status: "needsYou", count: 1 },
      { status: "running", count: 2 },
      { status: "done", count: 1 },
    ]);
  });
});

describe("createDelegatedThreadsSelector", () => {
  const first = summary("first", { createdAt: "2026-12-01T10:00:00.000Z" });
  const second = summary("second", { createdAt: "2026-12-01T10:00:01.000Z" });
  const archived = summary("archived", { archivedAt: "2026-12-01T11:00:00.000Z" });
  const subagent = summary("subagent", { creationSource: null });
  const foreign = summary("foreign", { sourceThreadId: ThreadId.makeUnsafe("other") });

  it("keeps the creator's unarchived created threads, oldest first", () => {
    const select = createDelegatedThreadsSelector(creatorId);
    expect(
      select(stateWith([second, archived, subagent, foreign, first])).map((entry) => entry.id),
    ).toEqual([first.id, second.id]);
    expect(createDelegatedThreadsSelector(null)(stateWith([first]))).toEqual([]);
  });

  it("returns the same array until one of its threads changes", () => {
    const select = createDelegatedThreadsSelector(creatorId);
    const before = select(stateWith([first, second, foreign]));
    expect(select(stateWith([first, second, { ...foreign, title: "renamed" }]))).toBe(before);
    const updated = { ...second, title: "renamed" };
    expect(select(stateWith([first, updated]))).toEqual([first, updated]);
  });
});
