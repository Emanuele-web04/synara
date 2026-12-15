import { hoverRevealHideClassName, type HoverRevealGroup } from "./rowHoverReveal";

export const SIDEBAR_ROW_HEIGHT_CLASS_NAME =
  "min-h-[var(--app-density-row-height,1.75rem)] h-[var(--app-density-row-height,1.75rem)]";

export const SIDEBAR_ROW_RADIUS_CLASS_NAME = "rounded-md";

export const SIDEBAR_ROW_PADDING_CLASS_NAME = "px-2 py-[var(--app-density-row-padding-y,0.125rem)]";

export const SIDEBAR_ROW_GAP_CLASS_NAME = "gap-[var(--app-density-row-gap,0.5rem)]";

export const SIDEBAR_ROW_TEXT_CLASS_NAME = "text-ui font-normal";

export const SIDEBAR_ROW_FOCUS_CLASS_NAME =
  "outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--color-border-focus)]";

export const SIDEBAR_ROW_HOVER_CLASS_NAME =
  "hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-accent-foreground)]";

export const SIDEBAR_ROW_ACTIVE_CLASS_NAME =
  "bg-[var(--sidebar-selected)] text-[var(--sidebar-accent-foreground)] hover:bg-[var(--sidebar-selected)] hover:text-[var(--sidebar-accent-foreground)]";

export const SIDEBAR_ROW_IDLE_TEXT_CLASS_NAME = "text-foreground";

export const SIDEBAR_ROW_SNOOZE_REMINDER_CLASS_NAME = "bg-info/8 ring-1 ring-info/50 ring-inset";

export const SIDEBAR_ROW_LABEL_TEXT_CLASS_NAME = "text-foreground";

export const SIDEBAR_PROJECT_NAME_CLASS_NAME = [
  "min-w-0 flex-1 truncate font-system-ui text-ui font-normal",
  SIDEBAR_ROW_LABEL_TEXT_CLASS_NAME,
].join(" ");

export const SIDEBAR_HEADER_LEADING_ACTION_CLASS_NAME =
  "sidebar-icon-button absolute left-2 top-1/2 z-20 inline-flex size-4 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm transition-opacity hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring";

export const SIDEBAR_HEADER_LEADING_ACTION_REVEAL_CLASS_NAME =
  "pointer-events-none opacity-0 md:group-hover/project-header:pointer-events-auto md:group-hover/project-header:opacity-100 md:project-header-focus:pointer-events-auto md:project-header-focus:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100";

export const SIDEBAR_SECTION_LABEL_TONE_CLASS_NAME = "text-[var(--color-text-foreground-tertiary)]";

export const SIDEBAR_SECTION_LABEL_CLASS_NAME = "text-ui font-normal text-muted-foreground";

export const SIDEBAR_EMPTY_STATE_CLASS_NAME = "px-2 pt-4 text-center text-ui text-muted-foreground";

export const SIDEBAR_HEADER_ROW_CLASS_NAME = [
  "flex w-full min-w-0 cursor-pointer items-center text-left select-none",
  SIDEBAR_ROW_HEIGHT_CLASS_NAME,
  SIDEBAR_ROW_GAP_CLASS_NAME,
  SIDEBAR_ROW_RADIUS_CLASS_NAME,
  SIDEBAR_ROW_PADDING_CLASS_NAME,
  SIDEBAR_ROW_TEXT_CLASS_NAME,
  SIDEBAR_ROW_FOCUS_CLASS_NAME,
].join(" ");

export const SIDEBAR_THREAD_ROW_BASE_CLASS_NAME = [
  "w-full translate-x-0 cursor-pointer justify-start text-left select-none",
  SIDEBAR_ROW_HEIGHT_CLASS_NAME,
  SIDEBAR_ROW_RADIUS_CLASS_NAME,
  "pl-8 text-ui-lg",
  SIDEBAR_ROW_FOCUS_CLASS_NAME,
].join(" ");

export const SIDEBAR_THREAD_ROW_PADDING_PX = 32;

export const SIDEBAR_THREAD_ROW_FIRST_LINE_CENTER_CLASS_NAME =
  "top-[calc(var(--app-density-row-height,1.75rem)/2)]";

export const SIDEBAR_CHILD_STEM_CLASS_NAME =
  "pointer-events-none absolute z-10 border-[color:var(--color-border-heavy)]";

export const SIDEBAR_CHILD_CHIP_WIDTH_PX = 18;

export const SIDEBAR_CHILD_CHIP_GAP_PX = 4;

export const SIDEBAR_CHILD_INDENT_PX = 24;

export const SIDEBAR_THREAD_GLYPH_CENTER_PX = 6;

export const SIDEBAR_NESTED_LIST_GAP_CLASS_NAME = "gap-0.5";

export const SIDEBAR_NESTED_LIST_OFFSET_CLASS_NAME = "pt-0.5";

export type SidebarHoverRevealGroup = Exclude<HoverRevealGroup, "picker-row">;

export function sidebarHoverRevealHideClassName(group: SidebarHoverRevealGroup): string {
  return hoverRevealHideClassName(group);
}

export const SIDEBAR_HEADER_LABEL_CLASS_NAME = "truncate";
