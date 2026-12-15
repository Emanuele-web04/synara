// Electron WebContentsViews render above the DOM regardless of z-index, so overlays broadcast this to hide or restore the native surface.
export const NATIVE_SURFACE_OCCLUSION_SYNC_EVENT = "synara:native-surface-occlusion-sync";
export const NATIVE_SURFACE_MENU_OVERLAY_SELECTOR = "[data-slot='menu-positioner']";

export function notifyNativeSurfaceOcclusionChange(): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(new Event(NATIVE_SURFACE_OCCLUSION_SYNC_EVENT));
}

export function observeNativeSurfaceOverlay(element: HTMLElement | null): (() => void) | undefined {
  if (!element) return;
  const resizeObserver = new ResizeObserver(notifyNativeSurfaceOcclusionChange);
  const mutationObserver = new MutationObserver(notifyNativeSurfaceOcclusionChange);
  resizeObserver.observe(element);
  // Positioners can move or hide without resizing (collision adjustments, keep-mounted menus), so style changes must resync too.
  mutationObserver.observe(element, { attributes: true });
  notifyNativeSurfaceOcclusionChange();
  return () => {
    resizeObserver.disconnect();
    mutationObserver.disconnect();
    notifyNativeSurfaceOcclusionChange();
  };
}
