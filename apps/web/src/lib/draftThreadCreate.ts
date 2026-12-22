import type {
  AssistantDeliveryMode,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  ProviderStartOptions,
  RuntimeMode,
  ThreadId,
} from "@synara/contracts";

import type { NewChatDefault } from "../appSettings";
import { composerDraftsMatchForCleanup } from "../composerDraftDomain";
import { useComposerDraftStore, type DraftThreadEnvMode } from "../composerDraftStore";
import {
  dispatchDraftThread,
  type DraftThreadDispatchResult,
  type DraftDispatchProviderInstance,
} from "./draftThreadDispatch";
import { newThreadId } from "./utils";
import { isRequestOutcomeUnknown } from "./requestOutcome";

export interface DraftThreadInput {
  projectId: ProjectId;
  prompt: string;
  sourceComposerThreadId?: ThreadId;
  modelSelection: ModelSelection;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  envMode: DraftThreadEnvMode;
  workingDirectory?: string | null;
}

export function createDraftThread(input: DraftThreadInput): ThreadId {
  const store = useComposerDraftStore.getState();
  const threadId = newThreadId();
  store.registerDraftThread(threadId, {
    projectId: input.projectId,
    envMode: input.envMode,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    ...(input.workingDirectory ? { workingDirectory: input.workingDirectory } : {}),
  });
  // The source can be gone (its form unmounted while the create was pending), so fall back to the prompt instead of an empty chat.
  if (input.sourceComposerThreadId && store.draftsByThreadId[input.sourceComposerThreadId]) {
    store.copyTransferableComposerState(input.sourceComposerThreadId, threadId);
  } else {
    store.setPrompt(threadId, input.prompt);
  }
  store.setModelSelection(threadId, input.modelSelection);
  store.setRuntimeMode(threadId, input.runtimeMode);
  store.setInteractionMode(threadId, input.interactionMode);
  return threadId;
}

export async function createAndDispatchDraftThread(
  input: DraftThreadInput & {
    newChatDefault: NewChatDefault;
    assistantDeliveryMode: AssistantDeliveryMode;
    providerOptions?: ProviderStartOptions | undefined;
    providerInstances?: ReadonlyArray<DraftDispatchProviderInstance>;
    beforeDispatch?: (threadId: ThreadId) => Promise<void>;
  },
): Promise<{ threadId: ThreadId; result: DraftThreadDispatchResult }> {
  const threadId = createDraftThread(input);
  if (input.beforeDispatch) {
    const createdComposerState = useComposerDraftStore.getState().draftsByThreadId[threadId];
    try {
      await input.beforeDispatch(threadId);
    } catch (error) {
      // A lost pre-dispatch reply may have stored a link to this draft; keep it with its unsent content until the caller reconciles.
      const currentStore = useComposerDraftStore.getState();
      if (
        !isRequestOutcomeUnknown(error) &&
        composerDraftsMatchForCleanup(currentStore.draftsByThreadId[threadId], createdComposerState)
      ) {
        currentStore.clearDraftThread(threadId);
      }
      throw error;
    }
  }
  const result = await dispatchDraftThread({
    threadId,
    projectId: input.projectId,
    thread: null,
    newChatDefault: input.newChatDefault,
    assistantDeliveryMode: input.assistantDeliveryMode,
    providerOptions: input.providerOptions,
    providerInstances: input.providerInstances,
  });
  return { threadId, result };
}
