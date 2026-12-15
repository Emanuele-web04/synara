"use client";

import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";

type SliderProps = {
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  size?: "default" | "large";
  showStepMarks?: boolean;
  magnetic?: boolean;
  className?: string;
  "aria-label": string;
  getAriaValueText?: (value: number) => string;
  onValueChange: (value: number) => void;
};

const MAGNETIC_MOTION_CLASS =
  "transition-[inset-inline-start,width] duration-180 ease-[cubic-bezier(0.22,1.1,0.36,1)] motion-reduce:transition-none";

function stepMarkPercents(min: number, max: number, step: number): number[] {
  if (!(max > min) || !(step > 0)) return [];
  const marks: number[] = [];
  for (let value = min; value <= max + Number.EPSILON; value += step) {
    marks.push(((value - min) / (max - min)) * 100);
  }
  return marks;
}

// Base UI captures the pointer but the cursor follows the element under it, so force the grabbing cursor document-wide while pressed.
function useGrabbingCursor(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const previous = root.style.cursor;
    root.style.cursor = "grabbing";
    return () => {
      root.style.cursor = previous;
    };
  }, [active]);
}

function Slider({
  value,
  min,
  max,
  step: stepProp,
  disabled,
  size: sizeProp,
  showStepMarks: showStepMarksProp,
  magnetic: magneticProp,
  className,
  "aria-label": ariaLabel,
  getAriaValueText,
  onValueChange,
}: SliderProps) {
  const step = stepProp ?? 1;
  const size = sizeProp ?? "default";
  const showStepMarks = showStepMarksProp ?? false;
  const magnetic = magneticProp ?? false;
  const marks = showStepMarks ? stepMarkPercents(min, max, step) : [];
  const valuePercent = max > min ? ((value - min) / (max - min)) * 100 : 0;
  const [pressed, setPressed] = useState(false);
  useGrabbingCursor(pressed);

  useEffect(() => {
    if (!pressed) return;
    const release = () => setPressed(false);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [pressed]);

  return (
    <SliderPrimitive.Root
      value={value}
      min={min}
      max={max}
      step={step}
      {...(disabled ? { disabled: true } : {})}
      thumbAlignment="edge"
      onValueChange={(nextValue) => {
        if (typeof nextValue === "number") onValueChange(nextValue);
      }}
      className={cn(
        "group/slider relative flex w-full touch-none select-none items-center data-disabled:cursor-not-allowed data-disabled:opacity-64",
        size === "large"
          ? "[--slider-mark-size:--spacing(1)] [--slider-thumb-size:--spacing(7)] [--slider-track-size:--spacing(6)]"
          : "[--slider-mark-size:--spacing(1)] [--slider-thumb-size:--spacing(5)] [--slider-track-size:--spacing(3)]",
        className,
      )}
      data-slot="slider"
      {...(pressed ? { "data-pressed": "" } : {})}
    >
      <SliderPrimitive.Control
        className="flex w-full cursor-grab items-center py-0.5 group-data-pressed/slider:cursor-grabbing data-disabled:cursor-not-allowed"
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return;
          setPressed(true);
        }}
      >
        <SliderPrimitive.Track
          className="relative h-[var(--slider-track-size)] w-full overflow-visible rounded-full bg-[color-mix(in_srgb,var(--color-text-foreground)_14%,transparent)]"
          data-slot="slider-track"
        >
          {/* At the minimum the fill sits under the thumb, but anti-aliasing leaves a sliver of accent showing, so hide the fill there. */}
          <SliderPrimitive.Indicator
            className={cn(
              "rounded-full bg-[var(--color-text-accent)]",
              magnetic && MAGNETIC_MOTION_CLASS,
              magnetic && "transition-[inset-inline-start,width,opacity]",
              valuePercent <= 0 && "opacity-0",
            )}
            data-slot="slider-indicator"
          />
          {marks.length > 0 ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-[calc(var(--slider-thumb-size)/2)] right-[calc(var(--slider-thumb-size)/2)]"
            >
              {marks.map((percent) => (
                <span
                  key={percent}
                  className={cn(
                    "absolute top-1/2 size-[var(--slider-mark-size)] -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors duration-180 motion-reduce:transition-none",
                    percent <= valuePercent + Number.EPSILON
                      ? "bg-white/55"
                      : "bg-[color-mix(in_srgb,var(--color-text-foreground)_28%,transparent)]",
                  )}
                  style={{ left: `${percent}%` }}
                />
              ))}
            </span>
          ) : null}
          <SliderPrimitive.Thumb
            aria-label={ariaLabel}
            {...(getAriaValueText
              ? { getAriaValueText: (_formatted: string, next: number) => getAriaValueText(next) }
              : {})}
            className={cn(
              "size-[var(--slider-thumb-size)] cursor-grab rounded-full outline-none has-focus-visible:ring-2 has-focus-visible:ring-[color:var(--color-border-focus)]/40 has-focus-visible:ring-offset-1 has-focus-visible:ring-offset-background group-data-pressed/slider:cursor-grabbing",
              magnetic && MAGNETIC_MOTION_CLASS,
            )}
            data-slot="slider-thumb"
          >
            {/* Scale this inner disc, not the Thumb: Base UI measures the Thumb's box to place it, so scaling it would expose the fill. */}
            <span
              aria-hidden="true"
              className="block size-full rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.12),0_0_0_0.5px_rgba(0,0,0,0.05)] transition-[scale,box-shadow] duration-150 ease-out group-data-pressed/slider:scale-105 group-data-pressed/slider:shadow-[0_2px_5px_rgba(0,0,0,0.14),0_0_0_0.5px_rgba(0,0,0,0.05)] motion-reduce:transition-none"
            />
          </SliderPrimitive.Thumb>
        </SliderPrimitive.Track>
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

export { Slider };
