// FILE: ComposerPredictionGhost.tsx
// Purpose: The composer prediction's ghost text: the dimmed suggestion followed by the Tab key
//          chip, wrapping in the editor's grid cell so the composer grows with the full suggestion.
// Layer: Composer UI
// Exports: ComposerPredictionGhost

import { COMPOSER_PREDICTION_ACCEPT_KEY_LABEL } from "~/lib/composerPrediction";
import { cn } from "~/lib/utils";
import {
  COMPOSER_EDITOR_TYPOGRAPHY_CLASS_NAME,
  COMPOSER_PLACEHOLDER_TEXT_CLASS_NAME,
} from "./chat/composerPickerStyles";
import { ShortcutKbd } from "./ui/kbd";

export function ComposerPredictionGhost({
  suggestion,
  className,
}: {
  suggestion: string;
  className?: string | undefined;
}) {
  const tailStart = Math.max(0, suggestion.search(/\S+\s*$/u));

  return (
    <div
      dir="auto"
      className={cn(
        "pointer-events-none min-w-0 wrap-anywhere",
        COMPOSER_EDITOR_TYPOGRAPHY_CLASS_NAME,
        className,
      )}
      data-testid="composer-prediction"
    >
      {/* The text and chip alone, so the single-row layout can measure their natural width. */}
      <span className={COMPOSER_PLACEHOLDER_TEXT_CLASS_NAME} data-prediction-line="">
        {suggestion.slice(0, tailStart)}
        <span className="inline-flex max-w-full items-end align-top">
          <span className="min-w-0" data-prediction-tail="">
            {suggestion.slice(tailStart)}
          </span>
          <span className="ms-1.5 inline-flex h-[1lh] shrink-0 items-center">
            <ShortcutKbd
              dir="ltr"
              shortcutLabel={COMPOSER_PREDICTION_ACCEPT_KEY_LABEL}
              className="max-h-full"
            />
          </span>
        </span>
      </span>
    </div>
  );
}
