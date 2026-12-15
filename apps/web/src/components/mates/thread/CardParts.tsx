import type { ReactNode } from "react";

import { useNowMs } from "~/hooks/useNowMs";
import { formatRelativeTimeAgo } from "~/lib/relativeTime";

export const CARD_FACE = 22;

export function CardHead({
  faces,
  title,
  sub,
  status,
}: {
  readonly faces: ReactNode;
  readonly title: ReactNode;
  readonly sub?: ReactNode;
  readonly status?: ReactNode;
}) {
  return (
    <div className="card-head">
      <span className="card-head__faces">{faces}</span>
      <span className="card-head__text">
        <span className="card-head__title">{title}</span>
        {sub ? <span className="card-head__sub">{sub}</span> : null}
      </span>
      {status}
    </div>
  );
}

const TIME_TICK_MS = 30_000;

/** "5m ago" for `iso`, kept current while the card shows (null without a time). */
export function useTimeAgo(iso: string | null | undefined): string | null {
  const now = useNowMs(Boolean(iso), TIME_TICK_MS);
  return iso ? formatRelativeTimeAgo(iso, now) : null;
}

/** A mark's shape: done, failed, under way (a ring with a dot), not yet (an empty ring). */
export type MarkShape = "check" | "cross" | "dot" | "ring";
export type MarkTone = "ink" | "good" | "bad" | "attention" | "muted";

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
