// FILE: quickDraft.ts
// Purpose: The new chat the quick chat shortcut starts: a draft thread of its own, in the
//          project the user last worked in, that the mini chat window draws with the app's
//          own new-chat composer.
// Layer: Web orchestration helper
// Exports: startQuickDraftThread, resolveQuickChatProjectId, shouldCloseQuickChatOnEscape

import type { ProjectId, ThreadId } from "@synara/contracts";

import { resolveNewThreadRuntimeMode, useComposerDraftStore } from "../composerDraftStore";
import { useLatestProjectStore } from "../latestProjectStore";
import { ensureHomeChatProject } from "../lib/chatProjects";
import { resolveLatestProjectTargetIdWithFallback } from "../lib/projectShortcutTargets";
import { isOrdinarySpaceProject } from "../lib/spaces";
import { createFreshDraftThreadSeed } from "../lib/threadBootstrap";
import { newThreadId } from "../lib/utils";
import { useStore } from "../store";
import { createProjectLastActivityAtSelector } from "../storeSelectors";
import type { Project } from "../types";
import type { ServerWorkspacePaths } from "../lib/serverWorkspacePaths";
import { useWorkspacePathsStore } from "../workspacePathsStore";

/**
 * The project a quick chat starts in: the one "New thread in latest project" (⇧⌘N) would
 * use — the last project the user worked in — across every Space, since the window
 * belongs to none. Null when there is no ordinary project; the caller then uses Chats.
 */
export function resolveQuickChatProjectId(input: {
  readonly projects: readonly Project[];
  readonly latestProjectId: ProjectId | null;
  readonly lastActivityAt: ReadonlyMap<ProjectId, string>;
  readonly workspacePaths: ServerWorkspacePaths;
}): ProjectId | null {
  return resolveLatestProjectTargetIdWithFallback(
    input.projects.filter((project) => isOrdinarySpaceProject(project, input.workspacePaths)),
    input.latestProjectId,
    input.lastActivityAt,
  );
}

const selectLastActivityAt = createProjectLastActivityAtSelector();

/**
 * Registers a draft thread that belongs to no project slot, so the project's own new-chat
 * draft in the main window is untouched. Null when there is no project to start it in.
 */
export async function startQuickDraftThread(): Promise<ThreadId | null> {
  const { homeDir, chatWorkspaceRoot, groupsWorkspaceRoot } = useWorkspacePathsStore.getState();
  const workspacePaths = { homeDir, chatWorkspaceRoot, groupsWorkspaceRoot };
  const state = useStore.getState();
  const projectId =
    resolveQuickChatProjectId({
      projects: state.projects,
      latestProjectId: useLatestProjectStore.getState().latestProjectId,
      lastActivityAt: selectLastActivityAt(state),
      workspacePaths,
    }) ?? (await ensureHomeChatProject(useWorkspacePathsStore.getState()));
  if (!projectId) return null;

  const threadId = newThreadId();
  const drafts = useComposerDraftStore.getState();
  drafts.registerDraftThread(threadId, {
    projectId,
    ...createFreshDraftThreadSeed({
      createdAt: new Date().toISOString(),
      entryPoint: "chat",
      options: undefined,
      defaultRuntimeMode: resolveNewThreadRuntimeMode(),
    }),
  });
  // The model and options used most recently, as any new chat starts.
  drafts.applyStickyState(threadId);
  return threadId;
}

/** Escape puts an unsent quick chat away unless a menu or picker inside it takes it first. */
export function shouldCloseQuickChatOnEscape(input: {
  readonly key: string;
  readonly modifiers: boolean;
  readonly defaultPrevented: boolean;
  readonly isComposing: boolean;
  readonly overlayOpen: boolean;
}): boolean {
  return (
    input.key === "Escape" &&
    !input.modifiers &&
    !input.defaultPrevented &&
    !input.isComposing &&
    !input.overlayOpen
  );
}
