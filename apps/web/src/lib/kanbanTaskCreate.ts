import type { AssistantDeliveryMode, ProviderStartOptions, ThreadId } from "@synara/contracts";

import type { NewChatDefault, ProviderInstanceOption } from "../appSettings";
import { createDraftThread, type DraftThreadInput } from "./draftThreadCreate";
import {
  dispatchKanbanDraftThread,
  dispatchKanbanDraftThreadAsGoal,
  type KanbanDraftDispatchResult,
} from "./kanbanDispatch";

export type KanbanDraftTaskInput = Omit<DraftThreadInput, "workingDirectory">;

export function createKanbanDraftTask(input: KanbanDraftTaskInput): ThreadId {
  return createDraftThread(input);
}

export async function createAndSendKanbanTask(
  input: KanbanDraftTaskInput & {
    newChatDefault: NewChatDefault;
    assistantDeliveryMode: AssistantDeliveryMode;
    providerOptions?: ProviderStartOptions | undefined;
    sendAsGoal?: boolean | undefined;
    providerInstances?: ReadonlyArray<Pick<ProviderInstanceOption, "instanceId" | "provider">>;
  },
): Promise<{ threadId: ThreadId; result: KanbanDraftDispatchResult }> {
  const threadId = createKanbanDraftTask(input);
  const dispatch =
    input.sendAsGoal === true ? dispatchKanbanDraftThreadAsGoal : dispatchKanbanDraftThread;
  const result = await dispatch({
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
