// FILE: TranscriptSelectionAction.tsx
// Purpose: Renders the floating toolbar for assistant transcript selections.
// Layer: Chat transcript interaction UI

import { cn } from "~/lib/utils";
import { ELEVATED_HOVER_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import { TRANSCRIPT_SELECTION_ACTION_WIDTH_PX } from "./chatSelectionActions";
import { useTranslation } from "~/i18n";

interface TranscriptSelectionActionProps {
  left: number;
  top: number;
  placement: "top" | "bottom";
  onAddToChat: () => void;
  onReply?: (() => void) | undefined;
  onAddToSide?: (() => void) | undefined;
  onAddToNewChat?: (() => void) | undefined;
  sideDisabled?: boolean | undefined;
  disabled?: boolean | undefined;
}

function TranscriptSelectionToolbarButton({
  label,
  onClick,
  disabled,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean | undefined;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      className={cn(
        "pointer-events-auto inline-flex h-7 flex-none items-center justify-center whitespace-nowrap px-2.5 text-ui leading-snug text-[var(--color-text-foreground)] outline-none focus-visible:bg-[var(--color-background-elevated-secondary)] disabled:pointer-events-none disabled:opacity-40",
        ELEVATED_HOVER_SURFACE_CLASS_NAME,
      )}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
    >
      <span>{label}</span>
    </button>
  );
}

export function TranscriptSelectionAction(props: TranscriptSelectionActionProps) {
  const { t } = useTranslation();

  return (
    <div
      data-transcript-selection-action="true"
      className="pointer-events-none fixed z-50 flex justify-center"
      style={{ left: props.left, top: props.top, width: TRANSCRIPT_SELECTION_ACTION_WIDTH_PX }}
      role="toolbar"
      aria-label={t("chat:transcriptSelection_selectionActions")}
    >
      {/* Sized to its labels and centered in the layout's slot, so labels never clip
          regardless of font size or which actions are present. */}
      <div className="pointer-events-auto inline-flex w-max max-w-[calc(100vw-16px)] shrink-0 items-center divide-x divide-[var(--color-border)] overflow-hidden rounded-lg border border-[color:var(--color-border)] bg-[var(--color-background-elevated-primary-opaque)] shadow-md">
        {props.onReply ? (
          <TranscriptSelectionToolbarButton
            label={t("chat:replyWithQuote")}
            onClick={props.onReply}
            disabled={props.disabled}
          />
        ) : null}
        <TranscriptSelectionToolbarButton
          label={t("chat:addToChat")}
          onClick={props.onAddToChat}
          disabled={props.disabled}
        />
        {props.onAddToSide ? (
          <TranscriptSelectionToolbarButton
            label={t("chat:addToSide")}
            onClick={props.onAddToSide}
            disabled={props.disabled || props.sideDisabled}
          />
        ) : null}
        {props.onAddToNewChat ? (
          <TranscriptSelectionToolbarButton
            label={t("chat:addToNewChat")}
            onClick={props.onAddToNewChat}
            disabled={props.disabled}
          />
        ) : null}
      </div>
    </div>
  );
}
