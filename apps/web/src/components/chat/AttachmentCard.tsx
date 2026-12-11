// FILE: AttachmentCard.tsx
// Purpose: Shared visual shell for NON-IMAGE composer/transcript attachments —
//   files, pasted text, and other document-like references. Centralizes the icon
//   tile, title/subtitle column, and remove affordance so every non-image
//   attachment reads consistently; each kind supplies its own icon, labels, and
//   optional subtitle/action. Image attachments stay separate: they render a
//   thumbnail (see ComposerImageAttachmentChip), not this shell.
// Layer: Chat composer/transcript presentation
// Exports: AttachmentCard

import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { AttachmentRemoveButton } from "./AttachmentRemoveButton";
import { useTranslation } from "~/i18n";

// One geometry for every non-image attachment above the composer and in the transcript
// (files, pasted text, pull-request context, canvas selections): same height, width, icon
// tile, glyph size, type and remove button, so cards placed side by side never read as
// different kinds of thing. Callers pass only the glyph; the tile sizes it.
const ATTACHMENT_CARD_SHELL_CLASS_NAME = "h-14 w-60 max-w-full gap-2.5 rounded-xl py-2 pl-2";
const ATTACHMENT_CARD_SHELL_WITH_REMOVE_CLASS_NAME = "pr-8";
const ATTACHMENT_CARD_SHELL_WITHOUT_REMOVE_CLASS_NAME = "pr-3";
const ATTACHMENT_CARD_TILE_CLASS_NAME = "size-10 rounded-lg [&>svg]:size-5";

interface AttachmentCardOwnProps {
  /** Leading glyph rendered inside the rounded tile, which sizes a bare icon to 20px. */
  icon: ReactNode;
  /** Primary line — truncated to a single row. */
  title: ReactNode;
  /** Optional secondary line (type label, byte count, inline action). */
  subtitle?: ReactNode;
  onRemove?: (() => void) | undefined;
  /** Accessible label for the remove button, e.g. `Remove invoice.pdf`. */
  removeLabel?: string;
}

// Spreads remaining span props/ref onto the root so the card works as a Base UI
// tooltip trigger (which merges hover/aria props + ref onto the rendered element).
type AttachmentCardProps = AttachmentCardOwnProps &
  Omit<ComponentPropsWithoutRef<"span">, keyof AttachmentCardOwnProps | "title">;

export const AttachmentCard = forwardRef<HTMLSpanElement, AttachmentCardProps>(
  function AttachmentCard(
    { icon, title, subtitle, onRemove, removeLabel, className, ...rest },
    ref,
  ) {
    const { t } = useTranslation();

    return (
      <span
        ref={ref}
        className={cn(
          "group relative inline-flex items-center border border-[color:var(--color-border-light)] bg-[var(--composer-surface)]",
          ATTACHMENT_CARD_SHELL_CLASS_NAME,
          onRemove
            ? ATTACHMENT_CARD_SHELL_WITH_REMOVE_CLASS_NAME
            : ATTACHMENT_CARD_SHELL_WITHOUT_REMOVE_CLASS_NAME,
          className,
        )}
        {...rest}
      >
        <span
          className={cn(
            "flex shrink-0 items-center justify-center bg-[var(--color-background-elevated-secondary)] text-muted-foreground",
            ATTACHMENT_CARD_TILE_CLASS_NAME,
          )}
        >
          {icon}
        </span>
        <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 leading-tight">
          <span className="truncate text-ui-lg font-medium text-foreground">{title}</span>
          {subtitle ? (
            <span className="flex min-w-0 items-center gap-1.5 text-ui-sm font-medium text-muted-foreground">
              {subtitle}
            </span>
          ) : null}
        </span>
        {onRemove ? (
          <AttachmentRemoveButton
            size="md"
            label={removeLabel ?? t("chat:removeAttachment")}
            onRemove={onRemove}
          />
        ) : null}
      </span>
    );
  },
);
