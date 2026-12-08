// FILE: ComposerEffortSliderCard.tsx
// Purpose: Slider-style effort control for the composer model picker's footer (fast toggle,
//   effort label, reset, and a stepped slider).
// Layer: Chat composer presentation
// Depends on: shared trait resolution + effort-change planning, the trait commit hook,
//   the shared effort wheel hook, and the shared Slider primitive.

import type {
  ProviderInstanceId,
  ProviderKind,
  ProviderModelDescriptor,
  ThreadId,
} from "@synara/contracts";

import { ResetIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import type { ProviderOptions } from "../../providerModelOptions";
import { Slider } from "../ui/slider";
import type { FastModeNotice } from "~/lib/fastModeState";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  getComposerTraitSelection,
  planComposerEffortChange,
  resolveComposerEffortLadderIndex,
  resolveComposerTraitStatusLabel,
  supportsComposerFastModeControl,
  type ComposerTraitSelection,
} from "./composerTraits";
import { FastModeToggle } from "./TraitsPicker";
import { ComposerUltrafastMenu } from "./ComposerUltrafastMenu";
import { stepEffortLadderIndex } from "./ComposerEffortBars.logic";
import { useComposerTraitCommit } from "./useComposerTraitCommit";
import { useEffortWheelStep } from "./useEffortWheelStep";
import { useTranslation } from "~/i18n";

type ComposerEffortSliderCardProps = {
  provider: ProviderKind;
  providerInstanceId?: ProviderInstanceId | null | undefined;
  threadId: ThreadId;
  model: string | null | undefined;
  runtimeModel?: ProviderModelDescriptor | undefined;
  modelOptions: ProviderOptions | null | undefined;
  prompt: string;
  onPromptChange: (prompt: string) => void;
  fastModeNotice?: FastModeNotice | null | undefined;
  // The shared reasoning view may exclude modes/presets. When supplied, the
  // slider shows only those levels and fills the mode's underlying effort.
  selectionOverride?: ComposerTraitSelection;
  statusLabelOverride?: string | null;
};

const CARD_ICON_BUTTON_CLASS_NAME =
  "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[color-mix(in_srgb,var(--foreground)_6%,transparent)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--color-border-focus)]/60 disabled:pointer-events-none disabled:opacity-35";

// Effort ladder as a stepped slider. Every level the model exposes is one stop
// (including prompt-injected ones such as Ultrathink), so the ladder matches the
// radio menu exactly; changes commit immediately and keep the menu open so the label
// and thumb update in place. The wheel over the slider steps one level per notch.
export function ComposerEffortSliderCard(props: ComposerEffortSliderCardProps) {
  const { t } = useTranslation();

  const { provider, threadId, model, modelOptions, prompt, onPromptChange } = props;
  const baseSelection = getComposerTraitSelection(
    provider,
    model,
    prompt,
    modelOptions,
    props.runtimeModel,
    t,
  );
  const selection = props.selectionOverride ?? baseSelection;
  const { effortLevels, defaultEffort, effort, fastModeEnabled, ultrathinkPromptControlled } =
    selection;
  const supportsFastMode = supportsComposerFastModeControl(selection);
  const commitTrait = useComposerTraitCommit({
    threadId,
    provider,
    providerInstanceId: props.providerInstanceId,
    model,
    modelOptions,
  });

  const ladderIndex = resolveComposerEffortLadderIndex(selection);
  const activeLevel = effortLevels[ladderIndex];
  const statusLabel =
    props.statusLabelOverride ??
    resolveComposerTraitStatusLabel(selection, t) ??
    activeLevel?.label ??
    t("chat:traitsPicker_effort");
  const effortIsDefault = ultrathinkPromptControlled || effort === defaultEffort;
  const speedIsDefault = !fastModeEnabled && !selection.ultrafastModeEnabled;
  const canReset = !speedIsDefault || !effortIsDefault;

  const lastIndex = Math.max(effortLevels.length - 1, 0);

  const handleSliderChange = (nextIndex: number) => {
    const nextLevel = effortLevels[nextIndex];
    if (!nextLevel || nextLevel.value === baseSelection.effort) return;
    const plan = planComposerEffortChange({ provider, selection, prompt, value: nextLevel.value });
    if (!plan) return;
    if (plan.kind === "prompt") {
      onPromptChange(plan.prompt);
      return;
    }
    commitTrait(plan.patch);
  };

  // Same commit path as dragging, so prompt-injected levels (Ultrathink) behave alike.
  const sliderWheelRef = useEffortWheelStep<HTMLDivElement>({
    disabled: ultrathinkPromptControlled,
    onStep: (direction) => {
      const nextIndex = stepEffortLadderIndex(ladderIndex, direction, effortLevels.length);
      if (nextIndex !== null) handleSliderChange(nextIndex);
    },
  });

  const handleReset = () => {
    const effortPlan =
      defaultEffort && !effortIsDefault
        ? planComposerEffortChange({ provider, selection, prompt, value: defaultEffort })
        : null;
    commitTrait({
      ...(effortPlan?.kind === "options" ? effortPlan.patch : {}),
      ...(!speedIsDefault ? { fastMode: false } : {}),
    });
  };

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
                onClick={handleReset}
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
      <div ref={sliderWheelRef} className="mt-1 px-0.5">
        <Slider
          value={ladderIndex}
          min={0}
          max={lastIndex}
          step={1}
          size="large"
          showStepMarks
          magnetic
          disabled={ultrathinkPromptControlled}
          aria-label={t("chat:reasoningEffort")}
          getAriaValueText={(index) => effortLevels[index]?.label ?? String(index)}
          onValueChange={handleSliderChange}
        />
      </div>
      {ultrathinkPromptControlled ? (
        <div className="px-1 pt-1 text-[var(--color-text-foreground-tertiary)] text-ui leading-snug">
          {t("chat:traitsPicker_removeUltrathink")}
        </div>
      ) : null}
    </div>
  );
}
