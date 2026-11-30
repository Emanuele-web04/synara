// FILE: ComposerEffortBars.tsx
// Purpose: Rising bars beside the composer model trigger that show the reasoning effort
//   and step it with the mouse wheel while the pointer is over them.
// Layer: Chat composer presentation
// Depends on: composer trait ladder/step planning, the trait commit hook, and the shared tooltip.

import type { ProviderInstanceId, ProviderKind, ThreadId } from "@synara/contracts";
import { useEffect, useEffectEvent, useRef } from "react";

import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import type { ProviderOptions } from "../../providerModelOptions";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  accumulateEffortWheel,
  type EffortWheelState,
  INITIAL_EFFORT_WHEEL_STATE,
} from "./ComposerEffortBars.logic";
import { COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME } from "./composerPickerStyles";
import {
  type ComposerOrderedEffortLadder,
  type ComposerTraitSelection,
  planComposerEffortStep,
  resolveComposerOrderedEffortLadder,
} from "./composerTraits";
import { useComposerTraitCommit } from "./useComposerTraitCommit";

type ComposerEffortBarsProps = {
  provider: ProviderKind;
  providerInstanceId?: ProviderInstanceId | null | undefined;
  threadId: ThreadId;
  model: string;
  modelOptions: ProviderOptions | undefined;
  prompt: string;
  selection: ComposerTraitSelection;
  disabled?: boolean | undefined;
};

// Shortest bar as a share of the tallest, so the first level still reads as a bar.
const MIN_BAR_HEIGHT_PERCENT = 40;

// Renders nothing unless the model exposes an ordered effort ladder (see
// resolveComposerOrderedEffortLadder); the picker remains the full control.
export function ComposerEffortBars(props: ComposerEffortBarsProps) {
  const ladder = resolveComposerOrderedEffortLadder(props.selection);
  return ladder ? <ComposerEffortBarsMeter {...props} ladder={ladder} /> : null;
}

function ComposerEffortBarsMeter(
  props: ComposerEffortBarsProps & { ladder: ComposerOrderedEffortLadder },
) {
  const { t } = useTranslation();
  const { provider, selection, prompt, ladder } = props;
  const commitTrait = useComposerTraitCommit({
    threadId: props.threadId,
    provider,
    providerInstanceId: props.providerInstanceId,
    model: props.model,
    modelOptions: props.modelOptions,
  });
  const meterRef = useRef<HTMLSpanElement | null>(null);
  const wheelStateRef = useRef<EffortWheelState>(INITIAL_EFFORT_WHEEL_STATE);

  const handleWheel = useEffectEvent((event: WheelEvent) => {
    // Pinch-zoom arrives as ctrl+wheel; leave it to the browser.
    if (event.ctrlKey || event.deltaY === 0) return;
    // Only this element listens, so the page scrolls normally everywhere else.
    event.preventDefault();
    if (props.disabled) return;
    const step = accumulateEffortWheel(wheelStateRef.current, event);
    wheelStateRef.current = step.state;
    if (step.direction === null) return;
    const plan = planComposerEffortStep({ provider, selection, prompt, direction: step.direction });
    if (plan?.kind === "options") commitTrait(plan.patch);
  });

  useEffect(() => {
    const meter = meterRef.current;
    if (!meter) return;
    // React's onWheel is passive and cannot cancel the scroll, so listen natively.
    const listener = (event: WheelEvent) => handleWheel(event);
    meter.addEventListener("wheel", listener, { passive: false });
    return () => meter.removeEventListener("wheel", listener);
  }, []);

  const { levels, index } = ladder;
  const activeLabel = levels[index]?.label ?? "";
  const lastIndex = levels.length - 1;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            ref={meterRef}
            role="meter"
            tabIndex={0}
            aria-label={t("chat:reasoningEffort")}
            aria-valuemin={1}
            aria-valuemax={levels.length}
            aria-valuenow={index + 1}
            aria-valuetext={activeLabel}
            data-slot="composer-effort-bars"
            className={cn(
              "-ms-1 inline-flex h-7 shrink-0 cursor-default items-center rounded-md px-1 outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--color-border-focus)]/60",
              COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME,
            )}
          />
        }
      >
        <span aria-hidden="true" className="flex h-3 items-end gap-0.5">
          {levels.map((level, levelIndex) => (
            <span
              key={level.value}
              data-filled={levelIndex <= index ? "" : undefined}
              className={cn("w-[3px] rounded-[1px] bg-current", levelIndex > index && "opacity-25")}
              style={{
                height: `${MIN_BAR_HEIGHT_PERCENT + ((100 - MIN_BAR_HEIGHT_PERCENT) * levelIndex) / lastIndex}%`,
              }}
            />
          ))}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="top" sideOffset={6} variant="picker">
        {activeLabel}
      </TooltipPopup>
    </Tooltip>
  );
}
