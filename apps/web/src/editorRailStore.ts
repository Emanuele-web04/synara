import type { ComponentType } from "react";
import { create } from "zustand";

import type { EditorActivityBarItem } from "./lib/editorCenterMode";

export interface EditorRailItem {
  readonly id: EditorActivityBarItem;
  readonly glyph: ComponentType<{ className?: string }>;
  readonly label: string;
  readonly active: boolean;
  readonly onSelect: () => void;
}

interface EditorRailState {
  /** Null while no editor view is mounted. */
  items: ReadonlyArray<EditorRailItem> | null;
  publish: (items: ReadonlyArray<EditorRailItem>) => void;
  clear: () => void;
}

export const useEditorRailStore = create<EditorRailState>((set) => ({
  items: null,
  publish: (items) => set({ items }),
  clear: () => set({ items: null }),
}));
