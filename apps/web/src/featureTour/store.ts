import { create } from "zustand";

import type { AppTourId } from "./content";

export const useFeatureTourStore = create<{
  tour: AppTourId | null;
  open: (tour?: AppTourId) => void;
  close: () => void;
}>((set) => ({
  tour: null,
  open: (tour = "highlights") => set({ tour }),
  close: () => set({ tour: null }),
}));
