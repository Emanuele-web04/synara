// FILE: portalContainer.tsx
// Purpose: Lets popups (menus, popovers, tooltips, selects) open in the document that
//          holds their trigger when that is not the app's main document: the notch
//          island's mini chat is drawn into its own native window.
// Layer: UI primitive support
// Exports: PortalContainerProvider, inPortalContainer

import { type ComponentType, createContext, type ReactNode, useContext } from "react";

const PortalContainerContext = createContext<HTMLElement | undefined>(undefined);

/** Popups rendered below open inside `container`; without one they use the page body. */
export function PortalContainerProvider({
  container,
  children,
}: {
  container: HTMLElement;
  children: ReactNode;
}) {
  return (
    <PortalContainerContext.Provider value={container}>{children}</PortalContainerContext.Provider>
  );
}

export function usePortalWindow() {
  return useContext(PortalContainerContext)?.ownerDocument.defaultView ?? window;
}

/** A Base UI portal that follows the nearest `PortalContainerProvider`. */
export function inPortalContainer<Props extends object>(
  Portal: ComponentType<Props & { container?: HTMLElement | undefined }>,
): ComponentType<Props> {
  return function ContainedPortal(props: Props) {
    const container = useContext(PortalContainerContext);
    return <Portal {...props} {...(container ? { container } : {})} />;
  };
}
