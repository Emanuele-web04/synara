// FILE: ComposerEffortSliderCard.tsx
// Purpose: Slider-style effort control for the composer model picker's footer (fast toggle,
//   effort label, reset, and a stepped slider).
// Layer: Chat composer presentation
// Depends on: the same resolved levels and commit path as the trigger bars.

import type { ProviderModelDescriptor } from "@synara/contracts";

import { ResetIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { Slider } from "../ui/slider";
import type { FastModeNotice } from "~/lib/fastModeState";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  resolveComposerTraitStatusLabel,
  supportsComposerFastModeControl,
  type ComposerTraitSelection,
} from "./composerTraits";
import { FastModeToggle } from "./TraitsPicker";
import { ComposerUltrafastMenu } from "./ComposerUltrafastMenu";
import { useEffortWheelStep } from "./useEffortWheelStep";
import { useTranslation } from "~/i18n";

type ComposerEffortSliderCardProps = {
  selection: ComposerTraitSelection;
  runtimeModel: ProviderModelDescriptor | undefined;
  fastModeNotice?: FastModeNotice | null | undefined;
  onChange: (patch: Record<string, unknown>) => void;
  onEffortChange: (value: string, resetSpeed?: boolean) => void;
};

const CARD_ICON_BUTTON_CLASS_NAME =
  "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[color-mix(in_srgb,var(--foreground)_6%,transparent)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--color-border-focus)]/60 disabled:pointer-events-none disabled:opacity-35";

export function ComposerEffortSliderCard(props: ComposerEffortSliderCardProps) {
  const { t } = useTranslation();
  const { selection, onChange: commitTrait } = props;
  const { defaultEffort, effort, fastModeEnabled, ultrathinkPromptControlled, reasoningControl } =
    selection;
  const { levels, ladder } = reasoningControl;
  const supportsFastMode = supportsComposerFastModeControl(selection);
  const statusLabel =
    resolveComposerTraitStatusLabel(selection, t) ?? t("chat:traitsPicker_effort");
  const effortIsDefault = ultrathinkPromptControlled || effort === defaultEffort;
  const speedIsDefault = !fastModeEnabled && !selection.ultrafastModeEnabled;
  const canReset = !speedIsDefault || !effortIsDefault;

  const handleSliderChange = (index: number) => {
    const level = ladder?.levels[index];
    if (level && level.value !== effort) props.onEffortChange(level.value);
  };
  const sliderWheelRef = useEffortWheelStep<HTMLDivElement>({
    disabled: !ladder,
    onStep: (direction) => {
      if (ladder) handleSliderChange(ladder.index + direction);
    },
  });

  return (
    <div className="px-1 pt-0.5 pb-1" data-slot="effort-slider-card">
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_1.5rem] items-center gap-1">
        {selection.supportsUltrafastMode ? (
          <ComposerUltrafastMenu
            compact
            selection={selection}
            runtimeModel={props.runtimeModel}
            onChange={commitTrait}
          />
        ) : supportsFastMode ? (
          <FastModeToggle
            tone="accent"
            enabled={fastModeEnabled}
            notice={props.fastModeNotice}
            onToggle={() => commitTrait({ fastMode: !fastModeEnabled })}
          />
        ) : (
          <span aria-hidden="true" className="size-6" />
        )}
        <span className="truncate text-center font-medium text-ui text-[var(--color-text-accent)]">
          {statusLabel}
        </span>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={t("chat:resetEffortAndSpeed")}
                disabled={!canReset}
                className={cn(
                  CARD_ICON_BUTTON_CLASS_NAME,
                  "text-[var(--color-text-foreground-tertiary)] hover:text-[var(--color-text-foreground)]",
                )}
                onClick={() => {
                  if (defaultEffort && !effortIsDefault)
                    props.onEffortChange(defaultEffort, !speedIsDefault);
                  else if (!speedIsDefault) commitTrait({ fastMode: false });
                }}
              />
            }
          >
            <ResetIcon aria-hidden="true" className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="top" variant="picker">
            {t("chat:resetToDefaults")}
          </TooltipPopup>
        </Tooltip>
      </div>
      <div ref={sliderWheelRef} className={levels.length > 1 ? "mt-1 px-0.5" : undefined}>
        {levels.length > 1 ? (
          <Slider
            value={
              ladder?.index ??
              Math.max(
                0,
                levels.findIndex((level) => level.value === defaultEffort),
              )
            }
            min={0}
            max={levels.length - 1}
            step={1}
            size="large"
            showStepMarks
            magnetic
            disabled={!ladder}
            aria-label={t("chat:reasoningEffort")}
            getAriaValueText={(index) => levels[index]?.label ?? String(index)}
            onValueChange={handleSliderChange}
          />
        ) : null}
      </div>
      {ultrathinkPromptControlled ? (
        <div className="px-1 pt-1 text-[var(--color-text-foreground-tertiary)] text-ui leading-snug">
          {t("chat:traitsPicker_removeUltrathink")}
        </div>
      ) : null}
    </div>
  );
}
