import type {
  MessageId,
  ModelSelection,
  NativeApi,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@synara/contracts";
import type { Thread } from "../types";
import { resolveForkThreadEnvironment, type ForkThreadTarget } from "./threadEnvironment";
import { isSidechatThread } from "@synara/shared/sidechatThread";
import {
  buildThreadHandoffImportedMessages,
  hasImportableThreadMessages,
  type ThreadHandoffAvailability,
} from "./threadHandoff";
import { newCommandId, newThreadId } from "./utils";

export const FORK_THREAD_TARGET_LABELS: Record<ForkThreadTarget, string> = {
  local: "Fork Into Local",
  worktree: "Fork Into New Worktree",
};

export function canForkThread(input: {
  thread: Parameters<typeof isSidechatThread>[0] & Pick<Thread, "messages" | "parentThreadId">;
  handoffAvailability: ThreadHandoffAvailability;
}): boolean {
  return (
    input.handoffAvailability.workspaceHandoff &&
    !input.thread.parentThreadId &&
    !isSidechatThread(input.thread) &&
    hasImportableThreadMessages(input.thread)
  );
}

export async function dispatchThreadFork(input: {
  api: NativeApi;
  sourceThread: Thread;
  target: ForkThreadTarget;
  rootBranch: string | null;
  modelSelection: ModelSelection;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  throughMessageId?: MessageId | null;
}): Promise<ThreadId> {
  const { sourceThread } = input;
  if (input.throughMessageId) {
    const selected = sourceThread.messages.find((message) => message.id === input.throughMessageId);
    if (!selected || !hasImportableThreadMessages({ messages: [selected] })) {
      throw new Error(
        "Selected message is no longer available to fork. Refresh the chat and try again.",
      );
    }
  }
  const importedMessages = buildThreadHandoffImportedMessages(sourceThread, {
    throughMessageId: input.throughMessageId ?? null,
  });
  const nextThreadId = newThreadId();
  const resolvedTarget = resolveForkThreadEnvironment({
    target: input.target,
    activeRootBranch: input.rootBranch,
    sourceThread,
  });

  await input.api.orchestration.dispatchCommand({
    type: "thread.fork.create",
    commandId: newCommandId(),
    threadId: nextThreadId,
    sourceThreadId: sourceThread.id,
    projectId: sourceThread.projectId,
    title: sourceThread.title,
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    envMode: resolvedTarget.envMode,
    branch: resolvedTarget.branch,
    worktreePath: resolvedTarget.worktreePath,
    workingDirectory: sourceThread.workingDirectory ?? null,
    associatedWorktreePath: resolvedTarget.associatedWorktreePath,
    associatedWorktreeBranch: resolvedTarget.associatedWorktreeBranch,
    associatedWorktreeRef: resolvedTarget.associatedWorktreeRef,
    ...(input.throughMessageId ? { throughMessageId: input.throughMessageId } : {}),
    importedMessages: [...importedMessages],
    createdAt: new Date().toISOString(),
  });
  return nextThreadId;
}
