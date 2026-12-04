// FILE: ComposerEffortBars.tsx
// Purpose: Rising bars beside the composer model trigger that show the reasoning effort and
//   change it: the mouse wheel steps it, a click sets a level, the arrow keys step it, and
//   hovering a bar previews its level.
// Layer: Chat composer presentation
// Depends on: composer trait ladder/step planning, the trait commit hook, the shared effort
//   wheel hook, and the shared tooltip.

import type { ProviderInstanceId, ProviderKind, ThreadId } from "@synara/contracts";
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useRef, useState } from "react";

import { useTranslation } from "~/i18n";
import { CheckIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import type { ProviderOptions } from "../../providerModelOptions";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { resolveEffortSliderKeyIndex } from "./ComposerEffortBars.logic";
import {
  COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME,
  COMPOSER_PICKER_MENU_OPTION_HIGHLIGHT_CLASS_NAME,
  COMPOSER_PICKER_OPTION_RADIUS_CLASS_NAME,
} from "./composerPickerStyles";
import {
  type ComposerEffortChangePlan,
  type ComposerOrderedEffortLadder,
  type ComposerTraitSelection,
  planComposerEffortSetIndex,
  planComposerEffortStep,
} from "./composerTraits";
import { useComposerTraitCommit } from "./useComposerTraitCommit";
import { useEffortWheelStep } from "./useEffortWheelStep";

type ComposerEffortBarsProps = {
  provider: ProviderKind;
  providerInstanceId?: ProviderInstanceId | null | undefined;
  threadId: ThreadId;
  model: string;
  modelOptions: ProviderOptions | undefined;
  prompt: string;
  selection: ComposerTraitSelection;
  ladder: ComposerOrderedEffortLadder;
  disabled?: boolean | undefined;
};

// Shortest bar as a share of the tallest, so the first level still reads as a bar.
const MIN_BAR_HEIGHT_PERCENT = 40;
const LEVEL_INDEX_ATTRIBUTE = "data-effort-level-index";

// The picker resolves the ladder and renders these bars right after its model trigger.
export function ComposerEffortBars(props: ComposerEffortBarsProps) {
  const { t } = useTranslation();
  const { provider, selection, prompt, ladder } = props;
  const commitTrait = useComposerTraitCommit({
    threadId: props.threadId,
    provider,
    providerInstanceId: props.providerInstanceId,
    model: props.model,
    modelOptions: props.modelOptions,
  });
  // Controlled so wheel stepping can show the ladder before the hover delay runs out.
  const [isLadderOpen, setIsLadderOpen] = useState(false);
  // The bar under the pointer, shown star-rating style until the pointer leaves. Visual
  // only: aria-valuenow and the store keep the committed level.
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  // Last bar the pointer was over, so a wheel step that cleared the preview stays cleared
  // until the pointer reaches another bar.
  const hoveredIndexRef = useRef<number | null>(null);

  const commitPlan = (plan: ComposerEffortChangePlan | null) => {
    if (plan?.kind === "options") commitTrait(plan.patch);
  };

  const sliderRef = useEffortWheelStep<HTMLSpanElement>({
    disabled: props.disabled,
    onWheel: () => {
      setIsLadderOpen(true);
      // The wheel moves the committed level; a leftover preview would contradict it.
      setPreviewIndex(null);
    },
    onStep: (direction) => {
      commitPlan(planComposerEffortStep({ provider, selection, prompt, direction }));
    },
  });

  const setLevel = (index: number) => {
    commitPlan(planComposerEffortSetIndex({ provider, selection, prompt, index }));
  };

  const handleClick = (event: MouseEvent<HTMLSpanElement>) => {
    if (props.disabled) return;
    const index = resolveBarIndex(event.target);
    if (index !== null) setLevel(index);
  };

  const handlePointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    // Touch has no hover; a tap commits through the click.
    if (props.disabled || event.pointerType === "touch") return;
    const index = resolveBarIndex(event.target);
    if (index === null || index === hoveredIndexRef.current) return;
    hoveredIndexRef.current = index;
    setPreviewIndex(index);
  };

  const handlePointerLeave = () => {
    hoveredIndexRef.current = null;
    setPreviewIndex(null);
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
  const shownPreviewIndex = props.disabled ? null : previewIndex;
  const filledThroughIndex = shownPreviewIndex ?? index;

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
            data-previewing={shownPreviewIndex === null ? undefined : ""}
            onClick={handleClick}
            onKeyDown={handleKeyDown}
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            // Each outer bar sits 3.5px inside this box (px-0.5 plus half of its 6px column
            // around the 3px bar). The margins cancel that inset, and on the start side also
            // the model trigger's 4px end padding and 1px border (`hasTrailingEffortBars`),
            // so the label, the bars and the next control are all one cluster gap apart.
            className={cn(
              "-ms-[8.5px] -me-[3.5px] inline-flex h-7 shrink-0 cursor-default items-stretch rounded-md px-0.5 outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--color-border-focus)]/60",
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
            data-filled={levelIndex <= filledThroughIndex ? "" : undefined}
            className="flex w-1.5 items-center justify-center"
          >
            {/* The bars stand on the trigger text's baseline, like a glyph in "6 Astra
                Medium": a zero-width strut in the trigger's type gives this line box the
                same baseline at any UI font size, and the bar box (no text of its own)
                aligns its bottom edge to it. */}
            <span className="inline-flex items-baseline text-ui-sm">
              <span>{"​"}</span>
              <span className="flex h-2.5 w-[3px] items-end">
                <span
                  className={cn(
                    "w-full rounded-[1px] bg-current",
                    levelIndex > filledThroughIndex && "opacity-25",
                  )}
                  style={{
                    height: `${MIN_BAR_HEIGHT_PERCENT + ((100 - MIN_BAR_HEIGHT_PERCENT) * levelIndex) / lastIndex}%`,
                  }}
                />
              </span>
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
                  // The hovered bar's row lights up like a hovered menu item.
                  data-highlighted={levelIndex === shownPreviewIndex ? "" : undefined}
                  className={cn(
                    "-mx-1 flex items-center gap-1.5 ps-1 pe-2 text-ui-sm leading-5",
                    COMPOSER_PICKER_OPTION_RADIUS_CLASS_NAME,
                    COMPOSER_PICKER_MENU_OPTION_HIGHLIGHT_CLASS_NAME,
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

// Ladder index of the bar an event landed on, or null when it missed every bar.
function resolveBarIndex(target: EventTarget | null): number | null {
  if (!(target instanceof Element)) return null;
  const bar = target.closest(`[${LEVEL_INDEX_ATTRIBUTE}]`);
  const index = Number(bar?.getAttribute(LEVEL_INDEX_ATTRIBUTE));
  return bar && Number.isInteger(index) ? index : null;
}
