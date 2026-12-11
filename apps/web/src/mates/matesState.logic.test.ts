import { DEFAULT_MATE_SETTINGS, ProjectId, ThreadId, type MateDelegation } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  EMPTY_MATES_DATA,
  reactionKey,
  altoGrantRetry,
  applyMateStreamEvent,
  mateByThreadId,
  delegationBrief,
  offersMateRule,
  orderedMates,
  ruleMateForThread,
  selectedMate,
  sidebarRowLine,
  sidebarRowMark,
  matesHasStoppableWork,
  matesPageThreadIds,
  matesNeedsYouCount,
  matesRunningCount,
  taskEntryForThread,
  tasksForMate,
} from "./matesState.logic";
import { makeMate, makeMateTask } from "./matesTestFixtures";

const mate = makeMate;
const task = makeMateTask;

describe("applyMateStreamEvent", () => {
  it("replaces state on snapshot and upserts mates, settings and delegations", () => {
    const main = mate({ id: ProjectId.makeUnsafe("main"), kind: "main", name: "SynMate" });
    let data = applyMateStreamEvent(EMPTY_MATES_DATA, {
      type: "snapshot",
      snapshot: { mates: [main], settings: DEFAULT_MATE_SETTINGS, delegations: [], tasks: [] },
    });
    data = applyMateStreamEvent(data, { type: "mate-upserted", mate: mate({}) });
    data = applyMateStreamEvent(data, { type: "mate-upserted", mate: mate({ status: "waiting" }) });
    expect(data.mates).toHaveLength(2);
    expect(matesNeedsYouCount(data)).toBe(1);
    data = applyMateStreamEvent(data, {
      type: "settings-updated",
      settings: { ...DEFAULT_MATE_SETTINGS, mergeProofEnabled: true },
    });
    expect(data.settings.mergeProofEnabled).toBe(true);
    const delegation = {
      id: "d1",
      fromThreadId: ThreadId.makeUnsafe("thread-main"),
      toThreadId: ThreadId.makeUnsafe("thread-a"),
    } as MateDelegation;
    data = applyMateStreamEvent(data, { type: "delegation-upserted", delegation });
    expect(data.delegations).toEqual([delegation]);
    data = applyMateStreamEvent(data, {
      type: "mate-removed",
      mateId: ProjectId.makeUnsafe("mate-a"),
    });
    expect(data.mates.map((entry) => entry.id)).toEqual(["main"]);
  });

  it("keeps the user's reactions per message and knows whether the host has them", () => {
    const threadId = ThreadId.makeUnsafe("thread-a");
    const old = applyMateStreamEvent(EMPTY_MATES_DATA, {
      type: "snapshot",
      snapshot: { mates: [], settings: DEFAULT_MATE_SETTINGS, delegations: [], tasks: [] },
    });
    expect(old.messageState).toBe(false);
    let data = applyMateStreamEvent(EMPTY_MATES_DATA, {
      type: "snapshot",
      snapshot: {
        mates: [],
        settings: DEFAULT_MATE_SETTINGS,
        delegations: [],
        tasks: [],
        reactions: [{ threadId, messageId: "m1", emoji: ["👍"] }],
      },
    });
    expect(data.messageState).toBe(true);
    expect(data.reactions[reactionKey(threadId, "m1")]).toEqual(["👍"]);
    data = applyMateStreamEvent(data, {
      type: "reactions-updated",
      reactions: { threadId, messageId: "m2", emoji: ["🎉", "❤️"] },
    });
    data = applyMateStreamEvent(data, {
      type: "reactions-updated",
      reactions: { threadId, messageId: "m1", emoji: [] },
    });
    expect(data.reactions).toEqual({ [reactionKey(threadId, "m2")]: ["🎉", "❤️"] });
  });

  it("keeps the newest task revision", () => {
    const mateId = ProjectId.makeUnsafe("mate-a");
    let data = applyMateStreamEvent(EMPTY_MATES_DATA, {
      type: "task-upserted",
      mateId,
      task: task({ revision: 3, state: "completed" }),
    });
    data = applyMateStreamEvent(data, {
      type: "task-upserted",
      mateId,
      task: task({ revision: 2 }),
    });
    expect(tasksForMate(data, mateId)[0]?.state).toBe("completed");
  });
});

describe("orderedMates", () => {
  it("puts SynMate first, then pinned and other mates by name", () => {
    const ordered = orderedMates([
      mate({ id: ProjectId.makeUnsafe("q"), name: "QA" }),
      mate({ id: ProjectId.makeUnsafe("m"), kind: "main", name: "SynMate" }),
      mate({ id: ProjectId.makeUnsafe("f"), name: "Frontend", pinned: true }),
      mate({ id: ProjectId.makeUnsafe("b"), name: "Backend" }),
    ]);
    expect(ordered.main?.name).toBe("SynMate");
    expect(ordered.pinned.map((entry) => entry.name)).toEqual(["Frontend"]);
    expect(ordered.others.map((entry) => entry.name)).toEqual(["Backend", "QA"]);
    expect(mateByThreadId({ ...EMPTY_MATES_DATA, mates: [mate({})] }, "thread-a")?.name).toBe(
      "Frontend",
    );
  });
});

describe("selectedMate", () => {
  const main = mate({ id: ProjectId.makeUnsafe("main"), kind: "main", name: "SynMate" });
  const frontend = mate({ id: ProjectId.makeUnsafe("front"), name: "Frontend" });
  const data = { ...EMPTY_MATES_DATA, mates: [frontend, main] };

  it("is the mate `?mate=` names, or SynMate without one", () => {
    expect(selectedMate(data, "front")?.name).toBe("Frontend");
    expect(selectedMate(data, undefined)?.name).toBe("SynMate");
  });

  it("falls back to SynMate for a mate that is gone (a stale link)", () => {
    expect(selectedMate(data, "removed-mate")?.name).toBe("SynMate");
  });

  it("is nothing before the mates load", () => {
    expect(selectedMate(EMPTY_MATES_DATA, "front")).toBeNull();
  });
});

describe("matesPageThreadIds", () => {
  const main = mate({
    id: ProjectId.makeUnsafe("main"),
    kind: "main",
    name: "SynMate",
    threadId: ThreadId.makeUnsafe("thread-main"),
  });
  const frontend = mate({ id: ProjectId.makeUnsafe("front"), name: "Frontend" });
  const data = { ...EMPTY_MATES_DATA, mates: [frontend, main] };

  it("is the selected mate's chat, SynMate's without `?mate=`", () => {
    expect(matesPageThreadIds(data, {})).toEqual(["thread-main"]);
    expect(matesPageThreadIds(data, { mate: "front" })).toEqual(["thread-a"]);
  });

  it("adds the task open beside the chat", () => {
    expect(matesPageThreadIds(data, { mate: "front", task: "task-thread" })).toEqual([
      "thread-a",
      "task-thread",
    ]);
  });

  it("names the task alone before the mates load, and never a thread twice", () => {
    expect(matesPageThreadIds(EMPTY_MATES_DATA, { task: "task-thread" })).toEqual(["task-thread"]);
    expect(matesPageThreadIds(data, { task: "thread-main" })).toEqual(["thread-main"]);
  });
});

describe("matesHasStoppableWork", () => {
  const idle = { ...EMPTY_MATES_DATA, mates: [mate({})] };

  it("is false when every mate is idle and nothing runs", () => {
    expect(matesHasStoppableWork(EMPTY_MATES_DATA)).toBe(false);
    expect(
      matesHasStoppableWork({
        ...idle,
        tasks: [{ mateId: ProjectId.makeUnsafe("mate-a"), task: task({ state: "completed" }) }],
        delegations: [{ id: "d1", state: "cancelled" } as MateDelegation],
      }),
    ).toBe(false);
  });

  it("is true while a mate works or waits for the user", () => {
    expect(matesHasStoppableWork({ ...idle, mates: [mate({ status: "working" })] })).toBe(true);
    expect(matesHasStoppableWork({ ...idle, mates: [mate({ status: "waiting" })] })).toBe(true);
  });

  it("is true while a task is queued or running, or a hand-off is open", () => {
    expect(
      matesHasStoppableWork({
        ...idle,
        tasks: [{ mateId: ProjectId.makeUnsafe("mate-a"), task: task({ state: "queued" }) }],
      }),
    ).toBe(true);
    expect(
      matesHasStoppableWork({
        ...idle,
        delegations: [{ id: "d1", state: "awaiting-start" } as MateDelegation],
      }),
    ).toBe(true);
  });
});

describe("matesRunningCount", () => {
  it("counts each mate once, whatever keeps it running", () => {
    const front = ProjectId.makeUnsafe("front");
    const docs = ProjectId.makeUnsafe("docs");
    expect(matesRunningCount(EMPTY_MATES_DATA)).toBe(0);
    expect(
      matesRunningCount({
        ...EMPTY_MATES_DATA,
        mates: [mate({ id: front, status: "working" }), mate({ id: docs, status: "idle" })],
        tasks: [
          { mateId: front, task: task({ state: "working" }) },
          { mateId: docs, task: task({ state: "completed" }) },
        ],
        delegations: [
          { id: "d1", state: "working", toMateId: front } as MateDelegation,
          { id: "d2", state: "sent", toMateId: docs } as MateDelegation,
          { id: "d3", state: "completed", toMateId: docs } as MateDelegation,
        ],
      }),
    ).toBe(2);
  });
});

describe("sidebarRowLine", () => {
  it("says what waits on the user, with its last word when there is one", () => {
    expect(sidebarRowLine("waiting", "Check the project")).toEqual({
      kind: "waiting",
      preview: "Check the project",
    });
    expect(sidebarRowLine("waiting", "  ")).toEqual({ kind: "waiting", preview: null });
  });

  it("shows the last word while idle or paused, the status while working or silent", () => {
    expect(sidebarRowLine("idle", "README checked")).toEqual({
      kind: "preview",
      text: "README checked",
    });
    expect(sidebarRowLine("paused", "Paused here")).toEqual({
      kind: "preview",
      text: "Paused here",
    });
    expect(sidebarRowLine("working", "README checked")).toEqual({ kind: "status" });
    expect(sidebarRowLine("idle", null)).toEqual({ kind: "status" });
  });
});

describe("sidebarRowMark", () => {
  it("is amber while the mate waits, else the unread dot, never a working dot", () => {
    expect(sidebarRowMark("waiting", true)).toBe("waiting");
    expect(sidebarRowMark("waiting", false)).toBe("waiting");
    expect(sidebarRowMark("idle", true)).toBe("unread");
    expect(sidebarRowMark("working", true)).toBe("unread");
    expect(sidebarRowMark("working", false)).toBeNull();
    expect(sidebarRowMark("idle", false)).toBeNull();
  });
});

describe("altoGrantRetry", () => {
  it("re-opens SynMate once per grant, however often the server keeps refusing", () => {
    let retried = false;
    let retries = 0;
    // The page's status cycles refused -> loading -> refused while the plan shows Alto.
    for (const status of ["refused", "loading", "refused", "loading", "refused"]) {
      const next = altoGrantRetry({
        granted: true,
        subscriptionRequired: status === "refused",
        retried,
      });
      retried = next.retried;
      if (next.retry) retries += 1;
    }
    expect(retries).toBe(1);
    // Losing Alto and getting it back allows one more.
    retried = altoGrantRetry({ granted: false, subscriptionRequired: true, retried }).retried;
    expect(altoGrantRetry({ granted: true, subscriptionRequired: true, retried }).retry).toBe(true);
  });
});

describe("delegationBrief", () => {
  const delegations = [
    { id: "d1", brief: "Build the page" },
    { id: "d2", brief: "Test the page" },
  ] as MateDelegation[];

  it("is the brief of the delegation with that id", () => {
    expect(delegationBrief(delegations, "d2")).toBe("Test the page");
  });

  it("is null for a delegation the window does not hold", () => {
    expect(delegationBrief(delegations, "gone")).toBeNull();
    expect(delegationBrief([], "d1")).toBeNull();
  });
});

describe("taskEntryForThread", () => {
  const entry = {
    mateId: ProjectId.makeUnsafe("mate-a"),
    task: task({ workerThreadId: ThreadId.makeUnsafe("worker-a") }),
  };
  const data = { ...EMPTY_MATES_DATA, tasks: [{ ...entry, task: task({ id: "w0" }) }, entry] };

  it("is the task that runs in the thread, with the mate that owns it", () => {
    expect(taskEntryForThread(data, "worker-a")).toBe(entry);
  });

  it("is nothing for a thread no task runs in, a mate's own chat included", () => {
    expect(taskEntryForThread(data, "thread-a")).toBeUndefined();
  });
});

describe("ruleMateForThread", () => {
  const withRules = mate({ rules: [] });
  const data = {
    ...EMPTY_MATES_DATA,
    mates: [withRules],
    tasks: [
      {
        mateId: ProjectId.makeUnsafe("mate-a"),
        task: task({ workerThreadId: ThreadId.makeUnsafe("worker-a") }),
      },
    ],
  };

  it("is the mate of its chat or of a task running in the thread", () => {
    expect(ruleMateForThread(data, "thread-a")?.id).toBe("mate-a");
    expect(ruleMateForThread(data, "worker-a")?.id).toBe("mate-a");
  });

  it("is nothing for other threads and for hosts that predate rules", () => {
    expect(ruleMateForThread(data, "thread-other")).toBeNull();
    expect(ruleMateForThread(data, null)).toBeNull();
    expect(ruleMateForThread({ ...data, mates: [mate({})] }, "thread-a")).toBeNull();
  });
});

describe("offersMateRule", () => {
  it("offers only command approvals of providers that carry the exact command", () => {
    expect(offersMateRule({ requestKind: "command" }, "codex")).toBe(true);
    expect(offersMateRule({ requestKind: "command" }, "claudeAgent")).toBe(true);
    expect(offersMateRule({ requestKind: "command" }, "opencode")).toBe(false);
    expect(offersMateRule({ requestKind: "command" }, null)).toBe(false);
    for (const requestKind of ["file-change", "file-read", "permissions", "tool"]) {
      expect(offersMateRule({ requestKind }, "codex")).toBe(false);
    }
    expect(
      offersMateRule({ requestKind: "command", approvalScope: "computer-task" }, "codex"),
    ).toBe(false);
  });
});
