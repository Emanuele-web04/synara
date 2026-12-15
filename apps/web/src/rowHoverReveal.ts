export type HoverRevealGroup = "activity-row" | "project-header" | "thread-row" | "picker-row";

export type HoverActionsGroup = Extract<HoverRevealGroup, "thread-row" | "picker-row">;

/* Tailwind only emits utilities it can read as complete literals, so each group's classes are spelled out in full. */
const HOVER_REVEAL_SHOW_CLASS_NAME: Record<HoverActionsGroup, string> = {
  "thread-row":
    "pointer-events-none opacity-0 transition-opacity group-hover/thread-row:pointer-events-auto group-hover/thread-row:opacity-100 group-focus-within/thread-row:pointer-events-auto group-focus-within/thread-row:opacity-100",
  "picker-row":
    "pointer-events-none opacity-0 transition-opacity group-data-highlighted/picker-row:pointer-events-auto group-data-highlighted/picker-row:opacity-100",
};

/** An element animating its own opacity (animate-pulse) overrides opacity-0; put the class on a wrapper instead. */
const HOVER_REVEAL_HIDE_CLASS_NAME: Record<HoverRevealGroup, string> = {
  "activity-row":
    "transition-opacity group-hover/activity-row:pointer-events-none group-hover/activity-row:opacity-0 group-focus-within/activity-row:pointer-events-none group-focus-within/activity-row:opacity-0",
  "project-header":
    "transition-opacity group-hover/project-header:pointer-events-none group-hover/project-header:opacity-0 project-header-focus:pointer-events-none project-header-focus:opacity-0",
  "thread-row":
    "transition-opacity group-hover/thread-row:pointer-events-none group-hover/thread-row:opacity-0 group-focus-within/thread-row:pointer-events-none group-focus-within/thread-row:opacity-0",
  "picker-row":
    "transition-opacity group-data-highlighted/picker-row:pointer-events-none group-data-highlighted/picker-row:opacity-0",
};

export function hoverRevealShowClassName(group: HoverActionsGroup): string {
  return HOVER_REVEAL_SHOW_CLASS_NAME[group];
}

export function hoverRevealHideClassName(group: HoverRevealGroup): string {
  return HOVER_REVEAL_HIDE_CLASS_NAME[group];
}
