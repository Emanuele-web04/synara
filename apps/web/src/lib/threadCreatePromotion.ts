// FILE: threadCreatePromotion.ts
// Purpose: Makes draft-to-server thread promotion idempotent across racing UI callers.
// Layer: Web orchestration helper
// Exports: promoteThreadCreate, readPendingThreadCreate

import type { ClientOrchestrationCommand, NativeApi, ThreadId } from "@synara/contracts";
import { markPromotedDraftThreads, useComposerDraftStore } from "../composerDraftStore";
import { readNativeApi } from "../nativeApi";
import { useStore } from "../store";
import {
  getThreadCreateLifetime,
  hasThreadCreateReceiptAfter,
  recordThreadCreateReceipt,
} from "../threadCreateReceipts";
import { getThreadFromState } from "../threadDerivation";

type ThreadCreateCommand = Extract<ClientOrchestrationCommand, { type: "thread.create" }>;

type PromoteThreadCreateResult = "created" | "exists" | "unavailable";
interface PromoteThreadCreateOptions {
  // Draft-aware callers use this when React knows the route is still local.
  readonly force?: boolean;
}

const inFlightThreadCreateById = new Map<
  ThreadId,
  {
    lifetime: AbortSignal;
    projectId: ThreadCreateCommand["projectId"];
    promise: Promise<PromoteThreadCreateResult>;
  }
>();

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

async function recoverPromotedThreadFromShellSnapshot(
  api: NativeApi,
  { threadId, projectId }: ThreadCreateCommand,
  lifetime: AbortSignal,
): Promise<boolean> {
  const snapshot = await api.orchestration.getShellSnapshot();
  lifetime.throwIfAborted();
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
  const stateBeforeCreate = useStore.getState();
  const existing = getThreadFromState(stateBeforeCreate, command.threadId);
  const draft = useComposerDraftStore.getState().draftThreadsByThreadId[command.threadId];
  if (
    !options.force &&
    (existing?.projectId === command.projectId ||
      (!existing &&
        draft?.projectId === command.projectId &&
        draft.promotedTo === command.threadId &&
        stateBeforeCreate.deletedThreadIdsById?.[command.threadId] === undefined &&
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
    const state = useStore.getState();
    if (
      receipt?.sequence !== undefined &&
      receipt.sequence > (state.shellSnapshotSequence ?? 0) &&
      useComposerDraftStore.getState().draftThreadsByThreadId[command.threadId] &&
      !state.threadShellById?.[command.threadId] &&
      state.deletedThreadIdsById?.[command.threadId] === undefined
    ) {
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
  const lifetime = getThreadCreateLifetime();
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
