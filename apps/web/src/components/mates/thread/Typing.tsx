// FILE: Typing.tsx
// Purpose: The typing row while a mate answers (HoloBot's thread/Typing.tsx): a bubble of three
//          rising dots and, under it, small, the mate's face at work and one step in plain words
//          ("Checking the changes", stepWords.ts) under the main chat's shimmer. Brief general
//          wording bridges gaps between real steps. In the mate's thread and in a hand-off's
//          exchange (HandoffLine).
//          The Inbox chat shows a chat still working with its own face and words.
// Layer: SynMate thread UI
// Exports: Typing

import type { Mate } from "@synara/contracts";
import { useEffect, useState, type ReactNode } from "react";

import { useTranslation } from "~/i18n";
import { syncAnimationsToTimelineOrigin } from "~/lib/animationTimelineSync";
import { cn } from "~/lib/utils";
import type { MateStepActivity } from "~/mates/mateThread.logic";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";

import { LiveElapsedTimer } from "../../chat/LiveElapsedTimer";
import { MateFace } from "../MateFace";

// Only this row needs to advance while the provider is quiet. Do not tick the transcript,
// invent tool calls, or keep cycling once we have reached the last general label.
function useMateNarration(
  step: string | null,
  activity: MateStepActivity | undefined,
  enabled: boolean,
  continuing: boolean,
) {
  const { t } = useTranslation();
  const status = activity?.status;
  const key = !enabled
    ? null
    : activity
      ? `${activity.id}:${status}`
      : continuing
        ? "continuing"
        : (step ?? "start");
  const [phase, setPhase] = useState<{ key: string; index: number; elapsedFrom?: string } | null>(
    null,
  );
  useEffect(() => {
    if (key === null) return;
    const startedAt = new Date().toISOString();
    const delays =
      status === "completed"
        ? [1250, 3600]
        : status === "failed"
          ? [1800]
          : status
            ? []
            : continuing
              ? [350]
              : [1300, 3500];
    const timers = delays.map((delay, index) =>
      window.setTimeout(() => setPhase({ key, index: index + 1 }), delay),
    );
    timers.push(
      window.setTimeout(
        () => setPhase({ key, index: delays.length, elapsedFrom: startedAt }),
        6000,
      ),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [key, status, continuing]);
  const index = phase?.key === key ? phase.index : 0;
  const elapsedFrom = phase?.key === key ? phase.elapsedFrom : undefined;
  const label = narrationLabel(t, enabled, activity, step, continuing, index);
  const progress = activity?.progress;
  const hasProgress =
    status === "running" && progress !== undefined && progress > 0 && progress <= 1;
  return {
    narration: label && hasProgress ? `${label} · ${Math.round(progress * 100)}%` : label,
    elapsedFrom: hasProgress ? undefined : elapsedFrom,
  };
}

function narrationLabel(
  t: ReturnType<typeof useTranslation>["t"],
  enabled: boolean,
  activity: MateStepActivity | undefined,
  step: string | null,
  continuing: boolean,
  index: number,
) {
  const status = activity?.status;
  if (!enabled) return t("mates:thinking");
  if (status === "failed") return index ? t("mates:preparingReply") : t("mates:checkingIssue");
  if (status === "cancelled") return t("mates:preparingReply");
  if (status === "completed" && index > 0) {
    return index === 1 ? t("mates:reviewingResult") : t("mates:preparingReply");
  }
  if (step) return step;
  // Give the turn a moment to settle after a reply. New tools still show immediately.
  if (continuing) return index === 0 ? null : t("mates:workingOnRequest");
  if (index === 0) return t("mates:readingMessage");
  if (index === 1) return t("mates:reviewingContext");
  return t("mates:workingOnRequest");
}

/** While the mate answers: a bubble of three dots and, under it, its face and what it is doing,
 * shimmering as the main chat's working line does. Without a mate, `face` and `label` say who is
 * working and what (the Inbox chat's running chats). */
export function Typing({
  mate,
  step,
  activity,
  continuing = false,
  face,
  label,
}: {
  readonly mate?: Mate | undefined;
  /** What it is doing, in plain words; null until its first step. */
  readonly step: string | null;
  readonly activity?: MateStepActivity | undefined;
  readonly continuing?: boolean | undefined;
  readonly face?: ReactNode;
  readonly label?: ReactNode;
}) {
  const { narration, elapsedFrom } = useMateNarration(
    step,
    activity,
    !!mate && label == null,
    continuing,
  );
  const doing = label == null && mate ? narration : (step ?? label ?? narration);
  if (doing == null) return null;
  return (
    <div
      className="row row--group row--mate typing"
      role="status"
      aria-label={typeof doing === "string" ? doing : undefined}
    >
      <div className="typing__body">
        <div className="typing__bubble" aria-hidden>
          <span className="typing__dot" />
          <span className="typing__dot" />
          <span className="typing__dot" />
        </div>
        <p className={cn("typing__step", MUTED_LABEL_TEXT_CLASS_NAME)}>
          {face ?? <MateFace mate={mate} size={14} mood="working" />}
          {/* The main chat's working line: one shimmer, in step with every other status
              animation. */}
          <span ref={syncAnimationsToTimelineOrigin} className="typing__label shimmer-group">
            <span className="typing__doing">
              {doing}
              {elapsedFrom && (
                <span aria-hidden="true">
                  {" "}
                  · <LiveElapsedTimer startedAt={elapsedFrom} />
                </span>
              )}
            </span>
          </span>
        </p>
      </div>
    </div>
  );
}
