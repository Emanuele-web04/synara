// FILE: threadCreatePromotion.ts
// Purpose: Makes draft-to-server thread promotion idempotent across racing UI callers.
// Layer: Web orchestration helper
// Exports: promoteThreadCreate, readPendingThreadCreate

import type { ClientOrchestrationCommand, NativeApi, ThreadId } from "@synara/contracts";
import { markPromotedDraftThreads, useComposerDraftStore } from "../composerDraftStore";
import { readNativeApi } from "../nativeApi";
import { useStore } from "../store";
import {
  getThreadCreateReceiptGeneration,
  recordThreadCreateReceipt,
} from "../threadCreateReceipts";
import { getThreadFromState } from "../threadDerivation";

type ThreadCreateCommand = Extract<ClientOrchestrationCommand, { type: "thread.create" }>;

type PromoteThreadCreateResult = "created" | "exists" | "unavailable";
interface PromoteThreadCreateOptions {
  // Draft-aware callers use this when React knows the route is still local.
  readonly force?: boolean;
}

const inFlightThreadCreateById = new Map<ThreadId, Promise<PromoteThreadCreateResult>>();

export function readPendingThreadCreate(
  threadId: ThreadId,
): Promise<PromoteThreadCreateResult> | undefined {
  return inFlightThreadCreateById.get(threadId);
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
  threadId: ThreadId,
): Promise<boolean> {
  const snapshot = await api.orchestration.getShellSnapshot();
  useStore.getState().syncServerShellSnapshot(snapshot);
  markPromotedDraftThreads(new Set(snapshot.threads.map((thread) => thread.id)));
  // getThreadFromState returns undefined for an unknown thread, never null.
  return getThreadFromState(useStore.getState(), threadId) !== undefined;
}

async function dispatchPromoteThreadCreate(
  api: NativeApi,
  command: ThreadCreateCommand,
  options: PromoteThreadCreateOptions = {},
): Promise<PromoteThreadCreateResult> {
  if (!options.force && getThreadFromState(useStore.getState(), command.threadId)) {
    markPromotedDraftThreads(new Set([command.threadId]));
    return "exists";
  }

  try {
    const generation = getThreadCreateReceiptGeneration();
    const receipt = await api.orchestration.dispatchCommand(command);
    const state = useStore.getState();
    if (
      receipt?.sequence !== undefined &&
      receipt.sequence > (state.shellSnapshotSequence ?? 0) &&
      useComposerDraftStore.getState().draftThreadsByThreadId[command.threadId] &&
      !state.threadShellById?.[command.threadId] &&
      state.deletedThreadIdsById?.[command.threadId] === undefined
    ) {
      recordThreadCreateReceipt(command.threadId, receipt.sequence, generation);
    }
    markPromotedDraftThreads(new Set([command.threadId]));
    return "created";
  } catch (error) {
    if (!isDuplicateThreadCreateError(error, command.threadId)) {
      throw error;
    }
    try {
      if (await recoverPromotedThreadFromShellSnapshot(api, command.threadId)) {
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
  if (existing) {
    await existing;
    return "exists";
  }

  const promise = dispatchPromoteThreadCreate(api, command, options).finally(() => {
    inFlightThreadCreateById.delete(command.threadId);
  });
  inFlightThreadCreateById.set(command.threadId, promise);
  return promise;
}
