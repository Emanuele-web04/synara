// FILE: BotBubble.tsx
// Purpose: A bot's words in a bubble: the chat's own bubble (the user's, in the bot's grey), with
//          its padding and corners: a capsule on one line, squircle corners once it wraps. A bot's
//          reply is never clamped.
// Layer: SynBot thread UI
// Exports: BotBubble

import type { ThreadId } from "@synara/contracts";

import { useAppSettings } from "~/appSettings";
import { getAppTypographyScale } from "~/lib/appTypography";

import { CHAT_BUBBLE_CHROME_CLASS_NAME } from "../../chat/chatTypography";
import { UserMessageCollapsibleText } from "../../chat/UserMessageCollapsibleText";
import { ChatText } from "./ChatText";

const NO_TOGGLE = () => {};

export function BotBubble({
  text,
  threadId = null,
  streaming = false,
}: {
  readonly text: string;
  readonly threadId?: ThreadId | null;
  readonly streaming?: boolean;
}) {
  const { settings } = useAppSettings();
  // thread.css sets the bubble's text at the chat size on the bubbles' compact leading.
  const lineHeightPx = getAppTypographyScale(settings.chatFontSizePx).chatPx * 1.38;
  return (
    <UserMessageCollapsibleText
      bubble={{ className: `bubble bubble--bot ${CHAT_BUBBLE_CHROME_CLASS_NAME}` }}
      collapsible={false}
      text={text}
      expanded
      lineHeightPx={lineHeightPx}
      onToggle={NO_TOGGLE}
    >
      <ChatText text={text} threadId={threadId} streaming={streaming} />
    </UserMessageCollapsibleText>
  );
}
