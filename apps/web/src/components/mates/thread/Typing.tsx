// FILE: Typing.tsx
// Purpose: The typing row while a mate answers (HoloBot's thread/Typing.tsx): a bubble of three
//          rising dots and, under it, small, the mate's face at work and one step in plain words
//          ("Checking the changes", stepWords.ts) under the main chat's shimmer; "Thinking" until
//          the first step. No clock. In the mate's thread (MessageList) and in a hand-off's
//          exchange (HandoffLine).
//          The Inbox chat shows a chat still working with its own face and words.
// Layer: SynMate thread UI
// Exports: Typing

import type { Mate } from "@synara/contracts";
import type { ReactNode } from "react";

import { useTranslation } from "~/i18n";
import { syncAnimationsToTimelineOrigin } from "~/lib/animationTimelineSync";
import { cn } from "~/lib/utils";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";

import { MateFace } from "../MateFace";

/** While the mate answers: a bubble of three dots and, under it, its face and what it is doing,
 * shimmering as the main chat's working line does. Without a mate, `face` and `label` say who is
 * working and what (the Inbox chat's running chats). */
export function Typing({
  mate,
  step,
  face,
  label,
}: {
  readonly mate?: Mate | undefined;
  /** What it is doing, in plain words; null until its first step. */
  readonly step: string | null;
  readonly face?: ReactNode;
  readonly label?: ReactNode;
}) {
  const { t } = useTranslation();
  const doing = step ?? (typeof label === "string" ? label : t("mates:thinking"));
  return (
    <div className="row row--group row--mate typing" role="status" aria-label={doing}>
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
            <span className="typing__doing">{step ?? label ?? doing}</span>
          </span>
        </p>
      </div>
    </div>
  );
}
