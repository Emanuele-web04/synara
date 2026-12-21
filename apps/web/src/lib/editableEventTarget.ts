const EDITABLE_TAG_SELECTOR = "input, textarea, select";

export function isEditableEventTarget(event: globalThis.KeyboardEvent): boolean {
  const target = event.target;
  const view = (target as Node | null)?.ownerDocument?.defaultView;
  if (!(target instanceof (view?.Element ?? Element))) return false;
  if (target.closest(EDITABLE_TAG_SELECTOR) !== null) return true;
  // `isContentEditable` already reflects inherited editability from any
  // contenteditable ancestor, so no manual ancestor walk is needed here.
  return target instanceof (view?.HTMLElement ?? HTMLElement) && target.isContentEditable;
}

/** Toasts render as role="dialog" (with actions) inside these viewports, but never take keys. */
const TOAST_VIEWPORT_SELECTOR =
  '[data-slot="toast-viewport"], [data-slot="toast-viewport-anchored"]';

/**
 * Whether a visible overlay owns keyboard interaction instead of the supplied surface.
 * `ignoreToasts` leaves toasts out: a surface whose keys stay live while notifications
 * show (Synara Infinity's canvas) passes it.
 */
export function hasOpenDismissibleOverlay(
  surface?: Element | null,
  root: ParentNode = document,
  options?: { readonly ignoreToasts?: boolean },
): boolean {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="context-menu-popup"], [data-slot="preview-card-popup"], [data-testid="composer-extras-panel"]',
    ),
  ).some(
    (element) =>
      (!surface || !element.contains(surface)) &&
      !element.closest('[inert], [aria-hidden="true"]') &&
      !(options?.ignoreToasts && element.closest(TOAST_VIEWPORT_SELECTOR)) &&
      element.getClientRects().length > 0,
  );
}
