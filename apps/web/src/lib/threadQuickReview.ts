// FILE: threadQuickReview.ts
// Purpose: Spawns a Quick Review thread for a Devin thread — a new thread in the same
//          workspace whose first turn scopes a read-only review of the working-tree diff.
// Layer: Web domain helper
// Exports: canQuickReviewThread, buildQuickReviewThreadTitle, dispatchThreadQuickReview,
//          QUICK_REVIEW_PROMPT
// Why: `devin acp --agent-type review` is spawn-time configuration resolved server-side from
//      the provider instance; a client cannot pin it per thread (thread.create carries no
//      providerOptions, and turn-start providerOptions never reach the spawn input). The
//      review scope therefore travels in the first turn's prompt instead.

import type { NativeApi, ThreadId } from "@synara/contracts";
import { deriveAssociatedWorktreeMetadata } from "@synara/shared/threadWorkspace";
import type { Thread } from "../types";
import { promoteThreadCreate } from "./threadCreatePromotion";
import type { ThreadHandoffAvailability } from "./threadHandoff";
import { newCommandId, newMessageId, newThreadId } from "./utils";

/**
 * Whether a thread menu may offer Quick Review. The action spawns a Devin review of the
 * workspace the thread already runs in, so it only makes sense for Devin threads that own
 * a workspace: hub containers and coordinator threads have no working tree to review, and
 * a loose review thread inside a group project would sit outside the hub's membership.
 */
export function canQuickReviewThread(input: {
  thread: Pick<Thread, "modelSelection">;
  handoffAvailability: ThreadHandoffAvailability;
}): boolean {
  return (
    input.thread.modelSelection.provider === "devin" && input.handoffAvailability.workspaceHandoff
  );
}

/** Follows the fork/handoff title convention: the action prefix on the source title. */
export function buildQuickReviewThreadTitle(thread: Pick<Thread, "title">): string {
  const title = thread.title.trim().replace(/\s+/g, " ");
  return title.length > 0 ? `Review: ${title}` : "Review";
}

/**
 * The review scope a native `--agent-type review` spawn would imply, written out for a
 * plain Devin session: the uncommitted changes plus the committed diff against the base
 * branch of the worktree the thread runs in.
 */
export const QUICK_REVIEW_PROMPT = `Review the changes in this working tree: the uncommitted changes (staged and unstaged) plus the committed diff of the current branch against its base branch.

Inspect them with git (status, diff, and the merge-base diff against the base branch) and read the affected files for context. Report findings ordered by severity with file and line references; focus on bugs, regressions, and correctness or security risks.

This is a read-only review. Do not modify files or commit anything.`;

/**
 * Creates the review thread in the source thread's workspace and queues the review scope
 * as its first turn, then returns its id. Callers own the shell-snapshot sync, navigation,
 * and error surfacing for their surface. The environment copy mirrors the handoff thread
 * creation: same checkout or worktree, so the review covers exactly what the source
 * thread is working on.
 */
export async function dispatchThreadQuickReview(input: {
  api: NativeApi;
  sourceThread: Thread;
}): Promise<ThreadId> {
  const { api, sourceThread } = input;
  const nextThreadId = newThreadId();
  const createdAt = new Date().toISOString();

  // Same canonical derivation the server applies: the source's recorded association
  // carries over verbatim, and a legacy thread missing it derives from its branch and
  // worktree — never from the branch alone, which only means something for a worktree.
  const associatedWorktree = deriveAssociatedWorktreeMetadata({
    branch: sourceThread.branch,
    worktreePath: sourceThread.worktreePath,
    associatedWorktreePath: sourceThread.associatedWorktreePath,
    associatedWorktreeBranch: sourceThread.associatedWorktreeBranch,
    associatedWorktreeRef: sourceThread.associatedWorktreeRef,
  });

  const sourceModelSelection = sourceThread.modelSelection;
  if (sourceModelSelection.provider !== "devin") {
    throw new Error("Quick Review is available only for Devin threads.");
  }
  const reviewModelSelection = {
    ...sourceModelSelection,
    options: {
      ...sourceModelSelection.options,
      agentType: "review" as const,
    },
  };

  const promotion = await promoteThreadCreate(
    {
      type: "thread.create",
      commandId: newCommandId(),
      threadId: nextThreadId,
      projectId: sourceThread.projectId,
      title: buildQuickReviewThreadTitle(sourceThread),
      modelSelection: reviewModelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      envMode: sourceThread.envMode ?? (sourceThread.worktreePath ? "worktree" : "local"),
      branch: sourceThread.branch,
      worktreePath: sourceThread.worktreePath,
      workingDirectory: sourceThread.workingDirectory ?? null,
      ...associatedWorktree,
      createBranchFlowCompleted: sourceThread.createBranchFlowCompleted ?? false,
      createdAt,
    },
    api,
  );
  if (promotion === "unavailable") {
    throw new Error("Could not create the review thread.");
  }

  await api.orchestration.dispatchCommand({
    type: "thread.turn.start",
    commandId: newCommandId(),
    threadId: nextThreadId,
    message: {
      messageId: newMessageId(),
      role: "user",
      text: QUICK_REVIEW_PROMPT,
      attachments: [],
    },
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdAt: new Date().toISOString(),
  });
  return nextThreadId;
}
