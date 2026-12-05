// FILE: sidebarSearchPaletteStyles.ts
// Purpose: Class names of the sidebar command palette, shared by its modes and the
//          single-chat import that renders inside it.
// Layer: Web UI styles

// Palette skin — shared with the ⌘P workspace palette so both surfaces read as one
// menu: 44px bare input, settings-scale type, 30px squircle rows, single keycap pills.
export const PALETTE_INPUT_CLASS =
  "font-system-ui h-11 w-full min-w-0 bg-transparent px-3.5 text-ui-lg text-foreground outline-none placeholder:text-[var(--color-text-foreground-tertiary)]";
export const PALETTE_GROUP_LABEL_CLASS =
  "flex items-center justify-between px-2.5 pt-2 pb-1 font-normal text-ui-xs text-muted-foreground";
export const PALETTE_ITEM_CLASS =
  "palette-row squircle min-h-[30px] cursor-pointer items-center gap-3 rounded-[20px] px-2.5 py-0 text-foreground data-highlighted:bg-zinc-500/8 data-highlighted:text-foreground sm:min-h-[30px] dark:data-highlighted:bg-zinc-400/10";
export const PALETTE_ICON_CLASS = "size-3.5 shrink-0 text-muted-foreground";
export const PALETTE_TEXT_CLASS = "min-w-0 flex-1 truncate text-ui";
export const PALETTE_META_CLASS =
  "max-w-[45%] shrink-0 truncate text-ui-meta text-[var(--color-text-foreground-tertiary)]";
export const PALETTE_KBD_CLASS = "h-[17px] min-w-0 text-ui-xs";
export const PALETTE_STATUS_CLASS = "px-4 pt-1 pb-3 text-ui text-muted-foreground";
