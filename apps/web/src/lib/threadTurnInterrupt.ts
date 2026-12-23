// Stopping a turn also hands the desktop back: ComputerManager releases its lease at turn end.

import type { ThreadId } from "@synara/contracts";

import { ensureNativeApi } from "~/nativeApi";
import { holdQueuedComposerTurnsForStop } from "./queuedComposerDrain";
import { newCommandId } from "./utils";

export async function interruptThreadTurn(threadId: ThreadId): Promise<void> {
  const api = ensureNativeApi();
  const releaseQueueHold = holdQueuedComposerTurnsForStop(threadId);
  await api.orchestration
    .dispatchCommand({
      type: "thread.turn.interrupt",
      requestedBy: "user",
      commandId: newCommandId(),
      threadId,
      createdAt: new Date().toISOString(),
    })
    .catch((error: unknown) => {
      releaseQueueHold();
      throw error;
    });
}
