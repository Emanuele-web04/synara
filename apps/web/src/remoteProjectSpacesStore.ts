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
  togglePin: (key: string, spaceId: SpaceId | null) => void;
  assignSpace: (checkout: CheckoutRef, spaceId: SpaceId | null) => void;
}

export const useRemoteProjectSpacesStore = create<RemoteProjectSpacesState>()(
  persist(
    (set) => ({
      spaceByCheckout: {},
      pinnedSpaceByCheckout: {},
      togglePin: (key, spaceId) =>
        set((state) => {
          const pinnedSpaceByCheckout = { ...state.pinnedSpaceByCheckout };
          if (pinnedSpaceByCheckout[key] === spaceId) {
            delete pinnedSpaceByCheckout[key];
            // Clear the explicit "unassigned" the pin wrote, or the checkout keeps it forever.
            if (state.spaceByCheckout[key] !== null) return { pinnedSpaceByCheckout };
            const spaceByCheckout = { ...state.spaceByCheckout };
            delete spaceByCheckout[key];
            return { pinnedSpaceByCheckout, spaceByCheckout };
          } else {
            pinnedSpaceByCheckout[key] = spaceId;
            // Keep a pinned unassigned checkout visible when its last chat closes.
            if (spaceId === null && state.spaceByCheckout[key] === undefined) {
              return {
                pinnedSpaceByCheckout,
                spaceByCheckout: { ...state.spaceByCheckout, [key]: null },
              };
            }
          }
          return { pinnedSpaceByCheckout };
        }),
      assignSpace: (checkout, spaceId) => {
        const key = checkoutKey(checkout);
        set((state) => {
          if (state.spaceByCheckout[key] === spaceId) return state;
          const pinnedSpaceByCheckout = { ...state.pinnedSpaceByCheckout };
          delete pinnedSpaceByCheckout[key];
          return {
            spaceByCheckout: { ...state.spaceByCheckout, [key]: spaceId },
            pinnedSpaceByCheckout,
          };
        });
      },
    }),
    {
      name: "synara:remote-project-spaces:v1",
      storage: createJSONStorage(getExecutionStorage),
      partialize: ({ spaceByCheckout, pinnedSpaceByCheckout }) => ({
        spaceByCheckout,
        pinnedSpaceByCheckout,
      }),
    },
  ),
);
