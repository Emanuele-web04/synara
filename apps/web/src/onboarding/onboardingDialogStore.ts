import { create } from "zustand";

export type OnboardingOpenReason = "first-run" | "replay";

interface OnboardingDialogStore {
  isOpen: boolean;
  startupGateSettled: boolean;
  openReason: OnboardingOpenReason | null;
  /** A first-run dialog opened from a transient empty snapshot may auto-close later, but never once the user made choices. */
  engaged: boolean;
  /** Stays false when a provisional first-run dialog closes by itself, which happens on existing installations. */
  firstRunCompleted: boolean;
  open: (reason: OnboardingOpenReason) => void;
  openDialog: () => void;
  close: () => void;
  markEngaged: () => void;
  markFirstRunCompleted: () => void;
  markStartupGateSettled: () => void;
}

export const useOnboardingDialogStore = create<OnboardingDialogStore>((set) => ({
  isOpen: false,
  startupGateSettled: false,
  openReason: null,
  engaged: false,
  firstRunCompleted: false,
  open: (reason) => set({ isOpen: true, openReason: reason, engaged: false }),
  openDialog: () => set({ isOpen: true, openReason: "replay", engaged: false }),
  close: () => set({ isOpen: false, openReason: null, engaged: false }),
  markEngaged: () => set({ engaged: true }),
  markFirstRunCompleted: () => set({ firstRunCompleted: true }),
  markStartupGateSettled: () => set({ startupGateSettled: true }),
}));
