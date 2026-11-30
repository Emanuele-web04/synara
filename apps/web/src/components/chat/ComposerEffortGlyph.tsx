// FILE: ComposerEffortGlyph.tsx
// Purpose: Compact rising-bar rendering of the composer's ordered reasoning effort scale.
// Layer: Chat composer presentation
// Depends on: whole-pixel bar geometry; no state or provider logic.

const GLYPH_HEIGHT = 12;
const BASELINE_INSET = 2;
const BAR_STEP = 4;
const BAR_WIDTH = 2;

/** Bar heights rise by one whole-pixel step so they stay sharp on 1x displays. */
export function effortBarHeights(count: number, maxBar: number): number[] {
  const step = Math.max(1, Math.round(maxBar / 2 / Math.max(count - 1, 1)));
  return Array.from({ length: count }, (_, index) => maxBar - (count - 1 - index) * step);
}

/** Rising bars colored like the muted trait text they replace. */
export function ComposerEffortGlyph(props: { count: number; filled: number }) {
  const width = BAR_STEP * props.count - BAR_WIDTH;
  const maxBar = GLYPH_HEIGHT - BASELINE_INSET;
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={GLYPH_HEIGHT}
      viewBox={`0 0 ${width} ${GLYPH_HEIGHT}`}
      style={{ width, height: GLYPH_HEIGHT }}
      className="shrink-0 text-current"
      data-composer-effort-glyph=""
    >
      {effortBarHeights(props.count, maxBar).map((barHeight, index) => {
        const x = index * BAR_STEP;
        return (
          <rect
            key={x}
            x={x}
            y={maxBar - barHeight}
            width={BAR_WIDTH}
            height={barHeight}
            fill="currentColor"
            opacity={index < props.filled ? 1 : 0.36}
          />
        );
      })}
    </svg>
  );
}
