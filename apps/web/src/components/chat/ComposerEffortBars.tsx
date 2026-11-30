// FILE: ComposerEffortBars.tsx
// Purpose: Rising bars beside the composer model trigger that show the reasoning effort and
//   change it: the mouse wheel steps it, a click sets a level, the arrow keys step it.
// Layer: Chat composer presentation
// Depends on: composer trait ladder/step planning, the trait commit hook, and the shared tooltip.

import type { ProviderInstanceId, ProviderKind, ThreadId } from "@synara/contracts";
import {
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { useTranslation } from "~/i18n";
import { CheckIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import type { ProviderOptions } from "../../providerModelOptions";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  accumulateEffortWheel,
  type EffortWheelState,
  INITIAL_EFFORT_WHEEL_STATE,
  resolveEffortSliderKeyIndex,
} from "./ComposerEffortBars.logic";
import { COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME } from "./composerPickerStyles";
import {
  type ComposerEffortChangePlan,
  type ComposerOrderedEffortLadder,
  type ComposerTraitSelection,
  planComposerEffortSetIndex,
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
const LEVEL_INDEX_ATTRIBUTE = "data-effort-level-index";

// Renders nothing unless the model exposes an ordered effort ladder (see
// resolveComposerOrderedEffortLadder); the picker remains the full control.
export function ComposerEffortBars(props: ComposerEffortBarsProps) {
  const ladder = resolveComposerOrderedEffortLadder(props.selection);
  return ladder ? <ComposerEffortBarsSlider {...props} ladder={ladder} /> : null;
}

function ComposerEffortBarsSlider(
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
  const sliderRef = useRef<HTMLSpanElement | null>(null);
  const wheelStateRef = useRef<EffortWheelState>(INITIAL_EFFORT_WHEEL_STATE);
  // Controlled so wheel stepping can show the ladder before the hover delay runs out.
  const [isLadderOpen, setIsLadderOpen] = useState(false);

  const commitPlan = (plan: ComposerEffortChangePlan | null) => {
    if (plan?.kind === "options") commitTrait(plan.patch);
  };

  const handleWheel = useEffectEvent((event: WheelEvent) => {
    // Pinch-zoom arrives as ctrl+wheel; leave it to the browser.
    if (event.ctrlKey || event.deltaY === 0) return;
    // Only this element listens, so the page scrolls normally everywhere else.
    event.preventDefault();
    if (props.disabled) return;
    setIsLadderOpen(true);
    const step = accumulateEffortWheel(wheelStateRef.current, event);
    wheelStateRef.current = step.state;
    if (step.direction === null) return;
    commitPlan(planComposerEffortStep({ provider, selection, prompt, direction: step.direction }));
  });

  useEffect(() => {
    const slider = sliderRef.current;
    if (!slider) return;
    // React's onWheel is passive and cannot cancel the scroll, so listen natively.
    const listener = (event: WheelEvent) => handleWheel(event);
    slider.addEventListener("wheel", listener, { passive: false });
    return () => slider.removeEventListener("wheel", listener);
  }, []);

  const setLevel = (index: number) => {
    commitPlan(planComposerEffortSetIndex({ provider, selection, prompt, index }));
  };

  const handleClick = (event: MouseEvent<HTMLSpanElement>) => {
    if (props.disabled) return;
    const bar = (event.target as Element).closest(`[${LEVEL_INDEX_ATTRIBUTE}]`);
    const index = Number(bar?.getAttribute(LEVEL_INDEX_ATTRIBUTE));
    if (bar && Number.isInteger(index)) setLevel(index);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (props.disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = resolveEffortSliderKeyIndex(event.key, ladder.index, ladder.levels.length);
    if (index === null) return;
    event.preventDefault();
    setLevel(index);
  };

  const { levels, index } = ladder;
  const activeLabel = levels[index]?.label ?? "";
  const lastIndex = levels.length - 1;

  return (
    <Tooltip open={isLadderOpen} onOpenChange={setIsLadderOpen}>
      <TooltipTrigger
        closeOnClick={false}
        render={
          <span
            ref={sliderRef}
            role="slider"
            tabIndex={0}
            aria-label={t("chat:reasoningEffort")}
            aria-valuemin={1}
            aria-valuemax={levels.length}
            aria-valuenow={index + 1}
            aria-valuetext={activeLabel}
            aria-orientation="horizontal"
            aria-disabled={props.disabled ? true : undefined}
            data-slot="composer-effort-bars"
            onClick={handleClick}
            onKeyDown={handleKeyDown}
            className={cn(
              "-ms-1 inline-flex h-7 shrink-0 cursor-default items-stretch rounded-md px-0.5 outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--color-border-focus)]/60",
              COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME,
            )}
          />
        }
      >
        {levels.map((level, levelIndex) => (
          // Each bar's hit area spans the full trigger height, so a click needs no aim.
          <span
            key={level.value}
            aria-hidden="true"
            {...{ [LEVEL_INDEX_ATTRIBUTE]: levelIndex }}
            data-filled={levelIndex <= index ? "" : undefined}
            className="flex w-1.5 items-center justify-center"
          >
            <span className="flex h-3 w-[3px] items-end">
              <span
                className={cn(
                  "w-full rounded-[1px] bg-current",
                  levelIndex > index && "opacity-25",
                )}
                style={{
                  height: `${MIN_BAR_HEIGHT_PERCENT + ((100 - MIN_BAR_HEIGHT_PERCENT) * levelIndex) / lastIndex}%`,
                }}
              />
            </span>
          </span>
        ))}
      </TooltipTrigger>
      <TooltipPopup side="top" sideOffset={6} variant="picker">
        {/* Highest effort on top, matching the wheel: scrolling up means more effort. */}
        <span data-slot="composer-effort-ladder" className="flex flex-col py-0.5">
          {levels
            .map((level, levelIndex) => ({ level, levelIndex }))
            .toReversed()
            .map(({ level, levelIndex }) => {
              const isActive = levelIndex === index;
              return (
                <span
                  key={level.value}
                  data-active-level={isActive ? "" : undefined}
                  className={cn(
                    "flex items-center gap-1.5 pe-1 text-ui-sm leading-5",
                    !isActive && "text-muted-foreground",
                  )}
                >
                  <CheckIcon
                    aria-hidden="true"
                    className={cn("size-3 shrink-0", !isActive && "invisible")}
                  />
                  {level.label}
                </span>
              );
            })}
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}
