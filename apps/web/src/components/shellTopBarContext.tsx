// FILE: shellTopBarContext.tsx
// Purpose: Shares the shell's full-width top-bar mode and the active thread tab actions
//          between ChatShell, the top bar, and the chat surface.
// Layer: Shared web shell chrome

import { createContext, useContext, useMemo, useRef, type ReactNode, type RefObject } from "react";

export interface ShellTopBarContextValue {
  readonly hasFullWidthTopBar: boolean;
  readonly closeActiveThreadTabRef: RefObject<(() => boolean) | null>;
  readonly renameActiveThreadRef: RefObject<(() => void) | null>;
}

const DEFAULT_SHELL_TOP_BAR_CONTEXT: ShellTopBarContextValue = {
  hasFullWidthTopBar: false,
  closeActiveThreadTabRef: { current: null },
  renameActiveThreadRef: { current: null },
};

const ShellTopBarContext = createContext<ShellTopBarContextValue>(DEFAULT_SHELL_TOP_BAR_CONTEXT);

export function ShellTopBarProvider({
  hasFullWidthTopBar,
  children,
}: {
  hasFullWidthTopBar: boolean;
  children: ReactNode;
}) {
  const closeActiveThreadTabRef = useRef<(() => boolean) | null>(null);
  const renameActiveThreadRef = useRef<(() => void) | null>(null);
  const value = useMemo<ShellTopBarContextValue>(
    () => ({ hasFullWidthTopBar, closeActiveThreadTabRef, renameActiveThreadRef }),
    [hasFullWidthTopBar],
  );
  return <ShellTopBarContext.Provider value={value}>{children}</ShellTopBarContext.Provider>;
}

export function useShellTopBar(): ShellTopBarContextValue {
  return useContext(ShellTopBarContext);
}

export function useHasFullWidthShellTopBar(): boolean {
  return useShellTopBar().hasFullWidthTopBar;
}
