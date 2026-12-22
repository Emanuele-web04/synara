// FILE: matesSidebarView.ts
// Purpose: How the Mates sidebar is set for this window: which computer's mates it lists (its
//          computer filter). The sidebar renders from it and Cmd-1..9 pick mates in the order it
//          leaves on screen.
// Layer: UI state store
// Exports: useMatesSidebarView

import { create } from "zustand";

import type { MatesComputerScope } from "./remoteMates.logic";

interface MatesSidebarViewState {
  readonly scope: MatesComputerScope;
  readonly setScope: (scope: MatesComputerScope) => void;
}

export const useMatesSidebarView = create<MatesSidebarViewState>()((set) => ({
  scope: "here",
  setScope: (scope) => set({ scope }),
}));
