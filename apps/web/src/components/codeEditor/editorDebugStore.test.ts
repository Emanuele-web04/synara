import { QueryClient } from "@tanstack/react-query";
import type { EditorDebugActionInput } from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({
  api: { editor: { debugStart: vi.fn(), debugAction: vi.fn(), debugPoll: vi.fn() } },
}));
vi.mock("~/nativeApi", () => ({ ensureNativeApi: () => api }));
vi.mock("~/lib/workspaceEditorSession", () => ({
  flushWorkspaceEditors: vi.fn().mockResolvedValue(true),
}));
import { EditorDebugStore } from "./editorDebugStore";

afterEach(() => vi.useRealTimers());

async function pausedSession() {
  vi.useFakeTimers();
  let acknowledge!: (value: object) => void;
  const response = new Promise<object>((resolve) => {
    acknowledge = resolve;
  });
  let polls = 0;
  api.editor.debugStart.mockReset().mockResolvedValue({ sessionId: "session" });
  api.editor.debugPoll.mockReset().mockImplementation(async () => ({
    sequence: ++polls,
    terminated: false,
    connections: [{ id: "target", name: "Node", ready: true }],
    events:
      polls === 1
        ? [{ event: "stopped", connectionId: "target", threadId: 1 }]
        : [
            { event: "continued", connectionId: "target", threadId: 1 },
            { event: "stopped", connectionId: "target", threadId: 1 },
          ],
  }));
  api.editor.debugAction.mockReset().mockImplementation(async (input: EditorDebugActionInput) => {
    if (["continue", "next", "stepIn", "stepOut"].includes(input.action)) return response;
    if (input.action === "threads") return { threads: [{ id: 1, name: "Main" }] };
    if (input.action === "stackTrace")
      return { frames: [{ id: 1, name: "frame", relativePath: "index.js", line: 2, column: 1 }] };
    if (input.action === "scopes")
      return { scopes: [{ name: "Local", variablesReference: 1, expensive: false }] };
    return {};
  });
  const client = new QueryClient();
  const store = new EditorDebugStore(client, "/qa");
  await store.start({
    request: "launch",
    program: "index.js",
    args: [],
    port: 9229,
    stopOnEntry: true,
  });
  await vi.waitFor(() => expect(store.getSnapshot().scopes).toHaveLength(1));
  return { store, client, acknowledge };
}

it.each(["continue", "next", "stepIn", "stepOut"] as const)(
  "retains a newer stopped event when %s is acknowledged later",
  async (action) => {
    const { store, client, acknowledge } = await pausedSession();
    try {
      const pending = store.control(action);
      await vi.advanceTimersByTimeAsync(300);
      expect(store.getSnapshot().pauseVersion).toBe(2);
      expect(store.getSnapshot().phase).toBe("paused");
      acknowledge({});
      await pending;
      await store.selectTarget("target");
      expect(store.getSnapshot()).toMatchObject({ phase: "paused", busy: false, frameId: 1 });
      expect(store.getSnapshot().frames).toHaveLength(1);
      expect(store.getSnapshot().scopes).toHaveLength(1);
    } finally {
      await store.stop();
      client.clear();
    }
  },
);

it("clears the old pause when the control acknowledgement precedes new events", async () => {
  const { store, client, acknowledge } = await pausedSession();
  try {
    const pending = store.control("next");
    acknowledge({});
    await pending;
    await store.selectTarget("target");
    expect(store.getSnapshot()).toMatchObject({
      phase: "running",
      busy: false,
      frames: [],
      scopes: [],
    });
  } finally {
    await store.stop();
    client.clear();
  }
});

it("keeps a newly selected pause while an earlier target's control is acknowledged", async () => {
  const { store, client, acknowledge } = await pausedSession();
  try {
    const pending = store.control("next");
    api.editor.debugPoll.mockResolvedValue({
      sequence: 2,
      terminated: false,
      connections: [
        { id: "target", name: "Original", ready: true },
        { id: "child", name: "Child", ready: true },
      ],
      events: [{ event: "stopped", connectionId: "child", threadId: 2 }],
    });
    await vi.advanceTimersByTimeAsync(300);
    acknowledge({});
    await pending;
    expect(store.getSnapshot()).toMatchObject({ phase: "paused", connectionId: "child" });
    await store.selectTarget("target");
    expect(store.getSnapshot()).toMatchObject({ phase: "running", frames: [], scopes: [] });
  } finally {
    acknowledge({});
    await store.stop();
    client.clear();
  }
});

it.each(["stop", "terminated"] as const)(
  "does not revive the session after %s while a step response is pending",
  async (ending) => {
    const { store, client, acknowledge } = await pausedSession();
    try {
      const pending = store.control("next");
      if (ending === "stop") await store.stop();
      else {
        api.editor.debugPoll.mockResolvedValue({
          sequence: 2,
          terminated: true,
          connections: [],
          events: [],
        });
        await vi.advanceTimersByTimeAsync(300);
      }
      expect(store.getSnapshot().phase).toBe("ended");
      acknowledge({});
      await pending;
      expect(store.getSnapshot()).toMatchObject({
        phase: "ended",
        busy: false,
        frames: [],
        scopes: [],
      });
    } finally {
      await store.stop();
      client.clear();
    }
  },
);

it("keeps a failed disconnect retryable and resumes polling the same session", async () => {
  const { store, client } = await pausedSession();
  try {
    api.editor.debugAction.mockRejectedValueOnce(new Error("disconnect failed"));
    await store.stop();
    expect(store.getSnapshot()).toMatchObject({
      phase: "paused",
      busy: false,
      error: "disconnect failed",
      sessionId: "session",
    });
    const polls = api.editor.debugPoll.mock.calls.length;
    await vi.advanceTimersByTimeAsync(300);
    expect(api.editor.debugPoll.mock.calls.length).toBeGreaterThan(polls);

    await store.stop();
    const disconnects = api.editor.debugAction.mock.calls.filter(
      ([input]) => input.action === "disconnect",
    );
    expect(disconnects.map(([input]) => input.sessionId)).toEqual(["session", "session"]);
    expect(store.getSnapshot()).toMatchObject({ phase: "ended", busy: false, error: null });
  } finally {
    client.clear();
  }
});

it("accepts a terminated poll when the disconnect acknowledgement was lost", async () => {
  const { store, client } = await pausedSession();
  try {
    api.editor.debugAction.mockRejectedValueOnce(new Error("acknowledgement lost"));
    api.editor.debugPoll.mockResolvedValue({
      sequence: 2,
      terminated: true,
      connections: [],
      events: [],
    });
    await store.stop();
    await vi.advanceTimersByTimeAsync(300);
    expect(api.editor.debugPoll).toHaveBeenLastCalledWith({ sessionId: "session", after: 1 });
    expect(store.getSnapshot()).toMatchObject({
      phase: "ended",
      busy: false,
      frames: [],
      scopes: [],
    });
  } finally {
    client.clear();
  }
});

it("ignores a previous session's pending frame and control after connection loss and restart", async () => {
  const { store, client, acknowledge } = await pausedSession();
  let completeScopes!: (value: object) => void;
  const scopes = new Promise<object>((resolve) => {
    completeScopes = resolve;
  });
  const originalAction = api.editor.debugAction.getMockImplementation()!;
  api.editor.debugAction.mockImplementation((input: EditorDebugActionInput) =>
    input.action === "scopes" && input.frameId === 2 ? scopes : originalAction(input),
  );
  try {
    const control = store.control("next");
    const selection = store.selectFrame(2);
    api.editor.debugPoll.mockRejectedValue(new Error("connection lost"));
    await vi.advanceTimersByTimeAsync(3_300);
    expect(store.getSnapshot().phase).toBe("ended");
    api.editor.debugStart.mockResolvedValue({ sessionId: "replacement" });
    api.editor.debugPoll.mockResolvedValue({
      sequence: 1,
      terminated: false,
      connections: [{ id: "new-target", name: "Node", ready: true }],
      events: [],
    });
    await store.start({
      request: "launch",
      program: "index.js",
      args: [],
      port: 9229,
      stopOnEntry: true,
    });
    completeScopes({ scopes: [{ name: "Old frame", variablesReference: 99, expensive: false }] });
    await selection;
    acknowledge({});
    await control;
    expect(store.getSnapshot()).toMatchObject({
      phase: "running",
      sessionId: "replacement",
      frameId: null,
      scopes: [],
      busy: false,
    });
  } finally {
    acknowledge({});
    await store.stop();
    client.clear();
  }
});

it("publishes the stopped target before selecting its frames", async () => {
  vi.useFakeTimers();
  api.editor.debugStart.mockReset().mockResolvedValue({ sessionId: "session" });
  api.editor.debugAction.mockReset().mockResolvedValue({ threads: [] });
  api.editor.debugPoll.mockReset().mockResolvedValue({
    sequence: 1,
    terminated: false,
    connections: [
      { id: "first-target", name: "First", ready: true },
      { id: "stopped-target", name: "Stopped", ready: true },
    ],
    events: [{ event: "stopped", connectionId: "stopped-target", threadId: 2 }],
  });
  const client = new QueryClient();
  const store = new EditorDebugStore(client, "/qa");
  const pausedTargets: (string | null)[] = [];
  const unsubscribe = store.subscribe(() => {
    if (store.getSnapshot().phase === "paused")
      pausedTargets.push(store.getSnapshot().connectionId);
  });
  try {
    await store.start({
      request: "launch",
      program: "index.js",
      args: [],
      port: 9229,
      stopOnEntry: true,
    });
    expect(pausedTargets.length).toBeGreaterThan(0);
    expect(pausedTargets.every((target) => target === "stopped-target")).toBe(true);
  } finally {
    unsubscribe();
    await store.stop();
    client.clear();
  }
});

it("preserves watch edits while an earlier frame evaluation is pending", async () => {
  const { store, client } = await pausedSession();
  const originalAction = api.editor.debugAction.getMockImplementation()!;
  const pending = new Map<string, (value: object) => void>();
  let holdEvaluations = true;
  try {
    await store.addWatch("removed");
    await store.addWatch("retained");
    api.editor.debugAction.mockImplementation((input: EditorDebugActionInput) => {
      if (input.action !== "evaluate") return originalAction(input);
      if (holdEvaluations)
        return new Promise<object>((resolve) => pending.set(input.expression!, resolve));
      return Promise.resolve({ evaluation: { value: "current", variablesReference: 0 } });
    });
    const refresh = store.selectFrame(1);
    await vi.waitFor(() => expect(pending.size).toBe(2));
    store.removeWatch("removed");
    holdEvaluations = false;
    await store.addWatch("added");
    for (const expression of ["removed", "retained"])
      pending.get(expression)!({ evaluation: { value: "stale", variablesReference: 99 } });
    await refresh;
    expect(store.getSnapshot().watches).toEqual([
      { expression: "retained", value: "current", variablesReference: 0 },
      { expression: "added", value: "current", variablesReference: 0 },
    ]);
  } finally {
    await store.stop();
    client.clear();
  }
});

it.each(["terminated", "removed"] as const)(
  "restores a quiet paused target after the selected target is %s",
  async (ending) => {
    const { store, client } = await pausedSession();
    try {
      api.editor.debugAction.mockImplementation(async (input: EditorDebugActionInput) => {
        const id = input.connectionId === "target" ? 1 : 2;
        if (input.action === "threads") return { threads: [{ id, name: `Thread ${id}` }] };
        if (input.action === "stackTrace")
          return { frames: [{ id, name: `Frame ${id}`, line: id, column: 1 }] };
        if (input.action === "scopes")
          return { scopes: [{ name: `Scope ${id}`, variablesReference: id, expensive: false }] };
        return {};
      });
      const ready = [
        { id: "target", name: "Quiet", ready: true },
        { id: "child", name: "Child", ready: true },
        { id: "running", name: "Running", ready: true },
      ];
      api.editor.debugPoll.mockResolvedValue({
        sequence: 2,
        terminated: false,
        connections: ready,
        events: [{ event: "stopped", connectionId: "child", threadId: 2 }],
      });
      await vi.advanceTimersByTimeAsync(300);
      expect(store.getSnapshot()).toMatchObject({
        phase: "paused",
        connectionId: "child",
        frameId: 2,
      });
      api.editor.debugPoll.mockResolvedValue({
        sequence: 3,
        terminated: false,
        connections:
          ending === "removed"
            ? [ready[0], ready[2]]
            : [ready[0], { ...ready[1], ready: false }, ready[2]],
        events: ending === "terminated" ? [{ event: "terminated", connectionId: "child" }] : [],
      });
      await vi.advanceTimersByTimeAsync(300);
      expect(store.getSnapshot()).toMatchObject({
        phase: "paused",
        connectionId: "target",
        threadId: 1,
        frameId: 1,
        frames: [{ id: 1, name: "Frame 1" }],
        scopes: [{ name: "Scope 1" }],
      });
      await store.selectTarget("running");
      expect(store.getSnapshot()).toMatchObject({ phase: "running", frames: [], scopes: [] });
      await store.selectTarget("target");
      expect(store.getSnapshot()).toMatchObject({ phase: "paused", frameId: 1 });
    } finally {
      await store.stop();
      client.clear();
    }
  },
);

it("restores a pause observed before the target finishes becoming ready", async () => {
  vi.useFakeTimers();
  api.editor.debugStart.mockReset().mockResolvedValue({ sessionId: "session" });
  api.editor.debugPoll.mockReset().mockResolvedValue({
    sequence: 1,
    terminated: false,
    connections: [{ id: "target", name: "Starting", ready: false }],
    events: [{ event: "stopped", connectionId: "target", threadId: 7 }],
  });
  api.editor.debugAction.mockReset().mockImplementation(async (input: EditorDebugActionInput) => {
    if (input.action === "threads") return { threads: [{ id: 1 }, { id: 7 }] };
    if (input.action === "stackTrace")
      return { frames: [{ id: input.threadId, name: "Paused frame", line: 1, column: 1 }] };
    return {};
  });
  const client = new QueryClient();
  const store = new EditorDebugStore(client, "/qa");
  try {
    await store.start({
      request: "launch",
      program: "index.js",
      args: [],
      port: 9229,
      stopOnEntry: true,
    });
    expect(store.getSnapshot()).toMatchObject({ connectionId: null, frames: [] });
    api.editor.debugPoll.mockResolvedValue({
      sequence: 2,
      terminated: false,
      connections: [{ id: "target", name: "Ready", ready: true }],
      events: [{ event: "ready", connectionId: "target" }],
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(store.getSnapshot()).toMatchObject({
      phase: "paused",
      connectionId: "target",
      threadId: 7,
      frames: [{ id: 7, name: "Paused frame" }],
    });
  } finally {
    await store.stop();
    client.clear();
  }
});

it.each(["terminated", "removed"] as const)(
  "selects a live target after the paused target is %s without a new stop event",
  async (ending) => {
    const { store, client } = await pausedSession();
    let completeScopes!: (value: object) => void;
    const scopes = new Promise<object>((resolve) => {
      completeScopes = resolve;
    });
    const originalAction = api.editor.debugAction.getMockImplementation()!;
    api.editor.debugAction.mockImplementation((input: EditorDebugActionInput) =>
      input.action === "scopes" && input.frameId === 2 ? scopes : originalAction(input),
    );
    try {
      const selection = store.selectFrame(2);
      api.editor.debugPoll.mockResolvedValue({
        sequence: 2,
        terminated: false,
        connections: [
          ...(ending === "terminated" ? [{ id: "target", name: "Old", ready: false }] : []),
          { id: "replacement", name: "Live", ready: true },
        ],
        events:
          ending === "terminated"
            ? [{ event: "terminated", connectionId: "target", text: "finished" }]
            : [],
      });
      await vi.advanceTimersByTimeAsync(300);
      completeScopes({ scopes: [{ name: "Old frame", variablesReference: 99, expensive: false }] });
      await selection;
      expect(store.getSnapshot()).toMatchObject({
        phase: "running",
        connectionId: "replacement",
        frameId: null,
        frames: [],
        scopes: [],
        threadId: null,
      });
      await store.command({ action: "threads" });
      expect(api.editor.debugAction).toHaveBeenLastCalledWith(
        expect.objectContaining({ connectionId: "replacement" }),
      );
    } finally {
      await store.stop();
      client.clear();
    }
  },
);
