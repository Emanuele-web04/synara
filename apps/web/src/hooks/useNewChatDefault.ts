import {
  type NewChatDefault,
  type NewChatDefaultSettings,
  resolveNewChatDefault,
} from "../appSettings";

export function useNewChatDefault(settings: NewChatDefaultSettings): NewChatDefault {
  return resolveNewChatDefault(settings);
}
