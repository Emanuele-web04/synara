import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import {
  forwardRef,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent,
  type RefObject,
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";

import { CHAT_SURFACE_HEADER_HEIGHT_PX } from "@synara/shared/desktopChrome";

import { CentralIcon } from "~/lib/central-icons";
import { type LucideIcon } from "~/lib/icons";
import { middleClickCloseHandlers, scrollTabIntoView } from "~/lib/tabStrip";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useTranslation } from "~/i18n";

/**
 * Fixed height of the top chrome bar shared by the chat header, the diff panel
 * header, and the right-dock tab strip. Keeping these on one token ensures their
 * bottom borders line up across the vertical pane divider.
 *
 * Tall enough that the vertically-centered controls clear the macOS title bar with
 * breathing room below them rather than hugging the very top of the window.
 *
 * The pixel height is owned by `CHAT_SURFACE_HEADER_HEIGHT_PX` in
 * `@synara/shared/desktopChrome` (the single source of truth the Electron main
 * process also reads to center the native traffic lights). Tailwind only emits CSS
 * for class names it can scan literally, so the class stays a literal here — but its
 * TYPE is derived from the shared number, so the build fails if the two ever drift.
 */
export const CHAT_SURFACE_HEADER_HEIGHT_CLASS: `h-[${typeof CHAT_SURFACE_HEADER_HEIGHT_PX}px]` =
  "h-[44px]";

export const CHAT_SURFACE_HEADER_PADDING_X_CLASS = "px-3 sm:px-5";

/** It is a gradient so the seam corner can retract it 1px; overlapping 1px lines would double their alpha into a brighter dot. */
export const CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME = "chat-surface-divider";

export const CHAT_SURFACE_HEADER_ROW_CLASS_NAME = cn(
  "flex shrink-0 items-center",
  CHAT_SURFACE_HEADER_HEIGHT_CLASS,
  CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
);

/** The base Button caps SVGs at opacity-80 and the chrome variant mutes their color, so header icons override both. */
export const CHAT_HEADER_ICON_STRENGTH_CLASS_NAME =
  "text-[var(--color-text-foreground)] [&_svg]:!opacity-100";

export const CHAT_HEADER_CONTROL_CLASS_NAME = "!h-7 shrink-0 rounded-lg squircle";

export const CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME = "text-muted-foreground";

export const CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME =
  "bg-[var(--color-background-button-secondary)] text-[var(--color-text-foreground)]";

export const CHAT_SURFACE_CONTROL_HOVER_CLASS_NAME =
  "hover:bg-[var(--color-background-button-secondary-hover)] hover:text-[var(--color-text-foreground)]";

export const CHAT_SURFACE_CHIP_CLASS_NAME = cn(
  CHAT_HEADER_CONTROL_CLASS_NAME,
  "gap-1.5 border-0 px-1.5 text-ui-sm font-normal transition-colors",
  CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME,
  CHAT_SURFACE_CONTROL_HOVER_CLASS_NAME,
);

export const CHAT_SURFACE_CHIP_GLYPH_CLASS_NAME = "size-3.5 shrink-0";

export const CHAT_SURFACE_CHIP_ICON_CLASS_NAME = cn(
  CHAT_SURFACE_CHIP_GLYPH_CLASS_NAME,
  "opacity-70",
);

export function SurfaceChipIcon({
  icon: Icon,
  className,
}: {
  icon: LucideIcon;
  className?: string;
}) {
  return <Icon aria-hidden className={cn(CHAT_SURFACE_CHIP_ICON_CLASS_NAME, className)} />;
}

/** A short gap starts a fresh gesture, so a zero-deltaX trackpad sample does not fight the browser's native scrolling. */
export function useHorizontalWheelScroll(stripRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) {
      return;
    }
    let lastWheelAt = -Infinity;
    let nativeHorizontalGesture = false;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      if (event.timeStamp - lastWheelAt > 250) nativeHorizontalGesture = false;
      lastWheelAt = event.timeStamp;
      if (event.deltaX !== 0) nativeHorizontalGesture = true;
      if (nativeHorizontalGesture || event.deltaY === 0) return;
      strip.scrollLeft += event.deltaY;
    };
    strip.addEventListener("wheel", onWheel, { passive: true });
    return () => strip.removeEventListener("wheel", onWheel);
  }, [stripRef]);
}

export const CHAT_HEADER_TOGGLE_CLASS_NAME = cn(
  CHAT_SURFACE_CHIP_CLASS_NAME,
  "data-pressed:text-[var(--color-text-foreground)]",
);

export const DOCK_TAB_CHIP_CLASS_NAME = cn(
  CHAT_SURFACE_CHIP_CLASS_NAME,
  "inline-flex min-w-0 items-center pr-2.5",
);

export const DOCK_TAB_ICON_SLOT_CLASS_NAME =
  "relative flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full bg-transparent text-muted-foreground transition-colors group-hover/dock-tab:bg-[var(--color-background-button-secondary-hover)] group-focus-within/dock-tab:bg-[var(--color-background-button-secondary-hover)] hover:bg-[var(--color-background-button-secondary)] hover:text-[var(--color-text-foreground)]";

export const DOCK_TAB_ICON_HOVER_HIDE_CLASS_NAME =
  "transition-opacity group-hover/dock-tab:opacity-0 group-focus-within/dock-tab:opacity-0";

export const DOCK_TAB_CLOSE_GLYPH_CLASS_NAME =
  "absolute size-3.5 shrink-0 opacity-0 transition-opacity group-hover/dock-tab:opacity-100 group-focus-within/dock-tab:opacity-100";

const SURFACE_TAB_TRAILING_CLOSE_CLASS_NAME =
  "absolute top-1/2 right-1 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none transition-[opacity,background-color,color] hover:bg-[color-mix(in_srgb,var(--foreground)_8%,transparent)] hover:text-[var(--color-text-foreground)] focus-visible:ring-1 focus-visible:ring-ring/60";

const SURFACE_TAB_SELECT_FOCUS_CLASS_NAME =
  "outline-none focus-visible:ring-1 focus-visible:ring-ring/60 focus-visible:ring-inset";

const SURFACE_TAB_ACTIVE_SELECTOR = "[data-surface-tab-active]";

function withTooltip(tooltip: ReactNode, element: ReactElement): ReactElement {
  if (tooltip === undefined || tooltip === null) return element;
  return (
    <Tooltip>
      <TooltipTrigger render={element} />
      <TooltipPopup side="bottom">{tooltip}</TooltipPopup>
    </Tooltip>
  );
}

export function SurfaceTabChip({
  icon,
  label,
  active,
  title,
  tooltip,
  leading,
  trailing,
  className,
  labelClassName,
  closeLabel,
  closePlacement,
  selectionAria,
  tabId,
  tabPanelId,
  onSelect,
  onPointerDown,
  onClose,
  onLabelDoubleClick,
  onContextMenu,
  sortable,
}: {
  icon: ReactNode;
  label: ReactNode;
  active?: boolean | undefined;
  title?: string | undefined;
  tooltip?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  className?: string | undefined;
  labelClassName?: string | undefined;
  closeLabel?: string | undefined;
  closePlacement?: "icon" | "trailing" | undefined;
  selectionAria?: "pressed" | "current" | "tab" | undefined;
  tabId?: string | undefined;
  tabPanelId?: string | undefined;
  onSelect?: (() => void) | undefined;
  onPointerDown?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  onLabelDoubleClick?: (() => void) | undefined;
  onContextMenu?: ((position: { x: number; y: number }) => void) | undefined;
  // Pointer activators only: dnd-kit's `attributes` would add a second role and tab stop and advertise a keyboard drag.
  sortable?:
    | {
        setNodeRef: (node: HTMLElement | null) => void;
        style: CSSProperties;
        listeners: DraggableSyntheticListeners;
      }
    | undefined;
}) {
  const trailingClose = closePlacement === "trailing";
  const handleClose = (event: MouseEvent) => {
    event.stopPropagation();
    onClose?.();
  };
  const glyph = (
    <span className="relative flex size-4 shrink-0 items-center justify-center">{icon}</span>
  );
  const labelClassNames = cn(
    "flex min-w-0 items-center gap-1.5 text-left",
    trailingClose &&
      cn(
        "flex-1 gap-2 self-stretch rounded-[inherit] pl-2.5",
        !onClose
          ? "pr-2.5"
          : active
            ? "pr-8"
            : "pr-2.5 group-focus-within/dock-tab:pr-8 group-hover/dock-tab:pr-8",
      ),
    labelClassName,
  );
  const labelContent = (
    <>
      {trailingClose ? glyph : null}
      {leading}
      <span className={trailingClose ? "min-w-0 flex-1 truncate-fade truncate-fade-4" : "truncate"}>
        {label}
      </span>
      {trailing}
    </>
  );

  return (
    <div
      ref={sortable?.setNodeRef}
      style={sortable?.style}
      {...sortable?.listeners}
      onPointerDown={(event) => {
        if (
          event.button === 0 &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey
        ) {
          onPointerDown?.();
        }
        sortable?.listeners?.onPointerDown?.(event);
      }}
      data-surface-tab=""
      data-surface-tab-active={active ? "" : undefined}
      className={cn(
        "group/dock-tab relative [-webkit-app-region:no-drag]",
        trailingClose
          ? cn(
              CHAT_SURFACE_CHIP_CLASS_NAME,
              "relative flex !h-8 min-w-0 items-center rounded-md px-0 squircle",
            )
          : cn(DOCK_TAB_CHIP_CLASS_NAME, icon === null && "ps-2.5"),
        active && CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME,
        className,
      )}
      {...middleClickCloseHandlers(onClose)}
      onContextMenu={
        onContextMenu
          ? (event) => {
              event.preventDefault();
              onContextMenu({ x: event.clientX, y: event.clientY });
            }
          : undefined
      }
    >
      {trailingClose ? null : onClose ? (
        <button
          type="button"
          className={DOCK_TAB_ICON_SLOT_CLASS_NAME}
          aria-label={closeLabel}
          title={closeLabel}
          onPointerDown={sortable ? (event) => event.stopPropagation() : undefined}
          onClick={handleClose}
        >
          <span
            className={cn("flex items-center justify-center", DOCK_TAB_ICON_HOVER_HIDE_CLASS_NAME)}
          >
            {icon}
          </span>
          <CentralIcon name="cross-small" className={DOCK_TAB_CLOSE_GLYPH_CLASS_NAME} />
        </button>
      ) : icon === null ? null : (
        glyph
      )}
      {onSelect ? (
        withTooltip(
          tooltip,
          <button
            type="button"
            className={cn(labelClassNames, SURFACE_TAB_SELECT_FOCUS_CLASS_NAME)}
            title={tooltip ? undefined : title}
            {...(selectionAria === "current"
              ? { "aria-current": active ? ("page" as const) : undefined }
              : selectionAria === "tab"
                ? {
                    role: "tab",
                    id: tabId,
                    "aria-selected": active ?? false,
                    "aria-controls": tabPanelId,
                  }
                : { "aria-pressed": active })}
            onClick={(event) => {
              event.stopPropagation();
              onSelect();
            }}
            onDoubleClick={onLabelDoubleClick}
          >
            {labelContent}
          </button>,
        )
      ) : (
        <span className={labelClassNames} title={title}>
          {labelContent}
        </span>
      )}
      {trailingClose && onClose ? (
        <button
          type="button"
          className={cn(
            SURFACE_TAB_TRAILING_CLOSE_CLASS_NAME,
            // Stays hit-testable: after a close the browser can lag a frame on :hover, so a rapid second click must still close; touch taps select.
            active
              ? "opacity-100"
              : "opacity-0 group-focus-within/dock-tab:opacity-100 group-hover/dock-tab:opacity-100 pointer-coarse:pointer-events-none",
          )}
          aria-label={closeLabel}
          title={closeLabel}
          onPointerDown={sortable ? (event) => event.stopPropagation() : undefined}
          onClick={handleClose}
        >
          <CentralIcon name="cross-small" className="size-4 shrink-0" />
        </button>
      ) : null}
    </div>
  );
}

export function SurfaceTabStrip({
  activeKey,
  dividers,
  className,
  children,
  ...props
}: ComponentProps<"div"> & {
  activeKey?: string | null | undefined;
  dividers?: boolean | undefined;
}) {
  const stripRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip || activeKey === null || activeKey === undefined) {
      return;
    }
    const revealActiveTab = () => {
      const activeTab = strip.querySelector<HTMLElement>(SURFACE_TAB_ACTIVE_SELECTOR);
      if (activeTab) {
        scrollTabIntoView(strip, activeTab);
      }
    };
    // No reveal here: reading tab geometry would force a sync layout; a fresh observer reports once after the painting frame's layout.
    const resizeObserver = new ResizeObserver(revealActiveTab);
    resizeObserver.observe(strip);
    const mutationObserver = new MutationObserver(revealActiveTab);
    mutationObserver.observe(strip, { childList: true });
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [activeKey]);

  useHorizontalWheelScroll(stripRef);

  return (
    <div
      ref={stripRef}
      {...props}
      className={cn(
        "flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-contain [scrollbar-width:none] scroll-fade-x [--scroll-fade-size:1.5rem] [&::-webkit-scrollbar]:hidden",
        dividers && "surface-tab-dividers",
        className,
      )}
    >
      {children}
    </div>
  );
}

export const CHAT_HEADER_ICON_CONTROL_CLASS_NAME =
  "!size-7 shrink-0 rounded-lg squircle [&_svg,&_[data-slot=central-icon]]:mx-0";

export const DOCK_HEADER_ICON_BUTTON_CLASS = CHAT_HEADER_ICON_CONTROL_CLASS_NAME;

export const CHAT_HEADER_SPLIT_LEADING_CLASS_NAME = "rounded-e-none border-e-0";

export const CHAT_HEADER_SPLIT_TRAILING_CLASS_NAME = "rounded-s-none border-s-0";

export function ChatHeaderSplitGroup({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className={cn("inline-flex items-stretch", className)}>
      {children}
    </div>
  );
}

export function ChatHeaderSplitDivider() {
  return <div aria-hidden="true" className="w-px self-stretch bg-border" />;
}

export function ChatHeaderGroupDivider() {
  return (
    <div
      aria-hidden="true"
      className="h-(--app-chrome-divider-height) w-px shrink-0 bg-(--app-chrome-divider-color)"
    />
  );
}

export type { DiffRenderMode } from "../../diffRenderMode";

export type ChatHeaderControlTone = "plain" | "outline" | "surface";

export function chatHeaderControlVariant(
  tone: ChatHeaderControlTone,
): NonNullable<ComponentProps<typeof Button>["variant"]> {
  return tone === "outline" ? "chrome-outline" : "chrome";
}

function chatHeaderIconStrengthClassName(tone: ChatHeaderControlTone): string {
  return tone === "surface"
    ? cn(
        CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME,
        "[&_[data-slot=central-icon]]:!opacity-70 [&_svg]:!size-4 [&_svg]:!opacity-70 [&_[data-slot=central-icon]]:!size-4",
      )
    : CHAT_HEADER_ICON_STRENGTH_CLASS_NAME;
}

type ChatHeaderButtonBaseProps = Omit<ComponentProps<typeof Button>, "variant" | "size"> & {
  tone?: ChatHeaderControlTone;
};

export const ChatHeaderButton = forwardRef<HTMLButtonElement, ChatHeaderButtonBaseProps>(
  function ChatHeaderButton({ tone: toneProp, className, ...props }, ref) {
    const tone = toneProp ?? "outline";
    return (
      <Button
        {...props}
        ref={ref}
        size="xs"
        variant={chatHeaderControlVariant(tone)}
        className={cn(
          CHAT_HEADER_CONTROL_CLASS_NAME,
          CHAT_HEADER_ICON_STRENGTH_CLASS_NAME,
          className,
        )}
      />
    );
  },
);

type ChatHeaderIconButtonBaseProps = Omit<
  ComponentProps<typeof Button>,
  "variant" | "size" | "aria-label"
> & {
  label: string;
  tone?: ChatHeaderControlTone;
  children?: ReactNode;
};

export const ChatHeaderIconButton = forwardRef<HTMLButtonElement, ChatHeaderIconButtonBaseProps>(
  function ChatHeaderIconButton({ label, tone: toneProp, className, children, ...props }, ref) {
    const tone = toneProp ?? "plain";
    return (
      <Button
        {...props}
        ref={ref}
        aria-label={label}
        size="icon-xs"
        variant={chatHeaderControlVariant(tone)}
        className={cn(
          CHAT_HEADER_ICON_CONTROL_CLASS_NAME,
          chatHeaderIconStrengthClassName(tone),
          className,
        )}
      >
        {children}
      </Button>
    );
  },
);

export interface SurfacePanelToggleState {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly attention?: boolean;
  readonly attentionCount?: number;
}

const SURFACE_PANEL_TOGGLE_CLASS_NAME = cn(
  CHAT_HEADER_TOGGLE_CLASS_NAME,
  "!size-7 [&_svg,&_[data-slot=central-icon]]:mx-0",
);

export function SurfacePanelToggle({
  state,
  icon,
  ariaLabel,
  tooltip,
}: {
  state: SurfacePanelToggleState;
  icon: LucideIcon;
  ariaLabel: string;
  tooltip: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Toggle
            className={SURFACE_PANEL_TOGGLE_CLASS_NAME}
            pressed={state.open}
            onPressedChange={state.onOpenChange}
            aria-label={
              state.attentionCount
                ? t("workspace:hubAttentionCount", { count: state.attentionCount })
                : state.attention
                  ? t("chat:needsAttention", { value0: ariaLabel })
                  : ariaLabel
            }
            variant="default"
            size="xs"
          >
            <SurfaceChipIcon icon={icon} className="size-4" />
            {state.attentionCount ? (
              <span
                aria-hidden
                className="absolute -right-1 -top-1 min-w-4 rounded-full bg-amber-300 px-1 text-ui-xs leading-4 text-black"
              >
                {state.attentionCount}
              </span>
            ) : state.attention ? (
              <span
                className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-amber-500 dark:bg-amber-300/90"
                aria-hidden
              />
            ) : null}
          </Toggle>
        }
      />
      <TooltipPopup side="bottom">{tooltip}</TooltipPopup>
    </Tooltip>
  );
}
