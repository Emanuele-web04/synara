// FILE: ChatText.tsx
// Purpose: A message's text in a SynBot bubble (HoloBot's thread/ChatText.tsx). It renders with
//          Synara's ChatMarkdown, so links, thread:// links, file paths, code blocks, math and the
//          streamed-text cadence behave as in every Synara chat; thread.css sets it in HoloBot's
//          ChatText look (the bubble's size and color, tight paragraphs, soft code and links).
//          A thread link stays on the SynBot page: a bot's thread opens that bot, a worker's
//          thread the task pane. In a bot's words, the first mention of another bot by name
//          becomes that bot's face and name (HoloBot's inline mention), which opens its chat.
// Layer: SynBot thread UI
// Exports: ChatText

import type { ThreadId } from "@synara/contracts";
import { useCallback, useMemo, type ReactNode } from "react";

import { linkBotMentions } from "~/synbot/botMentions.logic";
import { useSynbotStore } from "~/synbot/synbotStore";

import ChatMarkdown from "../../ChatMarkdown";
import { BotFace } from "../BotFace";
import { botAccent } from "../kit/mascotTones";
import { useOpenThreadLink } from "./chatLinks";

export function ChatText({
  text,
  tone = "bot",
  threadId,
  streaming = false,
}: {
  readonly text: string;
  /** Whose words: the user's keep exactly what was typed. */
  readonly tone?: "bot" | "user";
  readonly threadId?: ThreadId | null;
  readonly streaming?: boolean;
}) {
  const openThread = useOpenThreadLink();
  const bots = useSynbotStore((store) => store.data.bots);
  const others = useMemo(
    () =>
      bots
        .filter((bot) => bot.threadId !== threadId)
        .map((bot) => ({ name: bot.name, threadId: bot.threadId })),
    [bots, threadId],
  );
  const shown = useMemo(
    () => (tone === "bot" ? linkBotMentions(text, others) : text),
    [others, text, tone],
  );
  const renderThreadLink = useCallback(
    (linked: ThreadId, label: ReactNode): ReactNode => {
      const bot = bots.find((candidate) => candidate.threadId === linked);
      if (!bot) return null;
      return (
        <button
          type="button"
          className="mention"
          style={{ color: botAccent(bot) }}
          onClick={() => openThread(linked)}
        >
          <BotFace bot={bot} size={16} />
          <span className="mention__name">{label}</span>
        </button>
      );
    },
    [bots, openThread],
  );
  return (
    <ChatMarkdown
      text={shown}
      cwd={undefined}
      threadId={threadId ?? null}
      variant={tone === "user" ? "user" : "assistant"}
      isStreaming={streaming}
      className=""
      onOpenThread={openThread}
      renderThreadLink={renderThreadLink}
    />
  );
}
