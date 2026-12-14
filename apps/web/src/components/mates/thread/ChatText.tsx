// FILE: ChatText.tsx
// Purpose: A message's text in a SynMate bubble (HoloBot's thread/ChatText.tsx). It renders with
//          Synara's ChatMarkdown, so links, thread:// links, file paths, code blocks, math and the
//          streamed-text cadence behave as in every Synara chat; thread.css sets it in HoloBot's
//          ChatText look (the bubble's size and color, tight paragraphs, soft code and links).
//          A thread link stays on the Mates page: a mate's thread opens that mate, a worker's
//          thread the task pane. In a mate's words, the first mention of another mate by name
//          becomes that mate's face and name (HoloBot's inline mention), which opens its chat.
// Layer: SynMate thread UI
// Exports: ChatText

import type { ProviderMentionReference, ThreadId } from "@synara/contracts";
import { useCallback, useMemo, type ReactNode } from "react";

import { linkAuthoredMateMentions, linkMateMentions } from "~/mates/mateMentions.logic";
import { useMatesStore } from "~/mates/matesStore";

import ChatMarkdown from "../../ChatMarkdown";
import { MateFace } from "../MateFace";
import { mateAccent } from "../kit/mascotTones";
import { useOpenThreadLink } from "./chatLinks";

export function ChatText({
  text,
  tone = "mate",
  threadId,
  streaming = false,
  mentions,
}: {
  readonly text: string;
  /** Whose words: the user's keep exactly what was typed. */
  readonly tone?: "mate" | "user";
  readonly threadId?: ThreadId | null;
  readonly streaming?: boolean;
  readonly mentions?: ReadonlyArray<ProviderMentionReference>;
}) {
  const openThread = useOpenThreadLink();
  const mates = useMatesStore((store) => store.data.mates);
  const others = useMemo(
    () =>
      mates
        .filter((mate) => mate.threadId !== threadId)
        .map((mate) => ({ name: mate.name, threadId: mate.threadId })),
    [mates, threadId],
  );
  const shown = useMemo(
    () =>
      tone === "mate"
        ? linkMateMentions(text, others)
        : linkAuthoredMateMentions(text, mentions ?? [], mates),
    [mates, mentions, others, text, tone],
  );
  const renderThreadLink = useCallback(
    (linked: ThreadId, label: ReactNode): ReactNode => {
      const mate = mates.find((candidate) => candidate.threadId === linked);
      if (!mate) return null;
      return (
        <button
          type="button"
          className="mention"
          style={{ color: mateAccent(mate) }}
          onClick={() => openThread(linked)}
        >
          <MateFace mate={mate} size={16} />
          <span className="mention__name">{label}</span>
        </button>
      );
    },
    [mates, openThread],
  );
  return (
    <ChatMarkdown
      text={shown}
      cwd={undefined}
      threadId={threadId ?? null}
      variant={tone === "user" ? "user" : "assistant"}
      isStreaming={streaming}
      defaultWrapCode
      className=""
      onOpenThread={openThread}
      renderThreadLink={renderThreadLink}
    />
  );
}
