// FILE: hostWindow.ts
// Purpose: The window a component renders in. The app's own window by default; a page drawn
//          into another window (a surface) provides that one, so its key listeners hear its keys
//          and never the main window's.
// Layer: Web UI utility
// Exports: HostWindowContext, useHostWindow

import { createContext, useContext } from "react";

export const HostWindowContext = createContext<Window | null>(null);

export function useHostWindow(): Window {
  return useContext(HostWindowContext) ?? window;
}
