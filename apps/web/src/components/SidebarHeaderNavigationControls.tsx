// FILE: SidebarHeaderNavigationControls.tsx
// Purpose: Single source for the leading chrome cluster (sidebar toggle + route arrows).
// Layer: Shared web shell chrome
// Depends on: Sidebar state plus AppNavigationButtons

import { DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR } from "@synara/shared/desktopChrome";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CLASS,
  MACOS_FULLSCREEN_ATTRIBUTE,
  RAIL_LAYOUT_TOP_BAR_CLASS,
} from "~/hooks/useDesktopTopBarGutter";
import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { AppNavigationButtons } from "./AppNavigationButtons";
import { SIDEBAR_OFFCANVAS_MOTION_CLASS, SidebarTrigger, useSidebar } from "./ui/sidebar";
import { cn, getNavigatorPlatform, isLinuxPlatform, isMacNavigatorPlatform } from "~/lib/utils";
import { useTranslation } from "~/i18n";
import { useInsideSurface } from "~/lib/hostWindow";

const LEADING_CONTROLS_CLASS = "flex shrink-0 items-center gap-0.5";

/**
 * The leading chrome cluster: the sidebar toggle followed by the route nav arrows.
 *
 * Keeping it in ONE component is what keeps every place it shows visually identical:
 * same trigger tone, icon size, and gap. The wrapper layout (hidden/md:flex, ml-auto, …)
 * varies per host, so it is passed in via `className`; the inner controls stay constant.
 */
export function SidebarLeadingControls({ className }: { className?: string }) {
  const { t } = useTranslation();

  return (
    <div className={cn(LEADING_CONTROLS_CLASS, className)}>
      <SidebarTrigger
        className="size-7 shrink-0 text-[var(--color-text-foreground-tertiary)] hover:text-foreground"
        aria-label={t("workspace:sidebar_toggleThreadSidebar")}
      />
      <AppNavigationButtons className="ms-0" />
    </div>
  );
}

// A route top bar eases its leading padding along with the panel (see `.app-top-bar` in
// index.css), so a box measured as the toggle lands is still short of where it settles.
function pendingLeadingPaddingShift(anchor: HTMLElement, boundary: HTMLElement): number {
  let shift = 0;
  for (
    let element = anchor.parentElement;
    element && element !== boundary;
    element = element.parentElement
  ) {
    for (const animation of element.getAnimations?.() ?? []) {
      if (
        !(animation instanceof CSSTransition) ||
        animation.transitionProperty !== "padding-left" ||
        !(animation.effect instanceof KeyframeEffect)
      ) {
        continue;
      }
      const settled = Number.parseFloat(
        String(animation.effect.getKeyframes().at(-1)?.paddingLeft),
      );
      const current = Number.parseFloat(getComputedStyle(element).paddingLeft);
      if (Number.isFinite(settled) && Number.isFinite(current)) {
        shift += settled - current;
      }
    }
  }
  return shift;
}

type RegisterLeadingControlsAnchor = (element: HTMLElement, fallback: boolean) => () => void;

const DockedControlsVisible = createContext(false);
const LeadingControlsDockContext = createContext<RegisterLeadingControlsAnchor | null>(null);

/**
 * Desktop shell owner of the cluster. The strip over the open panel and the route header
 * of a collapsed one each reserve the cluster's box with a {@link SidebarLeadingControlsSlot};
 * the dock paints the one real cluster over whichever box is mounted. Toggling the panel
 * therefore never remounts the buttons, and they do not ride the route column's slide:
 * the dock targets the box's settled position, not the one it has mid-transition.
 *
 * `routeColumn` is the element that slides with the panel, and `railSlot` the fixed rail
 * whose right edge is where that column settles once the panel is collapsed.
 */
export function SidebarLeadingControlsDock({
  routeColumn,
  railSlot,
  children,
}: {
  routeColumn: HTMLElement | null;
  railSlot: HTMLElement | null;
  children: ReactNode;
}) {
  const { isMobile, open } = useSidebar();
  const anchors = useRef(new Set<HTMLElement>());
  const fallbackAnchor = useRef<HTMLElement | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number; animate: boolean } | null>(null);
  const registerAnchor = useCallback<RegisterLeadingControlsAnchor>((element, fallback) => {
    const selectLeadingAnchor = () => {
      // Split panes reserve several boxes; shell chrome belongs to the first header.
      let leading: HTMLElement | null = null;
      for (const candidate of anchors.current) {
        if (
          !leading ||
          candidate.compareDocumentPosition(leading) & Node.DOCUMENT_POSITION_FOLLOWING
        ) {
          leading = candidate;
        }
      }
      setAnchor(leading ?? fallbackAnchor.current);
    };
    if (fallback) fallbackAnchor.current = element;
    else anchors.current.add(element);
    selectLeadingAnchor();
    return () => {
      if (fallbackAnchor.current === element) fallbackAnchor.current = null;
      anchors.current.delete(element);
      selectLeadingAnchor();
    };
  }, []);

  useLayoutEffect(() => {
    if (!anchor) {
      setPosition(null);
      return;
    }
    const routeAnchor = routeColumn && railSlot && routeColumn.contains(anchor);
    const routeSlot = routeAnchor ? anchor.closest("[data-sidebar-leading-slot]") : null;
    // Only the route header that owns the dock may borrow space over the rail.
    routeSlot?.setAttribute("data-docked", "");
    const measure = () => {
      const rect = anchor.getBoundingClientRect();
      const x = routeAnchor
        ? rect.left -
          routeColumn.getBoundingClientRect().left +
          railSlot.getBoundingClientRect().right +
          pendingLeadingPaddingShift(anchor, routeColumn)
        : rect.left;
      const y = rect.top;
      setPosition((current) =>
        current && current.x === x && current.y === y ? current : { x, y, animate: !!current },
      );
    };
    measure();
    window.addEventListener("resize", measure);

    // Fullscreen on macOS and the GNOME layout reply can move the anchor without a resize.
    const topBar =
      isDesktopPresentation && (isMacNavigatorPlatform() || isLinuxPlatform(getNavigatorPlatform()))
        ? anchor.closest(`.app-shell-top-strip, .${RAIL_LAYOUT_TOP_BAR_CLASS}`)
        : null;
    let gutterObserver: MutationObserver | undefined;
    if (topBar) {
      const root = document.documentElement;
      const readGutter = () =>
        !root.hasAttribute(MACOS_FULLSCREEN_ATTRIBUTE) &&
        topBar.classList.contains(DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CLASS)
          ? root.style.getPropertyValue(DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR)
          : null;
      let gutter = readGutter();
      gutterObserver = new MutationObserver(() => {
        const nextGutter = readGutter();
        if (nextGutter === gutter) return;
        gutter = nextGutter;
        measure();
      });
      gutterObserver.observe(topBar, { attributeFilter: ["class"] });
      gutterObserver.observe(root, { attributeFilter: ["style", MACOS_FULLSCREEN_ATTRIBUTE] });
    }
    return () => {
      routeSlot?.removeAttribute("data-docked");
      gutterObserver?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [anchor, railSlot, routeColumn]);

  // Phones keep the cluster inside the host header (the drawer floats over content).
  const contextValue = useMemo(
    () => (isMobile ? null : registerAnchor),
    [isMobile, registerAnchor],
  );

  return (
    <LeadingControlsDockContext.Provider value={contextValue}>
      {/* Fixed painting must not put the leading controls after route content in tab order. */}
      {!isMobile && position ? (
        <div
          className={cn(
            "fixed top-0 left-0 z-30 font-system-ui [-webkit-app-region:no-drag]",
            // Where the two boxes differ (no traffic-light gutter), glide with the panel.
            position.animate &&
              cn(
                "transition-transform motion-reduce:transition-none",
                SIDEBAR_OFFCANVAS_MOTION_CLASS,
              ),
          )}
          data-sidebar-leading-rail={railSlot ? "" : undefined}
          style={{
            transform: `translate3d(var(--fullscreen-leading-controls-x, ${position.x}px), ${position.y}px, 0)`,
          }}
        >
          <SidebarLeadingControls />
        </div>
      ) : null}
      <DockedControlsVisible.Provider value={!isMobile && !open && !!anchor}>
        {children}
      </DockedControlsVisible.Provider>
    </LeadingControlsDockContext.Provider>
  );
}

// Reserve the cluster's responsive footprint and exclude it while controls are shown.
// Electron applies drag rectangles in document order, after the earlier dock's no-drag box.
// An overflow-clipped inactive slot still has a border box, so it must not emit no-drag.
function SidebarLeadingControlsAnchor({
  register,
  active = true,
  fallback = false,
}: {
  register?: RegisterLeadingControlsAnchor;
  active?: boolean;
  fallback?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () => (active && ref.current ? register?.(ref.current, fallback) : undefined),
    [active, fallback, register],
  );

  return (
    <div
      ref={ref}
      data-sidebar-leading-space={!register ? "" : undefined}
      aria-hidden
      className={cn(LEADING_CONTROLS_CLASS, active && "[-webkit-app-region:no-drag]")}
    >
      <div className="size-7 shrink-0 sm:size-6" />
      {isDesktopPresentation ? (
        <div className="flex shrink-0 items-center gap-0.5">
          <div className="size-8 sm:size-7" />
          <div className="size-8 sm:size-7" />
        </div>
      ) : null}
    </div>
  );
}

/** Headers covering the chat (editor and maximized panels) leave room for the existing
 * dock without claiming its position, even under the right panel's own SidebarProvider. */
export function DockedNavigationSpace() {
  return useContext(DockedControlsVisible) ? <SidebarLeadingControlsAnchor /> : null;
}

/**
 * Where a host places the cluster: a reserved box under a
 * {@link SidebarLeadingControlsDock}, the cluster itself anywhere else.
 */
export function SidebarLeadingControlsSlot({ fallback = false }: { fallback?: boolean }) {
  const register = useContext(LeadingControlsDockContext);
  return register ? (
    <SidebarLeadingControlsAnchor register={register} fallback={fallback} />
  ) : (
    <SidebarLeadingControls />
  );
}

/**
 * Host-header variant: only appears once the strip over the panel is gone (sidebar
 * collapsed, or mobile where the drawer floats over content).
 *
 * Under a {@link SidebarLeadingControlsDock} the reserved box stays mounted and opens along
 * the inline axis in step with the panel's slide, so the title next to it glides to its new
 * offset instead of jumping there on the toggle. `collapsedGapClassName` is the negative
 * end margin that cancels the host row's flex gap while the box is closed (a zero-width
 * flex item still takes a gap); `className` pads the open box.
 */
export function SidebarHeaderNavigationControls({
  className,
  collapsedGapClassName,
}: {
  className?: string;
  collapsedGapClassName?: string;
}) {
  const { isMobile, open } = useSidebar();
  const register = useContext(LeadingControlsDockContext);
  const shown = isMobile || !open;
  // A pop-out window has no sidebar to open: its header keeps only the page.
  const insideSurface = useInsideSurface();
  if (insideSurface) return null;

  if (!register) {
    return shown ? <SidebarLeadingControls {...(className ? { className } : {})} /> : null;
  }

  return (
    <div
      aria-hidden
      data-sidebar-leading-slot
      className={cn(
        "grid shrink-0 transition-[grid-template-columns,margin-inline-end] motion-reduce:transition-none",
        SIDEBAR_OFFCANVAS_MOTION_CLASS,
        shown ? "grid-cols-[1fr]" : cn("grid-cols-[0fr]", collapsedGapClassName),
      )}
    >
      <div className="min-w-0 overflow-hidden">
        <div className={cn("w-max", className)}>
          <SidebarLeadingControlsAnchor register={register} active={shown} />
        </div>
      </div>
    </div>
  );
}
