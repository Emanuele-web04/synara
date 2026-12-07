// FILE: Typing.tsx
// Purpose: The typing row while a bot answers (HoloBot's thread/Typing.tsx): a bubble of three
//          dots and, under it, what the bot is doing in the words and icon of Synara's own tool
//          rows, with the main chat's "Thinking" shimmer and its live elapsed clock. In the
//          bot's thread (MessageList) and in a hand-off's exchange (HandoffLine).
// Layer: SynBot thread UI
// Exports: Typing

import type { Bot } from "@synara/contracts";

import { useTranslation } from "~/i18n";
import { syncAnimationsToTimelineOrigin } from "~/lib/animationTimelineSync";
import { cn } from "~/lib/utils";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";
import type { WorkLogEntry } from "~/workLog";

import { BotFace } from "../BotFace";
import { LiveElapsedTimer } from "../../chat/LiveElapsedTimer";
import {
  renderWorkEntryIcon,
  renderWorkEntrySentence,
  workEntryDisplayParts,
  workEntryLeftIcon,
} from "../../chat/TimelineWorkEntryRow";

/** While the bot answers: a bubble of three dots and, under it, what it is doing, in the words
 * and icon of Synara's own tool rows ("Thinking", with its face, until the first step),
 * shimmering as the main chat's working line does, and how long the turn has run. */
export function Typing({
  bot,
  step,
  startedAt,
}: {
  readonly bot: Bot;
  readonly step: WorkLogEntry | null;
  /** When the running turn started: the clock after the label (none while unknown). */
  readonly startedAt?: string | null;
}) {
  const { t } = useTranslation();
  const parts = step ? workEntryDisplayParts(step) : null;
  const doing = parts?.displayText ?? t("synbot:thinking");
  return (
    <div className="row row--group row--bot typing" role="status" aria-label={doing}>
      <div className="typing__body">
        <div className="typing__bubble" aria-hidden>
          <span className="typing__dot" />
          <span className="typing__dot" />
          <span className="typing__dot" />
        </div>
        <p className={cn("typing__step", MUTED_LABEL_TEXT_CLASS_NAME)}>
          {/* The main chat's working line: one shimmer over the icon and the words, in step
              with every other status animation. */}
          <span ref={syncAnimationsToTimelineOrigin} className="typing__label shimmer-group">
            {step ? (
              renderWorkEntryIcon(workEntryLeftIcon(step), "typing__icon")
            ) : (
              <BotFace bot={bot} size={14} mood="working" />
            )}
            <span className="typing__doing">{parts ? renderWorkEntrySentence(parts) : doing}</span>
          </span>
          {startedAt ? (
            <span className="typing__elapsed" aria-hidden>
              <LiveElapsedTimer startedAt={startedAt} />
            </span>
          ) : null}
        </p>
      </div>
    </div>
  );
}
