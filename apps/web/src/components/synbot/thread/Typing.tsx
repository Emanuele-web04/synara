// FILE: Typing.tsx
// Purpose: The typing row while a bot answers (HoloBot's thread/Typing.tsx): a bubble of three
//          rising dots and, under it, small, the bot's face at work and one step in plain words
//          ("Checking the changes", stepWords.ts) under the main chat's shimmer; "Thinking" until
//          the first step. No clock. In the bot's thread (MessageList) and in a hand-off's
//          exchange (HandoffLine).
// Layer: SynBot thread UI
// Exports: Typing

import type { Bot } from "@synara/contracts";

import { useTranslation } from "~/i18n";
import { syncAnimationsToTimelineOrigin } from "~/lib/animationTimelineSync";
import { cn } from "~/lib/utils";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";

import { BotFace } from "../BotFace";

/** While the bot answers: a bubble of three dots and, under it, its face and what it is doing,
 * shimmering as the main chat's working line does. */
export function Typing({
  bot,
  step,
}: {
  readonly bot: Bot;
  /** What it is doing, in plain words; null until its first step. */
  readonly step: string | null;
}) {
  const { t } = useTranslation();
  const doing = step ?? t("synbot:thinking");
  return (
    <div className="row row--group row--bot typing" role="status" aria-label={doing}>
      <div className="typing__body">
        <div className="typing__bubble" aria-hidden>
          <span className="typing__dot" />
          <span className="typing__dot" />
          <span className="typing__dot" />
        </div>
        <p className={cn("typing__step", MUTED_LABEL_TEXT_CLASS_NAME)}>
          <BotFace bot={bot} size={14} mood="working" />
          {/* The main chat's working line: one shimmer, in step with every other status
              animation. */}
          <span ref={syncAnimationsToTimelineOrigin} className="typing__label shimmer-group">
            <span className="typing__doing">{doing}</span>
          </span>
        </p>
      </div>
    </div>
  );
}
