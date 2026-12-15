// FILE: quickChat.logic.ts
// Purpose: The quick chat window's decisions, kept pure: which project a new chat lands
//          in, what a send outcome means for the window, and when Escape hides it.
// Layer: Quick chat UI logic
// Exports: resolveQuickChatProjectId, quickChatSendOutcome, shouldHideQuickChatOnEscape

import type { ProjectId } from "@synara/contracts";

import type { DraftThreadDispatchResult } from "~/lib/draftThreadDispatch";
import { resolveLatestProjectTargetIdWithFallback } from "~/lib/projectShortcutTargets";
import type { ServerWorkspacePaths } from "~/lib/serverWorkspacePaths";
import { isOrdinarySpaceProject } from "~/lib/spaces";
import type { Project } from "~/types";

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

export type QuickChatSendOutcome =
  /** The chat exists on the server: open it in the main window and clear the prompt. */
  | { readonly kind: "open" }
  /** Nothing started: keep the window and the prompt, and say why. */
  | { readonly kind: "keep"; readonly message: string | null };

export function quickChatSendOutcome(result: DraftThreadDispatchResult): QuickChatSendOutcome {
  switch (result.kind) {
    case "dispatched":
    // The chat was created and is waiting in the main window (a worktree to prepare).
    // falls through
    case "open-thread":
      return { kind: "open" };
    case "error":
      // A dropped connection may still have started the turn: show the chat, never resend.
      return result.outcomeUnknown ? { kind: "open" } : { kind: "keep", message: result.message };
    case "unavailable":
      return { kind: "keep", message: null };
  }
}

/** Escape hides the window unless something inside it (a menu, a picker) takes it first. */
export function shouldHideQuickChatOnEscape(input: {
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
