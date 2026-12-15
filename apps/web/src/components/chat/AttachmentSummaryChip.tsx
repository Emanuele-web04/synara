import { type ComponentType, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { COMPOSER_ATTACHMENT_CHIP_CLASS_NAME } from "../composerInlineChip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AttachmentRemoveButton } from "./AttachmentRemoveButton";

interface AttachmentSummaryChipProps {
  icon: ComponentType<{ className?: string }>;
  label: string;
  removeLabel: string;
  onRemove?: (() => void) | undefined;
  tooltip: ReactNode;
}

export function AttachmentSummaryChip({
  icon: Icon,
  label,
  removeLabel,
  onRemove,
  tooltip,
}: AttachmentSummaryChipProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "group relative",
              COMPOSER_ATTACHMENT_CHIP_CLASS_NAME,
              onRemove && "pr-6",
            )}
          >
            <span className="inline-flex h-6 min-w-0 items-center gap-1 rounded-full pl-2 pr-1.5">
              <Icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{label}</span>
            </span>
            {onRemove ? (
              <AttachmentRemoveButton
                size="md"
                tone="ghost"
                placement="center-right"
                label={removeLabel}
                onRemove={onRemove}
              />
            ) : null}
          </span>
        }
      />
      <TooltipPopup side="top" className="max-w-96 whitespace-pre-wrap leading-tight">
        <div className="space-y-2">{tooltip}</div>
      </TooltipPopup>
    </Tooltip>
  );
}
