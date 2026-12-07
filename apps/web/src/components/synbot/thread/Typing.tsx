// FILE: Typing.tsx
// Purpose: The typing row while a bot answers (HoloBot's thread/Typing.tsx): a bubble of three
//          dots and, under it, what the bot is doing in the words and icon of Synara's own tool
//          rows. In the bot's thread (MessageList) and in a hand-off's exchange (HandoffLine).
// Layer: SynBot thread UI
// Exports: Typing

import type { Bot } from "@synara/contracts";

import { useTranslation } from "~/i18n";
import type { WorkLogEntry } from "~/workLog";

import { BotFace } from "../BotFace";
import {
  renderWorkEntryIcon,
  renderWorkEntrySentence,
  workEntryDisplayParts,
  workEntryLeftIcon,
} from "../../chat/TimelineWorkEntryRow";

/** While the bot answers: a bubble of three dots and, under it, what it is doing, in the words
 * and icon of Synara's own tool rows ("Thinking", with its face, until the first step). */
export function Typing({ bot, step }: { readonly bot: Bot; readonly step: WorkLogEntry | null }) {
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
        <p className="typing__step">
          {step ? (
            renderWorkEntryIcon(workEntryLeftIcon(step), "typing__icon")
          ) : (
            <BotFace bot={bot} size={14} mood="working" />
          )}
          <span className="typing__doing">{parts ? renderWorkEntrySentence(parts) : doing}</span>
        </p>
      </div>
    </div>
  );
}
