import { useEffect, useId } from "react";
import { create } from "zustand";

import { useOnboardingDialogStore } from "~/onboarding/onboardingDialogStore";

interface AnnouncementSheetSlotStore {
  owner: string | null;
  /** True once a sheet was confirmed; no further sheet opens during this launch. */
  handedOff: boolean;
  claim: (id: string, allowAfterHandOff?: boolean) => void;
  release: (id: string) => void;
  handOff: () => void;
}

export const useAnnouncementSheetSlotStore = create<AnnouncementSheetSlotStore>((set) => ({
  owner: null,
  handedOff: false,
  claim: (id, allowAfterHandOff = false) =>
    set((state) => {
      if (state.owner !== null || (state.handedOff && !allowAfterHandOff)) return state;
      return { owner: id };
    }),
  release: (id) => set((state) => (state.owner === id ? { owner: null } : state)),
  handOff: () => set({ handedOff: true }),
}));

export function useAnnouncementSheetSlot(
  wantsOpen: boolean,
  allowAfterHandOff = false,
  waitForOnboarding = true,
): {
  open: boolean;
  handOff: () => void;
} {
  const id = useId();
  const owner = useAnnouncementSheetSlotStore((state) => state.owner);
  const claim = useAnnouncementSheetSlotStore((state) => state.claim);
  const release = useAnnouncementSheetSlotStore((state) => state.release);
  const handOff = useAnnouncementSheetSlotStore((state) => state.handOff);
  const onboardingBlocking = useOnboardingDialogStore(
    (state) => !state.startupGateSettled || state.isOpen,
  );
  const eligible = wantsOpen && (!waitForOnboarding || !onboardingBlocking);

  useEffect(() => {
    if (eligible) claim(id, allowAfterHandOff);
    else release(id);
  }, [allowAfterHandOff, claim, eligible, id, owner, release]);
  useEffect(() => () => release(id), [id, release]);

  return { open: eligible && owner === id, handOff };
}
