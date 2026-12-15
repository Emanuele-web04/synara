// FILE: hostWindow.ts
// Purpose: The window a component renders in. The app's own window by default; a page drawn
//          into another window (a surface) provides that one, so its key listeners hear its keys
//          and never the main window's.
// Layer: Web UI utility
// Exports: HostWindowContext, useHostWindow, useInsideSurface

import { createContext, useContext } from "react";

export const HostWindowContext = createContext<Window | null>(null);

export function useHostWindow(): Window {
  // `globalThis.window`: rendering to markup on a server has no window, and runs no effects.
  return useContext(HostWindowContext) ?? globalThis.window;
}

/** True inside a pop-out (surface) window, where the main window's chrome has no place. */
export function useInsideSurface(): boolean {
  return useContext(HostWindowContext) !== null;
}
