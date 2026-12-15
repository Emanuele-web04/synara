import { create } from "zustand";

interface CreateProjectDialogStore {
  isOpen: boolean;
  setOpen: (open: boolean) => void;
}

export const useCreateProjectDialogStore = create<CreateProjectDialogStore>((set) => ({
  isOpen: false,
  setOpen: (open) => set({ isOpen: open }),
}));
