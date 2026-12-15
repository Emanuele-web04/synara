export const HEATMAP_WINDOW_DAYS = 274;

/** Non-empty intensity levels (1-4); 0 is an empty day. */
const HEATMAP_LEVELS = 4;

/**
 * Ranks a day against the other active days. Percent-of-max would collapse on token counts:
 * one spike day flattens the rest of the grid to level 1.
 */
export function heatmapIntensity(count: number, sortedActiveCounts: readonly number[]): number {
  if (count <= 0 || sortedActiveCounts.length === 0) {
    return 0;
  }
  let low = 0;
  let high = sortedActiveCounts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sortedActiveCounts[mid]! <= count) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  const level = Math.ceil((low * HEATMAP_LEVELS) / sortedActiveCounts.length);
  return Math.min(HEATMAP_LEVELS, Math.max(1, level));
}
