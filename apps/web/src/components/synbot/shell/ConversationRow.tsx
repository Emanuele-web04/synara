// FILE: ConversationRow.tsx
// Purpose: The SynBot panel's sidebar row, shared with the Inbox panel: a face, a title
//          (with the computer it is on, when another one, and an optional time), a one-line status
//          ending in a dot (amber while it waits for the user, blue while it works, else Synara's
//          unread dot), and an optional short paragraph under it. Rows hover, select and take
//          focus with Synara's sidebar colors (shell.css). Shared by the SynBot panel's bot rows
//          and the Inbox panel's chat rows.
// Layer: SynBot / Inbox UI (inside a `.hb` scope)
// Exports: ConversationRow

import type { MouseEvent, ReactNode } from "react";

import { useTranslation } from "~/i18n";

import { SidebarUnreadCompletionGlyph } from "../../SidebarStatusTrailingGlyph";
import { Dot, type DotTone } from "../kit/controls";

export function ConversationRow({
  face,
  title,
  host,
  time,
  status,
  detail,
  tone,
  unread,
  selected,
  more,
  onSelect,
  onContextMenu,
}: {
  readonly face: ReactNode;
  readonly title: string;
  /** The computer the row's chat or bot is on, when it is another one. */
  readonly host?: string | undefined;
  /** When it last moved, already formatted ("5m"), at the title's end. */
  readonly time?: string | undefined;
  readonly status: string;
  /** A short paragraph under the status (an Inbox recap), up to three lines. */
  readonly detail?: string | undefined;
  readonly tone: DotTone;
  /** Something new since the user last read the chat (or they marked it unread). */
  readonly unread: boolean;
  readonly selected: boolean;
  readonly more?: ReactNode;
  readonly onSelect: () => void;
  readonly onContextMenu?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`conversation${selected ? " conversation--selected" : ""}${detail ? " conversation--detailed" : ""}`}
      data-unread={unread && tone !== "attention" && tone !== "active" ? "" : undefined}
    >
      <button
        type="button"
        className="conversation__main"
        aria-current={selected || undefined}
        onClick={onSelect}
        onContextMenu={onContextMenu}
      >
        {face}
        <span className="conversation__text">
          <span className="conversation__top">
            <span className="conversation__title">{title}</span>
            {host ? <span className="conversation__host">{host}</span> : null}
            {time ? <span className="conversation__time">{time}</span> : null}
          </span>
          {/* The last word alone; a dot on the right only when the bot is
              working or waiting for you, else Synara's unread dot when it has news. */}
          <span className={`conversation__status conversation__status--${tone}`}>
            <span className="conversation__preview">{status}</span>
            {tone === "attention" || tone === "active" ? (
              <Dot tone={tone} small />
            ) : unread ? (
              <SidebarUnreadCompletionGlyph
                className="conversation__unread"
                label={t("synbot:unread")}
              />
            ) : null}
          </span>
          {detail ? <span className="conversation__detail">{detail}</span> : null}
        </span>
      </button>
      {more}
    </div>
  );
}
