// FILE: surfaceStore.ts
// Purpose: The open surfaces, saved on this device so their windows come back after a relaunch
//          or a reload of the app (the windows themselves die with the renderer that draws them).
// Layer: Web state (zustand, persisted to execution storage)
// Exports: useSurfaceStore, popOutSurface

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { executionStorage } from "~/lib/hosts/executionStorage";

import { newSurfaceId, openSurface, readSavedSurfaces, type Surface } from "./surfaces.logic";

const SURFACES_STORAGE_KEY = "synara:surfaces:v1";

interface SurfaceStore {
  readonly surfaces: readonly Surface[];
  /** Bumped when a surface is asked to come forward (it may already be open). */
  readonly focusRequest: { readonly id: string; readonly at: number } | null;
  open(path: string): string | null;
  update(id: string, patch: Partial<Omit<Surface, "id">>): void;
  close(id: string): void;
}

export const useSurfaceStore = create<SurfaceStore>()(
  persist(
    (set, get) => ({
      surfaces: [],
      focusRequest: null,
      open: (path) => {
        const result = openSurface(get().surfaces, path, newSurfaceId());
        set({
          surfaces: result.surfaces,
          focusRequest: result.id ? { id: result.id, at: Date.now() } : get().focusRequest,
        });
        return result.id;
      },
      update: (id, patch) =>
        set((state) => ({
          surfaces: state.surfaces.map((surface) =>
            surface.id === id ? { ...surface, ...patch } : surface,
          ),
        })),
      close: (id) =>
        set((state) => ({ surfaces: state.surfaces.filter((surface) => surface.id !== id) })),
    }),
    {
      name: SURFACES_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => executionStorage),
      partialize: (state) => ({ surfaces: state.surfaces }),
      merge: (persisted, current) => ({
        ...current,
        surfaces: readSavedSurfaces((persisted as { surfaces?: unknown } | undefined)?.surfaces),
      }),
    },
  ),
);

/** Shows the page at `path` in a window of its own (or brings forward the one showing it). */
export function popOutSurface(path: string): void {
  useSurfaceStore.getState().open(path);
}
