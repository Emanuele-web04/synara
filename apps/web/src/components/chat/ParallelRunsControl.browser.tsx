import "../../index.css";
import {
  type ModelSelection,
  type ServerProviderStatus,
  ThreadId,
  MessageId,
  TurnId,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render, cleanup } from "vitest-browser-react";
import { deferred } from "~/lib/pullRequestReactQuery.testUtils";
import { makeThread, makeProject, makeReadModelThread } from "../../storeTestFixtures";

const harness = vi.hoisted(() => ({
  summaries: {} as Record<string, unknown>,
  changedHost: false,
  requireParallelRunsAvailable: vi.fn(async () => undefined),
  startParallelRun: vi.fn(),
  getThreadDetailSnapshot: vi.fn(),
  dispatchCommand: vi.fn(async () => ({ sequence: 1 })),
  readWorkingTreeDiff: vi.fn(async () => ({ patch: "+independent change", truncated: false })),
}));
vi.mock("~/nativeApi", () => {
  const currentHost = { orchestration: harness, git: harness };
  const otherHost = { orchestration: harness, git: harness };
  const selectedHost = () => (harness.changedHost ? otherHost : currentHost);
  return { ensureNativeApi: selectedHost, readNativeApi: selectedHost };
});
import { ParallelRunsControl } from "./ParallelRunsControl";
import { useStore } from "../../store";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useTemporaryThreadStore } from "../../temporaryThreadStore";

const initialStoreState = useStore.getState();

const selection: ModelSelection = { provider: "codex", instanceId: "codex", model: "gpt-5-codex" };
const providers: ServerProviderStatus[] = [
  {
    provider: "codex",
    instanceId: "codex",
    driver: "codex",
    status: "ready",
    available: true,
    authStatus: "authenticated",
    checkedAt: "2026-10-11T10:00:00.000Z",
  },
];
const picker = {
  providers,
  modelOptionsByProvider: {
    codex: [{ slug: "gpt-5-codex", name: "GPT-5 Codex" }],
    claudeAgent: [],
    cursor: [],
    antigravity: [],
    grok: [],
    droid: [],
    opencode: [],
    devin: [],
    pi: [],
    omp: [],
  },
};

async function mount(thread = makeThread()) {
  useStore.setState({
    sidebarThreadSummaryById: harness.summaries as ReturnType<
      typeof useStore.getState
    >["sidebarThreadSummaryById"],
  });
  await page.viewport(1280, 900);
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ParallelRunsControl
        thread={thread}
        project={makeProject()}
        selection={selection}
        picker={picker}
        onNavigate={vi.fn()}
      />
    </QueryClientProvider>,
  );
}
afterEach(async () => {
  await cleanup();
  useStore.setState(initialStoreState, true);
  harness.summaries = {};
  harness.changedHost = false;
  vi.clearAllMocks();
});

it.each(["unsupported host", "host switch"])(
  "keeps the temporary draft when launch cannot use the selected host: %s",
  async (reason) => {
    const thread = makeThread({ id: ThreadId.makeUnsafe("parallel-local-draft") });
    const drafts = useComposerDraftStore.getState();
    const temporary = useTemporaryThreadStore.getState();
    drafts.setProjectDraftThreadId(thread.projectId, thread.id, { isTemporary: true });
    temporary.markTemporaryThread(thread.id);
    const ready = deferred<undefined>();
    harness.requireParallelRunsAvailable.mockReturnValueOnce(ready.promise);
    try {
      const screen = await mount(thread);
      await screen.getByRole("button", { name: "Parallel run" }).click();
      await screen.getByRole("textbox", { name: "Task for every attempt" }).fill("Review this");
      await screen.getByRole("button", { name: "Start 2 attempts" }).click();
      expect(harness.requireParallelRunsAvailable).toHaveBeenCalledOnce();
      expect(harness.dispatchCommand).not.toHaveBeenCalled();
      if (reason === "host switch") {
        harness.changedHost = true;
        ready.resolve(undefined);
      } else {
        ready.reject(new Error("Failed to start parallel run"));
      }

      await expect
        .element(screen.getByRole("alert"))
        .toHaveTextContent("Failed to start parallel run");
      expect(drafts.getDraftThread(thread.id)?.isTemporary).toBe(true);
      expect(useTemporaryThreadStore.getState().temporaryThreadIds[thread.id]).toBe(true);
      expect(harness.dispatchCommand).not.toHaveBeenCalled();
      expect(harness.startParallelRun).not.toHaveBeenCalled();
    } finally {
      drafts.clearDraftThread(thread.id);
      temporary.clearTemporaryThread(thread.id);
    }
  },
);

it("bounds attempts at three and retries a failed admission with the original request", async () => {
  harness.startParallelRun
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce({
      threadIds: [ThreadId.makeUnsafe("first")],
      baseCommit: "a".repeat(40),
    });
  const screen = await mount();
  await screen.getByRole("button", { name: "Parallel run" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Attempt 1 GPT-5 Codex", exact: true }))
    .toBeEnabled();
  await expect
    .element(screen.getByRole("button", { name: "Attempt 2 GPT-5 Codex", exact: true }))
    .toBeEnabled();
  await screen.getByRole("textbox", { name: "Task for every attempt" }).fill("Implement the task");
  await screen.getByRole("button", { name: "Add third attempt" }).click();
  await expect.element(screen.getByText("Attempt 3")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Attempt 3 GPT-5 Codex", exact: true }))
    .toBeEnabled();
  await vi.waitFor(() =>
    expect(getComputedStyle(document.querySelector('[role="dialog"]')!).opacity).toBe("1"),
  );
  await page.screenshot({ path: "node_modules/.cache/parallel-run-launch.png" });
  await screen.getByRole("button", { name: "Start 3 attempts" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Connection lost");
  await screen.getByRole("button", { name: "Retry same run" }).click();
  await vi.waitFor(() => expect(harness.startParallelRun).toHaveBeenCalledTimes(2));
  expect(harness.startParallelRun.mock.calls[1]?.[0]).toEqual(
    harness.startParallelRun.mock.calls[0]?.[0],
  );
  expect(harness.startParallelRun.mock.calls[0]?.[0].attempts).toHaveLength(3);
});

it("shows original answers and requests one atomic keep for the selected attempt", async () => {
  const parallelRun = {
    runId: "run",
    index: 0,
    count: 2,
    baseCommit: "a".repeat(40),
    requestHash: "b".repeat(64),
  };
  const request = {
    runId: parallelRun.runId,
    sourceThreadId: ThreadId.makeUnsafe("source"),
    prompt: "Implement the task",
    createdAt: "2026-10-11T10:00:00.000Z",
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    attempts: [selection, selection],
  };
  const launchTurnId = TurnId.makeUnsafe("launch");
  const continuationTurnId = TurnId.makeUnsafe("continuation");
  const first = makeReadModelThread({
    parallelRun: { ...parallelRun, request },
    latestTurn: {
      turnId: continuationTurnId,
      state: "completed",
      requestedAt: "2026-10-11T10:00:00.000Z",
      startedAt: null,
      completedAt: "2026-10-11T10:01:00.000Z",
      assistantMessageId: null,
    },
    worktreePath: "/attempt-one",
    branch: "attempt-one",
    messages: (
      [
        ["parallel:run:prompt:0", "user", "Implement the task", launchTurnId],
        ["answer", "assistant", "Implemented the task with focused validation.", launchTurnId],
        ["follow-up", "user", "What is the project license?", continuationTurnId],
        ["follow-up-answer", "assistant", "The license is MIT.", continuationTurnId],
      ] as const
    ).map(([messageId, role, text, turnId]) => ({
      id: MessageId.makeUnsafe(messageId),
      role,
      text,
      turnId,
      streaming: false,
      source: "native",
      createdAt: "2026-10-11T10:01:00.000Z",
      updatedAt: "2026-10-11T10:01:00.000Z",
    })),
  });
  const second = {
    ...first,
    id: ThreadId.makeUnsafe("second"),
    parallelRun: { ...parallelRun, index: 1, request },
    branch: "attempt-two",
    worktreePath: "/attempt-two",
    latestTurn: { ...first.latestTurn!, turnId: launchTurnId },
    messages: [
      { ...first.messages[0]!, id: MessageId.makeUnsafe("parallel:run:prompt:1") },
      { ...first.messages[1]!, text: "Second attempt answer." },
    ],
  };
  harness.summaries = {
    [first.id]: { ...first, parallelRun },
    [second.id]: { ...second, parallelRun: { ...parallelRun, index: 1 } },
  };
  harness.getThreadDetailSnapshot.mockImplementation(async ({ threadId }) => ({
    thread: threadId === first.id ? first : second,
  }));
  const screen = await mount(makeThread({ parallelRun }));
  await screen.getByRole("button", { name: "Compare attempts" }).click();
  await expect.element(screen.getByText("attempt-two", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Implemented the task with focused validation."), { timeout: 2_000 })
    .toBeVisible();
  await expect.element(screen.getByText("Second attempt answer.")).toBeVisible();
  await expect.element(screen.getByText("The license is MIT.")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Compare in new thread" })).toBeEnabled();
  await vi.waitFor(() =>
    expect(getComputedStyle(document.querySelector('[role="dialog"]')!).opacity).toBe("1"),
  );
  await page.screenshot({ path: "node_modules/.cache/parallel-run-compare.png" });
  const keepButtons = screen.getByRole("button", { name: /^Keep this attempt/ });
  const keepFirstName = `Keep this attempt Attempt 1 · ${selection.model}`;
  await expect.element(keepButtons.first(), { timeout: 2_000 }).toHaveAccessibleName(keepFirstName);
  await expect
    .element(keepButtons.nth(1), { timeout: 2_000 })
    .toHaveAccessibleName(`Keep this attempt Attempt 2 · ${selection.model}`);
  await screen.getByRole("button", { name: keepFirstName, exact: true }).click();
  await vi.waitFor(() => expect(harness.dispatchCommand).toHaveBeenCalledOnce());
  expect(harness.dispatchCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "thread.parallel-run.keep",
      runId: parallelRun.runId,
      threadId: first.id,
    }),
  );
});

it("reports a stale attempt while still stopping its active sibling", async () => {
  const parallelRun = {
    runId: "run",
    index: 0,
    count: 2,
    baseCommit: "a".repeat(40),
    requestHash: "b".repeat(64),
  };
  const first = makeReadModelThread({ parallelRun });
  const second = makeReadModelThread({
    id: ThreadId.makeUnsafe("second"),
    parallelRun: { ...parallelRun, index: 1 },
    latestTurn: {
      turnId: TurnId.makeUnsafe("active"),
      state: "running",
      requestedAt: "2026-10-11T10:00:00.000Z",
      startedAt: "2026-10-11T10:00:00.000Z",
      completedAt: null,
      assistantMessageId: null,
    },
  });
  harness.summaries = { [first.id]: first, [second.id]: second };
  harness.getThreadDetailSnapshot.mockImplementation(async ({ threadId }) => ({
    thread: threadId === first.id ? first : second,
  }));
  harness.dispatchCommand.mockRejectedValueOnce(new Error("Attempt no longer exists"));

  const screen = await mount(makeThread({ parallelRun }));
  await screen.getByRole("button", { name: "Compare attempts" }).click();
  await screen.getByRole("button", { name: "Stop all attempts", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Attempt no longer exists");
  expect(harness.dispatchCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "thread.turn.interrupt",
      threadId: second.id,
      requestedBy: "user",
    }),
  );
});

it("recovers an incomplete launch after reload using its durable request", async () => {
  const request = {
    runId: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-10-11T10:00:00.000Z",
    sourceThreadId: ThreadId.makeUnsafe("source"),
    prompt: "Persisted task",
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    attempts: [selection, selection],
  };
  const parallelRun = {
    runId: request.runId,
    index: 0,
    count: 2,
    baseCommit: "a".repeat(40),
    requestHash: "b".repeat(64),
    request,
  };
  const thread = makeReadModelThread({ parallelRun });
  const { request: _, ...shellRun } = parallelRun;
  harness.summaries = { [thread.id]: { ...thread, parallelRun: shellRun } };
  harness.getThreadDetailSnapshot.mockResolvedValue({ thread });
  harness.startParallelRun.mockResolvedValue({
    threadIds: [thread.id, ThreadId.makeUnsafe("second")],
    baseCommit: parallelRun.baseCommit,
  });
  const screen = await mount(makeThread({ parallelRun: shellRun }));
  await screen.getByRole("button", { name: "Compare attempts" }).click();
  const resume = screen.getByRole("button", { name: "Resume launch" });
  await expect.element(resume, { timeout: 2_000 }).toBeEnabled();
  await resume.click();
  await vi.waitFor(() => expect(harness.startParallelRun).toHaveBeenCalledWith(request));
});
