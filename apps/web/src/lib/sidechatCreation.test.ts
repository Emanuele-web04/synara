import type { ModelSelection, NativeApi, OrchestrationShellSnapshot } from "@synara/contracts";
import {
  ClientOrchestrationCommand,
  MAX_WEBSOCKET_MESSAGE_BYTES,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { Schema } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Project, Thread } from "../types";
import {
  clearSidechatPaneRetention,
  createOrJoinSidechat,
  createSidechatThread,
  createStandaloneSidechat,
  getSidechatPaneRetentionVersion,
  sendSidechatPrompt,
  sidechatPaneRetentionRemainingMs,
  subscribeSidechatPaneRetention,
  type SidechatCreationFlight,
  type SidechatCreationResult,
} from "./sidechatCreation";

vi.mock("./utils", () => ({
  randomUUID: () => crypto.randomUUID(),
  newCommandId: () => "command-1",
  newMessageId: () => "message-1",
  newThreadId: () => "sidechat-thread",
}));

const sourceThread = {
  id: ThreadId.makeUnsafe("source-thread"),
  projectId: ProjectId.makeUnsafe("project-1"),
  title: "Source thread",
  runtimeMode: "full-access",
  envMode: "local",
  branch: "main",
  worktreePath: null,
  workingDirectory: "/repo",
  associatedWorktreePath: null,
  associatedWorktreeBranch: null,
  associatedWorktreeRef: null,
  messages: [],
} as unknown as Thread;

const project = {
  id: ProjectId.makeUnsafe("project-1"),
  name: "Project",
  cwd: "/repo",
} as Project;

const selectedModelSelection = { provider: "codex", model: "gpt-5.6" } as const;

function makeApi(input?: {
  copyOnHost?: boolean;
  dispatchCommand?: ReturnType<typeof vi.fn>;
  getShellSnapshot?: ReturnType<typeof vi.fn>;
}): NativeApi {
  return {
    orchestration: {
      supportsSidechatSourceTranscript: () => input?.copyOnHost ?? true,
      dispatchCommand: input?.dispatchCommand ?? vi.fn().mockResolvedValue(undefined),
      getShellSnapshot:
        input?.getShellSnapshot ?? vi.fn().mockResolvedValue({} as OrchestrationShellSnapshot),
    },
  } as unknown as NativeApi;
}

describe("createSidechatThread", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearSidechatPaneRetention(ThreadId.makeUnsafe("sidechat-thread"));
  });

  it("sends a compact source reference even when the open transcript exceeds 2 MiB", async () => {
    const messages = Array.from({ length: 948 }, (_, i) => ({
      id: `message-${i}`,
      role: "assistant",
      text: `${i} ${"文".repeat(1024)}`,
      createdAt: "2026-09-20T00:00:00.000Z",
      streaming: false,
    })) as Thread["messages"];
    expect(new TextEncoder().encode(JSON.stringify(messages)).length).toBeGreaterThan(
      2 * 1024 ** 2,
    );
    const dispatchCommand = vi.fn().mockResolvedValue(undefined);
    await createSidechatThread({
      api: makeApi({ dispatchCommand }),
      project,
      sourceThread: { ...sourceThread, messages },
      selectedModelSelection,
      openSidechat: vi.fn(),
      syncServerShellSnapshot: vi.fn(),
    });
    const [command] = dispatchCommand.mock.calls[0]!;
    expect(command).toMatchObject({
      type: "thread.fork.create",
      sourceThreadId: sourceThread.id,
      importedMessages: "source-thread",
    });
    const wire = JSON.stringify(command);
    expect(new TextEncoder().encode(wire).length).toBeLessThan(2048);
    expect(Schema.decodeUnknownSync(ClientOrchestrationCommand)(JSON.parse(wire))).toMatchObject({
      importedMessages: "source-thread",
    });
  });

  it("keeps legacy inline creation for older hosts and avoids sending oversized histories to them", async () => {
    const dispatchCommand = vi.fn().mockResolvedValue(undefined);
    const create = (text: string) =>
      createSidechatThread({
        api: makeApi({ dispatchCommand, copyOnHost: false }),
        project,
        selectedModelSelection,
        sourceThread: {
          ...sourceThread,
          messages: [
            {
              id: "first",
              role: "assistant",
              text,
              streaming: false,
              createdAt: "2026-09-20T00:00:00.000Z",
            },
          ] as Thread["messages"],
        },
        openSidechat: vi.fn(),
        syncServerShellSnapshot: vi.fn(),
      });
    const shortText = "hello";
    await create(shortText);
    const [inlineCommand] = dispatchCommand.mock.calls[0]!;
    expect(inlineCommand.importedMessages).toMatchObject([{ text: shortText }]);

    await expect(create("a".repeat(MAX_WEBSOCKET_MESSAGE_BYTES))).rejects.toThrow(
      "Update the Synara host",
    );
    // The command alone fits, but the RPC envelope adds more than the remaining 32 bytes.
    const shortCommandBytes = new TextEncoder().encode(JSON.stringify(inlineCommand)).byteLength;
    const nearLimitTextBytes =
      MAX_WEBSOCKET_MESSAGE_BYTES - shortCommandBytes + shortText.length - 32;
    await expect(create("a".repeat(nearLimitTextBytes))).rejects.toThrow("Update the Synara host");
    expect(dispatchCommand).toHaveBeenCalledTimes(1);
  });

  it.each(["codex", "claudeAgent"] as const)(
    "inherits Full access for a %s fork and its first prompt",
    async (provider) => {
      const dispatchCommand = vi.fn().mockResolvedValue(undefined);
      await createSidechatThread({
        api: makeApi({ dispatchCommand }),
        project,
        sourceThread,
        selectedModelSelection: { provider, model: "test-model" },
        initialPrompt: "Investigate this",
        openSidechat: vi.fn(),
        syncServerShellSnapshot: vi.fn(),
      });
      expect(dispatchCommand.mock.calls.map(([command]) => command.runtimeMode)).toEqual([
        "full-access",
        "full-access",
      ]);
    },
  );

  it.each([
    [{ provider: "codex", model: "test-model" }, "auto"],
    [{ provider: "claudeAgent", model: "test-model", supportsAutoMode: true }, "auto"],
    [
      { provider: "claudeAgent", model: "test-model", supportsAutoMode: false },
      "approval-required",
    ],
    [{ provider: "claudeAgent", model: "test-model" }, "approval-required"],
  ] satisfies [ModelSelection, string][])(
    "normalizes inherited Auto for %j to %s",
    async (modelSelection, expectedRuntimeMode) => {
      const dispatchCommand = vi.fn().mockResolvedValue(undefined);
      await createSidechatThread({
        api: makeApi({ dispatchCommand }),
        project,
        sourceThread: { ...sourceThread, runtimeMode: "auto" },
        selectedModelSelection: modelSelection,
        initialPrompt: "Investigate this",
        openSidechat: vi.fn(),
        syncServerShellSnapshot: vi.fn(),
      });
      expect(dispatchCommand.mock.calls.map(([command]) => command.runtimeMode)).toEqual([
        expectedRuntimeMode,
        expectedRuntimeMode,
      ]);
    },
  );

  it("uses the selected composer permission instead of the older source value", async () => {
    const dispatchCommand = vi.fn().mockResolvedValue(undefined);
    await createSidechatThread({
      api: makeApi({ dispatchCommand }),
      project,
      sourceThread,
      selectedModelSelection,
      runtimeMode: "approval-required",
      initialPrompt: "Investigate this",
      openSidechat: vi.fn(),
      syncServerShellSnapshot: vi.fn(),
    });
    expect(dispatchCommand.mock.calls.map(([command]) => command.runtimeMode)).toEqual([
      "approval-required",
      "approval-required",
    ]);
  });

  it("opens the fork before waiting for the shell snapshot", async () => {
    const openSidechat = vi.fn();
    const getShellSnapshot = vi.fn().mockImplementation(async () => {
      expect(openSidechat).toHaveBeenCalledWith(ThreadId.makeUnsafe("sidechat-thread"));
      return {} as OrchestrationShellSnapshot;
    });
    const syncServerShellSnapshot = vi.fn();

    const result = await createSidechatThread({
      api: makeApi({ getShellSnapshot }),
      project,
      sourceThread,
      selectedModelSelection,
      openSidechat,
      syncServerShellSnapshot,
    });

    expect(result).toEqual({
      threadId: ThreadId.makeUnsafe("sidechat-thread"),
      promptError: null,
      snapshotError: null,
    });
    expect(syncServerShellSnapshot).toHaveBeenCalledOnce();
  });

  it("starts snapshot synchronization before dispatching the optional prompt", async () => {
    const dispatchCommand = vi.fn().mockResolvedValue(undefined);
    const getShellSnapshot = vi.fn().mockImplementation(async () => {
      expect(dispatchCommand).toHaveBeenCalledTimes(1);
      return {} as OrchestrationShellSnapshot;
    });

    await createSidechatThread({
      api: makeApi({ dispatchCommand, getShellSnapshot }),
      project,
      sourceThread,
      selectedModelSelection,
      initialPrompt: "Investigate this",
      openSidechat: vi.fn(),
      syncServerShellSnapshot: vi.fn(),
    });

    expect(dispatchCommand).toHaveBeenCalledTimes(2);
  });

  it("retains the pane without a deadline while snapshot synchronization is in flight", async () => {
    let resolveSnapshot: ((snapshot: OrchestrationShellSnapshot) => void) | undefined;
    const getShellSnapshot = vi.fn().mockImplementation(
      () =>
        new Promise<OrchestrationShellSnapshot>((resolve) => {
          resolveSnapshot = resolve;
        }),
    );
    const creation = createSidechatThread({
      api: makeApi({ getShellSnapshot }),
      project,
      sourceThread,
      selectedModelSelection,
      openSidechat: vi.fn(),
      syncServerShellSnapshot: vi.fn(),
    });

    await vi.waitFor(() => expect(getShellSnapshot).toHaveBeenCalledOnce());
    expect(sidechatPaneRetentionRemainingMs(ThreadId.makeUnsafe("sidechat-thread"))).toBeNull();

    resolveSnapshot?.({} as OrchestrationShellSnapshot);
    await creation;
  });

  it("notifies the pane cleanup subscriber when snapshot synchronization finishes", async () => {
    let resolveSnapshot: ((snapshot: OrchestrationShellSnapshot) => void) | undefined;
    const getShellSnapshot = vi.fn().mockImplementation(
      () =>
        new Promise<OrchestrationShellSnapshot>((resolve) => {
          resolveSnapshot = resolve;
        }),
    );
    const onRetentionChange = vi.fn();
    const initialVersion = getSidechatPaneRetentionVersion();
    const unsubscribe = subscribeSidechatPaneRetention(onRetentionChange);
    const creation = createSidechatThread({
      api: makeApi({ getShellSnapshot }),
      project,
      sourceThread,
      selectedModelSelection,
      openSidechat: vi.fn(),
      syncServerShellSnapshot: vi.fn(),
    });

    await vi.waitFor(() => expect(getShellSnapshot).toHaveBeenCalledOnce());
    expect(onRetentionChange).toHaveBeenCalledTimes(1);
    expect(getSidechatPaneRetentionVersion()).toBe(initialVersion + 1);

    resolveSnapshot?.({} as OrchestrationShellSnapshot);
    await creation;
    expect(onRetentionChange).toHaveBeenCalledTimes(2);
    expect(getSidechatPaneRetentionVersion()).toBe(initialVersion + 2);
    unsubscribe();
  });

  it("keeps the created sidechat open when its initial prompt fails", async () => {
    const promptError = new Error("turn failed");
    const dispatchCommand = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(promptError);
    const openSidechat = vi.fn();

    const result = await createSidechatThread({
      api: makeApi({ dispatchCommand }),
      project,
      sourceThread,
      selectedModelSelection,
      initialPrompt: "Investigate this",
      openSidechat,
      syncServerShellSnapshot: vi.fn(),
    });

    expect(result.promptError).toBe(promptError);
    expect(openSidechat).toHaveBeenCalledOnce();
  });

  it("retains a grace period when snapshot synchronization fails", async () => {
    const snapshotError = new Error("snapshot failed");
    const result = await createSidechatThread({
      api: makeApi({ getShellSnapshot: vi.fn().mockRejectedValue(snapshotError) }),
      project,
      sourceThread,
      selectedModelSelection,
      openSidechat: vi.fn(),
      syncServerShellSnapshot: vi.fn(),
    });

    expect(result.snapshotError).toBe(snapshotError);
    expect(sidechatPaneRetentionRemainingMs(result.threadId)).toBeGreaterThan(0);
  });

  it("does not open a pane when the fork itself fails", async () => {
    const openSidechat = vi.fn();

    await expect(
      createSidechatThread({
        api: makeApi({ dispatchCommand: vi.fn().mockRejectedValue(new Error("fork failed")) }),
        project,
        sourceThread,
        selectedModelSelection,
        openSidechat,
        syncServerShellSnapshot: vi.fn(),
      }),
    ).rejects.toThrow("fork failed");
    expect(openSidechat).not.toHaveBeenCalled();
  });
});

describe("createStandaloneSidechat", () => {
  const context = {
    kind: "github-item",
    itemKind: "issue",
    repository: "octo/repo",
    number: 42,
    url: "https://github.com/octo/repo/issues/42",
  } as const;

  it("creates a source-less sidechat in the project's checkout and opens it before syncing", async () => {
    const order: string[] = [];
    const dispatchCreate = vi.fn(async (_command: Record<string, unknown>) => {
      order.push("create");
    });
    const openSidechat = vi.fn(() => order.push("open"));
    const getShellSnapshot = vi.fn(async () => {
      order.push("snapshot");
      return {} as OrchestrationShellSnapshot;
    });
    const result = await createStandaloneSidechat({
      api: makeApi({ getShellSnapshot }),
      projectId: project.id,
      context,
      itemTitle: "Crash on launch",
      modelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
      runtimeMode: "auto",
      dispatchCreate,
      openSidechat,
      syncServerShellSnapshot: vi.fn(),
    });

    expect(dispatchCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "thread.create",
        threadId: "sidechat-thread",
        projectId: project.id,
        title: "Sidechat: Crash on launch",
        envMode: "local",
        branch: null,
        worktreePath: null,
        sidechatContext: context,
        interactionMode: "default",
      }),
    );
    const command = dispatchCreate.mock.calls[0]?.[0];
    expect(command).not.toHaveProperty("sourceThreadId");
    expect(command).not.toHaveProperty("parentThreadId");
    expect(openSidechat).toHaveBeenCalledWith("sidechat-thread");
    expect(order).toEqual(["create", "open", "snapshot"]);
    expect(result).toEqual({ threadId: "sidechat-thread", promptError: null, snapshotError: null });
  });

  it("downgrades Auto where the chosen provider cannot run it", async () => {
    const dispatchCreate = vi.fn().mockResolvedValue(undefined);
    await createStandaloneSidechat({
      api: makeApi(),
      projectId: project.id,
      context,
      itemTitle: "Crash on launch",
      modelSelection: { provider: "opencode", model: "openai/gpt-5.4" },
      runtimeMode: "auto",
      dispatchCreate,
      openSidechat: vi.fn(),
      syncServerShellSnapshot: vi.fn(),
    });
    expect(dispatchCreate).toHaveBeenCalledWith(
      expect.objectContaining({ runtimeMode: "approval-required" }),
    );
  });

  it("does not open a pane when the create is rejected", async () => {
    const openSidechat = vi.fn();
    await expect(
      createStandaloneSidechat({
        api: makeApi(),
        projectId: project.id,
        context,
        itemTitle: "Crash on launch",
        modelSelection: selectedModelSelection,
        runtimeMode: "approval-required",
        dispatchCreate: vi.fn().mockRejectedValue(new Error("create failed")),
        openSidechat,
        syncServerShellSnapshot: vi.fn(),
      }),
    ).rejects.toThrow("create failed");
    expect(openSidechat).not.toHaveBeenCalled();
  });
});

describe("sendSidechatPrompt", () => {
  it.each(["auto"] as const)("preserves %s for a queued prompt", async (runtimeMode) => {
    const dispatchCommand = vi.fn().mockResolvedValue(undefined);
    await sendSidechatPrompt({
      api: makeApi({ dispatchCommand }),
      threadId: sourceThread.id,
      selectedModelSelection,
      runtimeMode,
      prompt: "Follow up",
    });
    expect(dispatchCommand).toHaveBeenCalledWith(expect.objectContaining({ runtimeMode }));
  });
});

describe("sidechat pane retention", () => {
  it("gives a restored missing pane one grace window before pruning", () => {
    const threadId = ThreadId.makeUnsafe("restored-sidechat");
    clearSidechatPaneRetention(threadId);

    expect(sidechatPaneRetentionRemainingMs(threadId, 1_000)).toBe(15_000);
    expect(sidechatPaneRetentionRemainingMs(threadId, 15_999)).toBe(1);
    expect(sidechatPaneRetentionRemainingMs(threadId, 16_000)).toBe(0);
  });
});

describe("createOrJoinSidechat", () => {
  const result = {
    threadId: ThreadId.makeUnsafe("created-sidechat"),
    promptError: null,
    snapshotError: null,
  } satisfies SidechatCreationResult;

  function run(input: {
    flights: Map<string, SidechatCreationFlight>;
    sourceThreadId: ThreadId;
    initialPrompt?: string | undefined;
    startCreation: (initialPrompt?: string | undefined) => Promise<SidechatCreationResult>;
    sendQueuedPrompt: (threadId: ThreadId, prompt: string) => Promise<void>;
  }): Promise<true> {
    return createOrJoinSidechat({
      inFlightByKey: input.flights,
      flightKey: `${input.sourceThreadId}:codex`,
      initialPrompt: input.initialPrompt,
      startCreation: input.startCreation,
      sendQueuedPrompt: input.sendQueuedPrompt,
      onCreationResult: vi.fn(),
      onQueuedPromptError: vi.fn(),
    });
  }

  it("queues a later prompt onto the in-flight sidechat instead of dropping it", async () => {
    let resolveCreation: ((value: SidechatCreationResult) => void) | undefined;
    const startCreation = vi.fn(
      () =>
        new Promise<SidechatCreationResult>((resolve) => {
          resolveCreation = resolve;
        }),
    );
    const sendQueuedPrompt = vi.fn().mockResolvedValue(undefined);
    const flights = new Map<string, SidechatCreationFlight>();
    const sourceThreadId = ThreadId.makeUnsafe("source-a");

    const first = run({ flights, sourceThreadId, startCreation, sendQueuedPrompt });
    const second = run({
      flights,
      sourceThreadId,
      initialPrompt: "Do not lose this",
      startCreation,
      sendQueuedPrompt,
    });

    expect(startCreation).toHaveBeenCalledOnce();
    resolveCreation?.(result);
    await Promise.all([first, second]);
    expect(sendQueuedPrompt).toHaveBeenCalledWith(result.threadId, "Do not lose this");
  });

  it("does not queue the initial prompt twice when the same action is repeated", async () => {
    let resolveCreation: ((value: SidechatCreationResult) => void) | undefined;
    const startCreation = vi.fn(
      () =>
        new Promise<SidechatCreationResult>((resolve) => {
          resolveCreation = resolve;
        }),
    );
    const sendQueuedPrompt = vi.fn().mockResolvedValue(undefined);
    const flights = new Map<string, SidechatCreationFlight>();
    const sourceThreadId = ThreadId.makeUnsafe("source-a");

    const first = run({
      flights,
      sourceThreadId,
      initialPrompt: "Only once",
      startCreation,
      sendQueuedPrompt,
    });
    const duplicate = run({
      flights,
      sourceThreadId,
      initialPrompt: "Only once",
      startCreation,
      sendQueuedPrompt,
    });

    expect(startCreation).toHaveBeenCalledWith("Only once");
    resolveCreation?.(result);
    await Promise.all([first, duplicate]);
    expect(startCreation).toHaveBeenCalledOnce();
    expect(sendQueuedPrompt).not.toHaveBeenCalled();
  });

  it("allows different host threads to create sidechats concurrently", async () => {
    const flights = new Map<string, SidechatCreationFlight>();
    const startFirst = vi.fn().mockResolvedValue(result);
    const startSecond = vi.fn().mockResolvedValue({
      ...result,
      threadId: ThreadId.makeUnsafe("other-sidechat"),
    });

    await Promise.all([
      run({
        flights,
        sourceThreadId: ThreadId.makeUnsafe("source-a"),
        startCreation: startFirst,
        sendQueuedPrompt: vi
          .fn<(threadId: ThreadId, prompt: string) => Promise<void>>()
          .mockResolvedValue(undefined),
      }),
      run({
        flights,
        sourceThreadId: ThreadId.makeUnsafe("source-b"),
        startCreation: startSecond,
        sendQueuedPrompt: vi
          .fn<(threadId: ThreadId, prompt: string) => Promise<void>>()
          .mockResolvedValue(undefined),
      }),
    ]);

    expect(startFirst).toHaveBeenCalledOnce();
    expect(startSecond).toHaveBeenCalledOnce();
  });
});
