import {
  CheckpointRef,
  EventId,
  MessageId,
  ThreadId,
  TurnId,
  type GitWorktreeSetupProgressEvent,
  type ModelSlug,
  type PendingClaudeCacheReview,
  type RuntimeMode,
} from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";

import type { QueuedComposerChatTurn } from "../composerDraftStore";
import type { TimelineEntry, WorkLogEntry } from "../session-logic";
import type { TurnDiffSummary } from "../types";

import {
  accessModeModelSelectionToPersist,
  appendVoiceTranscriptToPrompt,
  autoWaitsForProviderHandoff,
  createdAtAfterProviderHandoff,
  buildCollapsedCursorModelOptionsReset,
  buildTranscriptAutoFollowSignal,
  buildTranscriptTailKey,
  canApplyComposerFocus,
  commitAfterRuntimeModePersistence,
  createRuntimeModePersistenceQueue,
  persistModelSelectionBeforeRuntimeMode,
  shouldOfferComposerResume,
  createLocalDispatchSnapshot,
  createWorktreeSetupResolution,
  createWorktreeSetupSnapshot,
  WORKTREE_SETUP_STEP_ID_BY_PHASE,
  derivePromptHistoryFromMessages,
  deriveRevertTurnCountIndex,
  failWorktreeSetupSnapshot,
  filterSidechatTranscriptMessages,
  threadHasProviderLockingActivity,
  turnNeedsProviderHandoff,
  threadHasProviderLockingMessages,
  hasFileUndoSettled,
  hasPriorProviderConversation,
  type LocalDispatchSnapshot,
  promptStillMatchesActiveHistoryBrowse,
  resolvePromptHistoryNavigation,
  resolveNextLocalDispatchSnapshot,
  resolveWorkingLabel,
  isWaitingOnUserWorkingLabel,
  deriveComposerSendState,
  deriveComposerVoiceState,
  editAndResendDispatchFields,
  planImplementationDispatchSettings,
  queuedChatTurnDispatchFields,
  queuedPlanFollowUpDispatchFields,
  resolveQueuedTurnDispatchSettings,
  retargetQueuedTurnToThreadProvider,
  turnStartDispatchFields,
  type TurnDispatchSettings,
  hasLiveTurnTakenOver,
  hasServerAcknowledgedLocalDispatch,
  hasServerReceivedSentMessage,
  isVoiceAuthExpiredMessage,
  LOCAL_DISPATCH_TURN_TAKEOVER_TIMEOUT_MS,
  resolveBlockedComposerSendReason,
  resolveActiveTurnLiveDiffState,
  resolveCommittedProviderModel,
  resolveComposerStripWorkLogEntries,
  resolveCycledModelSlug,
  resolveDefaultEnvironmentPanelOpen,
  resolveEnvironmentPanelOpen,
  resolveEnvironmentPanelPreferenceAfterFirstSend,
  resolveComposerHighlightedItemId,
  resolveEnvironmentPanelPreferenceUpdate,
  resolveGitRepoUiState,
  resolveQueuedSteerGateTransition,
  resolveRuntimeModeAfterApprovalDecision,
  resolveSettledThreadBranchMismatch,
  resolveThreadDetailHydration,
  resolveThreadArtifactWorkspaceRoot,
  runWorktreeCreationFlow,
  QUEUED_STEER_GATE_TIMEOUT_MS,
  sanitizeVoiceErrorMessage,
  shouldAutoDeleteTerminalThreadOnLastClose,
  shouldHandlePromptHistoryNavigationKey,
  shouldShowComposerModelBootstrapSkeleton,
  shouldShowComposerProviderInstancePicker,
  shouldShowResolveApprovalPlaceholder,
  shouldStartActiveTurnLayoutGrace,
  worktreeSetupHasError,
} from "./ChatView.logic";

const sendInput = (
  overrides: Partial<Parameters<typeof deriveComposerSendState>[0]>,
): Parameters<typeof deriveComposerSendState>[0] => ({
  prompt: "",
  imageCount: 0,
  fileCount: 0,
  assistantSelectionCount: 0,
  browserAnnotationCount: 0,
  fileCommentCount: 0,
  terminalContexts: [],
  pastedTexts: [],
  pullRequestContexts: [],
  ...overrides,
});

const makeLocalDispatch = (
  overrides: Partial<LocalDispatchSnapshot> = {},
): LocalDispatchSnapshot => ({
  startedAt: "2026-04-13T00:00:00.000Z",
  worktreeSetup: null,
  expectedUserMessageId: null,
  latestTurnTurnId: null,
  latestTurnRequestedAt: null,
  latestTurnStartedAt: null,
  latestTurnCompletedAt: null,
  sessionOrchestrationStatus: null,
  sessionUpdatedAt: null,
  ...overrides,
});

describe("composer focus admission", () => {
  it.each([
    [{ windowHasFocus: false, editorAvailable: true, editorDisabled: false }, false],
    [{ windowHasFocus: true, editorAvailable: false, editorDisabled: false }, false],
    [{ windowHasFocus: true, editorAvailable: true, editorDisabled: true }, false],
    [{ windowHasFocus: true, editorAvailable: true, editorDisabled: false }, true],
  ])("admits composer focus only in the foreground ready editor: %j", (input, expected) => {
    expect(canApplyComposerFocus(input)).toBe(expected);
  });
});

describe("composer strip work-log derivation", () => {
  it("reuses the active derivation unless a subagent view needs its parent source", () => {
    const activeWorkLogEntries: WorkLogEntry[] = [];
    const deriveParentWorkLogEntries = vi.fn(() => []);

    expect(
      resolveComposerStripWorkLogEntries({
        hasDistinctParentSource: false,
        activeWorkLogEntries,
        deriveParentWorkLogEntries,
      }),
    ).toBe(activeWorkLogEntries);
    expect(deriveParentWorkLogEntries).not.toHaveBeenCalled();

    resolveComposerStripWorkLogEntries({
      hasDistinctParentSource: true,
      activeWorkLogEntries,
      deriveParentWorkLogEntries,
    });
    expect(deriveParentWorkLogEntries).toHaveBeenCalledOnce();
  });

  it("shows the standalone account menu only for a missing account", () => {
    expect(
      shouldShowComposerProviderInstancePicker({
        selectedProviderInstanceId: "cursor_removed",
        providerInstances: [{ instanceId: "cursor" }],
      }),
    ).toBe(true);
    // Configured accounts are picked in the model picker's own tabs.
    expect(
      shouldShowComposerProviderInstancePicker({
        selectedProviderInstanceId: "codex_work",
        providerInstances: [{ instanceId: "codex" }, { instanceId: "codex_work" }],
      }),
    ).toBe(false);
  });

  it("targets collapsed Cursor option resets at the selected non-default instance", () => {
    expect(
      buildCollapsedCursorModelOptionsReset({
        provider: "cursor",
        instanceId: "cursor_work",
        model: "cursor/auto" as ModelSlug,
        showExpandedCursorModelVariants: false,
      }),
    ).toEqual({
      persistSticky: true,
      instanceId: "cursor_work",
      model: "cursor/auto",
    });
    expect(
      buildCollapsedCursorModelOptionsReset({
        provider: "cursor",
        instanceId: "cursor_work",
        model: "cursor/auto" as ModelSlug,
        showExpandedCursorModelVariants: true,
      }),
    ).toBeUndefined();
  });
});

describe("thread artifact workspace root", () => {
  it("uses a materialized worktree for file previews", () => {
    expect(
      resolveThreadArtifactWorkspaceRoot({
        isGroupContainer: false,
        projectCwd: "/repo/project",
        threadWorkspaceCwd: "/repo/worktrees/feature",
      }),
    ).toBe("/repo/worktrees/feature");
  });

  it("keeps the project fallback while a normal thread worktree is pending", () => {
    expect(
      resolveThreadArtifactWorkspaceRoot({
        isGroupContainer: false,
        projectCwd: "/repo/project",
        threadWorkspaceCwd: null,
      }),
    ).toBe("/repo/project");
  });

  it("does not escape a Studio thread's selected working directory", () => {
    expect(
      resolveThreadArtifactWorkspaceRoot({
        isGroupContainer: true,
        projectCwd: "/studio/root",
        threadWorkspaceCwd: null,
      }),
    ).toBeNull();
  });
});

describe("settled thread branch mismatch", () => {
  it("describes a settled local thread whose branch differs from the checkout", () => {
    expect(
      resolveSettledThreadBranchMismatch({
        isSettled: true,
        isLocalWorkspace: true,
        threadBranch: "feature/finished",
        currentBranch: "feature/current",
      }),
    ).toEqual({
      threadBranch: "feature/finished",
      currentBranch: "feature/current",
    });
  });

  it("does not warn when the branch is current or the workspace is not local", () => {
    expect(
      resolveSettledThreadBranchMismatch({
        isSettled: true,
        isLocalWorkspace: true,
        threadBranch: "main",
        currentBranch: "main",
      }),
    ).toBeNull();
    expect(
      resolveSettledThreadBranchMismatch({
        isSettled: true,
        isLocalWorkspace: false,
        threadBranch: "feature/finished",
        currentBranch: "feature/current",
      }),
    ).toBeNull();
    expect(
      resolveSettledThreadBranchMismatch({
        isSettled: false,
        isLocalWorkspace: true,
        threadBranch: "feature/finished",
        currentBranch: "feature/current",
      }),
    ).toBeNull();
  });
});

describe("transcript auto-follow signal", () => {
  it("changes for a real transcript append or tail lifecycle change", () => {
    const streaming = buildTranscriptAutoFollowSignal({
      messageCount: 3,
      tailKey: "assistant-3:assistant:streaming:content:120",
    });

    expect(
      buildTranscriptAutoFollowSignal({
        messageCount: 4,
        tailKey: "user-4:user:settled:content:24",
      }),
    ).not.toBe(streaming);
    expect(
      buildTranscriptAutoFollowSignal({
        messageCount: 3,
        tailKey: "assistant-3:assistant:settled:content:120",
      }),
    ).not.toBe(streaming);
  });
});

describe("transcript tail key", () => {
  const streamingTail = {
    id: "assistant-3",
    role: "assistant",
    streaming: true,
    text: "hello",
    completedAt: null,
  };

  it("stays stable while the same streaming message only grows", () => {
    const before = buildTranscriptTailKey(streamingTail);
    const after = buildTranscriptTailKey({ ...streamingTail, text: "hello world, more text" });

    expect(after).toBe(before);
  });

  it("changes when the first content lands on an empty streaming tail", () => {
    const empty = buildTranscriptTailKey({ ...streamingTail, text: "" });

    expect(buildTranscriptTailKey(streamingTail)).not.toBe(empty);
  });

  it("changes when the tail message settles or completes", () => {
    const streaming = buildTranscriptTailKey(streamingTail);

    expect(buildTranscriptTailKey({ ...streamingTail, streaming: false })).not.toBe(streaming);
    expect(
      buildTranscriptTailKey({ ...streamingTail, completedAt: "2026-01-01T00:00:00Z" }),
    ).not.toBe(streaming);
  });

  it("changes when a different message becomes the tail", () => {
    const streaming = buildTranscriptTailKey(streamingTail);

    expect(
      buildTranscriptTailKey({ id: "user-4", role: "user", text: "next", completedAt: null }),
    ).not.toBe(streaming);
  });

  it("changes when a settled tail is replaced with different text under the same id", () => {
    const settledTail = {
      ...streamingTail,
      streaming: false,
      completedAt: "2026-01-01T00:00:00Z",
    };
    const before = buildTranscriptTailKey(settledTail);

    // Projection repair can rewrite a settled message in place; the follow
    // effect must re-stick because maintainScrollAtEnd is off once settled.
    expect(buildTranscriptTailKey({ ...settledTail, text: "hello, repaired" })).not.toBe(before);
  });
});

describe("file undo completion", () => {
  const pending = {
    threadId: ThreadId.makeUnsafe("thread-file-undo"),
    turnCounts: [2],
    existingFailureActivityIds: [],
  };
  const summary = {
    turnId: TurnId.makeUnsafe("turn-2"),
    checkpointTurnCount: 2,
    checkpointTurnCounts: [2],
    checkpointRef: CheckpointRef.makeUnsafe("refs/synara/checkpoints/thread-file-undo/turn/2"),
    status: "ready" as const,
    completedAt: "2026-07-12T17:59:00.000Z",
    files: [{ path: "src/file.ts", additions: 1, deletions: 0 }],
  };

  it("stays pending after command acceptance until the projected file diff settles", () => {
    const baseThread = {
      id: pending.threadId,
      turnDiffSummaries: [summary],
      activities: [],
    };

    expect(hasFileUndoSettled({ pending, thread: baseThread })).toBe(false);
    expect(
      hasFileUndoSettled({
        pending,
        thread: {
          ...baseThread,
          turnDiffSummaries: [{ ...summary, files: [] }],
        },
      }),
    ).toBe(true);
  });

  it("stays pending until every merged turn in the card has been reverted", () => {
    const olderSummary = {
      ...summary,
      turnId: TurnId.makeUnsafe("turn-1"),
      checkpointTurnCount: 1,
      checkpointTurnCounts: [1],
      files: [],
    };
    const multiTurnPending = { ...pending, turnCounts: [2, 1] };

    expect(
      hasFileUndoSettled({
        pending: multiTurnPending,
        thread: {
          id: pending.threadId,
          turnDiffSummaries: [olderSummary, summary],
          activities: [],
        },
      }),
    ).toBe(false);
    expect(
      hasFileUndoSettled({
        pending: multiTurnPending,
        thread: {
          id: pending.threadId,
          turnDiffSummaries: [olderSummary, { ...summary, files: [] }],
          activities: [],
        },
      }),
    ).toBe(true);
  });

  it("settles when the matching revert failure is projected", () => {
    expect(
      hasFileUndoSettled({
        pending,
        thread: {
          id: pending.threadId,
          turnDiffSummaries: [summary],
          activities: [
            {
              id: EventId.makeUnsafe("activity-file-undo-failed"),
              tone: "error",
              kind: "checkpoint.revert.failed",
              summary: "Checkpoint revert failed",
              payload: { turnCount: 2, detail: "reset failed" },
              turnId: null,
              createdAt: "2026-07-12T18:00:01.000Z",
            },
          ],
        },
      }),
    ).toBe(true);
  });

  it("ignores a matching failure activity that predates this undo request", () => {
    expect(
      hasFileUndoSettled({
        pending: { ...pending, existingFailureActivityIds: ["activity-file-undo-failed"] },
        thread: {
          id: pending.threadId,
          turnDiffSummaries: [summary],
          activities: [
            {
              id: EventId.makeUnsafe("activity-file-undo-failed"),
              tone: "error",
              kind: "checkpoint.revert.failed",
              summary: "Checkpoint revert failed",
              payload: { turnCount: 2, detail: "old failure" },
              turnId: null,
              createdAt: "2026-07-12T17:00:00.000Z",
            },
          ],
        },
      }),
    ).toBe(false);
  });
});

describe("prompt history navigation", () => {
  it("derives newest-first native user prompts and skips imported or internal-only entries", () => {
    const messages = [
      {
        id: MessageId.makeUnsafe("message-imported"),
        role: "user",
        text: "Imported prompt",
        source: "fork-import",
      },
      {
        id: MessageId.makeUnsafe("message-assistant"),
        role: "assistant",
        text: "Assistant response",
        source: "native",
      },
      {
        id: MessageId.makeUnsafe("message-first"),
        role: "user",
        text: "First prompt\n\n<terminal_context>\n# Terminal\noutput\n</terminal_context>",
        source: "native",
      },
      {
        id: MessageId.makeUnsafe("message-images"),
        role: "user",
        text: "[User attached one or more images without additional text. Respond using the conversation context and the attached image(s).]",
        source: "native",
      },
      {
        id: MessageId.makeUnsafe("message-second"),
        role: "user",
        text: "Second prompt",
        source: "native",
      },
    ] as const;

    expect(derivePromptHistoryFromMessages(messages)).toEqual(["Second prompt", "First prompt"]);
  });

  it("limits prompt history without deduping repeated prompts", () => {
    const messages = [
      {
        id: MessageId.makeUnsafe("message-one"),
        role: "user",
        text: "one",
        source: "native",
      },
      {
        id: MessageId.makeUnsafe("message-repeat-one"),
        role: "user",
        text: "repeat",
        source: "native",
      },
      {
        id: MessageId.makeUnsafe("message-repeat-two"),
        role: "user",
        text: "repeat",
        source: "native",
      },
    ] as const;

    expect(derivePromptHistoryFromMessages(messages, 2)).toEqual(["repeat", "repeat"]);
  });

  it("re-reads an edited prompt instead of reusing the cached history entry", () => {
    const original = {
      id: MessageId.makeUnsafe("message-edited"),
      role: "user" as const,
      text: "First draft of the prompt",
      source: "native" as const,
    };

    expect(derivePromptHistoryFromMessages([original])).toEqual(["First draft of the prompt"]);

    // An edit replaces the message object; the cached extraction is keyed on it, so the
    // history follows the new text rather than the one first seen at that id.
    const edited = { ...original, text: "Edited prompt" };
    expect(derivePromptHistoryFromMessages([edited])).toEqual(["Edited prompt"]);
    // The replaced object keeps its own entry, so a transient revert resolves again.
    expect(derivePromptHistoryFromMessages([original])).toEqual(["First draft of the prompt"]);
  });

  it("keeps history browse state for cursor-only movement inside the recalled prompt", () => {
    expect(
      promptStillMatchesActiveHistoryBrowse({
        state: { index: 0, draft: "draft in progress" },
        history: ["recalled prompt"],
        nextPrompt: "recalled prompt",
        appliedPrompt: "recalled prompt",
      }),
    ).toBe(true);

    expect(
      promptStillMatchesActiveHistoryBrowse({
        state: { index: 3, draft: "draft in progress" },
        history: ["different prompt"],
        nextPrompt: "recalled prompt",
        appliedPrompt: "recalled prompt",
      }),
    ).toBe(true);
  });

  it("ends history browse state when the recalled prompt text is edited", () => {
    expect(
      promptStillMatchesActiveHistoryBrowse({
        state: { index: 0, draft: "draft in progress" },
        history: ["recalled prompt"],
        nextPrompt: "recalled prompt edited",
        appliedPrompt: "recalled prompt",
      }),
    ).toBe(false);
  });

  it("does not start prompt history navigation while a composer menu trigger is active", () => {
    expect(
      shouldHandlePromptHistoryNavigationKey({
        key: "ArrowUp",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        menuIsActive: true,
        hasActivePendingProgress: false,
        isComposerApprovalState: false,
        pendingUserInputCount: 0,
      }),
    ).toBe(false);

    expect(
      shouldHandlePromptHistoryNavigationKey({
        key: "ArrowUp",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        menuIsActive: false,
        hasActivePendingProgress: false,
        isComposerApprovalState: false,
        pendingUserInputCount: 0,
      }),
    ).toBe(true);
  });

  it.each(["draft in progress", "first\nsecond", "wrapped draft ".repeat(30), " \n"])(
    "leaves a nonempty draft to normal caret navigation: %j",
    (prompt) => {
      for (const cursor of [0, Math.floor(prompt.length / 2), prompt.length]) {
        expect(
          resolvePromptHistoryNavigation({
            direction: "older",
            history: ["previous prompt"],
            currentPrompt: prompt,
            currentExpandedCursor: cursor,
            selectionCollapsed: true,
            state: null,
          }),
        ).toEqual({
          handled: false,
          prompt,
          expandedCursor: cursor,
          state: null,
        });
      }
    },
  );

  it("navigates history from an empty composer and returns to the empty draft", () => {
    const history = ["third prompt", "second prompt", "first prompt"];
    const first = resolvePromptHistoryNavigation({
      direction: "older",
      history,
      currentPrompt: "",
      currentExpandedCursor: 0,
      selectionCollapsed: true,
      state: null,
    });

    expect(first).toMatchObject({
      handled: true,
      prompt: "third prompt",
      expandedCursor: "third prompt".length,
      state: { index: 0, draft: "" },
    });

    const second = resolvePromptHistoryNavigation({
      direction: "older",
      history,
      currentPrompt: first.prompt,
      currentExpandedCursor: first.expandedCursor,
      selectionCollapsed: true,
      state: first.state,
    });

    expect(second).toMatchObject({
      handled: true,
      prompt: "second prompt",
      expandedCursor: "second prompt".length,
      state: { index: 1, draft: "" },
    });

    const newer = resolvePromptHistoryNavigation({
      direction: "newer",
      history,
      currentPrompt: second.prompt,
      currentExpandedCursor: second.prompt.length,
      selectionCollapsed: true,
      state: second.state,
    });

    expect(newer).toMatchObject({
      handled: true,
      prompt: "third prompt",
      state: { index: 0, draft: "" },
    });

    const restored = resolvePromptHistoryNavigation({
      direction: "newer",
      history,
      currentPrompt: newer.prompt,
      currentExpandedCursor: newer.prompt.length,
      selectionCollapsed: true,
      state: newer.state,
    });

    expect(restored).toEqual({
      handled: true,
      prompt: "",
      expandedCursor: 0,
      state: null,
    });
  });

  it("places a prompt recalled by newer navigation at its end", () => {
    const newer = resolvePromptHistoryNavigation({
      direction: "newer",
      history: ["first line\nsecond line", "older"],
      currentPrompt: "older",
      currentExpandedCursor: "older".length,
      selectionCollapsed: true,
      state: { index: 1, draft: "" },
    });

    expect(newer.prompt).toBe("first line\nsecond line");
    expect(newer.expandedCursor).toBe("first line\nsecond line".length);
  });

  it("can navigate newer immediately after recalling a multiline prompt with ArrowUp", () => {
    const history = ["newer line one\nnewer line two", "older prompt"];
    const recalled = resolvePromptHistoryNavigation({
      direction: "older",
      history,
      currentPrompt: "",
      currentExpandedCursor: 0,
      selectionCollapsed: true,
      state: null,
    });

    expect(recalled.prompt).toBe("newer line one\nnewer line two");
    expect(recalled.expandedCursor).toBe("newer line one".length);

    const restoredDraft = resolvePromptHistoryNavigation({
      direction: "newer",
      history,
      currentPrompt: recalled.prompt,
      currentExpandedCursor: recalled.expandedCursor,
      selectionCollapsed: true,
      state: recalled.state,
    });

    expect(restoredDraft).toEqual({
      handled: true,
      prompt: "",
      expandedCursor: 0,
      state: null,
    });
  });

  it("does not navigate when cursor position or selection should belong to text editing", () => {
    expect(
      resolvePromptHistoryNavigation({
        direction: "older",
        history: ["previous"],
        currentPrompt: "first\nsecond",
        currentExpandedCursor: "first\ns".length,
        selectionCollapsed: true,
        state: null,
      }).handled,
    ).toBe(false);

    expect(
      resolvePromptHistoryNavigation({
        direction: "older",
        history: ["previous"],
        currentPrompt: "draft",
        currentExpandedCursor: 0,
        selectionCollapsed: false,
        state: null,
      }).handled,
    ).toBe(false);
  });

  it("does not navigate from lower lines even when the first line is long", () => {
    // Cursor offsets are expanded (raw string indices). A collapsed cursor —
    // where an inline chip like "@apps/web/src/components/ChatView.tsx" counts
    // as one unit — would sit below the first line's raw end and wrongly hijack
    // ArrowUp from the second line; expanded offsets must be used instead.
    const prompt = "@apps/web/src/components/ChatView.tsx fix this\nplease keep the draft";
    const secondLineCursor = prompt.indexOf("please") + "plea".length;

    expect(
      resolvePromptHistoryNavigation({
        direction: "older",
        history: ["previous"],
        currentPrompt: prompt,
        currentExpandedCursor: secondLineCursor,
        selectionCollapsed: true,
        state: null,
      }).handled,
    ).toBe(false);
  });

  it("restarts from the newest entry when older navigation loses its place", () => {
    const older = resolvePromptHistoryNavigation({
      direction: "older",
      history: ["new prompt"],
      currentPrompt: "old prompt",
      currentExpandedCursor: 0,
      selectionCollapsed: true,
      state: { index: 0, draft: "draft" },
    });

    expect(older).toEqual({
      handled: true,
      prompt: "new prompt",
      expandedCursor: "new prompt".length,
      state: { index: 0, draft: "draft" },
    });
  });

  it("restarts from the newest entry when the stored index falls outside history", () => {
    const older = resolvePromptHistoryNavigation({
      direction: "older",
      history: ["only prompt"],
      currentPrompt: "recalled from longer history",
      currentExpandedCursor: 0,
      selectionCollapsed: true,
      state: { index: 5, draft: "draft" },
    });

    expect(older).toEqual({
      handled: true,
      prompt: "only prompt",
      expandedCursor: "only prompt".length,
      state: { index: 0, draft: "draft" },
    });
  });

  it("restores the draft when newer navigation loses its place", () => {
    const newer = resolvePromptHistoryNavigation({
      direction: "newer",
      history: ["new prompt"],
      currentPrompt: "old prompt",
      currentExpandedCursor: "old prompt".length,
      selectionCollapsed: true,
      state: { index: 0, draft: "draft" },
    });

    expect(newer).toEqual({
      handled: true,
      prompt: "draft",
      expandedCursor: "draft".length,
      state: null,
    });
  });
});

describe("voice helpers", () => {
  it("hides fork-imported transcript rows only for sidechats", () => {
    const messages = [
      {
        id: "message-imported" as never,
        role: "assistant",
        text: "Previous context",
        turnId: null,
        streaming: false,
        source: "fork-import",
        createdAt: "2026-05-02T10:00:00.000Z",
        completedAt: "2026-05-02T10:00:00.000Z",
      },
      {
        id: "message-native" as never,
        role: "user",
        text: "Fresh side question",
        turnId: null,
        streaming: false,
        source: "native",
        createdAt: "2026-05-02T10:01:00.000Z",
        completedAt: "2026-05-02T10:01:00.000Z",
      },
    ] as const;

    expect(filterSidechatTranscriptMessages(messages, true).map((message) => message.id)).toEqual([
      "message-native",
    ]);
    expect(filterSidechatTranscriptMessages(messages, false).map((message) => message.id)).toEqual([
      "message-imported",
      "message-native",
    ]);
  });

  it("does not lock Side chat providers on fork-import history alone", () => {
    const importedOnly = {
      sidechatSourceThreadId: ThreadId.makeUnsafe("source-thread"),
      latestTurn: null,
      session: null,
      messages: [
        {
          id: "message-imported" as never,
          role: "assistant" as const,
          text: "Previous context",
          turnId: null,
          streaming: false,
          source: "fork-import" as const,
          createdAt: "2026-05-02T10:00:00.000Z",
          completedAt: "2026-05-02T10:00:00.000Z",
        },
      ],
    };

    expect(threadHasProviderLockingMessages(importedOnly)).toBe(false);
    expect(threadHasProviderLockingActivity(importedOnly)).toBe(false);

    const withNative = {
      ...importedOnly,
      messages: [
        ...importedOnly.messages,
        {
          id: "message-native" as never,
          role: "user" as const,
          text: "Fresh side question",
          turnId: null,
          streaming: false,
          source: "native" as const,
          createdAt: "2026-05-02T10:01:00.000Z",
          completedAt: "2026-05-02T10:01:00.000Z",
        },
      ],
    };

    expect(threadHasProviderLockingMessages(withNative)).toBe(true);
    expect(threadHasProviderLockingActivity(withNative)).toBe(true);

    expect(
      threadHasProviderLockingMessages({
        sidechatSourceThreadId: null,
        messages: importedOnly.messages,
      }),
    ).toBe(true);
  });

  const codexThreadWithTurn = {
    sidechatSourceThreadId: null,
    session: null,
    messages: [],
    modelSelection: { provider: "codex" as const, model: "gpt-5-codex" },
    latestTurn: {
      turnId: "turn-1" as never,
      state: "error" as const,
      requestedAt: "2026-05-02T10:00:00.000Z",
      startedAt: null,
      completedAt: null,
      assistantMessageId: null,
    },
  };
  const claudeSelection = {
    provider: "claudeAgent" as const,
    model: "claude-sonnet-5",
    options: { effort: "high" as const },
  };

  it("leaves a pending provider switch out of an access-mode save", () => {
    // Switching providers on a thread that already ran belongs to Hand off at Send.
    expect(
      accessModeModelSelectionToPersist({
        thread: codexThreadWithTurn,
        selectedModelSelection: claudeSelection,
      }),
    ).toBeUndefined();
    const codexSelection = { provider: "codex" as const, model: "gpt-5.5" };
    expect(
      accessModeModelSelectionToPersist({
        thread: codexThreadWithTurn,
        selectedModelSelection: codexSelection,
      }),
    ).toBe(codexSelection);
    // A thread that has not run yet still adopts the picked provider.
    expect(
      accessModeModelSelectionToPersist({
        thread: { ...codexThreadWithTurn, latestTurn: null },
        selectedModelSelection: claudeSelection,
      }),
    ).toBe(claudeSelection);
  });

  it("moves a queued turn onto the provider the thread switched to", () => {
    const queued = {
      id: "queued-1",
      kind: "plan-follow-up" as const,
      createdAt: "2026-05-02T10:00:00.000Z",
      previewText: "implement",
      text: "implement",
      interactionMode: "default" as const,
      selectedProvider: "codex" as const,
      selectedModel: "gpt-5-codex",
      selectedPromptEffort: "xhigh",
      modelSelection: { provider: "codex" as const, model: "gpt-5-codex" },
      providerOptionsForDispatch: { codex: { homePath: "/tmp/codex-home" } },
      runtimeMode: "full-access" as const,
    };
    const claudeThread = { ...codexThreadWithTurn, modelSelection: claudeSelection };

    const retargeted = retargetQueuedTurnToThreadProvider(queued, claudeThread);

    expect(retargeted).toMatchObject({
      id: "queued-1",
      text: "implement",
      modelSelection: claudeSelection,
      selectedProvider: "claudeAgent",
      selectedModel: "claude-sonnet-5",
      selectedPromptEffort: "high",
    });
    expect(retargeted).not.toHaveProperty("providerOptionsForDispatch");
    expect(retargetQueuedTurnToThreadProvider(queued, codexThreadWithTurn)).toBe(queued);
    expect(retargetQueuedTurnToThreadProvider(queued, { ...claudeThread, latestTurn: null })).toBe(
      queued,
    );

    // Auto travels only to a model that can run it.
    const queuedAuto = { ...queued, runtimeMode: "auto" as const };
    const openCodeThread = {
      ...codexThreadWithTurn,
      modelSelection: { provider: "opencode" as const, model: "openai/gpt-5" },
    };
    expect(retargetQueuedTurnToThreadProvider(queuedAuto, openCodeThread).runtimeMode).toBe(
      "approval-required",
    );
    expect(
      retargetQueuedTurnToThreadProvider(
        {
          ...queuedAuto,
          modelSelection: claudeSelection,
          selectedProvider: "claudeAgent" as const,
        },
        codexThreadWithTurn,
      ).runtimeMode,
    ).toBe("auto");
  });

  it("hands off any send that picks another provider or account for a thread that already ran", () => {
    expect(
      turnNeedsProviderHandoff({ thread: codexThreadWithTurn, modelSelection: claudeSelection }),
    ).toBe(true);
    expect(
      turnNeedsProviderHandoff({
        thread: codexThreadWithTurn,
        modelSelection: { provider: "codex", model: "gpt-5.5" },
      }),
    ).toBe(false);
    expect(
      turnNeedsProviderHandoff({
        thread: codexThreadWithTurn,
        modelSelection: { provider: "codex", model: "gpt-5.5", instanceId: "codex" as never },
      }),
    ).toBe(false);
    expect(
      turnNeedsProviderHandoff({
        thread: codexThreadWithTurn,
        modelSelection: { provider: "codex", model: "gpt-5.5", instanceId: "codex_work" as never },
      }),
    ).toBe(true);
    expect(
      turnNeedsProviderHandoff({
        thread: { ...codexThreadWithTurn, latestTurn: null },
        modelSelection: claudeSelection,
      }),
    ).toBe(false);
  });

  it("orders a message sent after a handoff behind the handoff row", () => {
    const handoffAt = "2999-01-01T00:00:00.000Z";
    expect(
      createdAtAfterProviderHandoff({
        activities: [
          { kind: "provider.handoff", createdAt: "2026-05-02T09:00:00.000Z" },
          { kind: "provider.handoff", createdAt: handoffAt },
        ],
        createdAt: "2026-05-02T10:00:00.000Z",
      }),
    ).toBe("2999-01-01T00:00:00.001Z");
    const now = Date.now();
    expect(
      Date.parse(
        createdAtAfterProviderHandoff({ activities: [], createdAt: "2000-01-01T00:00:00.000Z" }),
      ),
    ).toBeGreaterThanOrEqual(now);
  });

  it("waits for Send before Auto when only the picked provider can run it", () => {
    const openCodeThread = {
      ...codexThreadWithTurn,
      modelSelection: { provider: "opencode" as const, model: "openai/gpt-5" },
    };
    const codexSelection = { provider: "codex" as const, model: "gpt-5.5" };
    expect(
      autoWaitsForProviderHandoff({
        thread: openCodeThread,
        selectedModelSelection: codexSelection,
      }),
    ).toBe(true);
    // The current provider can run Auto, so it is saved against it now.
    expect(
      autoWaitsForProviderHandoff({
        thread: codexThreadWithTurn,
        selectedModelSelection: claudeSelection,
      }),
    ).toBe(false);
    expect(
      autoWaitsForProviderHandoff({
        thread: { ...openCodeThread, latestTurn: null },
        selectedModelSelection: codexSelection,
      }),
    ).toBe(false);
  });

  it("appends a transcript to the existing prompt without disturbing spacing", () => {
    expect(appendVoiceTranscriptToPrompt("Hello there   ", "  next line  ")).toBe(
      "Hello there\nnext line",
    );
  });

  it("sanitizes inline stack traces from voice errors", () => {
    expect(
      sanitizeVoiceErrorMessage(
        "Your ChatGPT login has expired. Sign in again. at file:///Users/test/app.mjs:12:3",
      ),
    ).toBe("Your ChatGPT login has expired. Sign in again.");
  });

  it("strips desktop bridge wrappers from voice errors", () => {
    expect(
      sanitizeVoiceErrorMessage(
        "Error invoking remote method 'desktop:server-transcribe-voice': Error: The transcription response did not include any text.",
      ),
    ).toBe("The transcription response did not include any text.");
  });

  it("detects auth-expired copy in sanitized voice errors", () => {
    expect(isVoiceAuthExpiredMessage("Sign in again to ChatGPT")).toBe(true);
    expect(isVoiceAuthExpiredMessage("The microphone could not be opened.")).toBe(false);
  });

  const voiceBase = {
    enabled: true,
    available: true,
    authStatus: "authenticated" as const,
    voiceTranscriptionAvailable: true,
    isRecording: false,
    isTranscribing: false,
  };
  it.each([
    [{}, { canRenderVoiceNotes: true, canStartVoiceNotes: true, showVoiceNotesControl: true }],
    [
      { authStatus: "unauthenticated" as const, isRecording: true },
      { canRenderVoiceNotes: false, canStartVoiceNotes: false, showVoiceNotesControl: true },
    ],
    [
      { enabled: false },
      { canRenderVoiceNotes: false, canStartVoiceNotes: false, showVoiceNotesControl: false },
    ],
    [
      { available: false },
      { canRenderVoiceNotes: false, canStartVoiceNotes: false, showVoiceNotesControl: false },
    ],
    [
      { voiceTranscriptionAvailable: false },
      { canRenderVoiceNotes: true, canStartVoiceNotes: false, showVoiceNotesControl: true },
    ],
  ])(
    "derives voice-note availability from provider auth and runtime state: %j",
    (patch, expected) => {
      expect(deriveComposerVoiceState({ ...voiceBase, ...patch })).toEqual(expected);
    },
  );
});

describe("environment panel visibility", () => {
  it("keeps normal chat threads closed by default unless the setting opts in", () => {
    expect(
      resolveDefaultEnvironmentPanelOpen({
        environmentEnabled: true,
        isCenteredEmptyLanding: false,
        isTerminalPrimarySurface: false,
        isConstrainedChatLayout: false,
      }),
    ).toBe(false);
    expect(
      resolveDefaultEnvironmentPanelOpen({
        environmentEnabled: true,
        isCenteredEmptyLanding: false,
        isTerminalPrimarySurface: false,
        isConstrainedChatLayout: false,
        settingsDefaultOpen: true,
      }),
    ).toBe(true);
  });

  it("keeps empty landing, terminal-primary, and constrained layouts closed even when setting is open", () => {
    expect(
      resolveDefaultEnvironmentPanelOpen({
        environmentEnabled: true,
        isCenteredEmptyLanding: true,
        isTerminalPrimarySurface: false,
        isConstrainedChatLayout: false,
        settingsDefaultOpen: true,
      }),
    ).toBe(false);
    expect(
      resolveDefaultEnvironmentPanelOpen({
        environmentEnabled: true,
        isCenteredEmptyLanding: false,
        isTerminalPrimarySurface: true,
        isConstrainedChatLayout: false,
        settingsDefaultOpen: true,
      }),
    ).toBe(false);
    expect(
      resolveDefaultEnvironmentPanelOpen({
        environmentEnabled: true,
        isCenteredEmptyLanding: false,
        isTerminalPrimarySurface: false,
        isConstrainedChatLayout: true,
        settingsDefaultOpen: true,
      }),
    ).toBe(false);
  });

  it("persists explicit toggles but keeps action-driven closes session-only", () => {
    expect(resolveEnvironmentPanelPreferenceUpdate({ open: true, persist: true })).toEqual({
      userPreferenceOpen: true,
      settingsDefaultOpen: true,
    });
    expect(resolveEnvironmentPanelPreferenceUpdate({ open: false, persist: true })).toEqual({
      userPreferenceOpen: false,
      settingsDefaultOpen: false,
    });
    expect(resolveEnvironmentPanelPreferenceUpdate({ open: false, persist: false })).toEqual({
      userPreferenceOpen: false,
      settingsDefaultOpen: null,
    });
  });

  it("resolves landing preferences on first send without changing non-landing state", () => {
    expect(
      resolveEnvironmentPanelPreferenceAfterFirstSend({
        isCenteredEmptyLanding: true,
        settingsDefaultOpen: false,
        currentPreferenceOpen: true,
      }),
    ).toBe(false);
    expect(
      resolveEnvironmentPanelPreferenceAfterFirstSend({
        isCenteredEmptyLanding: true,
        settingsDefaultOpen: true,
        currentPreferenceOpen: false,
      }),
    ).toBeNull();
    expect(
      resolveEnvironmentPanelPreferenceAfterFirstSend({
        isCenteredEmptyLanding: false,
        settingsDefaultOpen: false,
        currentPreferenceOpen: true,
      }),
    ).toBe(true);
  });

  it("clears an action-close override so default-open applies after first send", () => {
    const actionClose = resolveEnvironmentPanelPreferenceUpdate({ open: false, persist: false });
    const afterFirstSend = resolveEnvironmentPanelPreferenceAfterFirstSend({
      isCenteredEmptyLanding: true,
      settingsDefaultOpen: true,
      currentPreferenceOpen: actionClose.userPreferenceOpen,
    });

    expect(actionClose.settingsDefaultOpen).toBeNull();
    expect(afterFirstSend).toBeNull();
    expect(
      resolveEnvironmentPanelOpen({
        defaultOpen: true,
        userPreferenceOpen: afterFirstSend,
      }),
    ).toBe(true);
  });
});

describe("git repository UI state", () => {
  it("waits for positive repository detection in Studio", () => {
    expect(
      resolveGitRepoUiState({
        isGroupContainer: true,
        queriedIsRepo: undefined,
      }),
    ).toBe(false);
    expect(
      resolveGitRepoUiState({
        isGroupContainer: true,
        queriedIsRepo: true,
      }),
    ).toBe(true);
    expect(
      resolveGitRepoUiState({
        isGroupContainer: true,
        queriedIsRepo: false,
      }),
    ).toBe(false);
  });

  it("keeps normal project Git UI stable while discovery is pending", () => {
    expect(
      resolveGitRepoUiState({
        isGroupContainer: false,
        queriedIsRepo: undefined,
      }),
    ).toBe(true);
  });
});

describe("resolveCycledModelSlug", () => {
  const options = [{ slug: "a" }, { slug: "b" }, { slug: "c" }, { slug: "d" }];

  it("returns null when fewer than two models are available", () => {
    expect(
      resolveCycledModelSlug({
        currentModel: "a",
        options: [{ slug: "a" }],
        direction: "next",
      }),
    ).toBeNull();
  });

  it("cycles next/previous through the full list", () => {
    expect(
      resolveCycledModelSlug({
        currentModel: "a",
        options,
        direction: "next",
      }),
    ).toBe("b");
    expect(
      resolveCycledModelSlug({
        currentModel: "a",
        options,
        direction: "previous",
      }),
    ).toBe("d");
  });

  it("puts favorites first and cycles within that ordered list", () => {
    // Ordered: d, b, a, c — from c next wraps to d; from d next is b
    expect(
      resolveCycledModelSlug({
        currentModel: "c",
        options,
        favoriteSlugs: ["d", "b"],
        direction: "next",
      }),
    ).toBe("d");
    expect(
      resolveCycledModelSlug({
        currentModel: "d",
        options,
        favoriteSlugs: ["d", "b"],
        direction: "next",
      }),
    ).toBe("b");
  });

  it("starts at the ordered boundary when the current model is unavailable", () => {
    expect(
      resolveCycledModelSlug({
        currentModel: "removed-model",
        options,
        favoriteSlugs: ["d", "b"],
        direction: "next",
      }),
    ).toBe("d");
    expect(
      resolveCycledModelSlug({
        currentModel: "removed-model",
        options,
        favoriteSlugs: ["d", "b"],
        direction: "previous",
      }),
    ).toBe("c");
  });

  it("normalizes whitespace and ignores duplicate or unavailable favorites", () => {
    expect(
      resolveCycledModelSlug({
        currentModel: " d ",
        options: [{ slug: " a " }, { slug: "b" }, { slug: "b" }, { slug: "d" }],
        favoriteSlugs: [" missing ", " d ", "d"],
        direction: "next",
      }),
    ).toBe("a");
  });
});

describe("shouldOfferComposerResume", () => {
  const turnId = TurnId.makeUnsafe("turn-latest");
  const deliveredRequest = {
    id: MessageId.makeUnsafe("request"),
    role: "user" as const,
    turnId,
  };
  const offer = {
    isServerThread: true,
    messages: [deliveredRequest],
    latestTurn: { turnId, state: "interrupted" as const },
    hasLiveWork: false,
    hasPendingRequests: false,
    hasUsageLimitRecovery: false,
    hasQueuedTurns: false,
    hasCacheReview: false,
    deliveryBlocked: false,
  };

  it("offers Resume for an interrupted turn", () => {
    expect(shouldOfferComposerResume(offer)).toBe(true);
  });

  it("offers Resume for a request that never reached the provider", () => {
    expect(
      shouldOfferComposerResume({
        ...offer,
        messages: [{ ...deliveredRequest, turnId: null }],
        latestTurn: { turnId, state: "completed" },
      }),
    ).toBe(true);
  });

  it.each([
    [
      "the turn failed (its banner offers Continue task)",
      { latestTurn: { turnId, state: "error" as const } },
    ],
    ["the turn completed", { latestTurn: { turnId, state: "completed" as const } }],
    ["the thread is a local draft", { isServerThread: false }],
    ["the thread has no messages", { messages: [] }],
    ["work is live", { hasLiveWork: true }],
    ["a request is pending", { hasPendingRequests: true }],
    ["a usage-limit wait owns the resume", { hasUsageLimitRecovery: true }],
    ["queued follow-ups run next", { hasQueuedTurns: true }],
    ["a cache review holds the send", { hasCacheReview: true }],
    ["deliveries are quarantined", { deliveryBlocked: true }],
  ])("offers nothing when %s", (_case, patch) => {
    expect(shouldOfferComposerResume({ ...offer, ...patch })).toBe(false);
  });
});

describe("resolveActiveTurnLiveDiffState", () => {
  it("uses only the diff summary for the active turn", () => {
    const activeTurnId = TurnId.makeUnsafe("turn-active");

    expect(
      resolveActiveTurnLiveDiffState({
        latestTurnId: activeTurnId,
        turnDiffSummaries: [
          {
            turnId: TurnId.makeUnsafe("turn-previous"),
            completedAt: "2026-06-13T10:00:00.000Z",
            files: [{ path: "old.ts", additions: 100, deletions: 50 }],
          },
          {
            turnId: activeTurnId,
            completedAt: "2026-06-13T10:01:00.000Z",
            files: [
              { path: "src/a.ts", additions: 2, deletions: 1 },
              { path: "src/b.ts", additions: 3, deletions: 0 },
            ],
          },
        ],
      }),
    ).toEqual({
      turnId: activeTurnId,
      fileCount: 2,
      additions: 5,
      deletions: 1,
      hasChanges: true,
    });
  });

  it("returns zero totals before the active turn has a diff summary or file-edit work", () => {
    expect(
      resolveActiveTurnLiveDiffState({
        latestTurnId: TurnId.makeUnsafe("turn-active"),
        turnDiffSummaries: [
          {
            turnId: TurnId.makeUnsafe("turn-previous"),
            completedAt: "2026-06-13T10:00:00.000Z",
            files: [{ path: "old.ts", additions: 100, deletions: 50 }],
          },
        ],
      }),
    ).toEqual({
      turnId: null,
      fileCount: 0,
      additions: 0,
      deletions: 0,
      hasChanges: false,
    });
  });

  it("treats an empty active turn diff summary as authoritative over tool-log file hints", () => {
    const activeTurnId = TurnId.makeUnsafe("turn-active");

    expect(
      resolveActiveTurnLiveDiffState({
        latestTurnId: activeTurnId,
        turnDiffSummaries: [
          {
            turnId: activeTurnId,
            completedAt: "2026-06-13T10:01:00.000Z",
            files: [],
          },
        ],
        workLogEntries: [
          {
            turnId: activeTurnId,
            itemType: "file_change",
            changedFiles: ["src/a.ts"],
          },
        ],
      }),
    ).toEqual({
      turnId: null,
      fileCount: 0,
      additions: 0,
      deletions: 0,
      hasChanges: false,
    });
  });

  it("falls back to in-turn file-edit work before the diff summary lands", () => {
    const activeTurnId = TurnId.makeUnsafe("turn-active");

    expect(
      resolveActiveTurnLiveDiffState({
        latestTurnId: activeTurnId,
        turnDiffSummaries: [],
        workLogEntries: [
          // Other turn / non-edit work is ignored.
          { turnId: TurnId.makeUnsafe("turn-previous"), itemType: "file_change" },
          { turnId: activeTurnId, requestKind: "command" },
          {
            turnId: activeTurnId,
            itemType: "file_change",
            changedFiles: ["src/a.ts", "src/b.ts"],
          },
          { turnId: activeTurnId, itemType: "file_change", changedFiles: ["src/a.ts"] },
        ],
      }),
    ).toEqual({
      turnId: null,
      fileCount: 2,
      additions: 0,
      deletions: 0,
      hasChanges: true,
    });
  });

  it("surfaces a stat-less strip when file-edit work has no changed paths yet", () => {
    const activeTurnId = TurnId.makeUnsafe("turn-active");

    expect(
      resolveActiveTurnLiveDiffState({
        latestTurnId: activeTurnId,
        turnDiffSummaries: [],
        workLogEntries: [{ turnId: activeTurnId, itemType: "file_change" }],
      }),
    ).toEqual({
      turnId: null,
      fileCount: null,
      additions: 0,
      deletions: 0,
      hasChanges: true,
    });
  });
});

describe("shouldShowComposerModelBootstrapSkeleton", () => {
  it("shows a skeleton while a provider requires runtime-discovered models", () => {
    expect(
      shouldShowComposerModelBootstrapSkeleton({
        selectedProvider: "cursor",
        selectedModel: "auto",
        persistedModelSelection: null,
        draftModelSelection: null,
        providerModelsLoading: true,
        requiresDiscoveredModels: true,
      }),
    ).toBe(true);
  });

  it("shows a skeleton while provider discovery is still resolving a persisted thread model", () => {
    expect(
      shouldShowComposerModelBootstrapSkeleton({
        selectedProvider: "opencode",
        selectedModel: "openai/gpt-5-codex",
        persistedModelSelection: {
          provider: "opencode",
          model: "openai/gpt-5.4",
        },
        draftModelSelection: null,
        providerModelsLoading: true,
      }),
    ).toBe(true);
  });

  it("hides the skeleton once the persisted thread model is already selected", () => {
    expect(
      shouldShowComposerModelBootstrapSkeleton({
        selectedProvider: "opencode",
        selectedModel: "openai/gpt-5.4",
        persistedModelSelection: {
          provider: "opencode",
          model: "openai/gpt-5.4",
        },
        draftModelSelection: null,
        providerModelsLoading: true,
      }),
    ).toBe(false);
  });

  // #103: Cursor CLI missing must not leave the whole model control in a permanent loading state.
  it("does not keep the Cursor bootstrap skeleton after discovery is no longer loading", () => {
    expect(
      shouldShowComposerModelBootstrapSkeleton({
        selectedProvider: "cursor",
        selectedModel: "auto",
        persistedModelSelection: {
          provider: "cursor",
          model: "auto",
        },
        draftModelSelection: null,
        providerModelsLoading: false,
        requiresDiscoveredModels: true,
      }),
    ).toBe(false);
  });

  it("prefers an explicit draft selection over persisted thread state", () => {
    expect(
      shouldShowComposerModelBootstrapSkeleton({
        selectedProvider: "opencode",
        selectedModel: "opencode/minimax-m2.5-free",
        persistedModelSelection: {
          provider: "opencode",
          model: "openai/gpt-5.4",
        },
        draftModelSelection: {
          provider: "opencode",
          model: "opencode/minimax-m2.5-free",
        },
        providerModelsLoading: true,
      }),
    ).toBe(false);
  });

  it("shows a skeleton when the provisional provider does not match the persisted thread provider", () => {
    expect(
      shouldShowComposerModelBootstrapSkeleton({
        selectedProvider: "codex",
        selectedModel: "gpt-5.4",
        persistedModelSelection: {
          provider: "opencode",
          model: "openai/gpt-5.4",
        },
        draftModelSelection: null,
        providerModelsLoading: false,
      }),
    ).toBe(true);
  });
});

describe("resolveCommittedProviderModel", () => {
  it("preserves the exact runtime-discovered slug when the picker selected it", () => {
    expect(
      resolveCommittedProviderModel({
        selectedModel: "grok-code-fast-1-0825" as ModelSlug,
        availableOptions: [
          {
            slug: "grok-code-fast-1-0825" as ModelSlug,
            name: "Grok Code Fast 1 0825",
          },
        ],
        fallback: () => "grok-build-0.1",
      }),
    ).toBe("grok-code-fast-1-0825");
  });
});

describe("deriveComposerSendState", () => {
  const expiredTerminalContext = {
    id: "ctx-expired",
    threadId: ThreadId.makeUnsafe("thread-1"),
    terminalId: "default",
    terminalLabel: "Terminal 1",
    lineStart: 4,
    lineEnd: 4,
    text: "",
    createdAt: "2026-03-17T12:52:29.000Z",
  };

  it("treats expired terminal pills as non-sendable content", () => {
    const state = deriveComposerSendState(
      sendInput({ prompt: "\uFFFC", terminalContexts: [expiredTerminalContext] }),
    );

    expect(state.trimmedPrompt).toBe("");
    expect(state.sendableTerminalContexts).toEqual([]);
    expect(state.expiredTerminalContextCount).toBe(1);
    expect(state.hasSendableContent).toBe(false);
  });

  it("keeps text sendable while excluding expired terminal pills", () => {
    const state = deriveComposerSendState(
      sendInput({ prompt: `yoo \uFFFC waddup`, terminalContexts: [expiredTerminalContext] }),
    );

    expect(state.trimmedPrompt).toBe("yoo  waddup");
    expect(state.expiredTerminalContextCount).toBe(1);
    expect(state.hasSendableContent).toBe(true);
  });

  it("treats assistant selections as sendable content", () => {
    expect(
      deriveComposerSendState(sendInput({ assistantSelectionCount: 1 })).hasSendableContent,
    ).toBe(true);
  });
});

describe("shouldStartActiveTurnLayoutGrace", () => {
  it("starts the grace window when a live turn just became settled", () => {
    expect(
      shouldStartActiveTurnLayoutGrace({
        previousTurnLayoutLive: true,
        currentTurnLayoutLive: false,
        latestTurnStartedAt: "2026-04-13T00:00:00.000Z",
      }),
    ).toBe(true);
  });

  it("does not start the grace window for already-idle threads", () => {
    expect(
      shouldStartActiveTurnLayoutGrace({
        previousTurnLayoutLive: false,
        currentTurnLayoutLive: false,
        latestTurnStartedAt: "2026-04-13T00:00:00.000Z",
      }),
    ).toBe(false);
  });

  it("does not start the grace window while work is still live", () => {
    expect(
      shouldStartActiveTurnLayoutGrace({
        previousTurnLayoutLive: true,
        currentTurnLayoutLive: true,
        latestTurnStartedAt: "2026-04-13T00:00:00.000Z",
      }),
    ).toBe(false);
  });

  it("does not start the grace window when the turn never started", () => {
    expect(
      shouldStartActiveTurnLayoutGrace({
        previousTurnLayoutLive: true,
        currentTurnLayoutLive: false,
        latestTurnStartedAt: null,
      }),
    ).toBe(false);
  });
});

describe("worktree setup snapshots", () => {
  it("marks earlier steps done, the active step active, and later steps pending", () => {
    expect(createWorktreeSetupSnapshot("prepare-thread").steps).toEqual([
      { id: "create-branch", label: "Creating branch", status: "done" },
      { id: "create-worktree", label: "Creating worktree", status: "done" },
      { id: "prepare-thread", label: "Linking thread workspace", status: "active" },
      { id: "start-session", label: "Starting session", status: "pending" },
    ]);
  });

  it("inserts the copy step when the worktree copies local changes", () => {
    expect(createWorktreeSetupSnapshot("copy-changes").steps).toEqual([
      { id: "create-branch", label: "Creating branch", status: "done" },
      { id: "create-worktree", label: "Creating worktree", status: "done" },
      { id: "copy-changes", label: "Copying local changes", status: "active" },
      { id: "prepare-thread", label: "Linking thread workspace", status: "pending" },
      { id: "start-session", label: "Starting session", status: "pending" },
    ]);
    expect(
      createWorktreeSetupSnapshot("create-branch", { copyLocalChanges: true }).steps.map(
        (step) => step.id,
      ),
    ).toEqual([
      "create-branch",
      "create-worktree",
      "copy-changes",
      "prepare-thread",
      "start-session",
    ]);
  });

  it("shows the dependency step only once the server starts cloning", () => {
    expect(WORKTREE_SETUP_STEP_ID_BY_PHASE.dependencies).toBe("copy-dependencies");
    expect(
      createWorktreeSetupSnapshot("create-worktree", { copyLocalChanges: true }).steps.map(
        (step) => step.id,
      ),
    ).not.toContain("copy-dependencies");
    expect(
      createWorktreeSetupSnapshot("copy-dependencies", {
        copyLocalChanges: true,
        setupScriptName: "Install",
      }).steps,
    ).toEqual([
      { id: "create-branch", label: "Creating branch", status: "done" },
      { id: "create-worktree", label: "Creating worktree", status: "done" },
      { id: "copy-changes", label: "Copying local changes", status: "done" },
      { id: "copy-dependencies", label: "Copying dependencies", status: "active" },
      { id: "prepare-thread", label: "Linking thread workspace", status: "pending" },
      { id: "run-setup-action", label: "Running setup action: Install", status: "pending" },
      { id: "start-session", label: "Starting session", status: "pending" },
    ]);
    expect(
      createWorktreeSetupSnapshot("run-setup-action", {
        setupScriptName: "Install",
        copyDependencies: true,
      }).steps.map((step) => [step.id, step.status]),
    ).toEqual([
      ["create-branch", "done"],
      ["create-worktree", "done"],
      ["copy-dependencies", "done"],
      ["prepare-thread", "done"],
      ["run-setup-action", "active"],
      ["start-session", "pending"],
    ]);
  });

  it("keeps the setup action step done when the session starts afterward", () => {
    expect(
      createWorktreeSetupSnapshot("start-session", { setupScriptName: "Setup" }).steps.map(
        (step) => step.status,
      ),
    ).toEqual(["done", "done", "done", "done", "active"]);
  });

  it("preserves setup action metadata while advancing local worktree setup", () => {
    const current = createLocalDispatchSnapshot(undefined, {
      worktreeSetupStepId: "create-worktree",
      setupScriptName: "Setup",
    });

    const next = resolveNextLocalDispatchSnapshot({
      current,
      activeThread: undefined,
      options: { worktreeSetupStepId: "run-setup-action", setupScriptName: "Setup" },
    });

    expect(next.worktreeSetup?.steps).toEqual([
      { id: "create-branch", label: "Creating branch", status: "done" },
      { id: "create-worktree", label: "Creating worktree", status: "done" },
      { id: "prepare-thread", label: "Linking thread workspace", status: "done" },
      { id: "run-setup-action", label: "Running setup action: Setup", status: "active" },
      { id: "start-session", label: "Starting session", status: "pending" },
    ]);
  });

  it("fails only the active step and leaves the rest untouched", () => {
    const failed = failWorktreeSetupSnapshot(createWorktreeSetupSnapshot("prepare-thread"));
    expect(failed.steps.map((step) => step.status)).toEqual(["done", "done", "error", "pending"]);
    expect(worktreeSetupHasError(failed)).toBe(true);
  });

  it("returns the same snapshot when no step is active", () => {
    const failed = failWorktreeSetupSnapshot(createWorktreeSetupSnapshot("prepare-thread"));
    expect(failWorktreeSetupSnapshot(failed)).toBe(failed);
  });

  it("reports no error for null or healthy snapshots", () => {
    expect(worktreeSetupHasError(null)).toBe(false);
    expect(worktreeSetupHasError(createWorktreeSetupSnapshot("create-worktree"))).toBe(false);
  });

  it("resolves a worktree setup resolution once and ignores later attempts", async () => {
    const resolution = createWorktreeSetupResolution();
    expect(resolution.action).toBeNull();

    resolution.resolve("work-locally");
    resolution.resolve("cancel");

    expect(resolution.action).toBe("work-locally");
    await expect(resolution.promise).resolves.toBe("work-locally");
  });

  it("replaces a held failed setup when a fresh local dispatch starts", () => {
    const current = makeLocalDispatch({
      worktreeSetup: failWorktreeSetupSnapshot(createWorktreeSetupSnapshot("create-worktree")),
    });

    const next = resolveNextLocalDispatchSnapshot({
      current,
      activeThread: undefined,
    });

    expect(next).not.toBe(current);
    expect(next.worktreeSetup).toBeNull();
  });

  it("starts a fresh dispatch marker when a new expected user message id arrives", () => {
    const current = makeLocalDispatch({
      expectedUserMessageId: "message-first" as never,
      sessionOrchestrationStatus: "ready",
      sessionUpdatedAt: "2026-04-13T00:00:00.000Z",
    });

    const next = resolveNextLocalDispatchSnapshot({
      current,
      activeThread: undefined,
      options: { expectedUserMessageId: "message-second" as never },
    });

    expect(next).not.toBe(current);
    expect(next.expectedUserMessageId).toBe("message-second");
  });

  it("replaces a held failed setup when retrying worktree setup", () => {
    const current = makeLocalDispatch({
      worktreeSetup: failWorktreeSetupSnapshot(createWorktreeSetupSnapshot("create-worktree")),
    });

    const next = resolveNextLocalDispatchSnapshot({
      current,
      activeThread: undefined,
      options: { worktreeSetupStepId: "create-worktree" },
    });

    expect(next).not.toBe(current);
    expect(next.worktreeSetup?.steps.map((step) => step.status)).toEqual([
      "done",
      "active",
      "pending",
      "pending",
    ]);
  });
});

interface FlowHarness {
  emit: (event: GitWorktreeSetupProgressEvent) => void;
  resolution: ReturnType<typeof createWorktreeSetupResolution>;
  steps: string[];
  removedPaths: string[];
  unsubscribeCount: () => number;
  settleCreation: (worktreePath: string) => void;
  rejectCreation: (error: unknown) => void;
  flow: ReturnType<typeof runWorktreeCreationFlow<{ worktree: { path: string } }>>;
}

function startFlowHarness(): FlowHarness {
  const listeners: Array<(event: GitWorktreeSetupProgressEvent) => void> = [];
  let unsubscribes = 0;
  let settle!: (result: { worktree: { path: string } }) => void;
  let reject!: (error: unknown) => void;
  const resolution = createWorktreeSetupResolution();
  const steps: string[] = [];
  const removedPaths: string[] = [];
  const flow = runWorktreeCreationFlow({
    progressId: "progress-1",
    subscribeToProgress: (listener) => {
      listeners.push(listener);
      return () => {
        unsubscribes += 1;
      };
    },
    startCreation: () =>
      new Promise<{ worktree: { path: string } }>((resolveCreation, rejectCreation) => {
        settle = resolveCreation;
        reject = rejectCreation;
      }),
    resolution,
    onCreationStep: (stepId) => steps.push(stepId),
    removeWorktree: (worktreePath) => {
      removedPaths.push(worktreePath);
      return Promise.resolve();
    },
  });
  return {
    emit: (event) => {
      for (const listener of listeners) {
        listener(event);
      }
    },
    resolution,
    steps,
    removedPaths,
    unsubscribeCount: () => unsubscribes,
    settleCreation: (worktreePath) => settle({ worktree: { path: worktreePath } }),
    rejectCreation: (error) => reject(error),
    flow,
  };
}

describe("runWorktreeCreationFlow", () => {
  it("does not start Git if setup was resolved during task registration", async () => {
    const resolution = createWorktreeSetupResolution();
    resolution.resolve("cancel");
    let starts = 0;
    const result = await runWorktreeCreationFlow({
      progressId: "cancelled-before-git",
      resolution,
      subscribeToProgress: () => () => undefined,
      onCreationStep: () => undefined,
      startCreation: async () => {
        starts += 1;
        return { worktree: { path: "/unused" } };
      },
      removeWorktree: async () => undefined,
    });
    expect(result).toEqual({ outcome: "resolved" });
    expect(starts).toBe(0);
  });

  it("advances steps only for this creation's phase-started events", async () => {
    const harness = startFlowHarness();

    harness.emit({ progressId: "progress-1", kind: "phase_started", phase: "branch" });
    harness.emit({ progressId: "progress-other", kind: "phase_started", phase: "worktree" });
    harness.emit({
      progressId: "progress-1",
      kind: "completed",
      result: { worktree: { path: "/wt", ref: "abc123", branch: "synara/x" } },
    });
    harness.emit({ progressId: "progress-1", kind: "phase_started", phase: "copy-changes" });

    expect(harness.steps).toEqual(["create-branch", "copy-changes"]);

    harness.settleCreation("/wt");
    await expect(harness.flow).resolves.toEqual({
      outcome: "created",
      result: { worktree: { path: "/wt" } },
    });
    expect(harness.removedPaths).toEqual([]);
    expect(harness.unsubscribeCount()).toBe(1);
  });

  it("stops advancing steps once the setup card is resolved", async () => {
    const harness = startFlowHarness();

    harness.emit({ progressId: "progress-1", kind: "phase_started", phase: "branch" });
    harness.resolution.resolve("cancel");
    harness.emit({ progressId: "progress-1", kind: "phase_started", phase: "worktree" });

    expect(harness.steps).toEqual(["create-branch"]);
    await expect(harness.flow).resolves.toEqual({ outcome: "resolved" });
  });

  it("tears down the worktree once creation lands after a resolution won the race", async () => {
    const harness = startFlowHarness();

    harness.resolution.resolve("work-locally");
    await expect(harness.flow).resolves.toEqual({ outcome: "resolved" });
    expect(harness.unsubscribeCount()).toBe(1);
    expect(harness.removedPaths).toEqual([]);

    harness.settleCreation("/late-worktree");
    await Promise.resolve();
    expect(harness.removedPaths).toEqual(["/late-worktree"]);
  });

  it("unsubscribes and rethrows when creation fails", async () => {
    const harness = startFlowHarness();

    harness.rejectCreation(new Error("worktree add failed"));

    await expect(harness.flow).rejects.toThrow("worktree add failed");
    expect(harness.unsubscribeCount()).toBe(1);
    expect(harness.removedPaths).toEqual([]);
  });
});

describe("Claude cache review dispatch acknowledgement", () => {
  it.each([
    { expectedId: "held-message", reviewedId: "held-message", acknowledged: true },
    { expectedId: "new-message", reviewedId: "old-message", acknowledged: false },
    { expectedId: null, reviewedId: "held-message", acknowledged: false },
  ])(
    "only acknowledges the exact held message ($expectedId / $reviewedId)",
    ({ expectedId, reviewedId, acknowledged }) => {
      const localDispatch = createLocalDispatchSnapshot(
        undefined,
        expectedId === null
          ? undefined
          : { expectedUserMessageId: MessageId.makeUnsafe(expectedId) },
      );
      const claudeCacheReview: PendingClaudeCacheReview = {
        reviewId: "cache-review-1",
        messageId: MessageId.makeUnsafe(reviewedId),
        sourceEventSequence: 8,
        assessment: {
          observedAt: "2026-09-16T10:00:00.000Z",
          state: "likely-expired",
          source: "session-start",
        },
        status: "pending",
        createdAt: "2026-09-16T10:00:00.000Z",
      };
      const input = {
        localDispatch,
        claudeCacheReview,
        phase: "ready" as const,
        latestTurn: null,
        session: null,
        messages: [],
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      };
      expect(hasServerAcknowledgedLocalDispatch(input)).toBe(acknowledged);
      expect(hasLiveTurnTakenOver(input)).toBe(acknowledged);
    },
  );
});

describe("hasServerAcknowledgedLocalDispatch", () => {
  const localDispatch = makeLocalDispatch({
    expectedUserMessageId: "message-for-dispatch" as never,
    sessionOrchestrationStatus: "ready",
    sessionUpdatedAt: "2026-04-13T00:00:00.000Z",
  });
  const firstTurnLocalDispatch = makeLocalDispatch({
    expectedUserMessageId: "message-first-send" as never,
  });

  it("stays pending until the server-side thread/session snapshot changes", () => {
    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "ready",
        latestTurn: null,
        messages: [
          {
            id: "message-before-dispatch" as never,
            role: "user",
            text: "an unrelated message",
            createdAt: "2026-04-13T00:00:00.000Z",
            streaming: false,
          },
        ],
        session: {
          provider: "codex",
          status: "ready",
          orchestrationStatus: "ready",
          createdAt: "2026-04-13T00:00:00.000Z",
          updatedAt: "2026-04-13T00:00:00.000Z",
        },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(false);
  });

  it("acknowledges the local send once the latest turn snapshot changes", () => {
    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "ready",
        latestTurn: {
          turnId: "turn-1" as never,
          state: "running",
          requestedAt: "2026-04-13T00:00:01.000Z",
          startedAt: null,
          completedAt: null,
          assistantMessageId: null,
          sourceProposedPlan: undefined,
        },
        messages: [],
        session: {
          provider: "codex",
          status: "ready",
          orchestrationStatus: "ready",
          createdAt: "2026-04-13T00:00:00.000Z",
          updatedAt: "2026-04-13T00:00:01.000Z",
        },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(true);
  });

  it("keeps the first-turn optimistic timer alive through a null-to-ready session bootstrap", () => {
    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch: firstTurnLocalDispatch,
        phase: "ready",
        latestTurn: null,
        messages: [],
        session: {
          provider: "claudeAgent",
          status: "ready",
          orchestrationStatus: "ready",
          createdAt: "2026-04-13T00:00:00.000Z",
          updatedAt: "2026-04-13T00:00:01.000Z",
        },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(false);
  });

  it("acknowledges a first send when its user message becomes durable", () => {
    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch: firstTurnLocalDispatch,
        phase: "ready",
        latestTurn: null,
        messages: [
          {
            id: "message-first-send" as never,
            role: "user",
            text: "the submitted message",
            createdAt: "2026-04-13T00:00:01.000Z",
            streaming: false,
          },
        ],
        session: {
          provider: "claudeAgent",
          status: "ready",
          orchestrationStatus: "ready",
          createdAt: "2026-04-13T00:00:00.000Z",
          updatedAt: "2026-04-13T00:00:01.000Z",
        },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(true);
  });

  it("still acknowledges non-ready session transitions without a latest turn snapshot", () => {
    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch: firstTurnLocalDispatch,
        phase: "disconnected",
        latestTurn: null,
        messages: [],
        session: null,
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: "provider failed",
      }),
    ).toBe(true);
  });
});

const turn = (patch: Record<string, unknown>) =>
  ({
    turnId: "turn-1" as never,
    state: "running",
    requestedAt: "2026-04-13T00:00:01.000Z",
    startedAt: null,
    completedAt: null,
    assistantMessageId: null,
    sourceProposedPlan: undefined,
    ...patch,
  }) as NonNullable<Parameters<typeof hasLiveTurnTakenOver>[0]["latestTurn"]>;

describe("hasLiveTurnTakenOver", () => {
  const localDispatch = makeLocalDispatch({
    expectedUserMessageId: "message-for-dispatch" as never,
    sessionOrchestrationStatus: "ready",
    sessionUpdatedAt: "2026-04-13T00:00:00.000Z",
  });
  const takeoverInput = (
    overrides: Partial<Parameters<typeof hasLiveTurnTakenOver>[0]> = {},
  ): Parameters<typeof hasLiveTurnTakenOver>[0] => ({
    localDispatch,
    phase: "ready",
    latestTurn: null,
    session: null,
    hasPendingApproval: false,
    hasPendingUserInput: false,
    threadError: null,
    ...overrides,
  });
  it("stays false for a message echo and requestedAt-only turn bump", () => {
    expect(
      hasLiveTurnTakenOver(
        takeoverInput({
          latestTurn: turn({}),
          session: {
            provider: "codex",
            status: "ready",
            orchestrationStatus: "ready",
            createdAt: "2026-04-13T00:00:00.000Z",
            updatedAt: "2026-04-13T00:00:01.000Z",
          },
          now: Date.parse("2026-04-13T00:00:02.000Z"),
        }),
      ),
    ).toBe(false);
  });

  it.each(["running", "connecting"] as const)(
    "takes over once the session phase is %s",
    (phase) => {
      expect(hasLiveTurnTakenOver(takeoverInput({ phase }))).toBe(true);
    },
  );

  it("takes over when an active turn id appears", () => {
    expect(
      hasLiveTurnTakenOver(
        takeoverInput({
          session: {
            provider: "codex",
            status: "ready",
            orchestrationStatus: "ready",
            activeTurnId: "turn-1" as never,
            createdAt: "2026-04-13T00:00:00.000Z",
            updatedAt: "2026-04-13T00:00:01.000Z",
          },
        }),
      ),
    ).toBe(true);
  });

  it.each([
    ["startedAt", { startedAt: "2026-04-13T00:00:02.000Z" }],
    ["completedAt", { state: "completed", completedAt: "2026-04-13T00:00:03.000Z" }],
  ])("takes over when latestTurn %s changes", (_field, patch) => {
    expect(hasLiveTurnTakenOver(takeoverInput({ latestTurn: turn(patch) }))).toBe(true);
  });

  it.each([
    ["pending approval", { hasPendingApproval: true }],
    ["pending user input", { hasPendingUserInput: true }],
    ["a thread error", { threadError: "provider failed" }],
  ])("takes over on %s", (_case, patch) => {
    expect(hasLiveTurnTakenOver(takeoverInput(patch))).toBe(true);
  });

  it("fails open after the awaiting-turn timeout unless worktree setup is active", () => {
    const now = Date.parse(localDispatch.startedAt) + LOCAL_DISPATCH_TURN_TAKEOVER_TIMEOUT_MS;
    expect(hasLiveTurnTakenOver(takeoverInput({ now }))).toBe(true);
    expect(
      hasLiveTurnTakenOver(
        takeoverInput({
          localDispatch: {
            ...localDispatch,
            worktreeSetup: createWorktreeSetupSnapshot("create-worktree"),
          },
          now,
        }),
      ),
    ).toBe(false);
  });
});

describe("resolveWorkingLabel", () => {
  it("shows Loading only while an unacknowledged send is still local", () => {
    expect(resolveWorkingLabel({ isSendBusy: true, turnTakenOver: false })).toBe("Loading");
    expect(resolveWorkingLabel({ isSendBusy: true, turnTakenOver: true })).toBe("Thinking");
    expect(resolveWorkingLabel({ isSendBusy: false, turnTakenOver: false })).toBe("Thinking");
  });

  it("shows Starting provider… during the connecting phase", () => {
    expect(
      resolveWorkingLabel({
        isSendBusy: false,
        turnTakenOver: false,
        isConnecting: true,
        providerName: "Pi",
      }),
    ).toBe("Starting Pi…");

    expect(
      resolveWorkingLabel({
        isSendBusy: true,
        turnTakenOver: false,
        isConnecting: true,
        providerName: "Pi",
      }),
    ).toBe("Loading");

    expect(
      resolveWorkingLabel({
        isSendBusy: true,
        turnTakenOver: true,
        isConnecting: true,
        providerName: "Pi",
      }),
    ).toBe("Starting Pi…");

    expect(
      resolveWorkingLabel({ isSendBusy: false, turnTakenOver: false, isConnecting: true }),
    ).toBe("Thinking");
  });

  it("distinguishes an existing conversation from the first send's user echo", () => {
    const firstSend = [{ role: "user" }] as const;
    const turn = {
      turnId: TurnId.makeUnsafe("provider-reconnect-turn"),
      state: "completed" as const,
      requestedAt: "2026-06-01T00:00:00Z",
      startedAt: "2026-06-01T00:00:01Z",
      completedAt: "2026-06-01T00:00:02Z",
      assistantMessageId: null,
    };
    expect(hasPriorProviderConversation({ messages: firstSend, latestTurn: null })).toBe(false);
    expect(
      hasPriorProviderConversation({ messages: [{ role: "assistant" }], latestTurn: null }),
    ).toBe(true);
    expect(hasPriorProviderConversation({ messages: firstSend, latestTurn: turn })).toBe(true);
    expect(
      resolveWorkingLabel({
        isSendBusy: false,
        turnTakenOver: true,
        isConnecting: true,
        isProviderReconnect: true,
        providerName: "Pi",
        awaitingApproval: true,
      }),
    ).toEqual({ reconnectingTo: "Pi" });
  });
});

describe("resolveWorkingLabel waiting on the user", () => {
  it("says what the turn waits for instead of Thinking", () => {
    const running = { isSendBusy: false, turnTakenOver: true };
    expect(resolveWorkingLabel({ ...running, awaitingApproval: true })).toBe(
      "Waiting for approval",
    );
    expect(resolveWorkingLabel({ ...running, awaitingUserInput: true })).toBe(
      "Waiting for your answer",
    );
    expect(
      resolveWorkingLabel({ ...running, awaitingApproval: true, awaitingUserInput: true }),
    ).toBe("Waiting for approval");
    expect(
      resolveWorkingLabel({ ...running, awaitingApproval: false, awaitingUserInput: false }),
    ).toBe("Thinking");
  });

  it("yields to delivery checks, the local send and provider startup", () => {
    const waiting = { awaitingApproval: true, awaitingUserInput: true };
    expect(
      resolveWorkingLabel({
        ...waiting,
        isSendBusy: true,
        turnTakenOver: false,
        isSettlingTurnDispatch: true,
      }),
    ).toBe("Checking message delivery…");
    expect(resolveWorkingLabel({ ...waiting, isSendBusy: true, turnTakenOver: false })).toBe(
      "Loading",
    );
    expect(
      resolveWorkingLabel({
        ...waiting,
        isSendBusy: false,
        turnTakenOver: true,
        isConnecting: true,
        providerName: "Codex",
      }),
    ).toBe("Starting Codex…");
  });

  it("marks only the waiting labels as a stopped state", () => {
    expect(isWaitingOnUserWorkingLabel("Waiting for approval")).toBe(true);
    expect(isWaitingOnUserWorkingLabel("Waiting for your answer")).toBe(true);
    expect(isWaitingOnUserWorkingLabel("Thinking")).toBe(false);
    expect(isWaitingOnUserWorkingLabel("Loading")).toBe(false);
    expect(isWaitingOnUserWorkingLabel(undefined)).toBe(false);
  });
});

describe("shouldAutoDeleteTerminalThreadOnLastClose", () => {
  it("deletes untouched terminal-first placeholder threads when the last terminal closes", () => {
    expect(
      shouldAutoDeleteTerminalThreadOnLastClose({
        isLastTerminal: true,
        isServerThread: true,
        terminalEntryPoint: "terminal",
        thread: {
          title: "New terminal",
          messages: [],
          latestTurn: null,
          session: null,
          activities: [],
          proposedPlans: [],
        },
      }),
    ).toBe(true);
  });

  it("keeps non-placeholder or already-used threads", () => {
    expect(
      shouldAutoDeleteTerminalThreadOnLastClose({
        isLastTerminal: true,
        isServerThread: true,
        terminalEntryPoint: "terminal",
        thread: {
          title: "Manual rename",
          messages: [],
          latestTurn: null,
          session: null,
          activities: [],
          proposedPlans: [],
        },
      }),
    ).toBe(false);

    expect(
      shouldAutoDeleteTerminalThreadOnLastClose({
        isLastTerminal: true,
        isServerThread: true,
        terminalEntryPoint: "terminal",
        thread: {
          title: "New terminal",
          messages: [
            {
              id: "msg-1" as never,
              role: "user",
              text: "hello",
              createdAt: "2026-04-06T12:00:00.000Z",
              streaming: false,
            },
          ],
          latestTurn: null,
          session: null,
          activities: [],
          proposedPlans: [],
        },
      }),
    ).toBe(false);
  });
});

describe("resolveRuntimeModeAfterApprovalDecision", () => {
  it("switches approval-required threads to full-access on acceptForSession", () => {
    expect(resolveRuntimeModeAfterApprovalDecision("approval-required", "acceptForSession")).toBe(
      "full-access",
    );
  });

  it("does not change a thread already in full-access", () => {
    expect(resolveRuntimeModeAfterApprovalDecision("full-access", "acceptForSession")).toBeNull();
  });

  it("keeps Auto as the durable policy after a session-scoped approval", () => {
    expect(resolveRuntimeModeAfterApprovalDecision("auto", "acceptForSession")).toBeNull();
  });

  it("leaves runtime mode untouched for one-off accept and decline decisions", () => {
    expect(resolveRuntimeModeAfterApprovalDecision("approval-required", "accept")).toBeNull();
    expect(resolveRuntimeModeAfterApprovalDecision("approval-required", "decline")).toBeNull();
  });

  it("does not widen a permission-profile grant to full access", () => {
    expect(
      resolveRuntimeModeAfterApprovalDecision("auto", "acceptForSession", "permissions"),
    ).toBeNull();
  });

  it("does not widen a tool approval to full access", () => {
    expect(
      resolveRuntimeModeAfterApprovalDecision("approval-required", "acceptForSession", "tool"),
    ).toBeNull();
  });
});

describe("commitAfterRuntimeModePersistence", () => {
  it("does not commit an incompatible model when the canonical downgrade fails", async () => {
    const calls: Array<string> = [];

    const committed = await commitAfterRuntimeModePersistence({
      currentRuntimeMode: "auto",
      nextRuntimeMode: "approval-required",
      persistRuntimeMode: async () => {
        calls.push("persist");
        return false;
      },
      commit: () => calls.push("commit"),
    });

    expect(committed).toBe(false);
    expect(calls).toEqual(["persist"]);
  });

  it("commits the model only after the canonical downgrade succeeds", async () => {
    const calls: Array<string> = [];

    const committed = await commitAfterRuntimeModePersistence({
      currentRuntimeMode: "auto",
      nextRuntimeMode: "approval-required",
      persistRuntimeMode: async () => {
        calls.push("persist");
        return true;
      },
      commit: () => calls.push("commit"),
    });

    expect(committed).toBe(true);
    expect(calls).toEqual(["persist", "commit"]);
  });
});

describe("createRuntimeModePersistenceQueue", () => {
  it("persists the final rapid selection after an opposite update is already in flight", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const calls: Array<[RuntimeMode, RuntimeMode]> = [];
    const queue = createRuntimeModePersistenceQueue("auto");
    const persist = async (currentMode: RuntimeMode, nextMode: RuntimeMode) => {
      calls.push([currentMode, nextMode]);
      if (calls.length === 1) {
        await firstBlocked;
      }
      return true;
    };

    const fullAccess = queue.persist("full-access", persist);
    await Promise.resolve();
    const auto = queue.persist("auto", persist);
    expect(calls).toEqual([["auto", "full-access"]]);

    releaseFirst?.();
    await expect(Promise.all([fullAccess, auto])).resolves.toEqual([true, true]);
    expect(calls).toEqual([
      ["auto", "full-access"],
      ["full-access", "auto"],
    ]);
  });

  it("keeps the acknowledged mode when an earlier queued write fails", async () => {
    const calls: Array<[RuntimeMode, RuntimeMode]> = [];
    const queue = createRuntimeModePersistenceQueue("auto");
    const failed = queue.persist("full-access", async (currentMode, nextMode) => {
      calls.push([currentMode, nextMode]);
      return false;
    });
    const finalAuto = queue.persist("auto", async (currentMode, nextMode) => {
      calls.push([currentMode, nextMode]);
      return true;
    });

    await expect(Promise.all([failed, finalAuto])).resolves.toEqual([false, true]);
    expect(calls).toEqual([["auto", "full-access"]]);
  });
});

describe("persistModelSelectionBeforeRuntimeMode", () => {
  const previousModel = {
    provider: "droid",
    model: "claude-opus-4-8",
  } as const;
  const autoCapableModel = {
    provider: "codex",
    model: "gpt-5.6-sol",
  } as const;

  it("persists a newly selected model before enabling Auto", async () => {
    const calls: Array<string> = [];

    await persistModelSelectionBeforeRuntimeMode({
      currentModelSelection: previousModel,
      nextModelSelection: autoCapableModel,
      currentRuntimeMode: "approval-required",
      nextRuntimeMode: "auto",
      persistModelSelection: async () => {
        calls.push("model");
      },
      persistRuntimeMode: async () => {
        calls.push("runtime");
      },
    });

    expect(calls).toEqual(["model", "runtime"]);
  });

  it("does not enable Auto when persisting the selected model fails", async () => {
    const calls: Array<string> = [];

    await expect(
      persistModelSelectionBeforeRuntimeMode({
        currentModelSelection: previousModel,
        nextModelSelection: autoCapableModel,
        currentRuntimeMode: "approval-required",
        nextRuntimeMode: "auto",
        persistModelSelection: async () => {
          calls.push("model");
          throw new Error("model persistence failed");
        },
        persistRuntimeMode: async () => {
          calls.push("runtime");
        },
      }),
    ).rejects.toThrow("model persistence failed");

    expect(calls).toEqual(["model"]);
  });

  it("downgrades from Auto before persisting an incompatible model", async () => {
    const calls: Array<string> = [];

    await persistModelSelectionBeforeRuntimeMode({
      currentModelSelection: autoCapableModel,
      nextModelSelection: previousModel,
      currentRuntimeMode: "auto",
      nextRuntimeMode: "approval-required",
      persistModelSelection: async () => {
        calls.push("model");
      },
      persistRuntimeMode: async () => {
        calls.push("runtime");
      },
    });

    expect(calls).toEqual(["runtime", "model"]);
  });
});

describe("resolveQueuedSteerGateTransition", () => {
  const armedGate = {
    sawInterruptGap: false,
    gapStartedAt: null,
    armedActiveTurnId: "turn-original",
  };
  const now = 1_000_000;

  it("holds without expiry while the original turn is still running", () => {
    const transition = resolveQueuedSteerGateTransition({
      gate: armedGate,
      phase: "running",
      sessionErrored: false,
      activeTurnId: "turn-original",
      now,
    });
    expect(transition).toEqual({
      kind: "hold",
      gate: armedGate,
      expiresInMs: null,
    });
  });

  it("adopts the live turn id when the gate was armed before the projection caught up", () => {
    const transition = resolveQueuedSteerGateTransition({
      gate: { sawInterruptGap: false, gapStartedAt: null, armedActiveTurnId: null },
      phase: "running",
      sessionErrored: false,
      activeTurnId: "turn-original",
      now,
    });
    expect(transition).toEqual({
      kind: "hold",
      gate: armedGate,
      expiresInMs: null,
    });
  });

  it("clears when the active turn id flips without an observed idle gap", () => {
    const transition = resolveQueuedSteerGateTransition({
      gate: armedGate,
      phase: "running",
      sessionErrored: false,
      activeTurnId: "turn-steered",
      now,
    });
    expect(transition).toEqual({ kind: "clear" });
  });

  it("starts the gap timer when the interrupt lands and the phase leaves running", () => {
    const transition = resolveQueuedSteerGateTransition({
      gate: armedGate,
      phase: "ready",
      sessionErrored: false,
      activeTurnId: null,
      now,
    });
    expect(transition).toEqual({
      kind: "hold",
      gate: { ...armedGate, sawInterruptGap: true, gapStartedAt: now },
      expiresInMs: QUEUED_STEER_GATE_TIMEOUT_MS,
    });
  });

  it("keeps counting down from the original gap start on re-evaluation", () => {
    const transition = resolveQueuedSteerGateTransition({
      gate: { ...armedGate, sawInterruptGap: true, gapStartedAt: now },
      phase: "ready",
      sessionErrored: false,
      activeTurnId: null,
      now: now + 5_000,
    });
    expect(transition).toEqual({
      kind: "hold",
      gate: { ...armedGate, sawInterruptGap: true, gapStartedAt: now },
      expiresInMs: QUEUED_STEER_GATE_TIMEOUT_MS - 5_000,
    });
  });

  it("clears once the steered turn starts running after the gap", () => {
    const transition = resolveQueuedSteerGateTransition({
      gate: { ...armedGate, sawInterruptGap: true, gapStartedAt: now },
      phase: "running",
      sessionErrored: false,
      activeTurnId: "turn-steered",
      now: now + 1_000,
    });
    expect(transition).toEqual({ kind: "clear" });
  });

  it("fails open when the steered turn never starts within the timeout", () => {
    const transition = resolveQueuedSteerGateTransition({
      gate: { ...armedGate, sawInterruptGap: true, gapStartedAt: now },
      phase: "ready",
      sessionErrored: false,
      activeTurnId: null,
      now: now + QUEUED_STEER_GATE_TIMEOUT_MS,
    });
    expect(transition).toEqual({ kind: "clear" });
  });

  it("keeps holding through the interrupt when the steer was sent before its turn started", () => {
    // Armed with no turn yet: the idle phase is the wait for the first turn.
    const preStart = { sawInterruptGap: false, gapStartedAt: null, armedActiveTurnId: null };
    const waiting = resolveQueuedSteerGateTransition({
      gate: preStart,
      phase: "ready",
      sessionErrored: false,
      activeTurnId: null,
      now,
    });
    expect(waiting).toMatchObject({ kind: "hold", gate: { sawInterruptGap: false } });
    if (waiting.kind !== "hold") throw new Error("expected hold");

    const firstTurn = resolveQueuedSteerGateTransition({
      gate: waiting.gate,
      phase: "running",
      sessionErrored: false,
      activeTurnId: "turn-1",
      now: now + 100,
    });
    expect(firstTurn).toEqual({
      kind: "hold",
      gate: { sawInterruptGap: false, gapStartedAt: null, armedActiveTurnId: "turn-1" },
      expiresInMs: null,
    });
    if (firstTurn.kind !== "hold") throw new Error("expected hold");

    const interruptGap = resolveQueuedSteerGateTransition({
      gate: firstTurn.gate,
      phase: "ready",
      sessionErrored: false,
      activeTurnId: null,
      now: now + 200,
    });
    expect(interruptGap).toMatchObject({ kind: "hold", gate: { sawInterruptGap: true } });
    if (interruptGap.kind !== "hold") throw new Error("expected hold");

    expect(
      resolveQueuedSteerGateTransition({
        gate: interruptGap.gate,
        phase: "running",
        sessionErrored: false,
        activeTurnId: "turn-2",
        now: now + 300,
      }),
    ).toEqual({ kind: "clear" });
  });

  it("clears on session error or disconnect so the queue cannot stall", () => {
    expect(
      resolveQueuedSteerGateTransition({
        gate: armedGate,
        phase: "ready",
        sessionErrored: true,
        activeTurnId: null,
        now,
      }),
    ).toEqual({ kind: "clear" });
    expect(
      resolveQueuedSteerGateTransition({
        gate: { ...armedGate, sawInterruptGap: true, gapStartedAt: now },
        phase: "disconnected",
        sessionErrored: false,
        activeTurnId: null,
        now,
      }),
    ).toEqual({ kind: "clear" });
  });
});

describe("thread detail hydration", () => {
  it.each([
    ["a local draft stays ready with no sync state", false, false, null, "ready"],
    [
      "a local draft stays ready even if a stale failure flag lingers",
      false,
      false,
      "failed",
      "ready",
    ],
    ["existing timeline entries render without waiting for a snapshot", true, true, null, "ready"],
    ["a synced empty thread is genuinely empty", true, false, "synced", "ready"],
    ["a server thread whose detail has not synced shows loading", true, false, null, "loading"],
    ["a detail stream that died without data surfaces failed", true, false, "failed", "failed"],
  ] as const)("%s", (_case, isServerThread, hasTimelineEntries, detailSyncState, expected) => {
    expect(
      resolveThreadDetailHydration({ isServerThread, hasTimelineEntries, detailSyncState }),
    ).toBe(expected);
  });
});

describe("turn dispatch settings", () => {
  const LIVE_SETTINGS: TurnDispatchSettings = {
    modelSelection: { provider: "codex", model: "gpt-5.6-sol" },
    providerOptions: { codex: { binaryPath: "/live/codex" } },
    enableComputerControl: true,
    assistantDeliveryMode: "streaming",
    runtimeMode: "auto",
    interactionMode: "plan",
    envMode: "worktree",
  };

  const QUEUED_CHAT_TURN = {
    id: "queued-1",
    kind: "chat",
    createdAt: "2026-01-01T00:00:00.000Z",
    previewText: "queued",
    prompt: "queued",
    images: [],
    files: [],
    assistantSelections: [],
    browserAnnotations: [],
    terminalContexts: [],
    pullRequestContexts: [],
    fileComments: [],
    pastedTexts: [],
    skills: [],
    mentions: [],
    selectedProvider: "claudeAgent",
    selectedModel: "opus-4.8",
    selectedPromptEffort: null,
    modelSelection: { provider: "claudeAgent", model: "opus-4.8" },
    providerOptionsForDispatch: { codex: { binaryPath: "/queued/codex" } },
    enableComputerControl: false,
    runtimeMode: "approval-required",
    interactionMode: "default",
    envMode: "local",
  } as const satisfies QueuedComposerChatTurn;

  // Every dispatch site spreads one of these projections. The key lists below are
  // the wire shape: they must stay exactly what the hand-written payloads sent
  // before the projections existed, in the same order.
  it("projects a thread.turn.start payload", () => {
    const fields = turnStartDispatchFields(LIVE_SETTINGS, "steer");
    expect(Object.keys(fields)).toEqual([
      "modelSelection",
      "providerOptions",
      "enableComputerControl",
      "computerControlGeneration",
      "computerControlMode",
      "assistantDeliveryMode",
      "dispatchMode",
      "runtimeMode",
      "interactionMode",
    ]);
    expect(fields).toEqual({
      modelSelection: LIVE_SETTINGS.modelSelection,
      providerOptions: LIVE_SETTINGS.providerOptions,
      enableComputerControl: true,
      computerControlGeneration: 0,
      computerControlMode: "chat",
      assistantDeliveryMode: "streaming",
      dispatchMode: "steer",
      runtimeMode: "auto",
      interactionMode: "plan",
    });
  });

  it("projects a queued chat turn, with and without a source plan", () => {
    const withPlan = queuedChatTurnDispatchFields(LIVE_SETTINGS, {
      threadId: ThreadId.makeUnsafe("thread-1"),
      planId: "plan-1",
    });
    expect(Object.keys(withPlan)).toEqual([
      "modelSelection",
      "providerOptionsForDispatch",
      "enableComputerControl",
      "computerControlGeneration",
      "computerControlMode",
      "sourceProposedPlan",
      "runtimeMode",
      "interactionMode",
      "envMode",
    ]);
    // The workflow-resume site passes no plan; the key must stay absent rather
    // than land on the persisted draft as `undefined`.
    const withoutPlan = queuedChatTurnDispatchFields(LIVE_SETTINGS, undefined);
    expect(Object.keys(withoutPlan)).toEqual([
      "modelSelection",
      "providerOptionsForDispatch",
      "enableComputerControl",
      "computerControlGeneration",
      "computerControlMode",
      "runtimeMode",
      "interactionMode",
      "envMode",
    ]);
    expect("sourceProposedPlan" in withoutPlan).toBe(false);
  });

  it("omits provider options entirely when there are none", () => {
    const withoutOptions: TurnDispatchSettings = { ...LIVE_SETTINGS, providerOptions: undefined };
    expect("providerOptions" in turnStartDispatchFields(withoutOptions, "queue")).toBe(false);
    expect("providerOptions" in editAndResendDispatchFields(withoutOptions)).toBe(false);
    expect(
      "providerOptionsForDispatch" in queuedChatTurnDispatchFields(withoutOptions, undefined),
    ).toBe(false);
    expect("providerOptionsForDispatch" in queuedPlanFollowUpDispatchFields(withoutOptions)).toBe(
      false,
    );
  });

  it("replays a queued turn's frozen settings instead of the live composer's", () => {
    expect(resolveQueuedTurnDispatchSettings(LIVE_SETTINGS, QUEUED_CHAT_TURN)).toEqual({
      modelSelection: QUEUED_CHAT_TURN.modelSelection,
      providerOptions: QUEUED_CHAT_TURN.providerOptionsForDispatch,
      enableComputerControl: false,
      computerControlGeneration: 0,
      computerControlMode: "off",
      // Not carried by a queued turn: it follows the live app setting.
      assistantDeliveryMode: "streaming",
      runtimeMode: "approval-required",
      interactionMode: "default",
      envMode: "local",
    });
  });

  it.each(["off", "request", "chat"] as const)(
    "preserves explicit %s intent across every dispatch projection",
    (computerControlMode) => {
      const settings = {
        ...LIVE_SETTINGS,
        computerControlMode,
        enableComputerControl: computerControlMode !== "off",
      };
      const queued = { ...QUEUED_CHAT_TURN, ...queuedChatTurnDispatchFields(settings, undefined) };
      expect(turnStartDispatchFields(settings, "queue").computerControlMode).toBe(
        computerControlMode,
      );
      expect(editAndResendDispatchFields(settings).computerControlMode).toBe(computerControlMode);
      expect(queuedPlanFollowUpDispatchFields(settings).computerControlMode).toBe(
        computerControlMode,
      );
      const replay = resolveQueuedTurnDispatchSettings(
        { ...LIVE_SETTINGS, computerControlMode: "chat", enableComputerControl: true },
        queued,
      );
      expect(replay.computerControlMode).toBe(computerControlMode);
      expect(replay.enableComputerControl).toBe(computerControlMode !== "off");
    },
  );

  it("preserves queued request intent after the live composer returns to off", () => {
    const legacyQueued = {
      ...QUEUED_CHAT_TURN,
      computerControlMode: "request" as const,
      enableComputerControl: true,
      computerControlGeneration: 5,
    };
    const replay = resolveQueuedTurnDispatchSettings(
      {
        ...LIVE_SETTINGS,
        enableComputerControl: false,
        computerControlMode: "off",
        computerControlGeneration: 5,
      },
      legacyQueued,
    );
    expect(replay.computerControlMode).toBe("request");
    expect(replay.enableComputerControl).toBe(true);
    expect(replay.computerControlGeneration).toBe(5);
  });

  it("does not re-arm a queued invocation after Stop advanced the generation", () => {
    const replay = resolveQueuedTurnDispatchSettings(
      { ...LIVE_SETTINGS, enableComputerControl: false, computerControlGeneration: 6 },
      {
        ...QUEUED_CHAT_TURN,
        prompt: "/computer-use open Calculator",
        computerControlMode: "request",
        enableComputerControl: true,
        computerControlGeneration: 5,
      },
    );
    expect(replay.computerControlMode).toBe("off");
    expect(replay.enableComputerControl).toBe(false);
    expect(replay.computerControlGeneration).toBe(5);
  });

  it("forces queued intent off when the live switch is off", () => {
    const queuedOn = {
      ...QUEUED_CHAT_TURN,
      computerControlMode: "chat" as const,
      enableComputerControl: true,
      computerControlGeneration: 5,
    };
    const replay = resolveQueuedTurnDispatchSettings(
      { ...LIVE_SETTINGS, enableComputerControl: false },
      queuedOn,
    );
    expect(replay.enableComputerControl).toBe(false);
    expect(replay.computerControlMode).toBe("off");
    expect(replay.computerControlGeneration).toBe(5);
  });

  it("starts an implementation thread with its own generation while preserving explicit mode", () => {
    const source = {
      ...LIVE_SETTINGS,
      computerControlGeneration: 12,
      computerControlMode: "chat" as const,
    };
    const target = planImplementationDispatchSettings(source);
    expect(target.computerControlGeneration).toBe(0);
    expect(target.computerControlMode).toBe("chat");
    expect(target.interactionMode).toBe("default");
    expect(turnStartDispatchFields(target, "queue").computerControlGeneration).toBe(0);
    expect(source.computerControlGeneration).toBe(12);
  });

  it("falls back to live settings for fields a persisted queued turn never stored", () => {
    const {
      providerOptionsForDispatch: _options,
      enableComputerControl: _control,
      ...legacyTurn
    } = QUEUED_CHAT_TURN;
    const resolved = resolveQueuedTurnDispatchSettings(LIVE_SETTINGS, legacyTurn);
    expect(resolved.providerOptions).toEqual(LIVE_SETTINGS.providerOptions);
    expect(resolved.enableComputerControl).toBe(false);
    expect(resolved.computerControlMode).toBe("off");
  });

  it("leaves the environment alone for a queued plan follow-up", () => {
    const resolved = resolveQueuedTurnDispatchSettings(LIVE_SETTINGS, {
      id: "queued-2",
      kind: "plan-follow-up",
      createdAt: "2026-01-01T00:00:00.000Z",
      previewText: "follow up",
      text: "follow up",
      interactionMode: "default",
      selectedProvider: "codex",
      selectedModel: "gpt-5.6-sol",
      selectedPromptEffort: null,
      modelSelection: { provider: "codex", model: "gpt-5.6-sol" },
      runtimeMode: "approval-required",
    });
    expect(resolved.envMode).toBe("worktree");
    expect(resolved.runtimeMode).toBe("approval-required");
    expect(resolved.enableComputerControl).toBe(false);
    expect(resolved.computerControlMode).toBe("off");
  });
});

describe("blocked composer sends", () => {
  it("reports a send refused while another send owns the thread", () => {
    expect(
      resolveBlockedComposerSendReason({
        sendInFlight: true,
        sessionStarting: true,
        hasComposerContent: true,
      }),
    ).toBe("send-in-flight");
    expect(
      resolveBlockedComposerSendReason({
        sendInFlight: false,
        sessionStarting: true,
        hasComposerContent: true,
      }),
    ).toBe("session-starting");
  });

  it("stays silent when nothing blocks the send or there is nothing to send", () => {
    expect(
      resolveBlockedComposerSendReason({
        sendInFlight: false,
        sessionStarting: false,
        hasComposerContent: true,
      }),
    ).toBeNull();
    expect(
      resolveBlockedComposerSendReason({
        sendInFlight: true,
        sessionStarting: false,
        hasComposerContent: false,
      }),
    ).toBeNull();
  });
});

describe("hasServerReceivedSentMessage", () => {
  const messageId = MessageId.makeUnsafe("sent-message");

  it("detects a user message the server already recorded", () => {
    expect(
      hasServerReceivedSentMessage(
        {
          messages: [
            {
              id: messageId,
              role: "user",
              text: "Reply with ok",
              createdAt: "2026-10-09T20:00:00.000Z",
              streaming: false,
            },
          ],
        },
        messageId,
      ),
    ).toBe(true);
  });

  it("treats a missing thread or message as not received", () => {
    expect(hasServerReceivedSentMessage(undefined, messageId)).toBe(false);
    expect(hasServerReceivedSentMessage({ messages: [] }, messageId)).toBe(false);
  });
});

describe("resolveComposerHighlightedItemId", () => {
  const items = [{ id: "slash:compact" }, { id: "slash:review" }];

  it.each([
    ["clears the highlight while the menu is closed", false, "slash:review", items, null],
    ["keeps a highlight whose item still exists", true, "slash:review", items, "slash:review"],
    [
      "falls back to the first item when the highlighted one disappeared",
      true,
      "slash:missing",
      items,
      "slash:compact",
    ],
    ["highlights the first item when none is highlighted", true, null, items, "slash:compact"],
    ["has nothing to highlight when the menu is open but empty", true, null, [], null],
  ])("%s", (_case, menuOpen, highlightedItemId, menuItems, expected) => {
    expect(
      resolveComposerHighlightedItemId({ menuOpen, highlightedItemId, items: menuItems }),
    ).toBe(expected);
  });
});

describe("deriveRevertTurnCountIndex", () => {
  const messageEntry = (id: string, role: "user" | "assistant" | "system", turnId: string | null) =>
    ({
      id: `entry-${id}`,
      kind: "message" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      message: {
        id: MessageId.makeUnsafe(id),
        role,
        text: `${role} ${id}`,
        createdAt: "2026-01-01T00:00:00.000Z",
        turnId: turnId === null ? null : TurnId.makeUnsafe(turnId),
        streaming: false,
      },
    }) as unknown as TimelineEntry;
  const workEntry = {
    id: "entry-work",
    kind: "work" as const,
    createdAt: "2026-01-01T00:00:00.000Z",
  } as unknown as TimelineEntry;
  const summaryFor = (turnId: string, checkpointTurnCount: number | undefined) =>
    ({
      turnId: TurnId.makeUnsafe(turnId),
      completedAt: "2026-01-01T00:00:10.000Z",
      files: [],
      checkpointTurnCount,
    }) as unknown as TurnDiffSummary;
  const diffMap = (entries: [string, string, number | undefined][]) =>
    new Map<MessageId, TurnDiffSummary>(
      entries.map(([assistantMessageId, turnId, count]) => [
        MessageId.makeUnsafe(assistantMessageId),
        summaryFor(turnId, count),
      ]),
    );

  const entries = () => [
    messageEntry("u-1", "user", null),
    workEntry,
    messageEntry("a-1", "assistant", "turn-1"),
    messageEntry("u-2", "user", null),
    messageEntry("a-2", "assistant", "turn-2"),
    messageEntry("u-3", "user", null),
    messageEntry("a-3", "assistant", "turn-3"),
  ];

  it("keys each user message to the revert count of the diff in its own turn", () => {
    const index = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-basic"),
      entries: entries(),
      turnDiffSummaryByAssistantMessageId: diffMap([
        ["a-1", "turn-1", 1],
        ["a-3", "turn-3", 3],
      ]),
      inferredCheckpointTurnCountByTurnId: {},
    });

    expect([...index.byUserMessageId]).toEqual([
      [MessageId.makeUnsafe("u-1"), 0],
      [MessageId.makeUnsafe("u-3"), 2],
    ]);
  });

  it("reuses the previous index when only assistant text streamed", () => {
    const turnDiffSummaryByAssistantMessageId = diffMap([["a-1", "turn-1", 1]]);
    const first = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-reuse"),
      entries: entries(),
      turnDiffSummaryByAssistantMessageId,
      inferredCheckpointTurnCountByTurnId: {},
    });
    const second = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-reuse"),
      entries: entries(),
      turnDiffSummaryByAssistantMessageId,
      inferredCheckpointTurnCountByTurnId: {},
    });

    expect(second).toBe(first);
  });

  it("re-derives when an inferred checkpoint count changes", () => {
    const turnDiffSummaryByAssistantMessageId = diffMap([["a-1", "turn-1", undefined]]);
    const first = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-inferred-count"),
      entries: entries(),
      turnDiffSummaryByAssistantMessageId,
      inferredCheckpointTurnCountByTurnId: { "turn-1": 1 },
    });
    const second = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-inferred-count"),
      entries: entries(),
      turnDiffSummaryByAssistantMessageId,
      inferredCheckpointTurnCountByTurnId: { "turn-1": 3 },
    });

    expect(second).not.toBe(first);
    expect(second.byUserMessageId.get(MessageId.makeUnsafe("u-1"))).toBe(2);
  });

  it("re-derives when a turn's diff lands so the revert affordance appears", () => {
    const withoutDiff = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-late-diff"),
      entries: entries(),
      turnDiffSummaryByAssistantMessageId: new Map(),
      inferredCheckpointTurnCountByTurnId: {},
    });
    const withDiff = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-late-diff"),
      entries: entries(),
      turnDiffSummaryByAssistantMessageId: diffMap([["a-2", "turn-2", 2]]),
      inferredCheckpointTurnCountByTurnId: {},
    });

    expect(withDiff).not.toBe(withoutDiff);
    expect(withDiff.byUserMessageId.get(MessageId.makeUnsafe("u-2"))).toBe(1);
  });

  it("re-derives when a new user message starts a turn", () => {
    const turnDiffSummaryByAssistantMessageId = diffMap([["a-2", "turn-2", 2]]);
    const first = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-new-user"),
      entries: entries(),
      turnDiffSummaryByAssistantMessageId,
      inferredCheckpointTurnCountByTurnId: {},
    });
    const second = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-new-user"),
      entries: [...entries(), messageEntry("u-4", "user", null)],
      turnDiffSummaryByAssistantMessageId,
      inferredCheckpointTurnCountByTurnId: {},
    });

    expect(second).not.toBe(first);
    expect(second.userMessageIds).toContain(MessageId.makeUnsafe("u-4"));
  });

  it("never hands one thread's cached index to another", () => {
    const turnDiffSummaryByAssistantMessageId = diffMap([["a-1", "turn-1", 1]]);
    const input = {
      entries: entries(),
      turnDiffSummaryByAssistantMessageId,
      inferredCheckpointTurnCountByTurnId: {},
    };
    const firstThread = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-cross-a"),
      ...input,
    });
    const otherThread = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-cross-b"),
      ...input,
    });
    const firstThreadAgain = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-cross-a"),
      ...input,
    });

    expect(otherThread).not.toBe(firstThread);
    expect(firstThreadAgain).toBe(firstThread);
  });

  it("falls back to the inferred checkpoint count when a summary carries none", () => {
    const index = deriveRevertTurnCountIndex({
      threadId: ThreadId.makeUnsafe("revert-index-inferred"),
      entries: entries(),
      turnDiffSummaryByAssistantMessageId: new Map([
        [
          MessageId.makeUnsafe("a-1"),
          {
            turnId: TurnId.makeUnsafe("turn-1"),
            completedAt: "2026-01-01T00:00:10.000Z",
            files: [],
          } as unknown as TurnDiffSummary,
        ],
      ]),
      inferredCheckpointTurnCountByTurnId: { "turn-1": 4 },
    });

    expect(index.byUserMessageId.get(MessageId.makeUnsafe("u-1"))).toBe(3);
  });
});

describe("shouldShowResolveApprovalPlaceholder", () => {
  it("asks to resolve a pending approval in a coding chat", () => {
    expect(
      shouldShowResolveApprovalPlaceholder({ isComposerApprovalState: true, isMateChat: false }),
    ).toBe(true);
  });

  it("keeps a mate chat's own placeholder while an approval waits", () => {
    expect(
      shouldShowResolveApprovalPlaceholder({ isComposerApprovalState: true, isMateChat: true }),
    ).toBe(false);
  });

  it("is off without a pending approval", () => {
    expect(
      shouldShowResolveApprovalPlaceholder({ isComposerApprovalState: false, isMateChat: false }),
    ).toBe(false);
  });
});
