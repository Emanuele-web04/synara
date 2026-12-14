// FILE: feedbackDialogStore.ts
// Purpose: Owns the single global Feedback Synara dialog state.
// Layer: Web UI state

import type { FeedbackCategory } from "@synara/contracts";
import { create } from "zustand";

interface FeedbackDialogStore {
  isOpen: boolean;
  initialCategory: FeedbackCategory | null;
  openDialog: () => void;
  openBugReport: () => void;
  setOpen: (open: boolean) => void;
}

export const useFeedbackDialogStore = create<FeedbackDialogStore>((set) => ({
  isOpen: false,
  initialCategory: null,
  openDialog: () =>
    set((state) => (state.isOpen ? state : { isOpen: true, initialCategory: null })),
  openBugReport: () =>
    set((state) => (state.isOpen ? state : { isOpen: true, initialCategory: "bug" })),
  setOpen: (open) => set(open ? { isOpen: true } : { isOpen: false, initialCategory: null }),
}));
