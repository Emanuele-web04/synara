// FILE: remoteProjectSpacesStore.ts
// Purpose: Persists the controlling computer's Space assignments for Remote projects.

import type { SpaceId } from "@synara/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { getExecutionStorage } from "./lib/hosts/executionStorage";
import { checkoutKey, type CheckoutRef } from "./lib/projectCatalog/model";

interface RemoteProjectSpacesState {
  spaceByCheckout: Readonly<Record<string, SpaceId | null>>;
  pinnedSpaceByCheckout: Readonly<Record<string, SpaceId | null>>;
  /** Checkouts where a pin wrote the explicit unassigned marker, so unpinning clears only that. */
  pinnedUnassignedByCheckout: Readonly<Record<string, true>>;
  togglePin: (key: string, spaceId: SpaceId | null) => void;
  forgetCheckout: (key: string) => void;
  reconcileSpaces: (spaceIds: ReadonlySet<SpaceId>) => void;
  assignSpace: (checkout: CheckoutRef, spaceId: SpaceId | null) => void;
}

export const useRemoteProjectSpacesStore = create<RemoteProjectSpacesState>()(
  persist(
    (set) => ({
      spaceByCheckout: {},
      pinnedSpaceByCheckout: {},
      pinnedUnassignedByCheckout: {},
      togglePin: (key, spaceId) =>
        set((state) => {
          const pinnedSpaceByCheckout = { ...state.pinnedSpaceByCheckout };
          const pinnedUnassignedByCheckout = { ...state.pinnedUnassignedByCheckout };
          if (pinnedSpaceByCheckout[key] === spaceId) {
            delete pinnedSpaceByCheckout[key];
            // Clear only the marker the pin itself wrote; a deliberate Unassigned stays.
            if (!pinnedUnassignedByCheckout[key]) return { pinnedSpaceByCheckout };
            delete pinnedUnassignedByCheckout[key];
            const spaceByCheckout = { ...state.spaceByCheckout };
            delete spaceByCheckout[key];
            return { pinnedSpaceByCheckout, pinnedUnassignedByCheckout, spaceByCheckout };
          }
          pinnedSpaceByCheckout[key] = spaceId;
          // Keep a pinned unassigned checkout visible when its last chat closes.
          if (spaceId !== null || state.spaceByCheckout[key] !== undefined) {
            return { pinnedSpaceByCheckout };
          }
          return {
            pinnedSpaceByCheckout,
            pinnedUnassignedByCheckout: { ...pinnedUnassignedByCheckout, [key]: true as const },
            spaceByCheckout: { ...state.spaceByCheckout, [key]: null },
          };
        }),
      forgetCheckout: (key) =>
        set((state) => {
          if (
            state.spaceByCheckout[key] === undefined &&
            state.pinnedSpaceByCheckout[key] === undefined
          )
            return state;
          const spaceByCheckout = { ...state.spaceByCheckout };
          const pinnedSpaceByCheckout = { ...state.pinnedSpaceByCheckout };
          const pinnedUnassignedByCheckout = { ...state.pinnedUnassignedByCheckout };
          delete spaceByCheckout[key];
          delete pinnedSpaceByCheckout[key];
          delete pinnedUnassignedByCheckout[key];
          return { spaceByCheckout, pinnedSpaceByCheckout, pinnedUnassignedByCheckout };
        }),
      reconcileSpaces: (spaceIds) =>
        set((state) => {
          const removed = Object.entries(state.spaceByCheckout).filter(
            ([, id]) => id !== null && !spaceIds.has(id),
          );
          if (!removed.length) return state;
          const spaceByCheckout = { ...state.spaceByCheckout };
          const pinnedSpaceByCheckout = { ...state.pinnedSpaceByCheckout };
          for (const [key] of removed) {
            spaceByCheckout[key] = null;
            if (pinnedSpaceByCheckout[key] !== undefined) pinnedSpaceByCheckout[key] = null;
          }
          return { spaceByCheckout, pinnedSpaceByCheckout };
        }),
      assignSpace: (checkout, spaceId) => {
        const key = checkoutKey(checkout);
        set((state) => {
          const pinnedUnassignedByCheckout = { ...state.pinnedUnassignedByCheckout };
          delete pinnedUnassignedByCheckout[key];
          if (state.spaceByCheckout[key] === spaceId) {
            // An explicit assignment owns the marker from here on.
            return state.pinnedUnassignedByCheckout[key] === undefined
              ? state
              : { pinnedUnassignedByCheckout };
          }
          const pinnedSpaceByCheckout = { ...state.pinnedSpaceByCheckout };
          if (pinnedSpaceByCheckout[key] !== undefined) pinnedSpaceByCheckout[key] = spaceId;
          return {
            spaceByCheckout: { ...state.spaceByCheckout, [key]: spaceId },
            pinnedSpaceByCheckout,
            pinnedUnassignedByCheckout,
          };
        });
      },
    }),
    {
      name: "synara:remote-project-spaces:v1",
      storage: createJSONStorage(getExecutionStorage),
      partialize: ({ spaceByCheckout, pinnedSpaceByCheckout, pinnedUnassignedByCheckout }) => ({
        spaceByCheckout,
        pinnedSpaceByCheckout,
        pinnedUnassignedByCheckout,
      }),
    },
  ),
);
