// FILE: ComposerReplyNote.tsx
// Purpose: Above the composer while the next message replies to one (a mate chat's Reply):
//          "Replying to <who>" over the quoted message's first line, with a bar in the
//          replied-to side's color and × to drop the reply. ChatView sends the quote with the
//          words (replyQuote.ts).
// Layer: Chat composer UI
// Exports: ComposerReplyNote, ComposerReply

import { useTranslation } from "~/i18n";
import { XIcon } from "~/lib/icons";

/** The message the next send replies to. */
export interface ComposerReply {
  /** Who wrote it ("You", the mate's name). */
  readonly who: string;
  /** Its words, as the reply quotes them. */
  readonly quote: string;
  /** The bar's color (the mate's accent); the muted ink when absent. */
  readonly tint?: string | null;
  /** Drops the reply (×, Escape, or once the message is sent). */
  readonly onClear: () => void;
}

export function ComposerReplyNote({ reply }: { readonly reply: ComposerReply }) {
  const { t } = useTranslation();
  const line = reply.quote.split("\n").find((part) => part.trim()) ?? reply.quote;
  return (
    <div
      className="flex min-w-0 items-center gap-2.5 rounded-xl bg-[color-mix(in_srgb,var(--foreground)_5%,transparent)] py-1.5 pr-1.5 pl-3"
      data-composer-reply=""
    >
      <span
        aria-hidden
        className="h-7 w-0.5 shrink-0 rounded-full"
        style={{ background: reply.tint ?? "var(--muted-foreground)" }}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui-xs font-medium text-muted-foreground">
          {t("chat:replyingTo", { name: reply.who })}
        </span>
        <span className="truncate text-ui-sm text-foreground">{line}</span>
      </span>
      <button
        type="button"
        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-[color-mix(in_srgb,var(--foreground)_8%,transparent)] hover:text-foreground"
        aria-label={t("chat:cancelReply")}
        title={t("chat:cancelReply")}
        onClick={reply.onClear}
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}
