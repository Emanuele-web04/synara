// FILE: ThreadFolds.tsx
// Purpose: The two quiet folds of a bot's thread. A finished turn's steps: one muted line before
//          its reply, "Worked for 29s · 5 steps", that opens the steps as the main chat draws
//          them (TimelineWorkEntryRow, compact), its failed steps in view while folded
//          (turnFolds.ts). A run of hand-off lines: one muted marker, "3 messages with [faces]
//          2 bots", that opens the lines themselves, each still opening its exchange
//          (handoffGroups.ts). Both open and close with the shared disclosure motion; the
//          transcript holds the clicked trigger in place while they move.
// Layer: SynBot thread UI
// Exports: TurnFoldRow, HandoffGroup

import type { ThreadId } from "@synara/contracts";
import { useState, type ReactNode } from "react";

import { useAppSettings } from "~/appSettings";
import { useTranslation } from "~/i18n";
import { getAppTypographyScale } from "~/lib/appTypography";
import { disclosureContentClassName } from "~/lib/disclosureMotion";
import { cn } from "~/lib/utils";
import { botById } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";
import type { WorkLogEntry } from "~/workLog";

import { BotFace } from "../BotFace";
import { WORK_ROW_STACK_CLASS_NAME } from "../../chat/chatTypography";
import type { ExpandedImagePreview } from "../../chat/ExpandedImagePreview";
import { formatTurnHeaderLabel } from "../../chat/MessagesTimeline.logic";
import { TimelineWorkEntryRow } from "../../chat/TimelineWorkEntryRow";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../ui/collapsible";
import { DisclosureChevron } from "../../ui/DisclosureChevron";
import type { TurnFold } from "./turnFolds";

/** The marker shows at most this many faces. */
const MAX_FACES = 3;
const FACE_PX = 16;

/** Steps as the main chat draws a folded turn's: compact, muted prose. */
function Steps({
  entries,
  threadId,
  onExpandImage,
  className,
}: {
  readonly entries: readonly WorkLogEntry[];
  readonly threadId: ThreadId;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly className?: string;
}) {
  const { settings } = useAppSettings();
  const scale = getAppTypographyScale(settings.chatFontSizePx);
  return (
    <div className={cn(WORK_ROW_STACK_CLASS_NAME, "turn-fold__steps", className)}>
      {entries.map((entry) => (
        <TimelineWorkEntryRow
          key={entry.id}
          workEntry={entry}
          chatMetaFontSizePx={scale.chatMetaPx}
          textFontSizePx={scale.chatPx}
          density="compact"
          mutedProse
          markdownCwd={undefined}
          threadId={threadId}
          onImageExpand={onExpandImage}
          timestampFormat={settings.timestampFormat}
        />
      ))}
    </div>
  );
}

/** A finished turn's steps, folded into one line before its reply. */
export function TurnFoldRow({
  fold,
  threadId,
  onExpandImage,
}: {
  readonly fold: TurnFold;
  readonly threadId: ThreadId;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const steps = t("synbot:foldSteps", { count: fold.steps.length });
  // "Worked for 29s" (or how it was stopped); no clock known, the steps alone.
  const worked =
    fold.header.outcome === "completed" && !fold.header.elapsed
      ? null
      : formatTurnHeaderLabel(fold.header, t);
  return (
    <div className="row row--group row--bot turn-fold">
      <Collapsible open={open} onOpenChange={setOpen} className="turn-fold__body">
        <CollapsibleTrigger
          className={cn("turn-fold__trigger text-ui-sm", MUTED_LABEL_TEXT_CLASS_NAME)}
        >
          <span className="turn-fold__label">
            {worked ? t("synbot:foldWorked", { worked, steps }) : steps}
          </span>
          <DisclosureChevron open={open} className="turn-fold__chevron" />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className={disclosureContentClassName(open)}>
            <Steps entries={fold.steps} threadId={threadId} onExpandImage={onExpandImage} />
          </div>
        </CollapsiblePanel>
        {/* Fold success, show trouble: a failed step stays in view while the rest is folded. */}
        {!open && fold.trouble.length > 0 ? (
          <Steps entries={fold.trouble} threadId={threadId} onExpandImage={onExpandImage} />
        ) : null}
      </Collapsible>
    </div>
  );
}

/** A run of hand-off lines, folded into one muted marker that opens them. */
export function HandoffGroup({
  count,
  botIds,
  children,
}: {
  /** How many lines it holds. */
  readonly count: number;
  /** The other bots of its hand-offs, each once (null: a removed bot). */
  readonly botIds: readonly (string | null)[];
  /** The lines, drawn as they are when it opens. */
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const data = useSynbotStore((store) => store.data);
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="handoff-group">
      <div className="handoff">
        <CollapsibleTrigger className="from-line handoff-group__marker">
          <span>{t("synbot:handoffGroupMessages", { count })}</span>
          <span className="handoff-group__faces" aria-hidden>
            {botIds.slice(0, MAX_FACES).map((id) => (
              // Each bot once, so one removed bot at most.
              <span key={id ?? "removed"} className="handoff-group__face">
                <BotFace bot={botById(data, id)} size={FACE_PX} still />
              </span>
            ))}
          </span>
          <span className="from-line__name">
            {/* One bot: its name; more: how many. */}
            {botIds.length === 1
              ? (botById(data, botIds[0])?.name ?? t("synbot:removedBot"))
              : t("synbot:handoffGroupBots", { count: botIds.length })}
          </span>
          <DisclosureChevron open={open} className="turn-fold__chevron" />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        <div className={disclosureContentClassName(open)}>{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
