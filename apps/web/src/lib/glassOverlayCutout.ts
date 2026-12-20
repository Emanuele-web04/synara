// Chromium composites the blurred copy over the sharp original, so text stays readable through a thin fill; clip the root instead.

import { FLOATING_OVERLAY_SURFACE_CLASS_NAME } from "~/surfaceStyles";

// Hover cards appear on every row crossing; re-clipping the app for each changes compositing, so they get a dense fill in index.css.
const HOVER_OVERLAY_SELECTOR = '[data-slot="tooltip-popup"], [data-slot="preview-card-popup"]';

const OVERLAY_SELECTOR = `:is(.${FLOATING_OVERLAY_SURFACE_CLASS_NAME}, .composer-picker-menu-surface, .chat-composer-surface):not(${HOVER_OVERLAY_SELECTOR})`;

const MIN_OVERLAY_OPACITY = 0.5;

/** Stop after a few unchanged frames when overlays are stable so scroll/resize does not spin 31 rAF ticks. */
const UNCHANGED_FRAMES_BEFORE_STOP = 4;
const IDLE_FRAMES_BEFORE_STOP = 30;

/** An overlay on another portaled layer cannot be cut out from under, so index.css gives it a near-opaque fill instead. */
const BACKED_OVERLAY_ATTRIBUTE = "data-glass-backed";

const backedOverlays = new WeakMap<HTMLElement, boolean>();

export function computedColorAlpha(color: string): number {
  if (color === "transparent") return 0;
  const match = color.startsWith("rgba(")
    ? color.match(/,\s*([\d.]+)\s*\)$/)
    : color.match(/\/\s*([\d.]+)\s*\)$/);
  return match ? Number(match[1]) : 1;
}

const MIN_BACKING_ALPHA = 0.5;

function isBackedByPortaledLayer(overlay: HTMLElement, root: HTMLElement): boolean {
  const rect = overlay.getBoundingClientRect();
  const stack = document.elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  for (const element of stack) {
    // Ancestors include the body, whose coat must never count as a backing layer.
    if (overlay.contains(element) || element.contains(overlay)) continue;
    if (root.contains(element)) return false;
    const style = getComputedStyle(element);
    if (
      style.backgroundImage !== "none" ||
      computedColorAlpha(style.backgroundColor) >= MIN_BACKING_ALPHA
    ) {
      return true;
    }
  }
  return false;
}

interface CutoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

function n(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundedRectPath(rect: CutoutRect): string {
  const { x, y, width: w, height: h } = rect;
  const r = Math.max(0, Math.min(rect.radius, w / 2, h / 2));
  return [
    `M${n(x + r)} ${n(y)}`,
    `H${n(x + w - r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + w)} ${n(y + r)}`,
    `V${n(y + h - r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + w - r)} ${n(y + h)}`,
    `H${n(x + r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y + h - r)}`,
    `V${n(y + r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + r)} ${n(y)}`,
    "Z",
  ].join(" ");
}

function inverseRectPath(width: number, height: number, rect: CutoutRect): string {
  return `M0 0 H${Math.ceil(width)} V${Math.ceil(height)} H0 Z ${roundedRectPath(rect)}`;
}

function isCoveringOverlay(element: HTMLElement): boolean {
  if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  return Number(getComputedStyle(element).opacity) >= MIN_OVERLAY_OPACITY;
}

function cutoutRectWithin(element: HTMLElement, box: DOMRect): CutoutRect {
  const rect = element.getBoundingClientRect();
  return {
    x: rect.x - box.x,
    y: rect.y - box.y,
    width: rect.width,
    height: rect.height,
    radius: Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0,
  };
}

// In-page raised surfaces cannot be cut from the root or the hole takes them too; their wrapper's siblings get the hole.

const IN_PAGE_SURFACE_SELECTOR = ".chat-raised-panel-surface, .chat-composer-surface";

const inPageOverlayWrappers = new Set<HTMLElement>();
let cutoutId = 0;
let scheduleInstalledCutout: (() => void) | null = null;

export function registerInPageGlassOverlay(wrapper: HTMLElement): () => void {
  inPageOverlayWrappers.add(wrapper);
  const observer = new MutationObserver(() => scheduleInstalledCutout?.());
  // Hidden Git/preview content updates must not restart the frame loop; visible surfaces are already measured every frame.
  observer.observe(wrapper, { attributes: true, attributeFilter: ["aria-hidden"] });
  scheduleInstalledCutout?.();
  return () => {
    observer.disconnect();
    inPageOverlayWrappers.delete(wrapper);
    scheduleInstalledCutout?.();
  };
}

export function installGlassOverlayCutout(root: HTMLElement): () => void {
  const documentElement = document.documentElement;
  const observedContainers = new WeakSet<Node>();
  type CutoutBox = { width: number; height: number; rects: CutoutRect[] };
  const applied = new Map<
    HTMLElement,
    {
      previous: string;
      signature: string;
      definitions?: SVGGElement;
    }
  >();
  const svgNamespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:fixed;width:0;height:0;pointer-events:none";
  const defs = document.createElementNS(svgNamespace, "defs");
  svg.append(defs);
  let frame: number | null = null;
  let idleFrames = 0;
  let unchangedFrames = 0;
  const observedOverlayElements = new Set<HTMLElement>();

  const applyClipPaths = (next: Map<HTMLElement, CutoutBox>): boolean => {
    let changed = false;
    for (const [element, state] of applied) {
      if (next.has(element)) continue;
      element.style.clipPath = state.previous;
      state.definitions?.remove();
      applied.delete(element);
      changed = true;
    }
    for (const [element, box] of next) {
      const signature = JSON.stringify(box);
      const state = applied.get(element) ?? { previous: element.style.clipPath, signature: "" };
      if (state.signature === signature) continue;
      changed = true;
      state.signature = signature;
      state.definitions?.remove();
      if (box.rects.length === 1) {
        element.style.clipPath = `path(evenodd, "${inverseRectPath(box.width, box.height, box.rects[0]!)}")`;
      } else {
        // Even-odd holes in one path XOR where overlays overlap; intersecting inverse clips keeps the shared area hidden.
        if (!svg.isConnected) document.body.append(svg);
        const group = document.createElementNS(svgNamespace, "g");
        const prefix = `glass-cutout-${++cutoutId}`;
        for (const [index, rect] of box.rects.entries()) {
          const clip = document.createElementNS(svgNamespace, "clipPath");
          clip.id = `${prefix}-${index}`;
          clip.setAttribute("clipPathUnits", "userSpaceOnUse");
          const path = document.createElementNS(svgNamespace, "path");
          path.setAttribute("clip-rule", "evenodd");
          path.setAttribute("d", inverseRectPath(box.width, box.height, rect));
          if (index > 0) path.setAttribute("clip-path", `url(#${prefix}-${index - 1})`);
          clip.append(path);
          group.append(clip);
        }
        defs.append(group);
        state.definitions = group;
        element.style.clipPath = `url(#${prefix}-${box.rects.length - 1})`;
      }
      applied.set(element, state);
    }
    return changed;
  };

  const addCutout = (
    next: Map<HTMLElement, CutoutBox>,
    element: HTMLElement,
    overlays: HTMLElement[],
  ) => {
    const box = element.getBoundingClientRect();
    const rects = overlays
      .map((overlay) => cutoutRectWithin(overlay, box))
      .filter(
        (rect) =>
          rect.width > 0 &&
          rect.height > 0 &&
          rect.x < box.width &&
          rect.y < box.height &&
          rect.x + rect.width > 0 &&
          rect.y + rect.height > 0,
      );
    if (rects.length === 0) return;
    const previous = next.get(element);
    next.set(element, {
      width: box.width,
      height: box.height,
      rects: [...(previous?.rects ?? []), ...rects],
    });
  };

  const collectPortaledCutouts = (
    next: Map<HTMLElement, CutoutBox>,
    activeOverlays: Set<HTMLElement>,
  ): number => {
    const overlays: HTMLElement[] = [];
    for (const child of document.body.children) {
      if (child === root || child === svg) continue;
      if (child.matches(OVERLAY_SELECTOR)) overlays.push(child as HTMLElement);
      overlays.push(...child.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR));
    }
    const covering: HTMLElement[] = [];
    const onPage: HTMLElement[] = [];
    for (const overlay of overlays) {
      if (!isCoveringOverlay(overlay)) {
        backedOverlays.delete(overlay);
        overlay.removeAttribute(BACKED_OVERLAY_ATTRIBUTE);
        continue;
      }
      covering.push(overlay);
      activeOverlays.add(overlay);
      let backed = backedOverlays.get(overlay);
      if (backed === undefined) {
        backed = isBackedByPortaledLayer(overlay, root);
        backedOverlays.set(overlay, backed);
      }
      if (overlay.hasAttribute(BACKED_OVERLAY_ATTRIBUTE) !== backed) {
        overlay.toggleAttribute(BACKED_OVERLAY_ATTRIBUTE, backed);
      }
      if (!backed) onPage.push(overlay);
    }
    addCutout(next, root, onPage);
    return covering.length;
  };

  const collectInPageCutouts = (
    next: Map<HTMLElement, CutoutBox>,
    activeOverlays: Set<HTMLElement>,
  ): number => {
    if (documentElement.dataset.windowTranslucency !== "window") return 0;
    let covering = 0;
    for (const wrapper of inPageOverlayWrappers) {
      const surface = wrapper.querySelector<HTMLElement>(IN_PAGE_SURFACE_SELECTOR);
      if (!surface || !wrapper.parentElement || !isCoveringOverlay(surface)) continue;
      covering += 1;
      activeOverlays.add(surface);
      for (const sibling of wrapper.parentElement.children) {
        if (!(sibling instanceof HTMLElement) || sibling === wrapper) continue;
        if (inPageOverlayWrappers.has(sibling) && sibling.getAttribute("aria-hidden") !== "true")
          continue;
        addCutout(next, sibling, [surface]);
      }
    }
    return covering;
  };

  let overlayResizeObserver: ResizeObserver | null = null;
  const syncOverlayResizeObservers = (activeElements: Set<HTMLElement>) => {
    if (!overlayResizeObserver) return;
    for (const el of observedOverlayElements) {
      if (!activeElements.has(el)) {
        overlayResizeObserver.unobserve(el);
        observedOverlayElements.delete(el);
      }
    }
    for (const el of activeElements) {
      if (!observedOverlayElements.has(el)) {
        overlayResizeObserver.observe(el);
        observedOverlayElements.add(el);
      }
    }
  };

  const tick = () => {
    frame = null;
    const next = new Map<HTMLElement, CutoutBox>();
    const activeOverlays = new Set<HTMLElement>();
    const covering =
      documentElement.dataset.windowMaterial === "translucent"
        ? collectPortaledCutouts(next, activeOverlays) + collectInPageCutouts(next, activeOverlays)
        : 0;
    syncOverlayResizeObservers(activeOverlays);
    const changed = applyClipPaths(next);
    if (covering > 0) {
      idleFrames = 0;
      unchangedFrames = changed ? 0 : unchangedFrames + 1;
      if (unchangedFrames > UNCHANGED_FRAMES_BEFORE_STOP) return;
    } else {
      unchangedFrames = 0;
      idleFrames += 1;
      if (idleFrames > IDLE_FRAMES_BEFORE_STOP) return;
    }
    frame = requestAnimationFrame(tick);
  };

  const schedule = () => {
    idleFrames = 0;
    unchangedFrames = 0;
    if (frame === null) frame = requestAnimationFrame(tick);
  };
  scheduleInstalledCutout = schedule;
  if (typeof ResizeObserver !== "undefined") {
    overlayResizeObserver = new ResizeObserver(schedule);
    overlayResizeObserver.observe(root);
  }
  const onViewportChange = (event: Event) => {
    if (applied.size === 0 && inPageOverlayWrappers.size === 0) {
      return;
    }
    // Inner transcript scrolls cannot move fixed/portaled overlays or wrappers outside that scroll container.
    if (
      event.type === "scroll" &&
      event.target instanceof HTMLElement &&
      event.target !== document.documentElement &&
      event.target !== document.body
    ) {
      const target = event.target;
      let affectsOverlay = false;
      for (const overlay of observedOverlayElements) {
        if (target.contains(overlay)) {
          affectsOverlay = true;
          break;
        }
      }
      if (!affectsOverlay) {
        for (const wrapper of inPageOverlayWrappers) {
          if (target.contains(wrapper)) {
            affectsOverlay = true;
            break;
          }
        }
      }
      if (!affectsOverlay) return;
    }
    schedule();
  };
  window.addEventListener("resize", onViewportChange, { passive: true });
  window.addEventListener("scroll", onViewportChange, { capture: true, passive: true });

  // Portaled overlays mount inside containers appended to the body, never inside the root, so
  // the root's own (very busy) subtree is not observed.
  const containerObserver = new MutationObserver(schedule);
  const observeContainers = () => {
    for (const child of document.body.children) {
      if (child === root || child === svg || observedContainers.has(child)) continue;
      observedContainers.add(child);
      containerObserver.observe(child, { attributes: true, childList: true, subtree: true });
    }
  };
  const bodyObserver = new MutationObserver(() => {
    observeContainers();
    schedule();
  });
  bodyObserver.observe(document.body, { childList: true });
  const materialObserver = new MutationObserver(schedule);
  materialObserver.observe(documentElement, {
    attributes: true,
    attributeFilter: ["data-window-material", "data-window-translucency"],
  });
  observeContainers();
  schedule();

  return () => {
    bodyObserver.disconnect();
    containerObserver.disconnect();
    materialObserver.disconnect();
    overlayResizeObserver?.disconnect();
    observedOverlayElements.clear();
    window.removeEventListener("resize", onViewportChange);
    window.removeEventListener("scroll", onViewportChange, { capture: true });
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    scheduleInstalledCutout = null;
    applyClipPaths(new Map());
    svg.remove();
  };
}
