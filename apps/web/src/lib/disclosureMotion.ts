// FILE: disclosureMotion.ts
// Purpose: Shared open/close motion tokens for collapsible UI (sidebar lists, transcript panels, etc.).
// Layer: Web UI motion primitive
// Exports: class-name helpers + Collapsible panel tokens
// Why: Sidebar project/thread expand and chat disclosures reused the same grid/opacity
//      timing in multiple places; centralize it so new expand/collapse surfaces stay consistent.

import { cn } from "~/lib/utils";

export const DISCLOSURE_TRANSITION_MS = 220;
export const DISCLOSURE_CLEANUP_BUFFER_MS = 40;

/** Shell grid that animates height via grid-template-rows + fade. */
export const DISCLOSURE_SHELL_MOTION_CLASS =
  "grid transition-[grid-template-rows,opacity] duration-220 ease-out motion-reduce:transition-none";

export const DISCLOSURE_SHELL_OPEN_CLASS = "grid-rows-[1fr] opacity-100";
export const DISCLOSURE_SHELL_CLOSED_CLASS = "grid-rows-[0fr] opacity-0";

/** Required inner wrapper so grid-row collapse measures correctly. */
export const DISCLOSURE_INNER_CLASS = "min-h-0 overflow-hidden";

/** Optional content drift/fade layered on top of the shell animation. */
export const DISCLOSURE_CONTENT_MOTION_CLASS =
  "transition-[opacity,translate] duration-220 ease-out motion-reduce:transition-none";

export const DISCLOSURE_CONTENT_OPEN_CLASS = "translate-y-0 opacity-100";
export const DISCLOSURE_CONTENT_CLOSED_CLASS = "-translate-y-1 opacity-0 pointer-events-none";

/**
 * Opacity-only reveal for elements that hold their place in the layout while
 * they show and hide: overlay hints, status lines, and anything absolutely
 * positioned, where collapsing the box would move the thing it annotates.
 * Same duration and curve as the collapsing disclosures.
 */
export const DISCLOSURE_FADE_MOTION_CLASS =
  "transition-opacity duration-220 ease-out motion-reduce:transition-none";

export function disclosureFadeClassName(open: boolean, className?: string) {
  return cn(DISCLOSURE_FADE_MOTION_CLASS, open ? "opacity-100" : "opacity-0", className);
}

/** Chevron rotation paired with the shell motion. */
export const DISCLOSURE_CHEVRON_MOTION_CLASS =
  "size-3.5 shrink-0 text-muted-foreground transition-transform duration-220 ease-out motion-reduce:transition-none";

/** Base-ui Collapsible panel height animation using the same timing curve. */
export const DISCLOSURE_COLLAPSIBLE_PANEL_CLASS =
  "h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-220 ease-out motion-reduce:transition-none data-ending-style:h-0 data-starting-style:h-0 data-open:data-ending-style:[height:var(--collapsible-panel-height)]";

/**
 * Inline-axis (width) reveal for side panels that open/close along the
 * horizontal axis. Same timing curve as the vertical disclosures so every
 * toggle in the app stays consistent. Pair `open ? openWidthClassName : "w-0"`.
 */
export const DISCLOSURE_WIDTH_MOTION_CLASS =
  "overflow-hidden transition-[width] duration-220 ease-out motion-reduce:transition-none";

/**
 * Block-axis (height + fade) reveal for bottom drawers that open/close along
 * the vertical axis using an explicit pixel/percentage height.
 */
export const DISCLOSURE_HEIGHT_MOTION_CLASS =
  "overflow-hidden transition-[height,opacity] duration-220 ease-out motion-reduce:transition-none";

export function disclosureWidthClassName(
  open: boolean,
  openWidthClassName: string,
  className?: string,
) {
  return cn(DISCLOSURE_WIDTH_MOTION_CLASS, open ? openWidthClassName : "w-0", className);
}

export function disclosureShellClassName(open: boolean, className?: string) {
  return cn(
    DISCLOSURE_SHELL_MOTION_CLASS,
    open ? DISCLOSURE_SHELL_OPEN_CLASS : DISCLOSURE_SHELL_CLOSED_CLASS,
    className,
  );
}

export function disclosureContentClassName(open: boolean, className?: string) {
  return cn(
    DISCLOSURE_CONTENT_MOTION_CLASS,
    open ? DISCLOSURE_CONTENT_OPEN_CLASS : DISCLOSURE_CONTENT_CLOSED_CLASS,
    className,
  );
}

export function disclosureChevronClassName(open: boolean, className?: string) {
  return cn(DISCLOSURE_CHEVRON_MOTION_CLASS, open && "rotate-90", className);
}

/**
 * The app's popover entrance (`ui/popover.tsx`: a fade and a 98% scale from the popup's origin,
 * on the default transition timing) for a floating card mounted without a base-ui popup, such as
 * the canvas's comment card. It plays through CSS `@starting-style` when the card mounts; like the
 * popover, the card closes at once. Reduced motion shows it without the transition.
 */
export const POPOVER_ENTER_MOTION_CLASS =
  "transition-[scale,opacity] motion-reduce:transition-none starting:scale-98 starting:opacity-0";

/**
 * Pop reveal for a floating card that materializes from its top-right corner.
 * Asymmetric timing: slow deliberate arrival, snappy exit. Same ease-out
 * curve as the other disclosures.
 */
export const DISCLOSURE_POP_OPEN_MS = 280;
export const DISCLOSURE_POP_CLOSE_MS = 160;

/** Base transition covering opacity + translate/scale with the open duration. */
export const DISCLOSURE_POP_MOTION_CLASS =
  "origin-top-right transition-[opacity,translate,scale] duration-280 ease-out motion-reduce:transition-none";

export const DISCLOSURE_POP_OPEN_CLASS = "translate-y-0 scale-100 opacity-100";
export const DISCLOSURE_POP_CLOSED_CLASS =
  "translate-y-1.5 scale-[0.97] opacity-0 pointer-events-none duration-160";

export function disclosurePopClassName(open: boolean, className?: string) {
  return cn(
    DISCLOSURE_POP_MOTION_CLASS,
    open ? DISCLOSURE_POP_OPEN_CLASS : DISCLOSURE_POP_CLOSED_CLASS,
    className,
  );
}
