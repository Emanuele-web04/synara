import { cn } from "~/lib/utils";

export const DISCLOSURE_TRANSITION_MS = 220;
export const DISCLOSURE_CLEANUP_BUFFER_MS = 40;

export const DISCLOSURE_SHELL_MOTION_CLASS =
  "grid transition-[grid-template-rows,opacity] duration-220 ease-out motion-reduce:transition-none";

export const DISCLOSURE_SHELL_OPEN_CLASS = "grid-rows-[1fr] opacity-100";
export const DISCLOSURE_SHELL_CLOSED_CLASS = "grid-rows-[0fr] opacity-0";

export const DISCLOSURE_INNER_CLASS = "min-h-0 overflow-hidden";

export const DISCLOSURE_CONTENT_MOTION_CLASS =
  "transition-[opacity,translate] duration-220 ease-out motion-reduce:transition-none";

export const DISCLOSURE_CONTENT_OPEN_CLASS = "translate-y-0 opacity-100";
export const DISCLOSURE_CONTENT_CLOSED_CLASS = "-translate-y-1 opacity-0 pointer-events-none";

export const DISCLOSURE_FADE_MOTION_CLASS =
  "transition-opacity duration-220 ease-out motion-reduce:transition-none";

export function disclosureFadeClassName(open: boolean, className?: string) {
  return cn(DISCLOSURE_FADE_MOTION_CLASS, open ? "opacity-100" : "opacity-0", className);
}

export const DISCLOSURE_CHEVRON_MOTION_CLASS =
  "size-3.5 shrink-0 text-muted-foreground transition-transform duration-220 ease-out motion-reduce:transition-none";

export const DISCLOSURE_COLLAPSIBLE_PANEL_CLASS =
  "h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-220 ease-out motion-reduce:transition-none data-ending-style:h-0 data-starting-style:h-0 data-open:data-ending-style:[height:var(--collapsible-panel-height)]";

export const DISCLOSURE_WIDTH_MOTION_CLASS =
  "overflow-hidden transition-[width] duration-220 ease-out motion-reduce:transition-none";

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

export const POPOVER_ENTER_MOTION_CLASS =
  "transition-[scale,opacity] motion-reduce:transition-none starting:scale-98 starting:opacity-0";

export const DISCLOSURE_POP_OPEN_MS = 280;
export const DISCLOSURE_POP_CLOSE_MS = 160;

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
