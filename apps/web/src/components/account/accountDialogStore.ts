import { create } from "zustand";

type AccountDialogView = "closed" | "sign-in" | "onboarding";

interface AccountDialogStore {
  view: AccountDialogView;
  openSignIn: () => void;
  openOnboarding: () => void;
  close: () => void;
}

export const useAccountDialogStore = create<AccountDialogStore>((set) => ({
  view: "closed",
  openSignIn: () => set({ view: "sign-in" }),
  openOnboarding: () => set({ view: "onboarding" }),
  close: () => set({ view: "closed" }),
}));
