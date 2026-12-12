// FILE: useNewChatDefault.ts
// Purpose: The agent and account new chats start on, as a render-stable value.
// Layer: Web UI hook
// Exports: useNewChatDefault

import {
  type NewChatDefault,
  type NewChatDefaultSettings,
  newChatDefaultForProvider,
  resolveNewChatDefault,
} from "../appSettings";

/** Keep an explicit account for the send check; only automatic defaults follow availability. */
export function useNewChatDefault(settings: NewChatDefaultSettings): NewChatDefault {
  const instanceId = settings.defaultProviderInstanceId?.trim();
  return instanceId
    ? newChatDefaultForProvider(settings.defaultProvider, instanceId)
    : resolveNewChatDefault(settings);
}
