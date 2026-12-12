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
  openDialog: () => set({ isOpen: true, initialCategory: null }),
  openBugReport: () => set({ isOpen: true, initialCategory: "bug" }),
  // Closing clears the category so a closed dialog holds no stale "bug". The typed
  // draft lives in the form above this store and is deliberately kept: a second
  // trigger of the same category does not remount the form, so a half-written report
  // survives. Clearing here and keeping the draft there are two different behaviours
  // one line apart; do not merge them.
  setOpen: (open) => set(open ? { isOpen: true } : { isOpen: false, initialCategory: null }),
}));
