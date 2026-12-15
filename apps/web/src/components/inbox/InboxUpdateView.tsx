// FILE: InboxUpdateView.tsx
// Purpose: An agent's Inbox update in its stream item: the status its kind gives the item
//          (the item's head shows the update's headline), and the body: the summary with
//          images, videos, files and links (the chat's own Markdown renderer), its component
//          blocks (the chat's own visuals, interactive), and one-click replies that send the
//          chosen message into the agent's chat.
// Layer: Inbox UI
// Exports: InboxUpdateBody, INBOX_UPDATE_STATUS

import type { InboxUpdateKind, ThreadId } from "@synara/contracts";
import { useState } from "react";

import { replyToChat } from "~/chatRecaps/chatRecapsStore";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useTranslation } from "~/i18n";
import ChatMarkdown from "../ChatMarkdown";
import { InlineVisualSpecBlocks } from "../chat/InlineVisualBlocks";
import type { TaskMetaTone, TaskStatusKind } from "../tasks/tasks.logic";
import { inboxUpdateMarkdown, type InboxUpdateEntry } from "./inboxUpdate.logic";

// The Tasks status language: a decision waits like an approval, a review is ready like a
// finished task, blocked reads as a failure, and news is quiet.
export const INBOX_UPDATE_STATUS: Record<
  InboxUpdateKind,
  { readonly labelKey: string; readonly glyph: TaskStatusKind; readonly tone: TaskMetaTone }
> = {
  decision: { labelKey: "workspace:inboxUpdate_kind_decision", glyph: "needs", tone: "attention" },
  review: { labelKey: "workspace:inboxUpdate_kind_review", glyph: "review", tone: "review" },
  blocked: { labelKey: "workspace:inboxUpdate_kind_blocked", glyph: "stopped", tone: "failure" },
  fyi: { labelKey: "workspace:inboxUpdate_kind_fyi", glyph: "done", tone: "muted" },
};

export function InboxUpdateBody({
  threadId,
  entry,
  cwd,
  onReplied,
}: {
  threadId: ThreadId;
  entry: InboxUpdateEntry;
  /** Relative links and file paths in the update resolve against the agent's workspace. */
  cwd: string | undefined;
  /** Called with the reply's label once it was sent. */
  onReplied: (label: string) => void;
}) {
  const { t } = useTranslation();
  const { update } = entry;
  const [sending, setSending] = useState(false);
  const send = (message: string, label: string) => {
    setSending(true);
    // A chat still working queues the reply after its turn, as its composer would.
    void replyToChat(threadId, message)
      .then(() => onReplied(label))
      .catch((cause: unknown) =>
        toastManager.add({
          type: "error",
          title: t("workspace:inboxChat_sendFailed"),
          description: cause instanceof Error ? cause.message : undefined,
        }),
      )
      .finally(() => setSending(false));
  };
  const markdown = inboxUpdateMarkdown(update);
  return (
    <div data-inbox-update={entry.id} className="flex min-w-0 flex-col gap-3">
      {markdown ? <ChatMarkdown text={markdown} cwd={cwd} threadId={threadId} /> : null}
      {update.blocks ? (
        <InlineVisualSpecBlocks
          blocks={update.blocks}
          title={update.title}
          stateKey={entry.id}
          actions={{ cwd, onSendChoice: (message) => send(message, message) }}
        />
      ) : null}
      {update.actions ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {update.actions.map((action) => (
            <Button
              key={action.label}
              size="xs"
              variant={action.primary ? "default" : "outline"}
              disabled={sending}
              onClick={() => send(action.message, action.label)}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
