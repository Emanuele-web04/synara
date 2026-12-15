// FILE: threadCreatePromotion.ts
// Purpose: Makes draft-to-server thread promotion idempotent across racing UI callers.
// Layer: Web orchestration helper
// Exports: promoteThreadCreate, readPendingThreadCreate

import type { ClientOrchestrationCommand, NativeApi, ThreadId } from "@synara/contracts";
import { markPromotedDraftThreads, useComposerDraftStore } from "../composerDraftStore";
import { readNativeApi } from "../nativeApi";
import { useStore } from "../store";
import {
  type PromoteThreadCreateResult,
  inFlightThreadCreateById,
  getThreadExecutionLifetime,
  hasThreadCreateReceiptAfter,
  recordThreadCreateReceipt,
} from "../threadExecutionState";
import { getThreadFromState } from "../threadDerivation";

type ThreadCreateCommand = Extract<ClientOrchestrationCommand, { type: "thread.create" }>;

interface PromoteThreadCreateOptions {
  // Draft-aware callers use this when React knows the route is still local.
  readonly force?: boolean;
}

export function readPendingThreadCreate(
  threadId: ThreadId,
): Promise<PromoteThreadCreateResult> | undefined {
  const pending = inFlightThreadCreateById.get(threadId);
  return pending?.lifetime.aborted ? undefined : pending?.promise;
}

function isDuplicateThreadCreateError(error: unknown, threadId: ThreadId): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : typeof error === "object" && error !== null && "message" in error
          ? String((error as { message?: unknown }).message ?? "")
          : "";
  return (
    message.includes("Orchestration command invariant failed (thread.create)") &&
    message.includes(`Thread '${threadId}' already exists and cannot be created twice.`)
  );
}

function checkCreateTarget({ threadId, projectId }: ThreadCreateCommand, sequence?: number) {
  const state = useStore.getState();
  const draft = useComposerDraftStore.getState().draftThreadsByThreadId[threadId];
  const shell = state.threadShellById?.[threadId];
  const removedThrough = inFlightThreadCreateById.get(threadId)?.removedThrough;
  if (
    (draft && draft.projectId !== projectId) ||
    (shell && shell.projectId !== projectId) ||
    state.deletedThreadIdsById?.[threadId] !== undefined ||
    state.deletedProjectIdsById?.[projectId] !== undefined ||
    (removedThrough !== undefined && (sequence === undefined || sequence <= removedThrough))
  ) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }
  return { state, draft, shell };
}

async function recoverPromotedThreadFromShellSnapshot(
  api: NativeApi,
  command: ThreadCreateCommand,
  lifetime: AbortSignal,
): Promise<boolean> {
  const snapshot = await api.orchestration.getShellSnapshot();
  lifetime.throwIfAborted();
  const { threadId, projectId } = command;
  checkCreateTarget(command, snapshot.snapshotSequence);
  useStore.getState().syncServerShellSnapshot(snapshot);
  // The store may reject a stale snapshot or filter a deleted thread.
  if (getThreadFromState(useStore.getState(), threadId)?.projectId !== projectId) return false;
  markPromotedDraftThreads(new Set([threadId]));
  return true;
}

async function dispatchPromoteThreadCreate(
  api: NativeApi,
  command: ThreadCreateCommand,
  options: PromoteThreadCreateOptions,
  lifetime: AbortSignal,
): Promise<PromoteThreadCreateResult> {
  const { state: stateBeforeCreate, shell: existing, draft } = checkCreateTarget(command);
  if (
    !options.force &&
    (existing ||
      (draft?.promotedTo === command.threadId &&
        hasThreadCreateReceiptAfter(
          command.threadId,
          command.projectId,
          stateBeforeCreate.shellSnapshotSequence ?? 0,
        )))
  ) {
    markPromotedDraftThreads(new Set([command.threadId]));
    return "exists";
  }

  try {
    const receipt = await api.orchestration.dispatchCommand(command);
    lifetime.throwIfAborted();
    const { state, draft: currentDraft, shell } = checkCreateTarget(command, receipt?.sequence);
    if (
      !shell &&
      receipt?.sequence !== undefined &&
      receipt.sequence <= (state.shellSnapshotSequence ?? 0)
    ) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    if (!shell && currentDraft && receipt?.sequence !== undefined) {
      recordThreadCreateReceipt(command.threadId, command.projectId, receipt.sequence);
    }
    markPromotedDraftThreads(new Set([command.threadId]));
    return "created";
  } catch (error) {
    if (lifetime.aborted || !isDuplicateThreadCreateError(error, command.threadId)) {
      throw error;
    }
    try {
      if (await recoverPromotedThreadFromShellSnapshot(api, command, lifetime)) {
        return "exists";
      }
    } catch {
      // Keep the original duplicate-create failure visible if recovery cannot confirm success.
    }
    throw error;
  }
}

export async function promoteThreadCreate(
  command: ThreadCreateCommand,
  api: NativeApi | undefined = readNativeApi(),
  options: PromoteThreadCreateOptions = {},
): Promise<PromoteThreadCreateResult> {
  if (!api) {
    return "unavailable";
  }
  const existing = inFlightThreadCreateById.get(command.threadId);
  const lifetime = getThreadExecutionLifetime();
  if (existing && !existing.lifetime.aborted) {
    await existing.promise;
    lifetime.throwIfAborted();
    if (existing.projectId === command.projectId) return "exists";
    // Let the server decide a conflicting project instead of adopting its chat.
    return promoteThreadCreate(command, api, options);
  }

  const promise = dispatchPromoteThreadCreate(api, command, options, lifetime).finally(() => {
    if (inFlightThreadCreateById.get(command.threadId)?.promise === promise) {
      inFlightThreadCreateById.delete(command.threadId);
    }
  });
  inFlightThreadCreateById.set(command.threadId, {
    lifetime,
    projectId: command.projectId,
    promise,
  });
  return promise;
}
