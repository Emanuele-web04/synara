// FILE: CardParts.tsx
// Purpose: The pieces every work card in a bot's thread shares (the task, the report, the
//          merge proof): the head (faces, a title with a quiet line under it, the state chip on
//          the right), the state chip (Synara's shared status pill), the one checklist mark (a
//          task's steps, the proof's checks, a report's outcome), the ring and count of a report's
//          ended hand-offs by its title, and "5m ago" that keeps itself current.
// Layer: SynBot thread UI
// Exports: CardHead, CARD_FACE, StatusChip, StatusMark, MarkShape, MarkTone, ProgressCount,
//          useTimeAgo

import type { ReactNode } from "react";

import { useNowMs } from "~/hooks/useNowMs";
import { useTranslation } from "~/i18n";
import { formatRelativeTimeAgo } from "~/lib/relativeTime";

import { StatusChip as SharedStatusChip } from "../../ui/status-chip";
import type { Tone } from "../kit/controls";
import type { HandoffProgress } from "./handoffProgress";

/** The faces' size in a card's head and folded line. */
export const CARD_FACE = 22;

/** Faces (or one face), the title (with how far its work has come, `progress`, beside it) and a
 * quiet line under it, the state chip on the right. */
export function CardHead({
  faces,
  title,
  progress,
  sub,
  status,
}: {
  readonly faces: ReactNode;
  readonly title: ReactNode;
  readonly progress?: ReactNode;
  readonly sub?: ReactNode;
  readonly status?: ReactNode;
}) {
  return (
    <div className="card-head">
      <span className="card-head__faces">{faces}</span>
      <span className="card-head__text">
        {progress ? (
          <span className="card-head__line">
            <span className="card-head__title">{title}</span>
            {progress}
          </span>
        ) : (
          <span className="card-head__title">{title}</span>
        )}
        {sub ? <span className="card-head__sub">{sub}</span> : null}
      </span>
      {status}
    </div>
  );
}

/** Each tone in the colors of Synara's own Tasks pills (TaskGlyphs' STATUS_TONE), except
 * running work: the kit's blue, as the sidebar's working dot, not the theme accent. */
const STATUS_PILL: Record<Tone, string> = {
  muted: "bg-muted text-muted-foreground",
  active: "bg-[var(--hb-tone-active-fill)] text-[var(--hb-tone-active-text)]",
  attention: "bg-warning/14 text-warning",
  good: "bg-success/12 text-success",
  bad: "bg-status-failure/12 text-status-failure",
};

/** Where a card's work stands, as Synara's shared status pill: a dot and the state, the dot
 * pulsing while the work runs; a touch roomier than the shared one, like the kit's chips. */
export function StatusChip({ tone, label }: { readonly tone: Tone; readonly label: string }) {
  return (
    <SharedStatusChip
      variant="pill"
      pulse={tone === "active"}
      className={`h-6 px-2.5 ${STATUS_PILL[tone]}`}
    >
      {label}
    </SharedStatusChip>
  );
}

/** The relative times on the cards move on once a minute (half a minute keeps "now" honest). */
const TIME_TICK_MS = 30_000;

/** "5m ago" for `iso`, kept current while the card shows (null without a time). */
export function useTimeAgo(iso: string | null | undefined): string | null {
  const now = useNowMs(Boolean(iso), TIME_TICK_MS);
  return iso ? formatRelativeTimeAgo(iso, now) : null;
}

/** A mark's shape: done, failed, under way (a ring with a dot), not yet (an empty ring). */
export type MarkShape = "check" | "cross" | "dot" | "ring";
/** Its color: the text's ink, or a tone's. */
export type MarkTone = "ink" | "good" | "bad" | "attention" | "muted";

/** The one checklist mark every card uses: a task's steps, the proof's checks, a report's end. */
export function StatusMark({
  shape,
  tone = "ink",
}: {
  readonly shape: MarkShape;
  readonly tone?: MarkTone;
}) {
  return (
    <svg
      className={`status-mark status-mark--${tone}`}
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      {shape === "check" || shape === "cross" ? (
        <>
          <circle cx="12" cy="12" r="11" className="status-mark__fill" />
          <path
            d={shape === "check" ? "m7.5 12 3 3 6-6.5" : "m8.5 8.5 7 7m0-7-7 7"}
            fill="none"
            className="status-mark__on"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : shape === "dot" ? (
        <>
          <circle
            cx="12"
            cy="12"
            r="10"
            fill="none"
            className="status-mark__ring"
            strokeWidth="2"
          />
          <circle cx="12" cy="12" r="4" className="status-mark__fill" />
        </>
      ) : (
        <circle cx="12" cy="12" r="10" fill="none" className="status-mark__ring" strokeWidth="2" />
      )}
    </svg>
  );
}

/** The ring's radius in its 16-unit box. */
const RING_RADIUS = 6;

/** "3/5" and a ring filled as far: how many of a report's hand-offs ended, in the active blue
 * while any runs, then good (or bad when one failed). */
export function ProgressCount({ progress }: { readonly progress: HandoffProgress }) {
  const { t } = useTranslation();
  const { done, total, tone } = progress;
  return (
    <span
      className={`progress-count progress-count--${tone}`}
      role="img"
      aria-label={t("synbot:reportProgressLabel", { done, total })}
    >
      <svg className="progress-count__ring" width="14" height="14" viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r={RING_RADIUS} className="progress-count__track" />
        {done > 0 ? (
          <circle
            cx="8"
            cy="8"
            r={RING_RADIUS}
            pathLength={1}
            strokeDasharray={`${done / total} 1`}
            className="progress-count__arc"
          />
        ) : null}
      </svg>
      <span aria-hidden>{t("synbot:reportProgress", { done, total })}</span>
    </span>
  );
}
