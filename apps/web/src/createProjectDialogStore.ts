// FILE: createProjectDialogStore.ts
// Purpose: Owns whether the sidebar's Create project dialog is open, so other surfaces (the
//          composer's project picker) open the same dialog and flow instead of a copy.
// Layer: Web UI state

import type { SpaceId } from "@synara/contracts";
import { create } from "zustand";

interface CreateProjectDialogStore {
  pickerSpaceId: SpaceId | null;
  setPickerSpaceId: (id: SpaceId | null) => void;
  isOpen: boolean;
  setOpen: (open: boolean) => void;
}

export const useCreateProjectDialogStore = create<CreateProjectDialogStore>((set) => ({
  pickerSpaceId: null,
  setPickerSpaceId: (pickerSpaceId) => set({ pickerSpaceId }),
  isOpen: false,
  setOpen: (open) => set({ isOpen: open }),
}));
