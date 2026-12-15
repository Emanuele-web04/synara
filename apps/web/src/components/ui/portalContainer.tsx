// FILE: portalContainer.tsx
// Purpose: Where popups (menus, tooltips, dialogs, selects) portal to. The app's own window uses
//          its <body>; a page drawn into another window (a surface) provides that window's body,
//          so its popups open beside it instead of in the main window.
// Layer: UI primitive
// Exports: PortalContainerContext, withPortalContainer

import { createContext, useContext, type ComponentType } from "react";

export const PortalContainerContext = createContext<HTMLElement | null>(null);

type PortalContainer = HTMLElement | ShadowRoot | null | undefined | { current: unknown };

/** A Base UI Portal that renders into the nearest PortalContainerContext unless told otherwise. */
export function withPortalContainer<P extends { container?: PortalContainer }>(
  Portal: ComponentType<P>,
): ComponentType<P> {
  function PortalInContainer(props: P) {
    const container = useContext(PortalContainerContext);
    return props.container !== undefined || container === null ? (
      <Portal {...props} />
    ) : (
      <Portal {...props} container={container} />
    );
  }
  return PortalInContainer;
}
