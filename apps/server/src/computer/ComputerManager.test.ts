import { afterEach, describe, expect, it, vi } from "vitest";

import {
  COMPUTER_APP_LIST_MAX_LENGTH,
  type ComputerEvent,
  type ComputerUiNode,
  type ComputerWindow,
  type ThreadComputerState,
} from "@synara/contracts";
import { decodeComputerFrame } from "@synara/shared/computerFrame";

import {
  COMPUTER_ACTION_OBSERVATION_MAX_DIMENSION,
  ComputerBackendError,
  type ComputerBackendActionResult,
} from "./ComputerBackend.ts";
import { computerApprovalGate } from "./ComputerApprovalGate.ts";
import { COMPUTER_CONTROL_ENABLE_TIMEOUT_MS, ComputerManager } from "./ComputerManager.ts";
import { withComputerTask } from "./computerTaskContext.ts";
import { FakeComputerBackend } from "./FakeComputerBackend.ts";
import type { FrameSink } from "@synara/shared/frameTransport";

class RecordingSink implements FrameSink {
  readonly received: Uint8Array[] = [];
  open = true;

  send = (bytes: Uint8Array): void => {
    this.received.push(bytes);
  };
  bufferedAmount = (): number => 0;
  isOpen = (): boolean => this.open;
}

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve = () => {};
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function coveredCalculatorWindows(): readonly ComputerWindow[] {
  return [
    {
      id: "fake-browser",
      title: "Browser",
      bounds: { x: 0, y: 0, width: 1_920, height: 1_080 },
      focused: true,
      minimized: false,
      visible: true,
      stackingIndex: 0,
      occludedBy: [],
    },
    {
      id: "fake-calculator",
      title: "Calculator",
      bounds: { x: 1_050, y: 120, width: 420, height: 620 },
      focused: false,
      minimized: false,
      visible: true,
      stackingIndex: 1,
      occludedBy: ["fake-browser"],
    },
  ];
}

function semanticTextRoot(windowIds: readonly string[]): ComputerUiNode {
  return {
    role: "desktop",
    label: null,
    value: null,
    description: "Semantic text test desktop",
    frame: { x: 0, y: 0, width: 1_920, height: 1_080 },
    activationPoint: null,
    onScreen: true,
    windowId: null,
    children: windowIds.map((windowId, index) => ({
      role: "AXWindow",
      label: `Window ${index + 1}`,
      value: null,
      description: null,
      frame: { x: index * 400, y: 0, width: 360, height: 300 },
      activationPoint: null,
      onScreen: true,
      windowId,
      children: [
        {
          role: "AXTextArea",
          label: null,
          value: "",
          description: null,
          frame: { x: index * 400 + 20, y: 40, width: 320, height: 220 },
          activationPoint: { x: index * 400 + 180, y: 150 },
          onScreen: true,
          windowId,
          children: [],
        },
      ],
    })),
  };
}

function backgroundTargetBackend(root?: ComputerUiNode) {
  const ids = ["editor-a", "editor-b", "editor-a-other"];
  const windows = ids.map(
    (id, index): ComputerWindow => ({
      id,
      title: id,
      appName: index === 1 ? "Editor B" : "Editor A",
      pid: index === 1 ? 220 : 110,
      bounds: { x: index * 400, y: 0, width: 360, height: 300 },
      focused: false,
      minimized: false,
      visible: true,
    }),
  );
  return Object.assign(
    new FakeComputerBackend({
      windows,
      root: root ?? semanticTextRoot(ids),
      apps: [
        { pid: 110, name: "Editor A", bundleId: "app.editor.a", running: true, active: false },
        { pid: 220, name: "Editor B", bundleId: "app.editor.b", running: true, active: false },
      ],
    }),
    {
      exactTargetBackgroundInput: true,
      focusNeutralSemanticText: true,
      agentDialect: "macos" as const,
    },
  );
}

describe("ComputerManager window-scoped typing", () => {
  it.each([
    { reason: "several writable fields", root: semanticTextRoot(["editor-a", "editor-a"]) },
    { reason: "a complete tree without a field", root: semanticTextRoot([]) },
    {
      reason: "a truncated tree without a field",
      root: { ...semanticTextRoot([]), truncated: true },
    },
  ])("types through exact window keyboard focus for $reason", async ({ root }) => {
    const backend = backgroundTargetBackend(root);
    const type = vi.spyOn(backend, "typeText");
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    await expect(manager.typeText("a", "hello world", "editor-a")).resolves.toMatchObject({
      action: "computer_type_text",
      windowId: "editor-a",
    });
    expect(type).toHaveBeenCalledExactlyOnceWith("hello world", "editor-a");
    expect(backend.callsFor("focusWindow")).toHaveLength(0);
    expect(backend.callsFor("getState")).toHaveLength(1);

    await expect(manager.typeText("a", "x", "gone")).rejects.toMatchObject({
      code: "computer_target_not_found",
    });
    expect(type).toHaveBeenCalledTimes(1);

    await manager.dispose();
  });

  it("refuses typing when a cached miss cannot be checked against a fresh tree", async () => {
    const backend = backgroundTargetBackend(semanticTextRoot([]));
    const state = await backend.getState({ includeTree: true });
    const cached = { ...state, reusedTree: true };
    vi.spyOn(backend, "getState")
      .mockResolvedValueOnce(cached)
      .mockResolvedValueOnce({ ...state, root: undefined });
    const manager = new ComputerManager({ backend });
    try {
      await expect(manager.typeText("a", "hello", "editor-a")).rejects.toMatchObject({
        code: "computer_target_not_found",
      });
      expect(backend.callsFor("typeText")).toHaveLength(0);
    } finally {
      await manager.dispose();
    }
  });
});

describe("ComputerManager background task ownership", () => {
  it("lets separate apps progress while protecting one app's keyboard and modal state", async () => {
    const backend = backgroundTargetBackend();
    const manager = new ComputerManager({ backend });
    try {
      await manager.click("a", { windowId: "editor-a", x: 20, y: 50 });
      await manager.click("b", { windowId: "editor-b", x: 420, y: 50 });
      await manager.pressKey("a", "enter", "editor-a");
      await manager.pressKey("b", "enter", "editor-b");
      expect(backend.callsFor("pressKey")).toHaveLength(2);
      expect(backend.callsFor("raiseWindow")).toHaveLength(0);
      await expect(manager.pressKey("b", "enter", "editor-a-other")).rejects.toHaveProperty(
        "code",
        "computer_controlled_by_other_thread",
      );
      expect((await manager.getThreadState("b")).controlledByOtherThread).toBe(false);
      expect((await manager.getThreadState("b")).sharedPreviewUnavailable).toBe(true);
      await manager.releaseDesktopControl("a");
      expect((await manager.getThreadState("b")).sharedPreviewUnavailable).toBeUndefined();
      await manager.pressKey("b", "enter", "editor-a-other");
    } finally {
      await manager.dispose();
    }
  });

  it("allows independent semantic windows but blocks conflicting app-wide input", async () => {
    const backend = backgroundTargetBackend();
    const manager = new ComputerManager({ backend });
    try {
      await manager.typeText("a", "alpha", "editor-a");
      await manager.setValue("b", { windowId: "editor-a-other", role: "AXTextArea" }, "bravo");
      expect(backend.callsFor("focusWindow")).toHaveLength(0);
      await expect(
        manager.setValue("b", { windowId: "editor-a", role: "AXTextArea" }, "wrong"),
      ).rejects.toHaveProperty("code", "computer_controlled_by_other_thread");
      await expect(manager.pressKey("b", "enter", "editor-a-other")).rejects.toHaveProperty(
        "code",
        "computer_controlled_by_other_thread",
      );
      await manager.releaseDesktopControl("a");
      await manager.pressKey("b", "enter", "editor-a-other");
    } finally {
      await manager.dispose();
    }
  });

  it("keeps foreground, clipboard and drags globally exclusive", async () => {
    const backend = backgroundTargetBackend();
    const manager = new ComputerManager({ backend });
    try {
      await manager.pressKey("a", "enter", "editor-a");
      await expect(manager.writeClipboard("b", "clipboard")).rejects.toHaveProperty(
        "code",
        "computer_controlled_by_other_thread",
      );
      await expect(
        manager.drag(
          "b",
          { windowId: "editor-b", x: 420, y: 50 },
          { windowId: "editor-b", x: 440, y: 60 },
        ),
      ).rejects.toHaveProperty("code", "computer_controlled_by_other_thread");
      await expect(
        manager.activateWindow("b", "editor-b", VISIBLE_USE_AUTHORIZED),
      ).rejects.toHaveProperty("code", "computer_controlled_by_other_thread");
      expect(backend.callsFor("drag")).toHaveLength(0);
      expect(backend.callsFor("writeClipboard")).toHaveLength(0);
      expect(backend.callsFor("raiseWindow")).toHaveLength(0);
    } finally {
      await manager.dispose();
    }
  });

  it("protects a running app from another task's launch alias and permits other apps", async () => {
    const backend = backgroundTargetBackend();
    const manager = new ComputerManager({ backend });
    try {
      await manager.pressKey("a", "enter", "editor-a");
      await expect(manager.launchApp("b", "app.editor.a")).rejects.toHaveProperty(
        "code",
        "computer_controlled_by_other_thread",
      );
      await manager.launchApp("b", "Editor B");
      expect(backend.callsFor("launchApp")).toHaveLength(1);
    } finally {
      await manager.dispose();
    }
  });

  it("does not release a newer background turn after a late old completion", async () => {
    const backend = backgroundTargetBackend();
    const manager = new ComputerManager({ backend });
    try {
      await manager.withAgentActivity(
        "a",
        () => manager.pressKey("a", "enter", "editor-a"),
        undefined,
        "old",
      );
      await manager.releaseDesktopControl("a", "old");
      await manager.withAgentActivity(
        "a",
        () => manager.pressKey("a", "enter", "editor-a"),
        undefined,
        "new",
      );
      await manager.releaseDesktopControl("a", "old");
      await expect(manager.pressKey("b", "enter", "editor-a")).rejects.toHaveProperty(
        "code",
        "computer_controlled_by_other_thread",
      );
      await manager.releaseDesktopControl("a", "new");
      await manager.pressKey("b", "enter", "editor-a");
    } finally {
      await manager.dispose();
    }
  });

  it("does not inherit an evicted background turn on a later anonymous claim", async () => {
    let now = 0;
    const backend = backgroundTargetBackend();
    const manager = new ComputerManager({ backend, now: () => now, leaseIdleMs: 100 });
    try {
      await manager.withAgentActivity(
        "a",
        () => manager.pressKey("a", "enter", "editor-a"),
        undefined,
        "old-a",
      );
      now = 200;
      await manager.withAgentActivity(
        "b",
        () => manager.pressKey("b", "enter", "editor-a"),
        undefined,
        "turn-b",
      );
      await manager.releaseDesktopControl("b", "turn-b");
      await manager.withAgentActivity("a", () => manager.pressKey("a", "enter", "editor-a"));
      await manager.releaseDesktopControl("a", "current-a");
      await manager.pressKey("b", "enter", "editor-a");
    } finally {
      await manager.dispose();
    }
  });

  it("releases a completed background turn only after its admitted input drains", async () => {
    const backend = backgroundTargetBackend();
    const started = deferred();
    const finish = deferred();
    const press = vi.spyOn(backend, "pressKey").mockImplementationOnce(async () => {
      started.resolve();
      await finish.promise;
      return {};
    });
    const manager = new ComputerManager({ backend });
    const active = manager.withAgentActivity(
      "a",
      () => manager.pressKey("a", "enter", "editor-a"),
      undefined,
      "turn-a",
    );
    try {
      await started.promise;
      await manager.releaseDesktopControl("a", "turn-a");
      const next = manager.withAgentActivity(
        "b",
        () => manager.pressKey("b", "enter", "editor-a"),
        undefined,
        "turn-b",
      );
      expect(press).toHaveBeenCalledTimes(1);
      finish.resolve();
      await Promise.all([active, next]);
      expect(press).toHaveBeenCalledTimes(2);
    } finally {
      finish.resolve();
      await active;
      await manager.dispose();
    }
  });

  it("revokes a queued task without stopping the other app's active input", async () => {
    const backend = backgroundTargetBackend();
    const started = deferred();
    const finish = deferred();
    const stop = vi.fn(async () => {});
    Object.assign(backend, { stopInput: stop });
    const press = vi.spyOn(backend, "pressKey").mockImplementationOnce(async () => {
      started.resolve();
      await finish.promise;
      return {};
    });
    const manager = new ComputerManager({ backend });
    const active = manager.withAgentActivity(
      "b",
      () => manager.pressKey("b", "enter", "editor-b"),
      undefined,
      "turn-b",
    );
    try {
      await started.promise;
      const queued = manager.withAgentActivity(
        "a",
        () => manager.pressKey("a", "enter", "editor-a"),
        undefined,
        "turn-a",
      );
      const refused = expect(queued).rejects.toHaveProperty("controlRevoked", true);
      await manager.setControlEnabled("a", false);
      expect(stop).not.toHaveBeenCalled();
      finish.resolve();
      await Promise.all([active, refused]);
      expect(press).toHaveBeenCalledTimes(1);
    } finally {
      finish.resolve();
      await active;
      await manager.dispose();
    }
  });

  it("forwards exact key targets without focus changes and rejects window mismatches", async () => {
    const backend = backgroundTargetBackend();
    const press = vi.spyOn(backend, "pressKey");
    const manager = new ComputerManager({ backend });
    try {
      await manager.pressKey("a", "enter", "editor-a", {
        windowId: "editor-a",
        role: "AXTextArea",
      });
      expect(press).toHaveBeenCalledWith(
        "enter",
        "editor-a",
        expect.objectContaining({ node: expect.objectContaining({ windowId: "editor-a" }) }),
      );
      expect(backend.callsFor("focusWindow")).toHaveLength(0);
      await expect(
        manager.pressKey("a", "enter", "editor-a", { windowId: "editor-b", role: "AXTextArea" }),
      ).rejects.toHaveProperty("code", "computer_target_invalid");
      expect(press).toHaveBeenCalledTimes(1);
    } finally {
      await manager.dispose();
    }
  });

  it("pauses after observed launch activation without losing the launch outcome or replaying", async () => {
    const backend = backgroundTargetBackend();
    const launch = vi.spyOn(backend, "launchApp").mockResolvedValue({
      computerId: backend.computerId,
      app: "Editor A",
      pid: 110,
      window: (await backend.listWindows())[0]!,
      focusChangedDuringLaunch: true,
    });
    Object.assign(backend, { checkInputReady: async () => {} });
    const manager = new ComputerManager({ backend });
    try {
      const result = await manager.launchApp("a", "Editor A");
      expect(result.focusChangedDuringLaunch).toBe(true);
      await expect(manager.pressKey("a", "enter", "editor-a")).rejects.toHaveProperty("inputPause");
      expect(launch).toHaveBeenCalledTimes(1);
      await withComputerTask({ threadId: "a" }, () => manager.getState({ windowId: "editor-a" }));
      await manager.pressKey("a", "enter", "editor-a");
    } finally {
      await manager.dispose();
    }
  });

  it("retains a bounded list of previously observed app names without probing", async () => {
    const backend = backgroundTargetBackend();
    const manager = new ComputerManager({ backend });
    try {
      await manager.listWindows();
      backend.emitWindowsChanged([]);
      const reads = backend.callsFor("listWindows").length;
      expect(manager.observedAppNames()).toEqual(["Editor B", "Editor A"]);
      expect(backend.callsFor("listWindows")).toHaveLength(reads);
    } finally {
      await manager.dispose();
    }
  });
});

describe("ComputerManager and FakeComputerBackend", () => {
  it("publishes thread snapshots, activity transitions, and backend window events", async () => {
    const backend = new FakeComputerBackend({
      now: () => "2026-08-15T00:00:00.000Z",
    });
    const manager = new ComputerManager({ backend });
    const events: Array<{ type: string; state?: { agentActive: boolean } }> = [];
    manager.onEvent((event) => {
      events.push({
        type: event.type,
        ...("state" in event ? { state: { agentActive: event.state.agentActive } } : {}),
      });
    });

    const initial = await manager.getThreadState("thread-1");
    expect(initial.threadId).toBe("thread-1");
    expect(initial.version).toBeGreaterThanOrEqual(0);

    const result = await manager.withAgentActivity("thread-1", async () => {
      const active = events.findLast((event) => event.type === "computer.thread-state");
      expect(active?.state?.agentActive).toBe(true);
      return await manager.click("thread-1", {
        label: "Calculate",
        role: "button",
      });
    });
    expect(result.point).toEqual({ x: 1_180, y: 228 });
    expect(
      events.filter((event) => event.type === "computer.thread-state").length,
    ).toBeGreaterThanOrEqual(3);
    expect(events.at(-1)?.state?.agentActive).toBe(false);

    const newWindow = {
      id: "fake-notes",
      title: "Notes",
      appName: "org.kde.kwrite",
      bounds: { x: 200, y: 200, width: 500, height: 400 },
      focused: true,
      minimized: false,
      visible: true,
    };
    backend.emitWindowsChanged([newWindow]);
    await Promise.resolve();
    await Promise.resolve();
    const refreshed = await manager.getThreadState("thread-1");
    expect(refreshed.windows).toEqual([newWindow]);
    expect(events.some((event) => event.type === "computer.windows-changed")).toBe(true);

    await manager.dispose();
  });

  it("republishes every thread when backend health changes, without touching the backend", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    const states: ThreadComputerState[] = [];
    manager.onEvent((event) => {
      if (event.type === "computer.thread-state") states.push(event.state);
    });
    await manager.listWindows();
    const seeded = await Promise.all([
      manager.getThreadState("thread-a"),
      manager.getThreadState("thread-b"),
    ]);
    expect(seeded.map((state) => state.health.status)).toEqual(["connected", "connected"]);
    const callsBeforeHealth = backend.calls.length;

    backend.emitHealthChanged({
      status: "reconnecting",
      consecutiveFailures: 1,
      reconnects: 0,
      lastFailure: {
        message: "The backend vanished",
        at: "2026-08-16T10:00:00.000Z",
      },
      captureAvailable: false,
    });

    expect(backend.calls).toHaveLength(callsBeforeHealth);
    const degraded = ["thread-a", "thread-b"].map((threadId) =>
      states.findLast((state) => state.threadId === threadId),
    );
    expect(degraded.map((state) => state?.health.status)).toEqual(["reconnecting", "reconnecting"]);
    expect(degraded.map((state) => state?.availability.kind)).toEqual([
      "backend-unavailable",
      "backend-unavailable",
    ]);
    expect(degraded[0]?.availability).toMatchObject({
      message: expect.stringContaining("The backend vanished"),
    });
    expect(degraded[0]?.version).toBeGreaterThan(seeded[0]!.version);

    backend.emitHealthChanged({
      status: "connected",
      consecutiveFailures: 0,
      reconnects: 1,
      lastFailure: {
        message: "The backend vanished",
        at: "2026-08-16T10:00:00.000Z",
      },
      captureAvailable: true,
    });

    const recovered = await manager.getThreadState("thread-a");
    expect(recovered.availability).toEqual({
      kind: "available",
      backend: "fake",
    });
    expect(recovered.health).toMatchObject({
      status: "connected",
      reconnects: 1,
    });

    await manager.dispose();
  });

  it("answers getStatus without a thread, corrected by live health", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });

    const status = await manager.getStatus();
    expect(status.computerId).toBe("desktop");
    expect(status.availability).toEqual({ kind: "available", backend: "fake" });
    expect(status.health.status).toBe("connected");
    expect(status.capabilities.input).toBe(true);
    expect(backend.calls.map((call) => call.method)).not.toContain("getState");
    expect(backend.calls.map((call) => call.method)).toContain("probeAvailability");
    expect(backend.calls.map((call) => call.method)).not.toContain("availability");

    await manager.listWindows();

    backend.emitHealthChanged({
      status: "reconnecting",
      consecutiveFailures: 2,
      reconnects: 1,
      lastFailure: {
        message: "The backend vanished",
        at: "2026-08-16T10:00:00.000Z",
      },
      captureAvailable: false,
    });
    const degraded = await manager.getStatus();
    expect(degraded.health.status).toBe("reconnecting");
    expect(degraded.availability).toMatchObject({
      kind: "backend-unavailable",
      message: expect.stringContaining("The backend vanished"),
    });

    await manager.dispose();
  });

  it("reports a failed availability probe as backend-unavailable instead of throwing", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });

    backend.failNext("probeAvailability", new Error("probe exploded"));
    const status = await manager.getStatus();
    expect(status.availability).toMatchObject({
      kind: "backend-unavailable",
      message: expect.stringContaining("probe exploded"),
    });

    await manager.listWindows();
    backend.failNext("availability", new Error("live read exploded"));
    const engaged = await manager.getStatus();
    expect(engaged.availability).toMatchObject({
      kind: "backend-unavailable",
      message: expect.stringContaining("live read exploded"),
    });

    await manager.dispose();
  });

  it("clamps an oversized backend error before it reaches a state payload", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });

    const oversized = "E".repeat(100_000);
    backend.failNext("probeAvailability", new Error(oversized));
    const state = await manager.getThreadState("thread-oversize");

    expect(state.lastError).toBeDefined();
    expect(state.lastError!.length).toBeLessThanOrEqual(2_048);
    expect(state.availability.kind).toBe("backend-unavailable");
    if (state.availability.kind === "backend-unavailable") {
      expect(state.availability.message.length).toBeLessThanOrEqual(2_048);
    }

    await manager.dispose();
  });

  it("dispatches a supported semantic click once and never retries an uncertain AX effect", async () => {
    const backend = Object.assign(new FakeComputerBackend(), {
      agentDialect: "macos" as const,
      supportsAction: (_target: unknown, action: string) => action === "AXPress",
    });
    const press = vi.spyOn(backend, "performAction").mockResolvedValue({
      effect: "dispatched-unknown",
      verified: "unverifiable",
    });
    const manager = new ComputerManager({ backend });
    await manager.click("thread-1", { label: "Calculate", role: "button" });
    expect(press).toHaveBeenCalledTimes(1);
    expect(press.mock.calls[0]?.[1]).toBe("AXPress");
    expect(backend.callsFor("click")).toHaveLength(0);
    press.mockRejectedValueOnce(new Error("Unknown dispatch"));
    await expect(manager.click("thread-1", { label: "Calculate", role: "button" })).rejects.toThrow(
      "Unknown dispatch",
    );
    expect(press).toHaveBeenCalledTimes(2);
    expect(backend.callsFor("click")).toHaveLength(0);
    await manager.doubleClick("thread-1", {
      label: "Calculate",
      role: "button",
    });
    await manager.click("thread-1", { label: "Calculate", role: "button" }, ["shift"]);
    expect(press).toHaveBeenCalledTimes(2);
    expect(backend.callsFor("doubleClick")).toHaveLength(1);
    expect(backend.callsFor("click")).toHaveLength(1);
    await manager.dispose();
  });

  it("re-walks a fresh tree when a cached-tree target lookup misses", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    const realGetState = backend.getState.bind(backend);
    let calls = 0;
    vi.spyOn(backend, "getState").mockImplementation(async (options) => {
      calls += 1;
      const state = await realGetState(options);
      if (calls === 1 && state.root) {
        return {
          ...state,
          reusedTree: true,
          root: {
            ...state.root,
            children: state.root.children.map((child) => ({
              ...child,
              children: [],
            })),
          },
        };
      }
      return state;
    });

    const result = await manager.click("thread-1", {
      label: "Calculate",
      role: "button",
    });
    expect(result.point).toEqual({ x: 1_180, y: 228 });
    expect(calls).toBe(2);
    expect(backend.callsFor("getState")[0]?.args[0]).toMatchObject({
      reuseRecentTree: true,
    });
    expect(backend.callsFor("getState")[1]?.args[0]).not.toMatchObject({
      reuseRecentTree: true,
    });
    await manager.dispose();
  });

  it("falls back to a coordinate click when no AXPress token is advertised", async () => {
    const backend = Object.assign(new FakeComputerBackend(), {
      agentDialect: "macos" as const,
      supportsAction: () => false,
    });
    const press = vi.spyOn(backend, "performAction");
    const manager = new ComputerManager({ backend });
    await manager.click("thread-1", { label: "Calculate", role: "button" });
    expect(press).not.toHaveBeenCalled();
    expect(backend.callsFor("click")).toHaveLength(1);
    await manager.dispose();
  });

  it("performs semantic writes only against a fresh, unambiguous snapshot", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });

    await expect(manager.setValue("thread-1", { label: "Display" }, "468")).resolves.toMatchObject({
      action: "computer_set_value",
      value: "468",
    });
    await expect(
      manager.performAction("thread-1", { label: "Calculate", role: "button" }, "activate"),
    ).resolves.toMatchObject({
      action: "computer_perform_action",
      point: { x: 1_180, y: 228 },
    });
    await expect(
      manager.selectText("thread-1", { label: "Display" }, { start: 0, length: 2 }),
    ).resolves.toMatchObject({
      action: "computer_select_text",
      value: "46",
    });

    await expect(manager.click("thread-1", { x: 1_920, y: 1_080 })).rejects.toMatchObject({
      code: "computer_target_offscreen",
    });
    await expect(manager.click("thread-1", { x: 10 })).rejects.toMatchObject({
      code: "computer_target_invalid",
    });

    await expect(
      manager.scroll("thread-1", { windowId: "fake-calculator" }, 0, 300),
    ).resolves.toMatchObject({
      action: "computer_scroll",
      point: { x: 1_260, y: 430 },
    });
    await expect(manager.setValue("thread-1", {}, "468")).rejects.toMatchObject({
      code: "computer_target_invalid",
    });
    await expect(manager.performAction("thread-1", {}, "activate")).rejects.toMatchObject({
      code: "computer_target_invalid",
    });
    await expect(manager.selectText("thread-1", {}, { start: 0, length: 1 })).rejects.toMatchObject(
      {
        code: "computer_target_invalid",
      },
    );

    await manager.dispose();
  });

  it("reveals a hover target without changing keyboard aim", async () => {
    const backend = new FakeComputerBackend({
      windows: coveredCalculatorWindows(),
    });
    const manager = new ComputerManager({ backend });
    await manager.moveCursor("thread-1", { x: 100, y: 100 });
    const cleared = backend.callsFor("clearFocusWindow").length;
    await manager.moveCursor("thread-1", {
      x: 1_100,
      y: 200,
      windowId: "fake-calculator",
    });
    expect(backend.callsFor("raiseWindow").at(-1)?.args).toEqual(["fake-calculator"]);
    expect(backend.callsFor("focusWindow")).toHaveLength(0);
    expect(backend.callsFor("clearFocusWindow")).toHaveLength(cleared);
    expect(backend.callsFor("moveCursor").at(-1)?.args[0]).toEqual({
      x: 1_100,
      y: 200,
    });
    await manager.dispose();
  });

  it("raises a target window before focusing it and scopes a coordinate click to it", async () => {
    const backend = new FakeComputerBackend({
      windows: coveredCalculatorWindows(),
    });
    const manager = new ComputerManager({ backend });

    await manager.click("thread-1", { label: "Calculate", role: "button" });
    expect(
      backend.calls
        .map((call) => call.method)
        .filter((method) => ["raiseWindow", "focusWindow", "click"].includes(method)),
    ).toEqual(["raiseWindow", "focusWindow", "click"]);
    expect(backend.callsFor("raiseWindow").at(-1)?.args).toEqual(["fake-calculator"]);

    const perceptionCalls = backend.callsFor("getState").length;
    const scoped = await manager.click("thread-1", {
      x: 1_100,
      y: 200,
      windowId: "fake-calculator",
    });
    expect(scoped.point).toEqual({ x: 1_100, y: 200 });
    expect(backend.callsFor("raiseWindow").at(-1)?.args).toEqual(["fake-calculator"]);
    expect(backend.callsFor("focusWindow").at(-1)?.args).toEqual(["fake-calculator"]);
    expect(backend.callsFor("click").at(-1)?.args[0]).toEqual({
      x: 1_100,
      y: 200,
    });
    expect(backend.callsFor("getState")).toHaveLength(perceptionCalls);

    await expect(
      manager.click("thread-1", { x: 40, y: 40, windowId: "fake-calculator" }),
    ).rejects.toMatchObject({ code: "computer_target_offscreen" });
    await expect(
      manager.click("thread-1", { x: 40, y: 40, windowId: "gone" }),
    ).rejects.toMatchObject({
      code: "computer_target_not_found",
      notFound: true,
    });

    await manager.dispose();
  });

  it("scopes a drag to the window its origin names", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });

    await manager.drag(
      "thread-1",
      { x: 1_100, y: 200, windowId: "fake-calculator" },
      { x: 1_200, y: 400, windowId: "fake-calculator" },
      400,
    );
    expect(backend.callsFor("focusWindow").at(-1)?.args).toEqual(["fake-calculator"]);
    expect(backend.callsFor("drag").at(-1)?.args).toEqual([
      { x: 1_100, y: 200 },
      { x: 1_200, y: 400 },
      400,
    ]);

    await manager.dispose();
  });

  it("keeps window targeting working on a backend that cannot raise windows", async () => {
    const backend = new FakeComputerBackend();
    (backend as unknown as { raiseWindow?: undefined }).raiseWindow = undefined;
    const manager = new ComputerManager({ backend });

    await expect(
      manager.click("thread-1", { label: "Calculate", role: "button" }),
    ).resolves.toMatchObject({ point: { x: 1_180, y: 228 } });
    expect(backend.callsFor("raiseWindow")).toHaveLength(0);
    expect(backend.callsFor("focusWindow").at(-1)?.args).toEqual(["fake-calculator"]);

    await manager.dispose();
  });

  it("refuses a covered target the desktop cannot raise, and clicks it once it can", async () => {
    const backend = new FakeComputerBackend({
      windows: coveredCalculatorWindows(),
    });
    (backend as unknown as { raiseWindow?: undefined }).raiseWindow = undefined;
    const manager = new ComputerManager({ backend });

    const covered = manager.click("thread-1", {
      x: 1_100,
      y: 200,
      windowId: "fake-calculator",
    });
    await expect(covered).rejects.toMatchObject({
      code: "computer_target_occluded",
    });
    await expect(covered).rejects.toThrow(/Browser/);
    expect(backend.callsFor("click")).toHaveLength(0);
    expect(backend.callsFor("focusWindow")).toHaveLength(0);

    await expect(
      manager.click("thread-1", { label: "Calculate", role: "button" }),
    ).rejects.toMatchObject({ code: "computer_target_occluded" });

    await expect(
      manager.click("thread-1", { x: 1_100, y: 200, windowId: "fake-browser" }),
    ).resolves.toMatchObject({
      point: { x: 1_100, y: 200 },
      windowId: "fake-browser",
    });

    await manager.dispose();
  });

  it("refuses a covered target when the raise itself fails", async () => {
    const backend = new FakeComputerBackend({
      windows: coveredCalculatorWindows(),
    });
    const manager = new ComputerManager({ backend });
    backend.failNext("raiseWindow", new Error("plugin has no raiseWindow"));

    await expect(
      manager.click("thread-1", {
        x: 1_100,
        y: 200,
        windowId: "fake-calculator",
      }),
    ).rejects.toThrow(/plugin has no raiseWindow/);
    expect(backend.callsFor("click")).toHaveLength(0);

    await expect(
      manager.click("thread-1", {
        x: 1_100,
        y: 200,
        windowId: "fake-calculator",
      }),
    ).resolves.toMatchObject({
      point: { x: 1_100, y: 200 },
      windowId: "fake-calculator",
    });

    await manager.dispose();
  });

  it("routes keyboard input to a named window and leaves focus alone without one", async () => {
    const backend = new FakeComputerBackend({
      windows: coveredCalculatorWindows(),
    });
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    await expect(manager.typeText("thread-1", "12", "fake-calculator")).resolves.toMatchObject({
      action: "computer_type_text",
      windowId: "fake-calculator",
    });
    expect(backend.callsFor("raiseWindow").at(-1)?.args).toEqual(["fake-calculator"]);
    expect(backend.callsFor("focusWindow").at(-1)?.args).toEqual(["fake-calculator"]);

    await expect(manager.pressKey("thread-1", "enter", "fake-browser")).resolves.toMatchObject({
      windowId: "fake-browser",
    });
    expect(backend.callsFor("focusWindow").at(-1)?.args).toEqual(["fake-browser"]);
    await expect(manager.hotkey("thread-1", ["ctrl", "t"], "fake-browser")).resolves.toMatchObject({
      windowId: "fake-browser",
    });

    const focusCalls = backend.callsFor("focusWindow").length;
    await expect(manager.typeText("thread-1", "9")).resolves.not.toHaveProperty("windowId");
    expect(backend.callsFor("focusWindow")).toHaveLength(focusCalls);
    expect(backend.callsFor("clearFocusWindow")).toHaveLength(1);

    const typeCalls = backend.callsFor("typeText").length;
    await expect(manager.typeText("thread-1", "9", "gone")).rejects.toMatchObject({
      code: "computer_target_not_found",
      notFound: true,
    });
    expect(backend.callsFor("typeText")).toHaveLength(typeCalls);

    await manager.dispose();
  });

  it("explains a scoped injection the desktop refused, and passes other failures through", async () => {
    const backend = new FakeComputerBackend({
      windows: coveredCalculatorWindows(),
    });
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    backend.failNext(
      "click",
      new ComputerBackendError("The computer backend rejected pressButton.", {
        retryable: true,
        rejectedOperation: "pressButton",
      }),
    );
    const refused = manager.click("thread-1", {
      x: 1_100,
      y: 200,
      windowId: "fake-calculator",
    });
    await expect(refused).rejects.toMatchObject({
      code: "computer_target_refused",
    });
    await expect(refused).rejects.toThrow(/no input was sent/);
    await expect(refused).rejects.toThrow(/label instead of a coordinate/);

    backend.failNext(
      "click",
      new ComputerBackendError("The computer backend rejected pressButton.", {
        rejectedOperation: "pressButton",
      }),
    );
    await expect(manager.click("thread-1", { x: 1_100, y: 200 })).rejects.toThrow(
      /computer backend rejected pressButton/,
    );

    backend.failNext("click", new ComputerBackendError("session bus disconnected"));
    await expect(
      manager.click("thread-1", {
        x: 1_100,
        y: 200,
        windowId: "fake-calculator",
      }),
    ).rejects.toThrow(/session bus disconnected/);

    await manager.dispose();
  });

  describe("the post-action settle", () => {
    const ENV = ["SYNARA_CUA_CONDITIONAL_SETTLE", "SYNARA_CUA_ACTION_SETTLE_MS"] as const;
    const savedEnv = new Map<string, string | undefined>();

    afterEach(() => {
      for (const name of ENV) {
        if (savedEnv.has(name)) {
          const value = savedEnv.get(name);
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
      savedEnv.clear();
      vi.restoreAllMocks();
    });

    const setEnv = (name: (typeof ENV)[number], value: string | undefined) => {
      if (!savedEnv.has(name)) savedEnv.set(name, process.env[name]);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };

    const settleWaitedFor = (
      spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } },
      ms: number,
    ) => spy.mock.calls.some((call) => call[1] === ms);

    class ProvenBackend extends FakeComputerBackend {
      proof: ComputerBackendActionResult = {};
      override async pressKey(key: string): Promise<ComputerBackendActionResult> {
        const result = await super.pressKey(key);
        return { ...result, ...this.proof };
      }
    }

    const pressThenObserve = (manager: ComputerManager, spy = vi.spyOn(globalThis, "setTimeout")) =>
      manager
        .withAgentActivity("thread-1", async () => {
          await manager.pressKey("thread-1", "enter");
          return manager.captureActionScreenshot();
        })
        .then((observation) => ({ observation, spy }));

    it("SYNARA_CUA_CONDITIONAL_SETTLE=0 restores the fixed wait even on a verified effect", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "0");
      const backend = new ProvenBackend();
      backend.proof = { effect: "verified", verified: "confirmed" };
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const { spy } = await pressThenObserve(manager);
      expect(settleWaitedFor(spy, 60)).toBe(true);
      await manager.dispose();
    });

    it("skips the wait on a verified effect by default — no flag needed", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", undefined);
      const backend = new ProvenBackend();
      backend.proof = { effect: "verified", verified: "confirmed" };
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const { spy } = await pressThenObserve(manager);
      expect(settleWaitedFor(spy, 60)).toBe(false);
      await manager.dispose();
    });

    it("SYNARA_CUA_ACTION_SETTLE_MS overrides the wait, and an explicit 0 removes it", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", undefined);
      setEnv("SYNARA_CUA_ACTION_SETTLE_MS", "45");
      const manager = new ComputerManager({ backend: new FakeComputerBackend() });
      const { spy } = await pressThenObserve(manager);
      expect(settleWaitedFor(spy, 45)).toBe(true);
      await manager.dispose();

      setEnv("SYNARA_CUA_ACTION_SETTLE_MS", "0");
      const zeroed = new ComputerManager({ backend: new FakeComputerBackend() });
      const zero = await pressThenObserve(zeroed);
      expect(zero.spy.mock.calls.some((call) => call[1] === 0)).toBe(false);
      await zeroed.dispose();
    });

    it("a constructor override wins over SYNARA_CUA_ACTION_SETTLE_MS", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", undefined);
      setEnv("SYNARA_CUA_ACTION_SETTLE_MS", "45");
      const manager = new ComputerManager({
        backend: new FakeComputerBackend(),
        actionSettleMs: 60,
      });
      const { spy } = await pressThenObserve(manager);
      expect(settleWaitedFor(spy, 60)).toBe(true);
      expect(settleWaitedFor(spy, 45)).toBe(false);
      await manager.dispose();
    });

    it("SYNARA_CUA_CONDITIONAL_SETTLE skips the wait on a confirmed read-back", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const backend = new ProvenBackend();
      backend.proof = { verified: "confirmed" };
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const { spy } = await pressThenObserve(manager);
      expect(settleWaitedFor(spy, 60)).toBe(false);
      await manager.dispose();
    });

    it.each([
      ["an unconfirmed read-back", { verified: "unconfirmed" }],
      ["an unknown dispatch", { effect: "dispatched-unknown" }],
    ] as const)("SYNARA_CUA_CONDITIONAL_SETTLE keeps the wait after %s", async (_label, proof) => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const backend = new ProvenBackend();
      backend.proof = proof;
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const { spy } = await pressThenObserve(manager);
      expect(settleWaitedFor(spy, 60)).toBe(true);
      await manager.dispose();
    });

    it("consumes the proof once: a second observation in the same call settles again", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const backend = new ProvenBackend();
      backend.proof = { effect: "verified" };
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const spy = vi.spyOn(globalThis, "setTimeout");
      await manager.withAgentActivity("thread-1", async () => {
        await manager.pressKey("thread-1", "enter");
        await manager.captureActionScreenshot();
        expect(settleWaitedFor(spy, 60)).toBe(false);
        await manager.captureActionScreenshot();
        expect(settleWaitedFor(spy, 60)).toBe(true);
      });
      await manager.dispose();
    });

    it("a second action's verdict replaces the first inside one call", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const backend = new ProvenBackend();
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const spy = vi.spyOn(globalThis, "setTimeout");
      await manager.withAgentActivity("thread-1", async () => {
        backend.proof = { effect: "verified" };
        await manager.pressKey("thread-1", "enter");
        backend.proof = { effect: "dispatched-unknown" };
        await manager.pressKey("thread-1", "enter");
        await manager.captureActionScreenshot();
        expect(settleWaitedFor(spy, 60)).toBe(true);
      });
      await manager.dispose();
    });

    it("a verdict never waives a later call's settle", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const backend = new ProvenBackend();
      backend.proof = { effect: "verified" };
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const spy = vi.spyOn(globalThis, "setTimeout");
      await manager.withAgentActivity("thread-1", async () => {
        await manager.pressKey("thread-1", "enter");
      });
      await manager.withAgentActivity("thread-1", async () => {
        await manager.captureActionScreenshot();
        expect(settleWaitedFor(spy, 60)).toBe(true);
      });
      await manager.dispose();
    });

    const pressThenObserveWindow = (
      manager: ComputerManager,
      spy = vi.spyOn(globalThis, "setTimeout"),
    ) =>
      manager
        .withAgentActivity("thread-1", async () => {
          await manager.pressKey("thread-1", "enter");
          return manager.captureActionScreenshot("fake-terminal");
        })
        .then((observation) => ({ observation, spy }));

    it("prefers the driver's observed settle when the backend offers it and a window is known", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", undefined);
      const backend = new ProvenBackend({ waitForSettle: true });
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const { spy } = await pressThenObserveWindow(manager);
      const settleCalls = backend.callsFor("waitForSettle");
      expect(settleCalls).toHaveLength(1);
      expect(settleCalls[0]?.args[0]).toMatchObject({
        windowId: "fake-terminal",
        timeoutMs: 5_000,
        quietMs: 60,
      });
      expect(settleWaitedFor(spy, 60)).toBe(false);
      await manager.dispose();
    });

    it("falls back to the fixed wait without a window hint, even when the observer exists", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", undefined);
      const backend = new ProvenBackend({ waitForSettle: true });
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const { spy } = await pressThenObserve(manager);
      expect(backend.callsFor("waitForSettle")).toHaveLength(0);
      expect(settleWaitedFor(spy, 60)).toBe(true);
      await manager.dispose();
    });

    it.each([
      ["Unknown tool: wait_for_settle [effect=not-dispatched; automatic replay is forbidden]"],
      ["Unsupported computer host request."],
    ] as const)(
      "a backend that cannot name the tool falls back once and is never probed again — %s",
      async (refusalMessage) => {
        setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", undefined);
        let probes = 0;
        const backend = new ProvenBackend({
          waitForSettle: () => {
            probes += 1;
            throw new Error(refusalMessage);
          },
        });
        const manager = new ComputerManager({ backend, actionSettleMs: 60 });
        const spy = vi.spyOn(globalThis, "setTimeout");
        await pressThenObserveWindow(manager);
        expect(probes).toBe(1);
        expect(settleWaitedFor(spy, 60)).toBe(true);
        expect(backend.callsFor("pressKey")).toHaveLength(1);
        expect(backend.callsFor("captureScreenshot")).toHaveLength(1);
        spy.mockClear();
        await pressThenObserveWindow(manager);
        expect(probes).toBe(1);
        expect(backend.callsFor("waitForSettle")).toHaveLength(1);
        expect(settleWaitedFor(spy, 60)).toBe(true);
        await manager.dispose();
      },
    );

    it("a transient observer failure falls back for that call but does not poison the probe", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", undefined);
      let fail = true;
      const backend = new ProvenBackend({
        waitForSettle: () => {
          if (fail)
            throw new Error(
              "wait_for_settle: window_id 42 is closed, stale, or unknown to WindowServer",
            );
          return { settled: true, waitedMs: 30 };
        },
      });
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const spy = vi.spyOn(globalThis, "setTimeout");
      await pressThenObserveWindow(manager);
      expect(backend.callsFor("waitForSettle")).toHaveLength(1);
      expect(settleWaitedFor(spy, 60)).toBe(true);
      fail = false;
      spy.mockClear();
      await pressThenObserveWindow(manager);
      expect(backend.callsFor("waitForSettle")).toHaveLength(2);
      expect(settleWaitedFor(spy, 60)).toBe(false);
      await manager.dispose();
    });

    it("a proven effect still skips the wait entirely, observer included", async () => {
      setEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const backend = new ProvenBackend({ waitForSettle: true });
      backend.proof = { effect: "verified" };
      const manager = new ComputerManager({ backend, actionSettleMs: 60 });
      const { spy } = await pressThenObserveWindow(manager);
      expect(backend.callsFor("waitForSettle")).toHaveLength(0);
      expect(settleWaitedFor(spy, 60)).toBe(false);
      await manager.dispose();
    });
  });

  it("attributes every action event to the thread that drove it", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    const actions: Array<{ action: string; threadId?: string }> = [];
    manager.onEvent((event) => {
      if (event.type !== "computer.action") return;
      actions.push({
        action: event.action,
        ...(event.threadId === undefined ? {} : { threadId: event.threadId }),
      });
    });

    await manager.launchApp("thread-1", "kcalc");
    await manager.click("thread-1", { x: 10, y: 10 });
    await manager.doubleClick("thread-1", { x: 10, y: 10 });
    await manager.rightClick("thread-1", { x: 10, y: 10 });
    await manager.moveCursor("thread-1", { x: 10, y: 10 });
    await manager.drag("thread-1", { x: 10, y: 10 }, { x: 20, y: 20 });
    await manager.scroll("thread-1", null, 0, 12);
    await manager.typeText("thread-1", "hi");
    await manager.pressKey("thread-1", "enter");
    await manager.hotkey("thread-1", ["ctrl", "s"]);
    await manager.writeClipboard("thread-1", "clip");
    await manager.readClipboard("thread-1");
    await manager.setValue("thread-1", { label: "Display" }, "12");
    await manager.performAction("thread-1", { label: "Calculate", role: "button" }, "activate");
    await manager.selectText("thread-1", { label: "Display" }, { start: 0, length: 1 });

    expect(actions).toEqual([
      { action: "computer_launch_app", threadId: "thread-1" },
      { action: "computer_click", threadId: "thread-1" },
      { action: "computer_click", threadId: "thread-1" },
      { action: "computer_click", threadId: "thread-1" },
      { action: "computer_move_cursor", threadId: "thread-1" },
      { action: "computer_drag", threadId: "thread-1" },
      { action: "computer_scroll", threadId: "thread-1" },
      { action: "computer_type_text", threadId: "thread-1" },
      { action: "computer_press_key", threadId: "thread-1" },
      { action: "computer_press_key", threadId: "thread-1" },
      { action: "computer_write_clipboard", threadId: "thread-1" },
      { action: "computer_read_clipboard", threadId: "thread-1" },
      { action: "computer_set_value", threadId: "thread-1" },
      { action: "computer_perform_action", threadId: "thread-1" },
      { action: "computer_select_text", threadId: "thread-1" },
    ]);

    await manager.dispose();
  });

  it("carries clipboard text on the shared action result, and refuses it without backend support", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });

    await manager.writeClipboard("thread-1", "shared text");
    await expect(manager.readClipboard("thread-1")).resolves.toMatchObject({
      action: "computer_read_clipboard",
      value: "shared text",
    });

    // Reads are bounded by the contract limit on value; writes are not, so a large paste cannot come back through the result field.
    await manager.writeClipboard("thread-1", "x".repeat(16 * 1024 + 1));
    await expect(manager.readClipboard("thread-1")).rejects.toThrow(/more than the 16384/);

    const withoutClipboard = new ComputerManager({
      backend: new Proxy(new FakeComputerBackend(), {
        get: (target, property, receiver) =>
          property === "readClipboard" || property === "writeClipboard"
            ? undefined
            : Reflect.get(target, property, receiver),
      }),
    });
    await expect(withoutClipboard.readClipboard("thread-1")).rejects.toThrow(
      /does not support clipboard access/,
    );
    await expect(withoutClipboard.writeClipboard("thread-1", "nope")).rejects.toThrow(
      /does not support clipboard access/,
    );

    await manager.dispose();
    await withoutClipboard.dispose();
  });

  it("refuses paste before replacing clipboard contents it cannot preserve", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    vi.spyOn(backend, "readClipboard").mockRejectedValue(new Error("clipboard contains an image"));
    try {
      await expect(manager.paste("thread-1", "replacement")).rejects.toThrow(/preserve/);
      expect(backend.callsFor("writeClipboard")).toHaveLength(0);
      expect(backend.callsFor("hotkey")).toHaveLength(0);
    } finally {
      await manager.dispose();
    }
  });

  it.each([false, true])(
    "restores native clipboard content after paste failure=%s without replay",
    async (fails) => {
      const restore = vi.fn(async () => true);
      const prepare = vi.fn(async () => restore);
      const backend = Object.assign(new FakeComputerBackend(), { prepareClipboardPaste: prepare });
      const manager = new ComputerManager({ backend, actionSettleMs: 0 });
      const failure = new Error("keyboard outcome unknown");
      if (fails) backend.failNext("hotkey", failure);
      try {
        const result = manager.paste("thread-1", { imagePath: "/workspace/image.png" });
        if (fails) await expect(result).rejects.toBe(failure);
        else await expect(result).resolves.toMatchObject({ clipboardRestored: true });
        expect(prepare).toHaveBeenCalledWith({ imagePath: "/workspace/image.png" });
        expect(restore).toHaveBeenCalledTimes(1);
        expect(backend.callsFor("hotkey")).toHaveLength(1);
        expect(backend.callsFor("readClipboard")).toHaveLength(0);
        expect(backend.callsFor("writeClipboard")).toHaveLength(0);
      } finally {
        await manager.dispose();
      }
    },
  );

  it("tells the backend which thread is driving, so the agent cursor can name it", async () => {
    const backend = new FakeComputerBackend();
    const names: Array<string | null> = [];
    const drivable = Object.assign(backend, {
      setDrivingAgent: async (name: string | null) => {
        names.push(name);
      },
    });
    const manager = new ComputerManager({ backend: drivable });

    await manager.click(undefined, { x: 10, y: 10 });
    expect(names).toEqual([]);

    manager.setThreadLabel("thread-1", "Luna");
    await manager.click("thread-1", { x: 10, y: 10 });
    expect(names).toEqual(["Luna"]);

    manager.setThreadLabel("thread-1", "Luna · seat fix");
    expect(names).toEqual(["Luna", "Luna · seat fix"]);

    await manager.releaseDesktopControl("thread-1");
    await manager.click("thread-2", { x: 10, y: 10 });
    expect(names).toEqual(["Luna", "Luna · seat fix", null, null]);

    manager.setThreadLabel("thread-1", "Luna again");
    expect(names).toHaveLength(4);

    await manager.dispose();
  });

  it("asks the UI to open the pane once per thread, and only for agent actions", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    const openRequests: string[] = [];
    manager.onEvent((event) => {
      if (event.type === "computer.open-pane-requested") openRequests.push(event.threadId);
    });

    await manager.click(undefined, { x: 10, y: 10 });
    expect(openRequests).toEqual([]);

    await manager.click("thread-1", { x: 10, y: 10 });
    await manager.typeText("thread-1", "hi");
    expect(openRequests).toEqual(["thread-1"]);

    await manager.releaseDesktopControl("thread-1");
    await manager.click("thread-1", { x: 20, y: 20 });
    expect(openRequests).toEqual(["thread-1", "thread-1"]);
    await manager.typeText("thread-1", "again");
    expect(openRequests).toEqual(["thread-1", "thread-1"]);

    await manager.releaseDesktopControl("thread-1");
    await manager.pressKey("thread-2", "enter");
    expect(openRequests).toEqual(["thread-1", "thread-1", "thread-2"]);

    await manager.handleThreadRemoved("thread-2");
    await expect(manager.pressKey("thread-2", "enter")).rejects.toThrow("revoked");
    await manager.handleThreadRestored("thread-2");
    await manager.pressKey("thread-2", "enter");
    expect(openRequests).toEqual(["thread-1", "thread-1", "thread-2", "thread-2"]);

    await manager.dispose();
  });

  it("re-surfaces the pane for an evicted owner without waiting for its release", async () => {
    const backend = new FakeComputerBackend();
    let nowMs = 0;
    const manager = new ComputerManager({
      backend,
      now: () => nowMs,
      leaseIdleMs: 1_000,
    });
    const openRequests: string[] = [];
    manager.onEvent((event) => {
      if (event.type === "computer.open-pane-requested") openRequests.push(event.threadId);
    });

    await manager.click("thread-a", { x: 10, y: 10 });
    expect(openRequests).toEqual(["thread-a"]);

    nowMs = 2_000;
    await manager.click("thread-b", { x: 20, y: 20 });
    expect(openRequests).toEqual(["thread-a", "thread-b"]);

    nowMs = 4_000;
    await manager.click("thread-a", { x: 30, y: 30 });
    expect(openRequests).toEqual(["thread-a", "thread-b", "thread-a"]);

    await manager.dispose();
  });

  it("drives a second ordinary app without asking", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    const request = vi.spyOn(computerApprovalGate, "request");
    try {
      await manager.launchApp("thread-1", "kcalc");
      await manager.launchApp("thread-1", "firefox");
      expect(backend.callsFor("launchApp")).toHaveLength(2);
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
      computerApprovalGate.cancelThread("thread-1");
      await manager.dispose();
    }
  });

  it("applies visibility writes to any non-denied app", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    try {
      await manager.setWindowMinimized("thread-1", "fake-terminal", true);
      await manager.setAppVisibility("thread-1", 1_002, true);
      expect(backend.callsFor("setAppVisibility")).toHaveLength(1);
      await expect(manager.setAppVisibility("thread-1", 9_999, true)).rejects.toThrow(
        /No running application has pid 9999/,
      );
    } finally {
      computerApprovalGate.cancelThread("thread-1");
      await manager.dispose();
    }
  });

  it("invokes a windowless menu target on the app name's live pid", async () => {
    const backend = new FakeComputerBackend({
      apps: [
        { pid: 6_001, name: "Helium", bundleId: "net.imput.helium", running: true, active: false },
        { pid: 1_001, name: "Terminal", bundleId: "org.kde.konsole", running: true, active: true },
      ],
    });
    const manager = new ComputerManager({ backend });
    try {
      const authorization = { userRequestedVisibleUse: true };
      await expect(
        manager.invokeMenu("thread-1", { app: "Helium" }, ["File"]),
      ).rejects.toMatchObject({
        code: "foreground_not_requested",
        effect: "not-dispatched",
      });
      expect(backend.callsFor("invokeMenu")).toHaveLength(0);
      const result = await manager.invokeMenu(
        "thread-1",
        { app: "Helium" },
        ["File", "New Window"],
        authorization,
      );
      expect(backend.callsFor("invokeMenu").at(-1)?.args).toEqual([
        { pid: 6_001 },
        ["File", "New Window"],
      ]);
      expect(backend.callsFor("listApps")).toHaveLength(1);
      expect(result.windowId).toBeUndefined();
      await expect(
        manager.invokeMenu("thread-1", { app: "Ghost" }, ["File"], authorization),
      ).rejects.toMatchObject({ code: "computer_target_not_found", notFound: true });
      expect(backend.callsFor("invokeMenu")).toHaveLength(1);
      await expect(
        manager.invokeMenu("thread-1", { pid: 9_999 }, ["File"], authorization),
      ).rejects.toThrow(/No running application has pid 9999/);
    } finally {
      computerApprovalGate.cancelThread("thread-1");
      await manager.dispose();
    }
  });

  const menuOwner = {
    pid: 31,
    name: "Editor",
    bundleId: "org.example.editor",
    running: true,
    active: false,
  };
  const sameNameAndBundle = [menuOwner, { ...menuOwner, pid: 32 }];
  const byBundle = { bundleId: menuOwner.bundleId };
  it.each([
    { reason: "duplicate names", target: { app: menuOwner.name }, apps: sameNameAndBundle },
    { reason: "duplicate bundle IDs", target: byBundle, apps: sameNameAndBundle },
    {
      reason: "conflicting PID",
      target: byBundle,
      apps: [menuOwner, { ...menuOwner, bundleId: "org.example.other" }],
    },
    { reason: "invalid PID", target: byBundle, apps: [{ ...menuOwner, pid: 0 }] },
    {
      reason: "capped app inventory",
      target: byBundle,
      apps: [
        menuOwner,
        ...Array.from({ length: COMPUTER_APP_LIST_MAX_LENGTH - 1 }, () => ({
          pid: 0,
          name: "Installed",
          running: false,
          active: false,
        })),
      ],
    },
  ])("refuses menu dispatch on $reason", async ({ target, apps }) => {
    const backend = new FakeComputerBackend({ apps });
    const manager = new ComputerManager({ backend });
    try {
      await expect(
        manager.invokeMenu("thread-1", target, ["File"], {
          userRequestedVisibleUse: true,
        }),
      ).rejects.toMatchObject({ code: "computer_target_ambiguous" });
      expect(backend.callsFor("invokeMenu")).toHaveLength(0);
    } finally {
      await manager.dispose();
    }
  });

  it("says plainly when an unhide ran on an app with no windows", async () => {
    const backend = new FakeComputerBackend({
      apps: [
        { pid: 6_001, name: "Helium", bundleId: "net.imput.helium", running: true, active: false },
        { pid: 1_001, name: "Terminal", bundleId: "org.kde.konsole", running: true, active: true },
        { pid: 1_002, name: "Calculator", bundleId: "org.kde.kcalc", running: true, active: false },
      ],
    });
    const manager = new ComputerManager({ backend });
    try {
      await manager.listWindows();
      const shown = await manager.setAppVisibility(undefined, 6_001, false);
      expect(shown.delivery?.verified).toBe("confirmed");
      expect(shown.note).toEqual(expect.stringContaining("no window"));
      expect(shown.note).toContain("computer_invoke_menu");
      expect(shown.note).toContain("computer_browser_prepare");
      expect(shown.note).toContain("computer_browser_state");
      expect(shown.note).not.toContain("allow_launch");
      const hidden = await manager.setAppVisibility(undefined, 6_001, true);
      expect(hidden.note).toBeUndefined();
      const withWindow = await manager.setAppVisibility(undefined, 1_002, false);
      expect(withWindow.note).toBeUndefined();
    } finally {
      await manager.dispose();
    }
  });

  it("keeps background launch separate from explicitly hiding the application", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    try {
      await manager.launchApp("thread-1", "kcalc");
      expect(backend.callsFor("launchApp").at(-1)?.args).toEqual(["kcalc", []]);
      await manager.launchApp("thread-1", "kcalc", [], 0, { hidden: true });
      expect(backend.callsFor("launchApp").at(-1)?.args).toEqual(["kcalc", [], { hidden: true }]);
      await manager.launchApp("thread-1", "kcalc", [], 0, { hidden: false });
      expect(backend.callsFor("launchApp").at(-1)?.args).toEqual(["kcalc", [], { hidden: false }]);
    } finally {
      computerApprovalGate.cancelThread("thread-1");
      await manager.dispose();
    }
  });

  it("still asks for the pane when the agent drives the human's visible desktop", async () => {
    const backend = new FakeComputerBackend({
      capabilities: {
        ...new FakeComputerBackend().capabilities(),
        visibleDesktop: true,
      },
    });
    const manager = new ComputerManager({ backend });
    const openRequests: string[] = [];
    manager.onEvent((event) => {
      if (event.type === "computer.open-pane-requested") openRequests.push(event.threadId);
    });

    await manager.click("thread-1", { x: 10, y: 10 });
    await manager.typeText("thread-1", "hi");

    expect(openRequests).toEqual(["thread-1"]);
    await manager.dispose();
  });

  it("leaves pane input unattributed instead of borrowing a thread", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    const actions: Array<Record<string, unknown>> = [];
    manager.onEvent((event) => {
      if (event.type === "computer.action") actions.push({ ...event });
    });

    await manager.click(undefined, { x: 10, y: 10 });
    await manager.launchApp(undefined, "kcalc");
    await manager.pressKey("  ", "enter");

    expect(actions.every((action) => !("threadId" in action))).toBe(true);
    expect(actions).toHaveLength(3);

    await manager.dispose();
  });

  it("gives the desktop to the first thread that drives it and refuses the second", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    const states: ThreadComputerState[] = [];
    manager.onEvent((event) => {
      if (event.type === "computer.thread-state") states.push(event.state);
    });
    await manager.getThreadState("thread-a");
    await manager.getThreadState("thread-b");

    await manager.click("thread-a", { x: 10, y: 10 });
    await expect(manager.click("thread-b", { x: 20, y: 20 })).rejects.toMatchObject({
      code: "computer_controlled_by_other_thread",
      retryable: false,
      message: expect.stringMatching(/another conversation; no input was sent\. Do not retry/),
    });

    await expect(manager.listWindows()).resolves.toMatchObject({
      computerId: backend.computerId,
    });
    await expect(manager.getState({})).resolves.toMatchObject({
      computerId: backend.computerId,
    });
    await expect(manager.getScreenSize()).resolves.toMatchObject({
      computerId: backend.computerId,
    });
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: true,
    });
    await expect(manager.getThreadState("thread-a")).resolves.toMatchObject({
      controlledByOtherThread: false,
    });

    await expect(manager.click(undefined, { x: 30, y: 30 })).resolves.toMatchObject({
      action: "computer_click",
    });
    await expect(manager.click("thread-b", { x: 20, y: 20 })).rejects.toMatchObject({
      code: "computer_controlled_by_other_thread",
    });

    expect(
      states.some((state) => state.threadId === "thread-b" && state.controlledByOtherThread),
    ).toBe(true);
    expect(states.findLast((state) => state.threadId === "thread-a")?.controlledByOtherThread).toBe(
      false,
    );

    await manager.dispose();
  });

  it("allows different threads to overlap exact-window semantic text", async () => {
    const release = deferred();
    let active = 0;
    let peak = 0;
    const windowIds = ["editor-a", "editor-b"];
    const windows = windowIds.map(
      (id, index): ComputerWindow => ({
        id,
        title: `Editor ${index + 1}`,
        bounds: { x: index * 400, y: 0, width: 360, height: 300 },
        focused: false,
        minimized: false,
        visible: true,
      }),
    );
    const backend = Object.assign(
      new FakeComputerBackend({
        windows,
        root: semanticTextRoot(windowIds),
      }),
      {
        focusNeutralSemanticText: true,
        typeText: async () => {
          active += 1;
          peak = Math.max(peak, active);
          await release.promise;
          active -= 1;
          return {};
        },
      },
    );
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    const first = manager.withAgentActivity(
      "thread-a",
      () => manager.typeText("thread-a", "alpha", "editor-a"),
      undefined,
      "turn-a",
      "editor-a",
    );
    const second = manager.withAgentActivity(
      "thread-b",
      () => manager.typeText("thread-b", "bravo", "editor-b"),
      undefined,
      "turn-b",
      "editor-b",
    );
    await vi.waitFor(() => expect(peak).toBe(2));
    release.resolve();

    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(backend.callsFor("clearFocusWindow")).toHaveLength(0);
    expect(backend.callsFor("focusWindow")).toHaveLength(0);
    await manager.dispose();
  });

  it("hands the desktop to the next thread when the owner's turn ends", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    await manager.getThreadState("thread-a");
    await manager.getThreadState("thread-b");

    await manager.launchApp("thread-a", "kcalc");
    await expect(manager.typeText("thread-b", "hi")).rejects.toThrow(/another conversation/);

    await manager.releaseDesktopControl("thread-a");
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: false,
    });

    await expect(manager.typeText("thread-b", "hi")).resolves.toMatchObject({
      action: "computer_type_text",
    });
    await expect(manager.click("thread-a", { x: 10, y: 10 })).rejects.toThrow(
      /another conversation/,
    );
    await manager.releaseDesktopControl("thread-a");
    await expect(manager.click("thread-a", { x: 10, y: 10 })).rejects.toThrow(
      /another conversation/,
    );
    await expect(manager.getThreadState("thread-a")).resolves.toMatchObject({
      controlledByOtherThread: true,
    });

    await manager.handleThreadRemoved("thread-b");
    await expect(manager.click("thread-a", { x: 10, y: 10 })).resolves.toMatchObject({
      action: "computer_click",
    });

    await manager.dispose();
  });

  it("releases desktop control even when preview cleanup is delayed or fails", async () => {
    const pending = deferred();
    const backend = Object.assign(new FakeComputerBackend(), {
      endTask: vi.fn(async () => {
        await pending.promise;
        throw new Error("Preview cleanup failed");
      }),
    });
    const manager = new ComputerManager({ backend });
    const states: ThreadComputerState[] = [];
    manager.onEvent((event) => {
      if (event.type === "computer.thread-state") states.push(event.state);
    });
    await manager.launchApp("thread-a", "kcalc");
    const cleared = backend.callsFor("clearFocusWindow").length;
    const release = manager.releaseDesktopControl("thread-a", "turn-one");
    await vi.waitFor(() => expect(backend.callsFor("clearFocusWindow")).toHaveLength(cleared + 1));
    await vi.waitFor(async () =>
      expect((await manager.getThreadState("thread-b")).controlledByOtherThread).toBe(false),
    );
    await expect(manager.typeText("thread-b", "hi")).resolves.toMatchObject({
      action: "computer_type_text",
    });
    let released = false;
    void release.then(() => {
      released = true;
    });
    try {
      await vi.waitFor(() => expect(released).toBe(true));
    } finally {
      pending.resolve();
    }
    await release;
    expect(backend.endTask).toHaveBeenCalledWith("thread-a", "turn-one");
    await vi.waitFor(() =>
      expect(
        states.some(
          (state) =>
            state.threadId === "thread-a" && state.lastError?.includes("Preview cleanup failed"),
        ),
      ).toBe(true),
    );
    await manager.dispose();
  });

  it("records lease transitions without text or cursor labels and discourages blocked retries", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    let nowMs = 0;
    const manager = new ComputerManager({
      backend: new FakeComputerBackend(),
      now: () => nowMs,
      leaseIdleMs: 1_000,
    });
    try {
      manager.setThreadLabel("thread-a", "Private window title");
      await manager.withAgentActivity(
        "thread-a",
        () => manager.typeText("thread-a", "private typed value"),
        undefined,
        "turn-a",
      );
      await expect(manager.typeText("thread-b", "blocked text")).rejects.toMatchObject({
        code: "computer_controlled_by_other_thread",
        retryable: false,
        message: expect.stringContaining("Do not retry"),
      });
      nowMs = 2_000;
      await manager.withAgentActivity(
        "thread-b",
        () => manager.click("thread-b", { x: 10, y: 10 }),
        undefined,
        "turn-b",
      );
      await manager.releaseDesktopControl("thread-b", "turn-b");
      const entries = log.mock.calls
        .filter(([message]) => message === "[computer] desktop lease")
        .map(([, entry]) => entry);
      expect(entries).toEqual([
        {
          ts: new Date(0).toISOString(),
          event: "acquired",
          threadId: "thread-a",
          turnId: "turn-a",
        },
        {
          ts: new Date(2_000).toISOString(),
          event: "stale-reclaimed",
          threadId: "thread-a",
          turnId: "turn-a",
          nextThreadId: "thread-b",
          idleMs: 2_000,
        },
        {
          ts: new Date(2_000).toISOString(),
          event: "acquired",
          threadId: "thread-b",
          turnId: "turn-b",
        },
        {
          ts: new Date(2_000).toISOString(),
          event: "released",
          threadId: "thread-b",
          turnId: "turn-b",
        },
      ]);
      expect(JSON.stringify(entries)).not.toMatch(/private|blocked|title/i);
    } finally {
      await manager.dispose();
      log.mockRestore();
    }
  });

  /** A gateway call cannot be aborted, so the release waits for the dead session's last call to drain before handing the desktop over. */
  it("defers a release until the owner's in-flight call drains", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    await manager.getThreadState("thread-a");
    await manager.getThreadState("thread-b");

    const started = deferred();
    const finish = deferred();
    const inFlight = manager.withAgentActivity("thread-a", async () => {
      await manager.click("thread-a", { x: 10, y: 10 });
      started.resolve();
      await finish.promise;
    });
    await started.promise;

    await manager.releaseDesktopControl("thread-a");
    await expect(manager.typeText("thread-b", "hi")).rejects.toThrow(/another conversation/);
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: true,
    });

    finish.resolve();
    await inFlight;
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: false,
    });
    await expect(manager.typeText("thread-b", "hi")).resolves.toMatchObject({
      action: "computer_type_text",
    });
    await expect(manager.click("thread-a", { x: 10, y: 10 })).rejects.toThrow(
      /another conversation/,
    );

    await manager.dispose();
  });

  it("keeps a deferred release when the owner renews the lease mid-drain", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    await manager.getThreadState("thread-a");
    await manager.getThreadState("thread-b");

    const started = deferred();
    const releaseRecorded = deferred();
    const inFlight = manager.withAgentActivity("thread-a", async () => {
      await manager.click("thread-a", { x: 10, y: 10 });
      started.resolve();
      await releaseRecorded.promise;
      await manager.click("thread-a", { x: 11, y: 11 });
    });
    await started.promise;
    await manager.releaseDesktopControl("thread-a");
    releaseRecorded.resolve();
    await inFlight;

    expect(backend.callsFor("click")).toHaveLength(2);
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: false,
    });
    await expect(manager.typeText("thread-b", "hi")).resolves.toMatchObject({
      action: "computer_type_text",
    });

    await manager.dispose();
  });

  it("does not tear down a renewed lease for a stale deferred release", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    await manager.getThreadState("thread-a");
    await manager.getThreadState("thread-b");

    const started = deferred();
    const releaseRecorded = deferred();
    const finish = deferred();
    const inFlight = manager.withAgentActivity(
      "thread-a",
      async () => {
        await manager.click("thread-a", { x: 10, y: 10 });
        started.resolve();
        await releaseRecorded.promise;
        await manager.withAgentActivity(
          "thread-a",
          () => manager.click("thread-a", { x: 11, y: 11 }),
          undefined,
          "turn-2",
        );
        await finish.promise;
      },
      undefined,
      "turn-1",
    );
    await started.promise;
    await manager.releaseDesktopControl("thread-a", "turn-1");
    releaseRecorded.resolve();
    finish.resolve();
    await inFlight;

    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: true,
    });
    await expect(manager.typeText("thread-b", "hi")).rejects.toThrow(/another conversation/);

    await manager.releaseDesktopControl("thread-a", "turn-2");
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: false,
    });

    await manager.dispose();
  });

  it("does not let a queued thread-level release tear down a newer turn", async () => {
    const backend = Object.assign(new FakeComputerBackend(), {
      endTask: vi.fn(async () => {}),
    });
    const manager = new ComputerManager({ backend });
    const started = deferred();
    const finish = deferred();
    try {
      await manager.withAgentActivity(
        "thread-a",
        () => manager.click("thread-a", { x: 10, y: 10 }),
        undefined,
        "turn-old",
      );
      const blocker = manager.withAgentActivity("reader", async () => {
        started.resolve();
        await finish.promise;
      });
      await started.promise;
      const renewed = manager.withAgentActivity(
        "thread-a",
        () => manager.click("thread-a", { x: 20, y: 20 }),
        undefined,
        "turn-new",
      );
      const released = manager.releaseDesktopControl("thread-a");
      finish.resolve();
      await Promise.all([blocker, renewed, released]);
      expect(backend.endTask).toHaveBeenCalledExactlyOnceWith("thread-a", "turn-old");
      await expect(manager.typeText("thread-b", "second")).rejects.toMatchObject({
        code: "computer_controlled_by_other_thread",
      });
      await manager.releaseDesktopControl("thread-a", "turn-new");
      await expect(manager.typeText("thread-b", "second")).resolves.toMatchObject({
        action: "computer_type_text",
      });
    } finally {
      finish.resolve();
      await manager.dispose();
    }
  });

  it("does not stamp a released turn onto a later turnId-less claim", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    await manager.getThreadState("thread-a");
    await manager.getThreadState("thread-b");

    await manager.withAgentActivity(
      "thread-a",
      () => manager.click("thread-a", { x: 10, y: 10 }),
      undefined,
      "turn-1",
    );
    await manager.releaseDesktopControl("thread-a", "turn-1");

    await manager.withAgentActivity("thread-a", () => manager.click("thread-a", { x: 11, y: 11 }));
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: true,
    });
    await manager.releaseDesktopControl("thread-a", "turn-2");
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: false,
    });

    await manager.dispose();
  });

  it("still fully removes a thread whose stop rejects in preview cleanup", async () => {
    const backend = Object.assign(new FakeComputerBackend(), {
      endTask: vi.fn(async () => {
        throw new Error("Preview cleanup failed");
      }),
    });
    const manager = new ComputerManager({ backend });
    await manager.getThreadState("thread-b");
    await manager.launchApp("thread-a", "kcalc");

    await manager.handleThreadRemoved("thread-a");
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: false,
    });
    await expect(manager.typeText("thread-b", "hi")).resolves.toMatchObject({
      action: "computer_type_text",
    });
    await manager.dispose();
  });

  it("clears an evicted owner's turn stamp along with its stale lease", async () => {
    const backend = new FakeComputerBackend();
    let nowMs = 0;
    const manager = new ComputerManager({
      backend,
      now: () => nowMs,
      leaseIdleMs: 1_000,
    });
    await manager.getThreadState("thread-a");
    await manager.getThreadState("thread-b");

    await manager.withAgentActivity(
      "thread-a",
      () => manager.click("thread-a", { x: 10, y: 10 }),
      undefined,
      "turn-1",
    );
    nowMs = 2_000;
    await manager.withAgentActivity(
      "thread-b",
      () => manager.click("thread-b", { x: 10, y: 10 }),
      undefined,
      "turn-9",
    );
    nowMs = 4_000;
    await manager.withAgentActivity("thread-a", () => manager.click("thread-a", { x: 11, y: 11 }));
    await manager.releaseDesktopControl("thread-a", "turn-5");
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: false,
    });
    await manager.dispose();
  });

  it("drops an anonymous deferred release once a turn renews the lease", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    await manager.getThreadState("thread-a");
    await manager.getThreadState("thread-b");

    const started = deferred();
    const releaseRecorded = deferred();
    const finish = deferred();
    const inFlight = manager.withAgentActivity("thread-a", async () => {
      await manager.click("thread-a", { x: 10, y: 10 });
      started.resolve();
      await releaseRecorded.promise;
      await manager.withAgentActivity(
        "thread-a",
        () => manager.click("thread-a", { x: 11, y: 11 }),
        undefined,
        "turn-2",
      );
      await finish.promise;
    });
    await started.promise;
    await manager.releaseDesktopControl("thread-a");
    releaseRecorded.resolve();
    finish.resolve();
    await inFlight;

    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: true,
    });
    await expect(manager.typeText("thread-b", "hi")).rejects.toThrow(/another conversation/);
    await manager.dispose();
  });

  it("reacquires the lease for a new turn after the previous operation drains", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    await manager.getThreadState("thread-a");

    const started = deferred();
    const finish = deferred();
    const inFlight = manager.withAgentActivity("thread-a", async () => {
      await manager.click("thread-a", { x: 10, y: 10 });
      started.resolve();
      await finish.promise;
    });
    await started.promise;
    await manager.releaseDesktopControl("thread-a");
    const nextTurn = manager.click("thread-a", { x: 20, y: 20 });
    expect(backend.callsFor("click")).toHaveLength(1);
    finish.resolve();
    await inFlight;
    await nextTurn;

    await expect(manager.typeText("thread-b", "hi")).rejects.toThrow(/another conversation/);
    await expect(manager.getThreadState("thread-b")).resolves.toMatchObject({
      controlledByOtherThread: true,
    });

    await manager.dispose();
  });

  it("expires an idle lease as a backstop, but never one whose owner is still acting", async () => {
    const backend = new FakeComputerBackend();
    let nowMs = 0;
    const manager = new ComputerManager({
      backend,
      now: () => nowMs,
      leaseIdleMs: 1_000,
    });
    await manager.getThreadState("thread-a");

    await manager.click("thread-a", { x: 10, y: 10 });
    nowMs = 999;
    await expect(manager.click("thread-b", { x: 20, y: 20 })).rejects.toThrow(
      /another conversation/,
    );

    nowMs = 10_000;
    const started = deferred();
    const finish = deferred();
    const inFlight = manager.withAgentActivity("thread-a", async () => {
      started.resolve();
      await finish.promise;
    });
    await started.promise;
    await expect(manager.click("thread-b", { x: 20, y: 20 })).rejects.toThrow(
      /another conversation/,
    );
    finish.resolve();
    await inFlight;

    await expect(manager.click("thread-b", { x: 20, y: 20 })).resolves.toMatchObject({
      action: "computer_click",
    });
    await expect(manager.click("thread-a", { x: 10, y: 10 })).rejects.toThrow(
      /another conversation/,
    );

    await manager.dispose();
  });

  it("counts an agent's in-flight call even when no panel ever asked about it", async () => {
    const backend = new FakeComputerBackend({
      capabilities: {
        ...new FakeComputerBackend().capabilities(),
        visibleDesktop: true,
      },
    });
    let nowMs = 0;
    const manager = new ComputerManager({
      backend,
      now: () => nowMs,
      leaseIdleMs: 1_000,
    });

    const started = deferred();
    const finish = deferred();
    const inFlight = manager.withAgentActivity("thread-a", async () => {
      await manager.click("thread-a", { x: 10, y: 10 });
      started.resolve();
      await finish.promise;
    });
    await started.promise;

    nowMs = 10_000;
    await expect(manager.click("thread-b", { x: 20, y: 20 })).rejects.toThrow(
      /another conversation/,
    );

    finish.resolve();
    await inFlight;
    await expect(manager.click("thread-b", { x: 20, y: 20 })).resolves.toMatchObject({
      action: "computer_click",
    });

    await manager.dispose();
  });

  it("coalesces a burst of window changes into a single publish pass", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({
      backend,
      windowsPublishDebounceMs: 5,
    });
    await manager.listWindows();
    await manager.getThreadState("thread-a");
    await manager.getThreadState("thread-b");

    const publishes: string[] = [];
    manager.onEvent((event) => {
      if (event.type === "computer.thread-state") publishes.push(event.state.threadId);
    });
    const readsBefore = backend.callsFor("listWindows").length;

    for (let index = 0; index < 20; index += 1) {
      backend.emitWindowsChanged([
        {
          id: "clock",
          title: `Clock — 12:00:${index}`,
          bounds: { x: 0, y: 0, width: 100, height: 40 },
          focused: false,
          minimized: false,
          visible: true,
        },
      ]);
    }
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(publishes).toEqual(["thread-a", "thread-b"]);
    expect(backend.callsFor("listWindows").length - readsBefore).toBe(1);

    await manager.dispose();
  });

  it("lets one thread keep driving across a long think, and keeps perception free", async () => {
    const backend = new FakeComputerBackend();
    let nowMs = 0;
    const manager = new ComputerManager({
      backend,
      now: () => nowMs,
      leaseIdleMs: 1_000,
    });

    await manager.click("thread-a", { x: 10, y: 10 });
    nowMs = 60_000;
    await expect(manager.click("thread-a", { x: 10, y: 10 })).resolves.toMatchObject({
      action: "computer_click",
    });
    await manager.getState({});
    await manager.listWindows();
    await expect(manager.click("thread-a", { x: 10, y: 10 })).resolves.toMatchObject({
      action: "computer_click",
    });

    await manager.dispose();
  });

  it("runs the synthetic frame attach, publish, and detach loop", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    const sink = new RecordingSink();
    const eventTypes: string[] = [];
    manager.onEvent((event) => eventTypes.push(event.type));
    const unsubscribe = manager.subscribeFrames(sink);
    await manager.flushStreamTransitions();

    expect(backend.callsFor("attachStream")).toHaveLength(1);
    expect(sink.received).toHaveLength(2);
    expect(decodeComputerFrame(sink.received[0]!).ok).toBe(true);
    backend.emitFrame(false, false, Uint8Array.of(7, 8));
    expect(sink.received).toHaveLength(3);

    unsubscribe();
    await manager.flushStreamTransitions();
    expect(backend.callsFor("detachStream")).toHaveLength(1);
    const count = sink.received.length;
    backend.emitFrame(true, false);
    expect(sink.received).toHaveLength(count);

    expect(eventTypes).not.toContain("computer.frame");

    await manager.dispose();
  });

  it("drops late frames and state updates after a thread is removed", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend });
    const sink = new RecordingSink();
    const unsubscribe = manager.subscribeFrames(sink);
    await manager.flushStreamTransitions();
    await manager.getThreadState("thread-removed");
    await manager.handleThreadRemoved("thread-removed");

    backend.emitFrame(false, false, Uint8Array.of(9));
    await expect(
      manager.withAgentActivity("thread-removed", async () => undefined),
    ).rejects.toThrow("revoked");
    await manager.recordThreadError("thread-removed", "late error");

    const threads = (manager as unknown as { threads: Map<string, unknown> }).threads;
    expect(threads.has("thread-removed")).toBe(false);

    unsubscribe();
    await manager.dispose();
  });

  it("does not reattach a stream after disposal wins during keyframe recovery", async () => {
    const backend = new FakeComputerBackend();
    const detachStarted = deferred();
    const allowDetach = deferred();
    const detachStream = backend.detachStream.bind(backend);
    (backend as unknown as { requestKeyframe?: undefined }).requestKeyframe = undefined;
    backend.detachStream = async () => {
      detachStarted.resolve();
      await allowDetach.promise;
      await detachStream();
    };
    const manager = new ComputerManager({ backend });
    const unsubscribe = manager.subscribeFrames(new RecordingSink());
    await manager.flushStreamTransitions();

    const request = manager.requestKeyframe();
    await detachStarted.promise;
    const disposal = manager.dispose();
    allowDetach.resolve();
    await Promise.all([request, disposal]);

    expect(backend.callsFor("attachStream")).toHaveLength(1);
    expect(backend.callsFor("detachStream")).toHaveLength(1);
    unsubscribe();
  });

  it("refuses a window-scoped click when the desktop reports no geometry", async () => {
    const backend = new FakeComputerBackend({
      windows: [
        {
          id: "boundless",
          title: "Calculator",
          appName: "org.kde.kcalc",
          focused: true,
          minimized: false,
          visible: true,
        },
      ],
    });
    const manager = new ComputerManager({ backend });

    await expect(
      manager.click("thread-1", { x: 100, y: 100, windowId: "boundless" }),
    ).rejects.toMatchObject({ code: "computer_target_offscreen" });
    expect(backend.callsFor("click")).toHaveLength(0);
    await manager.dispose();
  });

  it("captures the focused window, and the workspace when nothing capturable has focus", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    const focused = await manager.captureFocusedWindow();
    expect(focused.windowId).toBe("fake-terminal");
    expect(backend.callsFor("captureScreenshot").at(-1)?.args[0]).toEqual({
      kind: "window",
      windowId: "fake-terminal",
    });

    backend.emitWindowsChanged([
      {
        id: "fake-terminal",
        title: "Terminal",
        bounds: { x: 40, y: 40, width: 960, height: 720 },
        focused: true,
        minimized: true,
        visible: false,
        stackingIndex: 1,
      },
      {
        id: "fake-calculator",
        title: "Calculator",
        bounds: { x: 1_050, y: 120, width: 420, height: 620 },
        focused: false,
        minimized: false,
        visible: true,
        stackingIndex: 0,
      },
    ]);
    const topmost = await manager.captureFocusedWindow();
    expect(topmost.windowId).toBe("fake-calculator");

    backend.emitWindowsChanged([]);
    const workspace = await manager.captureFocusedWindow(1_024);
    expect(workspace.windowId).toBeUndefined();
    expect(backend.callsFor("captureScreenshot").at(-1)?.args[0]).toEqual({
      kind: "region",
      region: { x: 0, y: 0, width: 1_920, height: 1_080 },
      maxDimension: 1_024,
    });

    await manager.dispose();
  });

  it("captures the action's window on a hint, reports a vanished target, and never throws", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    const hinted = await manager.captureActionScreenshot("fake-calculator");
    expect(hinted !== undefined && "windowId" in hinted ? hinted.windowId : undefined).toBe(
      "fake-calculator",
    );

    const closed = await manager.captureActionScreenshot("gone-window");
    expect(closed).toEqual({ targetWindowClosed: true });

    backend.failNext("captureScreenshot");
    expect(await manager.captureActionScreenshot("fake-calculator")).toBeUndefined();

    backend.failNext("captureScreenshot");
    expect(await manager.captureActionScreenshot()).toBeUndefined();

    await manager.dispose();
  });

  it("observes only the agent's focus target after an untargeted action, never the active window", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    backend.emitWindowsChanged([
      {
        id: "human-browser",
        title: "Browser",
        bounds: { x: 100, y: 100, width: 1_200, height: 800 },
        focused: false,
        active: true,
        minimized: false,
        visible: true,
        stackingIndex: 0,
      },
    ]);
    const observed = await manager.captureActionScreenshot();
    expect(observed !== undefined && "windowId" in observed ? observed.windowId : undefined).toBe(
      undefined,
    );
    expect(backend.callsFor("captureScreenshot").at(-1)?.args[0]).toMatchObject({
      kind: "region",
    });

    const perception = await manager.captureFocusedWindow();
    expect(perception.windowId).toBe("human-browser");

    await manager.dispose();
  });

  it("photographs the window under an untargeted action's point instead of the workspace", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    const observed = await manager.captureActionScreenshot(undefined, {
      x: 1_100,
      y: 200,
    });
    expect(observed !== undefined && "windowId" in observed ? observed.windowId : undefined).toBe(
      "fake-calculator",
    );
    expect(backend.callsFor("captureScreenshot").at(-1)?.args[0]).toEqual({
      kind: "window",
      windowId: "fake-calculator",
      maxDimension: COMPUTER_ACTION_OBSERVATION_MAX_DIMENSION,
    });

    const desktop = await manager.captureActionScreenshot(undefined, {
      x: 1_800,
      y: 1_000,
    });
    expect(desktop !== undefined && "windowId" in desktop ? desktop.windowId : undefined).toBe(
      "fake-terminal",
    );

    await manager.dispose();
  });

  it("resolves overlapping point candidates by stacking order and refuses to guess without one", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const overlapping = (stacked: boolean): ComputerWindow[] => [
      {
        id: "under",
        title: "Under",
        bounds: { x: 100, y: 100, width: 800, height: 600 },
        focused: false,
        minimized: false,
        visible: true,
        ...(stacked ? { stackingIndex: 1 } : {}),
      },
      {
        id: "over",
        title: "Over",
        bounds: { x: 300, y: 200, width: 400, height: 300 },
        focused: false,
        minimized: false,
        visible: true,
        ...(stacked ? { stackingIndex: 0 } : {}),
      },
    ];

    backend.emitWindowsChanged(overlapping(true));
    const observed = await manager.captureActionScreenshot(undefined, {
      x: 400,
      y: 300,
    });
    expect(observed !== undefined && "windowId" in observed ? observed.windowId : undefined).toBe(
      "over",
    );

    backend.emitWindowsChanged(overlapping(false));
    const widened = await manager.captureActionScreenshot(undefined, {
      x: 400,
      y: 300,
    });
    expect(widened !== undefined && "windowId" in widened ? widened.windowId : undefined).toBe(
      undefined,
    );
    expect(backend.callsFor("captureScreenshot").at(-1)?.args[0]).toMatchObject({
      kind: "region",
    });

    await manager.dispose();
  });

  it("falls back to the focus path when the point window vanishes before its capture", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    backend.failNext("captureScreenshot");
    const observed = await manager.captureActionScreenshot(undefined, {
      x: 1_100,
      y: 200,
    });
    expect(observed !== undefined && "windowId" in observed ? observed.windowId : undefined).toBe(
      "fake-terminal",
    );

    await manager.dispose();
  });

  it("skips the post-action capture entirely on a backend that cannot capture", async () => {
    const backend = new FakeComputerBackend({
      capabilities: {
        ...new FakeComputerBackend().capabilities(),
        capture: false,
      },
    });
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    expect(await manager.captureActionScreenshot("fake-terminal")).toBeUndefined();
    expect(backend.callsFor("captureScreenshot")).toHaveLength(0);

    await manager.dispose();
  });

  it("seeds panels from the passive probe, and goes live from the first real use", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const states: ThreadComputerState[] = [];
    manager.onEvent((event) => {
      if (event.type === "computer.thread-state") states.push(event.state);
    });

    const seeded = await manager.getThreadState("thread-1");
    expect(seeded.availability).toEqual({ kind: "available", backend: "fake" });
    expect(seeded.windows).toEqual([]);
    expect(seeded.screenSize).toEqual({ width: 1, height: 1 });
    expect(backend.calls.map((call) => call.method)).toEqual(["probeAvailability"]);

    await manager.getThreadState("thread-1");
    await manager.getThreadState("thread-2");
    expect(backend.calls.map((call) => call.method)).toEqual([
      "probeAvailability",
      "probeAvailability",
      "probeAvailability",
    ]);

    await manager.withAgentActivity("thread-1", () => manager.listWindows());
    const live = await manager.getThreadState("thread-1");
    expect(live.windows.map((window) => window.title)).toEqual(["Terminal", "Calculator"]);
    expect(live.screenSize).toEqual({ width: 1_920, height: 1_080, scale: 1 });
    expect(backend.callsFor("availability").length).toBeGreaterThan(0);
    expect(states.findLast((state) => state.threadId === "thread-2")?.windows).toHaveLength(2);

    await manager.dispose();
  });

  it("engages the backend when the pane attaches or the human drives it", async () => {
    const paneBackend = new FakeComputerBackend();
    const paneManager = new ComputerManager({ backend: paneBackend });
    const sink = new RecordingSink();
    const detach = paneManager.subscribeFrames(sink);
    await paneManager.flushStreamTransitions();
    expect(paneBackend.callsFor("attachStream")).toHaveLength(1);
    expect((await paneManager.getThreadState("thread-pane")).windows).toHaveLength(2);
    detach();
    await paneManager.dispose();

    const inputBackend = new FakeComputerBackend();
    const inputManager = new ComputerManager({ backend: inputBackend });
    await inputManager.click(undefined, { x: 10, y: 10 });
    expect((await inputManager.getThreadState("thread-pane")).windows).toHaveLength(2);
    await inputManager.dispose();
  });

  it("downscales large action observations while keeping the coordinate mapping exact", async () => {
    const tall = COMPUTER_ACTION_OBSERVATION_MAX_DIMENSION + 1_000;
    const backend = new FakeComputerBackend({
      screenSize: { width: 3_000, height: tall + 400, scale: 1 },
      windows: [
        {
          id: "fake-editor",
          title: "Editor",
          bounds: { x: 100, y: 100, width: 1_280, height: tall },
          focused: true,
          minimized: false,
          visible: true,
        },
      ],
    });
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });

    const observed = await manager.captureActionScreenshot("fake-editor");
    expect(backend.callsFor("captureScreenshot").at(-1)?.args[0]).toEqual({
      kind: "window",
      windowId: "fake-editor",
      maxDimension: COMPUTER_ACTION_OBSERVATION_MAX_DIMENSION,
    });
    if (observed === undefined || !("screenshot" in observed)) {
      throw new Error("the action observation carried no screenshot");
    }
    const { region, scale, width, height } = observed.screenshot;
    expect(scale).toBeCloseTo(COMPUTER_ACTION_OBSERVATION_MAX_DIMENSION / tall, 10);
    expect(region).toEqual({ x: 100, y: 100, width: 1_280, height: tall });
    if (region === undefined || scale === undefined) throw new Error("no coordinate mapping");
    expect(region.x + width / 2 / scale).toBeCloseTo(region.x + region.width / 2, 0);
    expect(region.y + height / 2 / scale).toBeCloseTo(region.y + region.height / 2, 0);

    await manager.captureFocusedWindow();
    expect(backend.callsFor("captureScreenshot").at(-1)?.args[0]).toEqual({
      kind: "window",
      windowId: "fake-editor",
    });

    await manager.dispose();
  });

  function calibratedScrollFixture(
    travels: readonly (number | undefined)[],
    backend = new FakeComputerBackend(),
  ) {
    const measured: number[] = [];
    const manager = new ComputerManager({
      backend,
      actionSettleMs: 0,
      measureScrollTravel: () => travels[measured.push(0) - 1],
    });
    backend.queueScreenshots(Array.from({ length: 12 }, (_unused, index) => `capture-${index}`));
    return { backend, manager, measurements: measured };
  }

  it("probes an unmeasured window, then delivers the remainder pre-corrected", async () => {
    const { backend, manager } = calibratedScrollFixture([336, 64, 400]);

    const first = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
      observe: true,
    });
    expect(first.result.scroll).toEqual({
      requested: { deltaX: 0, deltaY: 400 },
      injected: { deltaX: 0, deltaY: 57.14 },
      traveledY: 400,
      gearing: 7,
      routes: ["wheel", "wheel"],
    });
    const legs = backend.callsFor("scroll").map((entry) => entry.args[2]);
    expect(legs[0]).toBe(48);
    expect(legs[1]).toBeCloseTo(64 / 7, 6);
    expect(first.observation !== undefined && "screenshot" in first.observation).toBe(true);

    const second = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
      observe: true,
    });
    expect(second.result.scroll?.injected.deltaY).toBe(57.14);
    expect(second.result.scroll?.traveledY).toBe(400);
    expect(second.result.scroll?.gearing).toBe(7);
    expect(backend.callsFor("scroll")).toHaveLength(3);
    expect(backend.callsFor("scroll").at(-1)?.args[2]).toBeCloseTo(400 / 7, 6);

    await manager.dispose();
  });

  it("falls back to the full request when the probe cannot be measured", async () => {
    const { backend, manager } = calibratedScrollFixture([undefined, undefined]);

    const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
      observe: true,
    });

    expect(result.result.scroll?.injected).toEqual({ deltaX: 0, deltaY: 400 });
    expect(result.result.scroll?.traveledY).toBeUndefined();
    expect(result.result.scroll?.gearing).toBe(1);
    expect(backend.callsFor("scroll").map((entry) => entry.args[2])).toEqual([48, 352]);

    await manager.dispose();
  });

  it("still identifies the window for an untargeted scroll after the clear", async () => {
    const { backend, manager } = calibratedScrollFixture([336, 64]);

    await manager.click("thread-1", { x: 1_100, y: 200 });
    const result = await manager.scrollCalibrated("thread-1", null, 0, 400, {
      observe: true,
    });

    expect(backend.callsFor("clearFocusWindow").length).toBeGreaterThan(0);
    expect(result.result.scroll?.gearing).toBe(7);
    expect(result.result.scroll?.traveledY).toBe(400);
    expect(result.observation !== undefined && "screenshot" in result.observation).toBe(true);

    await manager.dispose();
  });

  it("converts measured travel out of capture pixels before reporting or learning it", async () => {
    const backend = new FakeComputerBackend({
      windows: [
        {
          id: "fake-browser",
          title: "Browser",
          bounds: { x: 0, y: 0, width: 1_920, height: 1_080 },
          focused: true,
          minimized: false,
          visible: true,
          stackingIndex: 0,
        },
      ],
    });
    const { manager } = calibratedScrollFixture([800], backend);

    const result = await manager.scrollCalibrated("thread-1", { x: 900, y: 500 }, 0, 40, {
      observe: true,
    });

    expect(result.result.scroll?.traveledY).toBe(1_000);
    expect(result.result.scroll?.gearing).toBe(25);

    await manager.dispose();
  });

  it("suppresses a wrong-way measurement instead of reporting or learning it", async () => {
    const { backend, manager } = calibratedScrollFixture([-752, undefined]);

    const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 100, {
      observe: true,
    });

    expect(result.result.scroll?.traveledY).toBeUndefined();
    expect(result.result.scroll?.gearing).toBe(1);
    expect(backend.callsFor("scroll").map((entry) => entry.args[2])).toEqual([48, 52]);

    await manager.dispose();
  });

  it("reads byte-identical captures as no movement, and learns nothing from it", async () => {
    const backend = new FakeComputerBackend();
    const measurements: number[] = [];
    const manager = new ComputerManager({
      backend,
      actionSettleMs: 0,
      measureScrollTravel: () => measurements.push(0) && undefined,
    });

    const first = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
      observe: true,
    });
    expect(first.result.scroll?.traveledY).toBe(0);
    expect(first.result.scroll?.gearing).toBe(1);
    expect(measurements).toEqual([]);

    const second = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
      observe: true,
    });
    expect(second.result.scroll?.injected).toEqual({ deltaX: 0, deltaY: 400 });
    expect(second.result.scroll?.traveledY).toBe(0);
    expect(second.observation).toHaveProperty("screenshot");
    expect(second.observation).toHaveProperty("windowId", "fake-calculator");
    expect(measurements).toEqual([]);

    await manager.dispose();
  });

  it("keeps the correction but takes no captures when the caller wants no observation", async () => {
    const { backend, manager } = calibratedScrollFixture([336, 64]);

    await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
      observe: true,
    });
    expect(backend.callsFor("captureScreenshot")).toHaveLength(3);

    const unobserved = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
      observe: false,
    });
    expect(backend.callsFor("captureScreenshot")).toHaveLength(3);
    expect(unobserved.observation).toBeUndefined();
    expect(unobserved.result.scroll?.traveledY).toBeUndefined();
    expect(unobserved.result.scroll?.injected.deltaY).toBe(57.14);
    expect(backend.callsFor("scroll").at(-1)?.args[2]).toBeCloseTo(400 / 7, 6);

    await manager.dispose();
  });

  it("never re-gears the pane's own scroll, whatever the agent learned", async () => {
    const { backend, manager } = calibratedScrollFixture([336, 64]);
    await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
      observe: true,
    });
    const capturesAfterLearning = backend.callsFor("captureScreenshot").length;

    await manager.scroll(undefined, { x: 1_100, y: 200 }, 0, 400);
    expect(backend.callsFor("scroll").at(-1)?.args).toEqual([{ x: 1_100, y: 200 }, 0, 400]);
    expect(backend.callsFor("captureScreenshot")).toHaveLength(capturesAfterLearning);

    await manager.dispose();
  });

  it("delivers the scroll unmeasured when the capture fails", async () => {
    const { backend, manager } = calibratedScrollFixture([336]);
    backend.failNext("captureScreenshot");

    const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
      observe: true,
    });

    expect(result.result).toMatchObject({ action: "computer_scroll" });
    expect(result.result.scroll?.traveledY).toBeUndefined();
    expect(result.observation).toBeUndefined();
    expect(backend.callsFor("scroll")).toHaveLength(1);
    expect(backend.callsFor("captureScreenshot")).toHaveLength(1);

    await manager.dispose();
  });

  describe("the scroll-leg conditional settle", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    function settleScrollFixture(
      travels: readonly (number | undefined)[],
      backend = new FakeComputerBackend(),
      screenshotCount = 16,
    ) {
      const queue = [...travels];
      const manager = new ComputerManager({
        backend,
        actionSettleMs: 60,
        measureScrollTravel: () => queue.shift(),
      });
      backend.queueScreenshots(
        Array.from({ length: screenshotCount }, (_unused, index) => `capture-${index}`),
      );
      return { backend, manager };
    }

    const settleWaited = (spy: {
      readonly mock: { readonly calls: readonly (readonly unknown[])[] };
    }) => spy.mock.calls.filter((call) => call[1] === 60).length;

    const teachGearing = async (manager: ComputerManager) => {
      await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, { observe: true });
    };

    it("waives the leg settle when measured travel already proves arrival", async () => {
      vi.stubEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const { backend, manager } = settleScrollFixture([336, 64, 400]);
      await teachGearing(manager);
      const capturesBefore = backend.callsFor("captureScreenshot").length;
      const spy = vi.spyOn(globalThis, "setTimeout");

      const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
        observe: true,
      });

      expect(settleWaited(spy)).toBe(0);
      expect(result.result.scroll?.traveledY).toBe(400);
      expect(result.result.scroll?.gearing).toBe(7);
      expect(backend.callsFor("captureScreenshot")).toHaveLength(capturesBefore + 2);
      expect(result.observation !== undefined && "screenshot" in result.observation).toBe(true);

      await manager.dispose();
    });

    it("keeps the settle when the correlation refuses the early capture", async () => {
      vi.stubEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const { backend, manager } = settleScrollFixture([336, 64, undefined, undefined]);
      await teachGearing(manager);
      const capturesBefore = backend.callsFor("captureScreenshot").length;
      const spy = vi.spyOn(globalThis, "setTimeout");

      const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
        observe: true,
      });

      expect(settleWaited(spy)).toBe(1);
      expect(result.result.scroll?.traveledY).toBeUndefined();
      expect(result.result.scroll?.gearing).toBe(7);
      expect(backend.callsFor("captureScreenshot")).toHaveLength(capturesBefore + 3);

      await manager.dispose();
    });

    it("keeps the settle when early travel misses the prediction, and never learns it", async () => {
      vi.stubEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const { backend, manager } = settleScrollFixture([336, 64, 250, 400]);
      await teachGearing(manager);
      const capturesBefore = backend.callsFor("captureScreenshot").length;
      const spy = vi.spyOn(globalThis, "setTimeout");

      const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
        observe: true,
      });

      expect(settleWaited(spy)).toBe(1);
      expect(result.result.scroll?.traveledY).toBe(400);
      expect(result.result.scroll?.gearing).toBe(7);
      expect(backend.callsFor("captureScreenshot")).toHaveLength(capturesBefore + 3);

      await manager.dispose();
    });

    it("keeps the probe leg's settle — an unmeasured route has no prediction to prove", async () => {
      vi.stubEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const { backend, manager } = settleScrollFixture([336, 64]);
      const spy = vi.spyOn(globalThis, "setTimeout");

      const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
        observe: true,
      });

      expect(settleWaited(spy)).toBe(1);
      expect(result.result.scroll?.traveledY).toBe(400);
      expect(result.result.scroll?.gearing).toBe(7);
      expect(result.result.scroll?.routes).toEqual(["wheel", "wheel"]);
      expect(backend.callsFor("captureScreenshot")).toHaveLength(3);

      await manager.dispose();
    });

    it("keeps every settle and takes no early capture under the kill switch", async () => {
      vi.stubEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "0");
      const { backend, manager } = settleScrollFixture([336, 64, 400]);
      await teachGearing(manager);
      const capturesBefore = backend.callsFor("captureScreenshot").length;
      const spy = vi.spyOn(globalThis, "setTimeout");

      const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
        observe: true,
      });

      expect(settleWaited(spy)).toBe(1);
      expect(result.result.scroll?.traveledY).toBe(400);
      expect(backend.callsFor("captureScreenshot")).toHaveLength(capturesBefore + 2);

      await manager.dispose();
    });

    it("keeps the settle on an unchanged scroll and still reports traveledY 0", async () => {
      vi.stubEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      const { backend, manager } = settleScrollFixture([336, 64], new FakeComputerBackend(), 3);
      await teachGearing(manager);
      const capturesBefore = backend.callsFor("captureScreenshot").length;
      const spy = vi.spyOn(globalThis, "setTimeout");

      const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
        observe: true,
      });

      expect(settleWaited(spy)).toBe(1);
      expect(result.result.scroll?.traveledY).toBe(0);
      expect(backend.callsFor("captureScreenshot")).toHaveLength(capturesBefore + 3);

      await manager.dispose();
    });

    it("does not let a waived settle upgrade a dispatched-unknown verdict", async () => {
      vi.stubEnv("SYNARA_CUA_CONDITIONAL_SETTLE", "1");
      class UnknownScrollBackend extends FakeComputerBackend {
        override async scroll(...args: Parameters<FakeComputerBackend["scroll"]>) {
          await super.scroll(...args);
          return {
            deliveryPath: "fake-scroll",
            verified: "unconfirmed" as const,
            effect: "dispatched-unknown" as const,
          };
        }
      }
      const { manager } = settleScrollFixture([336, 64, 400], new UnknownScrollBackend());
      await teachGearing(manager);
      const spy = vi.spyOn(globalThis, "setTimeout");

      const result = await manager.scrollCalibrated("thread-1", { x: 1_100, y: 200 }, 0, 400, {
        observe: true,
      });

      expect(settleWaited(spy)).toBe(0);
      expect(result.result.scroll?.traveledY).toBe(400);
      expect(result.result.delivery).toEqual({
        path: "fake-scroll",
        verified: "unconfirmed",
        effect: "dispatched-unknown",
      });

      await manager.dispose();
    });
  });
});

it("holds refused input until a scoped observation establishes readiness", async () => {
  class PausedBackend extends FakeComputerBackend {
    ready = false;
    attempts = 0;
    checks = 0;
    override async typeText(text: string) {
      this.attempts += 1;
      if (!this.ready)
        throw new ComputerBackendError("Return to the target window.", {
          inputPause: {
            windowId: "fake-calculator",
            message: "Return to the target window.",
          },
        });
      return super.typeText(text);
    }
    async checkInputReady() {
      this.checks += 1;
      if (!this.ready) throw new Error("still unavailable");
    }
  }
  const backend = new PausedBackend();
  const manager = new ComputerManager({ backend });
  await expect(manager.typeText("thread-a", "hello")).rejects.toHaveProperty("inputPause");
  await expect(manager.typeText("thread-a", "hello")).rejects.toHaveProperty("inputPause");
  expect(backend.attempts).toBe(1);
  expect((await manager.getThreadState("thread-a")).inputPause?.windowId).toBe("fake-calculator");
  await manager.releaseDesktopControl("thread-a");
  expect((await manager.getState({ windowId: "fake-calculator" })).inputPause).toBeDefined();
  expect(backend.checks).toBe(1);
  expect((await manager.getThreadState("thread-a")).inputPause).toBeDefined();
  backend.ready = true;
  await manager.getState({ windowId: "different-window" });
  expect(backend.checks).toBe(1);
  await manager.getState({ windowId: "fake-calculator" });
  expect((await manager.getThreadState("thread-a")).inputPause).toBeUndefined();
  await manager.typeText("thread-a", "hello");
  expect(backend.attempts).toBe(2);
  await manager.dispose();
});

it("clears an app pause only for the observing task and a ready same-pid sibling", async () => {
  const windows = coveredCalculatorWindows().map((window, index) => ({
    ...window,
    pid: index === 0 ? 20 : 10,
  }));
  windows.push({ ...windows[1]!, id: "sibling", onCurrentSpace: true } as (typeof windows)[number]);
  class PausedBackend extends FakeComputerBackend {
    attempts = 0;
    checks = 0;
    override async typeText(text: string) {
      if (++this.attempts === 1)
        throw new ComputerBackendError("Observe the app again", {
          inputPause: { windowId: "fake-calculator", pid: 10, message: "Observe the app again" },
        });
      return super.typeText(text);
    }
    async checkInputReady() {
      this.checks += 1;
    }
  }
  const backend = new PausedBackend({ windows });
  const manager = new ComputerManager({ backend });
  try {
    await expect(manager.typeText("owner", "hello")).rejects.toHaveProperty("inputPause");
    await manager.releaseDesktopControl("owner");
    await withComputerTask({ threadId: "other", turnId: "turn" }, () =>
      manager.getState({ windowId: "sibling" }),
    );
    expect(backend.checks).toBe(0);
    await withComputerTask({ threadId: "owner", turnId: "turn" }, () =>
      manager.getState({ windowId: "fake-browser" }),
    );
    expect(backend.checks).toBe(0);
    expect((await manager.getThreadState("owner")).inputPause).toBeDefined();
    await withComputerTask({ threadId: "owner", turnId: "turn" }, () =>
      manager.getState({ windowId: "sibling" }),
    );
    expect(backend.checks).toBe(1);
    expect((await manager.getThreadState("owner")).inputPause).toBeUndefined();
  } finally {
    await manager.dispose();
  }
});

it.each([
  "ax-refusal",
  "driver-refusal",
  "off-space",
  "unknown-space",
  "invisible-window",
  "minimized-window",
  "other-owner",
  "duplicate-owners",
  "hidden-request",
  "no-wait",
])("preserves launch readiness and reports verified visibility only (%s)", async (scenario) => {
  const bundleId = "com.apple.Calculator";
  class LaunchBackend extends FakeComputerBackend {
    launches = 0;
    freshWindowReads = 0;
    override async listWindows(options?: { readonly fresh?: boolean }) {
      if (options?.fresh) this.freshWindowReads++;
      return super.listWindows();
    }
    override async launchApp(app: string) {
      this.launches += 1;
      return {
        computerId: "desktop",
        app,
        pid: 10,
        window: null,
        ...(scenario !== "ax-refusal"
          ? {
              windowStatus: "no_usable_window" as const,
              windowReason: "input_unavailable" as const,
            }
          : {}),
      };
    }
    async checkInputReady() {
      throw new Error("ax_window_unresolved");
    }
  }
  const owner = { name: "Calculator", pid: 10, running: true, active: false, bundleId };
  const backend = new LaunchBackend({
    agentDialect: "macos",
    apps: [
      { ...owner, bundleId: scenario === "other-owner" ? "com.example.Other" : bundleId },
      ...(scenario === "duplicate-owners" ? [{ ...owner, pid: 11 }] : []),
    ],
    windows: coveredCalculatorWindows().map((window) => ({
      ...window,
      visible: window.visible && scenario !== "invisible-window",
      minimized: window.minimized || scenario === "minimized-window",
      ...(scenario !== "unknown-space" ? { onCurrentSpace: scenario !== "off-space" } : {}),
      pid: window.id === "fake-calculator" ? 10 : 20,
    })),
  });
  const manager = new ComputerManager({ backend });
  try {
    const result = await manager.launchApp(
      "owner",
      bundleId,
      [],
      scenario === "no-wait" ? 0 : 2_000,
      { hidden: scenario === "hidden-request" },
    );
    expect(result).toMatchObject({
      pid: 10,
      window: null,
      windowStatus: "no_usable_window",
      windowReason: "input_unavailable",
    });
    if (scenario === "driver-refusal" || scenario === "ax-refusal")
      expect(result).toHaveProperty("visibleWindowObserved", true);
    else expect(result).not.toHaveProperty("visibleWindowObserved");
    if (scenario === "hidden-request" || scenario === "no-wait") {
      expect(backend.freshWindowReads).toBe(0);
      expect(backend.calls.filter((call) => call.method === "getAccessibilityTree")).toHaveLength(
        0,
      );
    }
    expect(backend.launches).toBe(1);
  } finally {
    await manager.dispose();
  }
});

it.each(["stalled window list", "slow AX refusal"])(
  "shares one post-launch observation deadline for a %s",
  async (scenario) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const pending = deferred();
    const backend = new FakeComputerBackend({
      agentDialect: "macos",
      windows: [{ ...coveredCalculatorWindows()[0]!, pid: 10, onCurrentSpace: true }],
    });
    backend.launchApp = async (app) => ({ computerId: "desktop", app, pid: 10, window: null });
    const listWindows = backend.listWindows.bind(backend);
    let freshReads = 0;
    backend.listWindows = async (options?: { fresh?: boolean }) => {
      if (options?.fresh) {
        freshReads++;
        pending.resolve();
        if (scenario === "stalled window list") return new Promise(() => {});
      }
      return listWindows();
    };
    const manager = new ComputerManager({
      backend: Object.assign(backend, {
        checkInputReady: () =>
          new Promise<void>((_resolve, reject) =>
            setTimeout(() => reject(new Error("no AX target")), 60),
          ),
        getAccessibilityTree: () => new Promise<never>(() => {}),
      }),
    });
    let finished = false;
    const launch = manager.launchApp("owner", "com.apple.Calculator", [], 100).then((result) => {
      finished = true;
      return result;
    });
    try {
      await pending.promise;
      await vi.advanceTimersByTimeAsync(100);
      expect(freshReads).toBe(1);
      expect(finished).toBe(true);
      expect(await launch).toMatchObject({ window: null, windowReason: "input_unavailable" });
    } finally {
      await vi.advanceTimersByTimeAsync(250);
      vi.useRealTimers();
      await manager.dispose();
    }
  },
);

it("publishes activity without additional desktop reads", async () => {
  const backend = new FakeComputerBackend();
  const manager = new ComputerManager({ backend });
  await manager.listWindows();
  await manager.getThreadState("watched");
  const before = backend.calls.length;
  await manager.withAgentActivity("watched", async () => undefined);
  expect(backend.calls.slice(before)).toEqual([]);
  await manager.dispose();
});

it("evicts idle thread records while preserving increasing versions", async () => {
  const backend = new FakeComputerBackend();
  const manager = new ComputerManager({ backend });
  const first = await manager.getThreadState("old");
  for (let i = 0; i < 260; i += 1) await manager.getThreadState(`idle-${i}`);
  let published = 0;
  manager.onEvent((event) => {
    if (event.type === "computer.thread-state") published += 1;
  });
  await manager.withAgentActivity("old", async () => undefined);
  expect(published).toBe(0);
  expect((await manager.getThreadState("old")).version).toBeGreaterThan(first.version);
  await manager.dispose();
});

it("versions a delayed refresh after cached activity publications", async () => {
  const held = deferred();
  const entered = deferred();
  class DelayedBackend extends FakeComputerBackend {
    delay = false;
    override async probeAvailability() {
      if (this.delay) {
        entered.resolve();
        await held.promise;
      }
      return super.probeAvailability();
    }
  }
  const backend = new DelayedBackend();
  const manager = new ComputerManager({ backend });
  await manager.getThreadState("refreshed");
  const events: ThreadComputerState[] = [];
  manager.onEvent((event) => {
    if (event.type === "computer.thread-state") events.push(event.state);
  });
  backend.delay = true;
  backend.setAvailability({ kind: "backend-unavailable", message: "Paused" });
  const refreshing = manager.getThreadState("refreshed");
  await entered.promise;
  await manager.withAgentActivity("refreshed", async () => undefined);
  const cached = events.at(-1)!;
  expect(cached.availability.kind).toBe("available");
  held.resolve();
  const refreshed = await refreshing;
  expect(refreshed.version).toBeGreaterThan(cached.version);
  expect(refreshed.availability.kind).toBe("backend-unavailable");
  expect(events.at(-1)).toEqual(refreshed);
  await manager.dispose();
});

it("pauses calibrated scrolling before any second input or launch and preserves pause during idle eviction", async () => {
  const backend = new FakeComputerBackend();
  const manager = new ComputerManager({ backend });
  const pause = {
    windowId: "fake-calculator",
    message: "Return this window to the current Space.",
  };
  const scroll = backend.scroll.bind(backend);
  let attempts = 0;
  backend.scroll = async (...args: Parameters<typeof scroll>) => {
    attempts += 1;
    if (attempts === 1) throw new ComputerBackendError(pause.message, { inputPause: pause });
    return scroll(...args);
  };
  await expect(
    manager.scrollCalibrated("paused", { windowId: "fake-calculator" }, 0, 40, {
      observe: false,
    }),
  ).rejects.toHaveProperty("inputPause");
  await manager.releaseDesktopControl("paused");
  for (let i = 0; i < 260; i += 1) await manager.getThreadState(`other-${i}`);
  expect((await manager.getThreadState("paused")).inputPause).toEqual(pause);
  await expect(
    manager.scrollCalibrated("paused", null, 0, 40, { observe: false }),
  ).rejects.toHaveProperty("inputPause");
  await expect(manager.launchApp("paused", "Calculator")).rejects.toHaveProperty("inputPause");
  expect(attempts).toBe(1);
  expect(backend.callsFor("launchApp")).toHaveLength(0);
  await manager.dispose();
});

it("refuses detached input after its original operation ends while allowing a fresh admitted call", async () => {
  const backend = new FakeComputerBackend();
  const manager = new ComputerManager({ backend });
  const release = deferred();
  let detached!: Promise<unknown>;
  await manager.withAgentActivity(
    "owner",
    async () => {
      detached = release.promise.then(() => manager.typeText("owner", "stale input"));
    },
    undefined,
    "old-turn",
  );
  const refused = expect(detached).rejects.toThrow("operation has ended");
  release.resolve();
  await refused;
  expect(backend.callsFor("typeText")).toHaveLength(0);
  await manager.withAgentActivity(
    "owner",
    () => manager.typeText("owner", "fresh input"),
    undefined,
    "new-turn",
  );
  expect(backend.callsFor("typeText")).toHaveLength(1);
  await manager.dispose();
});

it("never re-admits a detached tool continuation after revocation and re-enable", async () => {
  const backend = new FakeComputerBackend();
  const manager = new ComputerManager({ backend });
  const release = deferred();
  let detached!: Promise<unknown>;
  await manager.withAgentActivity("owner", async () => {
    detached = release.promise.then(() =>
      manager.withAgentActivity("owner", () => manager.typeText("owner", "stale input")),
    );
  });
  await manager.setControlEnabled("owner", false);
  await manager.setControlEnabled("owner", true);
  const refused = expect(detached).rejects.toThrow("operation has ended");
  release.resolve();
  await refused;
  expect(backend.callsFor("typeText")).toHaveLength(0);
  await manager.dispose();
});

it("keeps a pause when the thread is re-armed while its readiness probe is in flight", async () => {
  const entered = deferred();
  const gate = deferred();
  class PausedBackend extends FakeComputerBackend {
    ready = false;
    override async typeText(text: string) {
      if (!this.ready)
        throw new ComputerBackendError("Return to the target window.", {
          inputPause: {
            windowId: "fake-calculator",
            message: "Return to the target window.",
          },
        });
      return super.typeText(text);
    }
    async checkInputReady() {
      entered.resolve();
      await gate.promise;
      if (!this.ready) throw new Error("still unavailable");
    }
  }
  const backend = new PausedBackend();
  const manager = new ComputerManager({ backend });
  try {
    await expect(manager.typeText("thread-a", "hello")).rejects.toHaveProperty("inputPause");
    const probing = manager.getState({ windowId: "fake-calculator" });
    await entered.promise;
    await manager.setControlEnabled("thread-a", false);
    await manager.setControlEnabled("thread-a", true);
    backend.ready = true;
    gate.resolve();
    await probing;
    expect((await manager.getThreadState("thread-a")).inputPause).toBeDefined();
    await expect(manager.typeText("thread-a", "hello")).rejects.toHaveProperty("inputPause");
  } finally {
    await manager.dispose();
  }
});

function foregroundRestoreActions(manager: ComputerManager): Array<Record<string, unknown>> {
  const actions: Array<Record<string, unknown>> = [];
  manager.onEvent((event) => {
    if (event.type === "computer.action") actions.push({ ...event });
  });
  return actions;
}

function foregroundRaisedIds(backend: FakeComputerBackend): readonly unknown[] {
  return backend.callsFor("raiseWindow").map((call) => call.args[0]);
}

const VISIBLE_USE_AUTHORIZED = { userRequestedVisibleUse: true } as const;

describe("ComputerManager foreground containment", () => {
  it.each(["activate", "activate-and-restore", "foreground-input", "menu"])(
    "refuses %s before starting the backend or acquiring the desktop lease",
    async (route) => {
      const backend = new FakeComputerBackend();
      const manager = new ComputerManager({ backend, actionSettleMs: 0 });
      const input = vi.fn(async () => "typed");
      const actions = foregroundRestoreActions(manager);
      try {
        const call =
          route === "activate"
            ? manager.activateWindow("refused-thread", "fake-calculator")
            : route === "activate-and-restore"
              ? manager.foregroundWithRestore("refused-thread", "fake-calculator")
              : route === "menu"
                ? manager.invokeMenu("refused-thread", { windowId: "fake-calculator" }, ["File"])
                : manager.withForegroundRestore("refused-thread", input);
        await expect(call).rejects.toMatchObject({
          code: "foreground_not_requested",
          effect: "not-dispatched",
        });
        expect(backend.calls).toEqual([]);
        expect(input).not.toHaveBeenCalled();
        expect(actions).toEqual([]);
        await expect(manager.click("other-thread", { x: 100, y: 100 })).resolves.toMatchObject({
          action: "computer_click",
        });
      } finally {
        await manager.dispose();
      }
    },
  );

  it("refuses the raise while the user was just interacting through the pane, then allows it after quiet", async () => {
    const backend = new FakeComputerBackend();
    let clock = 1_000_000;
    const manager = new ComputerManager({
      backend,
      actionSettleMs: 0,
      now: () => clock,
    });
    try {
      await manager.click(undefined, { x: 100, y: 100 });
      const refused = await manager
        .foregroundWithRestore("thread-1", "fake-calculator", undefined, VISIBLE_USE_AUTHORIZED)
        .catch((error) => error);
      expect(refused).toMatchObject({
        code: "foreground_user_interaction",
        effect: "not-dispatched",
      });
      expect(foregroundRaisedIds(backend)).toEqual([]);
      clock += 2_001;
      const result = await manager.foregroundWithRestore(
        "thread-1",
        "fake-calculator",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(result.windowId).toBe("fake-calculator");
      expect(foregroundRaisedIds(backend)).toEqual(["fake-calculator", "fake-terminal"]);
    } finally {
      await manager.dispose();
    }
  });

  it("does not let a pane raise be blocked by the pane's own interaction stamp", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    try {
      await manager.click(undefined, { x: 100, y: 100 });
      await expect(manager.activateWindow(undefined, "fake-calculator")).resolves.toMatchObject({
        windowId: "fake-calculator",
      });
      expect(foregroundRaisedIds(backend)).toEqual(["fake-calculator"]);
    } finally {
      await manager.dispose();
    }
  });
});

describe("ComputerManager foregroundWithRestore", () => {
  it("restores the previously frontmost window after raising the target", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const actions = foregroundRestoreActions(manager);
    try {
      const result = await manager.foregroundWithRestore(
        "thread-1",
        "fake-calculator",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(result.windowId).toBe("fake-calculator");
      expect(result.note).toBeUndefined();
      expect(foregroundRaisedIds(backend)).toEqual(["fake-calculator", "fake-terminal"]);
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        action: "computer_activate_window",
        windowId: "fake-calculator",
        restoredWindowId: "fake-terminal",
        restoreStatus: "restored",
      });
      expect(actions[0]).not.toHaveProperty("message");
    } finally {
      await manager.dispose();
    }
  });

  it("reports a missed restore as success with a note naming the unrestored window", async () => {
    const backend = new FakeComputerBackend();
    const raise = backend.raiseWindow.bind(backend);
    const attempts: string[] = [];
    backend.raiseWindow = async (windowId: string) => {
      attempts.push(windowId);
      if (windowId === "fake-terminal") throw new ComputerBackendError("The window closed.");
      return raise(windowId);
    };
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const actions = foregroundRestoreActions(manager);
    try {
      const result = await manager.foregroundWithRestore(
        "thread-1",
        "fake-calculator",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(result.windowId).toBe("fake-calculator");
      expect(result.note).toEqual(expect.stringContaining("fake-terminal"));
      expect(attempts).toEqual(["fake-calculator", "fake-terminal"]);
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        restoreStatus: "restore-missed",
        restoredWindowId: "fake-terminal",
        message: expect.stringContaining("fake-terminal"),
      });
    } finally {
      await manager.dispose();
    }
  });

  it("runs the approved input between raise and restore without a second approval", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const request = vi.spyOn(computerApprovalGate, "request").mockResolvedValue(true);
    const order: string[] = [];
    const raise = backend.raiseWindow.bind(backend);
    backend.raiseWindow = async (windowId: string) => {
      order.push(`raise:${windowId}`);
      return raise(windowId);
    };
    try {
      await manager.foregroundWithRestore(
        "thread-1",
        "fake-calculator",
        async () => {
          order.push("input");
        },
        VISIBLE_USE_AUTHORIZED,
      );
      expect(order).toEqual(["raise:fake-calculator", "input", "raise:fake-terminal"]);
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
      computerApprovalGate.cancelThread("thread-1");
      await manager.dispose();
    }
  });

  it("still restores when the approved input fails, then reports the input failure", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const actions = foregroundRestoreActions(manager);
    try {
      await expect(
        manager.foregroundWithRestore(
          "thread-1",
          "fake-calculator",
          async () => {
            throw new Error("input blew up");
          },
          VISIBLE_USE_AUTHORIZED,
        ),
      ).rejects.toThrow("input blew up");
      expect(foregroundRaisedIds(backend)).toEqual(["fake-calculator", "fake-terminal"]);
      expect(actions).toHaveLength(0);
    } finally {
      await manager.dispose();
    }
  });

  it("skips the restore when the target is already frontmost", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const actions = foregroundRestoreActions(manager);
    try {
      const result = await manager.foregroundWithRestore(
        "thread-1",
        "fake-terminal",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(result.windowId).toBe("fake-terminal");
      expect(result.note).toBeUndefined();
      expect(foregroundRaisedIds(backend)).toEqual(["fake-terminal"]);
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({ restoreStatus: "already-frontmost" });
      expect(actions[0]).not.toHaveProperty("restoredWindowId");
    } finally {
      await manager.dispose();
    }
  });

  it("notes when no frontmost window was observable, and restores nothing", async () => {
    const hidden: readonly ComputerWindow[] = [
      {
        id: "hidden-terminal",
        title: "Terminal",
        appName: "org.kde.konsole",
        bounds: { x: 40, y: 40, width: 960, height: 720 },
        focused: false,
        minimized: true,
        visible: false,
      },
      {
        id: "hidden-calculator",
        title: "Calculator",
        appName: "org.kde.kcalc",
        bounds: { x: 1_050, y: 120, width: 420, height: 620 },
        focused: false,
        minimized: true,
        visible: false,
      },
    ];
    const backend = new FakeComputerBackend({ windows: hidden });
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const actions = foregroundRestoreActions(manager);
    try {
      const result = await manager.foregroundWithRestore(
        "thread-1",
        "hidden-calculator",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(result.windowId).toBe("hidden-calculator");
      expect(result.note).toEqual(expect.stringContaining("nothing was restored"));
      expect(foregroundRaisedIds(backend)).toEqual(["hidden-calculator"]);
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        restoreStatus: "frontmost-unobservable",
      });
      expect(actions[0]).not.toHaveProperty("restoredWindowId");
    } finally {
      await manager.dispose();
    }
  });
});

describe("ComputerManager withForegroundRestore", () => {
  const terminalFirst: readonly ComputerWindow[] = [
    {
      id: "fake-terminal",
      title: "Terminal",
      appName: "org.kde.konsole",
      bounds: { x: 40, y: 40, width: 960, height: 720 },
      focused: true,
      minimized: false,
      visible: true,
    },
    {
      id: "fake-calculator",
      title: "Calculator",
      appName: "org.kde.kcalc",
      bounds: { x: 1050, y: 120, width: 420, height: 620 },
      focused: false,
      minimized: false,
      visible: true,
    },
  ];
  const calculatorFirst: readonly ComputerWindow[] = [terminalFirst[1]!, terminalFirst[0]!];

  function scriptedListing(
    backend: FakeComputerBackend,
    listing: { current: readonly ComputerWindow[] },
  ): void {
    backend.listWindows = async () => listing.current;
  }

  it.each([true, false])(
    "preserves a user handoff when the native bundle menu owns restoration (refused=%s)",
    async (refused) => {
      class NativeMenuBackend extends FakeComputerBackend {
        readonly supportsForegroundAppMenu = true;
      }
      const backend = new NativeMenuBackend({
        apps: [
          { pid: 31, name: "Editor", bundleId: "org.example.editor", running: true, active: false },
        ],
      });
      const manager = new ComputerManager({ backend, actionSettleMs: 0 });
      const listing = { current: terminalFirst };
      scriptedListing(backend, listing);
      const dispatch = vi.spyOn(backend, "invokeMenu").mockImplementation(async () => {
        listing.current = calculatorFirst;
        if (refused) throw new Error("foreground owner changed");
        return { verified: "unverifiable", effect: "dispatched-unknown" };
      });
      try {
        const attempt = manager.invokeMenu(
          "thread-1",
          { bundleId: "org.example.editor" },
          ["Actions", "Mark"],
          VISIBLE_USE_AUTHORIZED,
        );
        if (refused) await expect(attempt).rejects.toThrow("foreground owner changed");
        else await attempt;
        expect(dispatch).toHaveBeenCalledWith(
          { pid: 31, foregroundBundle: "org.example.editor", previousWindowId: "fake-terminal" },
          ["Actions", "Mark"],
        );
        expect(foregroundRaisedIds(backend)).toEqual([]);
      } finally {
        await manager.dispose();
      }
    },
  );

  it("puts the user's window back after a foreground call moves focus", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const listing = { current: terminalFirst };
    scriptedListing(backend, listing);
    try {
      const result = await manager.withForegroundRestore(
        "thread-1",
        async () => {
          listing.current = calculatorFirst;
          return "typed";
        },
        VISIBLE_USE_AUTHORIZED,
      );
      expect(result).toBe("typed");
      expect(foregroundRaisedIds(backend)).toEqual(["fake-terminal"]);
      expect(backend.callsFor("focusWindow").map((call) => call.args[0])).toEqual([
        "fake-terminal",
      ]);
    } finally {
      await manager.dispose();
    }
  });

  it("skips the raise when the foreground call never moved focus", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const listing = { current: terminalFirst };
    scriptedListing(backend, listing);
    try {
      await manager.withForegroundRestore("thread-1", async () => "typed", VISIBLE_USE_AUTHORIZED);
      expect(foregroundRaisedIds(backend)).toEqual([]);
      expect(backend.callsFor("focusWindow")).toEqual([]);
    } finally {
      await manager.dispose();
    }
  });

  it("still restores when the wrapped call fails, then reports the failure", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const listing = { current: terminalFirst };
    scriptedListing(backend, listing);
    try {
      await expect(
        manager.withForegroundRestore(
          "thread-1",
          async () => {
            listing.current = calculatorFirst;
            throw new Error("input blew up");
          },
          VISIBLE_USE_AUTHORIZED,
        ),
      ).rejects.toThrow("input blew up");
      expect(foregroundRaisedIds(backend)).toEqual(["fake-terminal"]);
    } finally {
      await manager.dispose();
    }
  });

  it("restores nothing when no frontmost window was observable", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const listing = { current: [] as readonly ComputerWindow[] };
    scriptedListing(backend, listing);
    try {
      await manager.withForegroundRestore("thread-1", async () => "typed", VISIBLE_USE_AUTHORIZED);
      expect(foregroundRaisedIds(backend)).toEqual([]);
    } finally {
      await manager.dispose();
    }
  });

  it("warns when the post-call read fails and the restore cannot run blind", async () => {
    const backend = new FakeComputerBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let actionDone = false;
    backend.listWindows = async () => {
      if (!actionDone) return terminalFirst;
      throw new Error("listing wedged");
    };
    try {
      await manager.withForegroundRestore(
        "thread-1",
        async () => {
          actionDone = true;
          return "typed";
        },
        VISIBLE_USE_AUTHORIZED,
      );
      expect(warn).toHaveBeenCalledWith("[computer] foreground call left focus unverified", {
        previousWindowId: "fake-terminal",
      });
      expect(foregroundRaisedIds(backend)).toEqual([]);
    } finally {
      warn.mockRestore();
      await manager.dispose();
    }
  });
});

describe("ComputerManager masked activation", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function armMaskedActivation(apps = "org.kde.kcalc"): void {
    vi.stubEnv("SYNARA_CUA_MASKED_ACTIVATION", "1");
    vi.stubEnv("SYNARA_CUA_MASKED_APPS", apps);
  }

  function shieldedMacBackend(
    options: ConstructorParameters<typeof FakeComputerBackend>[0] = {},
  ): FakeComputerBackend {
    return new FakeComputerBackend({ agentDialect: "macos", shield: true, ...options });
  }

  function shieldExcursionOrder(backend: FakeComputerBackend): readonly string[] {
    return backend.calls
      .filter((call) => ["engageShield", "raiseWindow", "releaseShield"].includes(call.method))
      .map((call) =>
        call.method === "raiseWindow" ? `${call.method}:${String(call.args[0])}` : call.method,
      );
  }

  it("shields the opted-in window's raise and releases the mask after the restore", async () => {
    armMaskedActivation();
    const backend = shieldedMacBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const actions = foregroundRestoreActions(manager);
    try {
      const result = await manager.foregroundWithRestore(
        "thread-1",
        "fake-calculator",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(result.windowId).toBe("fake-calculator");
      expect(shieldExcursionOrder(backend)).toEqual([
        "engageShield",
        "raiseWindow:fake-calculator",
        "raiseWindow:fake-terminal",
        "releaseShield",
      ]);
      const engage = backend.callsFor("engageShield")[0]!;
      expect(engage.args[0]).toMatchObject({
        windowId: "fake-calculator",
        frame: { x: 1_050, y: 120, width: 420, height: 620 },
        label: "Synara is activating Calculator",
      });
      const shieldId = (engage.args[0] as { shieldId: string }).shieldId;
      expect(shieldId).toMatch(/^shield-[0-9a-f]{8}$/);
      expect(backend.callsFor("releaseShield").map((call) => call.args[0])).toEqual([shieldId]);
      expect(backend.activeShields()).toEqual([]);
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        action: "computer_activate_window",
        masked: true,
        restoreStatus: "restored",
      });
    } finally {
      await manager.dispose();
    }
  });

  it("masks nothing while the canary flag is unset, even with a shield surface", async () => {
    const backend = shieldedMacBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    const actions = foregroundRestoreActions(manager);
    try {
      await manager.foregroundWithRestore(
        "thread-1",
        "fake-calculator",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(backend.callsFor("engageShield")).toEqual([]);
      expect(actions[0]).not.toHaveProperty("masked");
    } finally {
      await manager.dispose();
    }
  });

  it("masks nothing when the opt-in list names a different app", async () => {
    armMaskedActivation("com.example.other");
    const backend = shieldedMacBackend();
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    try {
      await manager.foregroundWithRestore(
        "thread-1",
        "fake-calculator",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(backend.callsFor("engageShield")).toEqual([]);
    } finally {
      await manager.dispose();
    }
  });

  it("masks nothing on a non-macOS dialect even when armed and opted in", async () => {
    armMaskedActivation();
    const backend = new FakeComputerBackend({ shield: true });
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    try {
      await manager.foregroundWithRestore(
        "thread-1",
        "fake-calculator",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(backend.callsFor("engageShield")).toEqual([]);
    } finally {
      await manager.dispose();
    }
  });

  it("resolves the opt-in through the owning app's bundle id, not the window title", async () => {
    armMaskedActivation("org.kde.kcalc");
    const windows: readonly ComputerWindow[] = [
      {
        id: "fake-terminal",
        title: "Terminal",
        appName: "Terminal",
        pid: 1_001,
        bounds: { x: 40, y: 40, width: 960, height: 720 },
        focused: true,
        minimized: false,
        visible: true,
      },
      {
        id: "fake-calculator",
        title: "Calculator",
        appName: "Calculator",
        pid: 1_002,
        bounds: { x: 1_050, y: 120, width: 420, height: 620 },
        focused: false,
        minimized: false,
        visible: true,
      },
    ];
    const backend = shieldedMacBackend({
      windows,
      apps: [
        {
          pid: 1_001,
          name: "Terminal",
          bundleId: "org.kde.konsole",
          running: true,
          active: true,
          windowCount: 1,
        },
        {
          pid: 1_002,
          name: "Calculator",
          bundleId: "org.kde.kcalc",
          running: true,
          active: false,
          windowCount: 1,
        },
      ],
    });
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    try {
      await manager.foregroundWithRestore(
        "thread-1",
        "fake-calculator",
        undefined,
        VISIBLE_USE_AUTHORIZED,
      );
      expect(backend.callsFor("engageShield")).toHaveLength(1);
    } finally {
      await manager.dispose();
    }
  });

  it("refuses the activation when the opt-in is armed but no shield surface exists", async () => {
    armMaskedActivation();
    const backend = new FakeComputerBackend({ agentDialect: "macos" });
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    try {
      await expect(
        manager.foregroundWithRestore(
          "thread-1",
          "fake-calculator",
          undefined,
          VISIBLE_USE_AUTHORIZED,
        ),
      ).rejects.toThrow("activation shield is unavailable");
      expect(foregroundRaisedIds(backend)).toEqual([]);
    } finally {
      await manager.dispose();
    }
  });

  it("refuses the activation when the shield cannot engage, and releases the minted id", async () => {
    armMaskedActivation();
    const backend = shieldedMacBackend();
    backend.failNext("engageShield", new ComputerBackendError("mask_unavailable"));
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    try {
      await expect(
        manager.foregroundWithRestore(
          "thread-1",
          "fake-calculator",
          undefined,
          VISIBLE_USE_AUTHORIZED,
        ),
      ).rejects.toThrow("mask_unavailable");
      const engages = backend.callsFor("engageShield");
      const releases = backend.callsFor("releaseShield");
      expect(engages).toHaveLength(1);
      expect(releases.map((call) => call.args[0])).toEqual([
        (engages[0]!.args[0] as { shieldId: string }).shieldId,
      ]);
      expect(foregroundRaisedIds(backend)).toEqual([]);
      expect(backend.activeShields()).toEqual([]);
    } finally {
      await manager.dispose();
    }
  });

  it("drops the shield when the masked excursion itself fails", async () => {
    armMaskedActivation();
    const backend = shieldedMacBackend();
    backend.raiseWindow = async () => {
      throw new ComputerBackendError("The window closed.");
    };
    const manager = new ComputerManager({ backend, actionSettleMs: 0 });
    try {
      await expect(
        manager.foregroundWithRestore(
          "thread-1",
          "fake-calculator",
          undefined,
          VISIBLE_USE_AUTHORIZED,
        ),
      ).rejects.toThrow("window closed");
      expect(backend.callsFor("releaseShield")).toHaveLength(1);
      expect(backend.activeShields()).toEqual([]);
    } finally {
      await manager.dispose();
    }
  });
});

it("an action resolving after thread removal does not resurrect the thread's state", async () => {
  const pending = deferred();
  const backend = Object.assign(new FakeComputerBackend(), {
    launchApp: vi.fn(async () => {
      await pending.promise;
      return { computerId: "desktop", app: "kcalc", window: null };
    }),
  });
  const manager = new ComputerManager({ backend, actionSettleMs: 0 });
  const events: ComputerEvent[] = [];
  manager.onEvent((event) => events.push(event));

  const launching = manager.launchApp("removed-thread", "kcalc").catch(() => undefined);
  await vi.waitFor(() => expect(backend.launchApp).toHaveBeenCalled());
  const removing = manager.handleThreadRemoved("removed-thread");
  pending.resolve();
  await Promise.allSettled([launching, removing]);

  expect(events.some((event) => event.type === "computer.open-pane-requested")).toBe(false);
  const statesBefore = events.filter((event) => event.type === "computer.thread-state").length;
  const state = await manager.getThreadState("removed-thread");
  expect(state.agentActive).toBe(false);
  expect(events.filter((event) => event.type === "computer.thread-state")).toHaveLength(
    statesBefore,
  );
  await manager.dispose();
});

it("publishes a reported thread error exactly once, then lets refresh own the field", async () => {
  const backend = new FakeComputerBackend();
  const manager = new ComputerManager({ backend });
  const states: ThreadComputerState[] = [];
  manager.onEvent((event) => {
    if (event.type === "computer.thread-state" && event.state.threadId === "err-thread")
      states.push(event.state);
  });
  await manager.getThreadState("err-thread");
  await manager.recordThreadError("err-thread", "backend hiccup");
  expect(states.filter((state) => state.lastError === "backend hiccup")).toHaveLength(1);
  await manager.getThreadState("err-thread");
  expect(states.at(-1)?.lastError).toBeNull();
  expect(states.filter((state) => state.lastError === "backend hiccup")).toHaveLength(1);
  await manager.dispose();
});

it("a pause arriving after control was revoked leaves no stale pause state", async () => {
  const pending = deferred();
  const backend = Object.assign(new FakeComputerBackend(), {
    typeText: vi.fn(async (_text: string) => {
      await pending.promise;
      throw new ComputerBackendError("Return to the target window.", {
        inputPause: { windowId: "fake-calculator", message: "Return to the target window." },
      });
    }),
  });
  const manager = new ComputerManager({ backend });
  const typing = manager.typeText("paused-thread", "hi").catch((error: unknown) => error);
  await vi.waitFor(() => expect(backend.typeText).toHaveBeenCalled());
  const disabling = manager.setControlEnabled("paused-thread", false);
  pending.resolve();
  await disabling;
  await typing;
  expect((await manager.getThreadState("paused-thread")).inputPause).toBeUndefined();
  await manager.dispose();
});

it("thread removal completes on a wedged stop — the teardown wait is bounded", async () => {
  const backend = Object.assign(new FakeComputerBackend(), {
    stopInput: vi.fn(() => new Promise<void>(() => {})),
  });
  const manager = new ComputerManager({ backend, actionSettleMs: 0 });
  await manager.launchApp("wedged", "kcalc");
  vi.useFakeTimers();
  try {
    const removing = manager.handleThreadRemoved("wedged");
    await vi.advanceTimersByTimeAsync(COMPUTER_CONTROL_ENABLE_TIMEOUT_MS + 1_000);
    await removing;
    expect(backend.stopInput).toHaveBeenCalled();
    const disposing = manager.dispose();
    await vi.advanceTimersByTimeAsync(COMPUTER_CONTROL_ENABLE_TIMEOUT_MS * 2 + 2_000);
    await disposing;
  } finally {
    vi.useRealTimers();
  }
});
