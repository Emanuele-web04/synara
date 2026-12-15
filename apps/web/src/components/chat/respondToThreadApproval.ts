import type {
  ApprovalRequestId,
  ProviderApprovalDecision,
  ProviderRequestKind,
  RuntimeMode,
  ThreadId,
} from "@synara/contracts";
import {
  APPROVAL_ALREADY_ANSWERED_INVARIANT_MARKER,
  collectErrorMessages,
  describeErrorMessage,
} from "@synara/shared/errorMessages";

import { newCommandId } from "~/lib/utils";
import { readNativeApi } from "~/nativeApi";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useStore } from "../../store";
import {
  buildThreadSubscribeInput,
  clearThreadDetailResumeCursor,
} from "../../threadDetailResumeCursors";
import { resolveRuntimeModeAfterApprovalDecision } from "../ChatView.logic";

export async function respondToThreadApproval(input: {
  threadId: ThreadId;
  requestId: ApprovalRequestId;
  decision: ProviderApprovalDecision;
  lifecycleGeneration?: string | undefined;
  requestKind?: ProviderRequestKind | undefined;
  runtimeMode: RuntimeMode;
}): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  const { threadId, requestId, decision, lifecycleGeneration } = input;
  const setThreadError = useStore.getState().setError;
  // Persist supervised "always allow" client-side so the next turn after a restart uses full access; the server override is live-session only.
  const durableRuntimeMode = resolveRuntimeModeAfterApprovalDecision(
    input.runtimeMode,
    decision,
    input.requestKind,
  );
  if (durableRuntimeMode) {
    useComposerDraftStore.getState().setRuntimeMode(threadId, durableRuntimeMode);
  }
  await api.orchestration
    .dispatchCommand({
      type: "thread.approval.respond",
      commandId: newCommandId(),
      threadId,
      requestId,
      decision,
      ...(lifecycleGeneration !== undefined ? { lifecycleGeneration } : {}),
      createdAt: new Date().toISOString(),
    })
    .catch(async (err: unknown) => {
      if (
        collectErrorMessages(err).some((message) =>
          message.includes(APPROVAL_ALREADY_ANSWERED_INVARIANT_MARKER),
        )
      ) {
        clearThreadDetailResumeCursor(threadId);
        await api.orchestration.subscribeThread(buildThreadSubscribeInput(threadId)).catch(() => {
          setThreadError(
            threadId,
            "Approval was already recorded, but the conversation could not be refreshed.",
          );
        });
        return;
      }
      setThreadError(threadId, describeErrorMessage(err, "Failed to submit approval decision."));
      throw err;
    });
}
