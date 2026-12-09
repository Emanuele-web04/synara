import { create } from "zustand";

// The app tour only runs when the user replays it from Settings.

export const useFeatureTourStore = create<{
  replay: boolean;
  open: () => void;
  close: () => void;
}>((set) => ({
  replay: false,
  open: () => set({ replay: true }),
  close: () => set({ replay: false }),
}));
