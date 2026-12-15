// FILE: mateEditorStore.ts
// Purpose: Opens and closes the mate editor from anywhere in the window (the Mates page, the
//          panel, cards). `MateEditorHost` renders whatever this store points at.
// Layer: UI state store
// Exports: useMateEditor, MateEditorTarget

import { ProjectId } from "@synara/contracts";
import { create } from "zustand";

/**
 * `create.template`: a template name ("Frontend"), "crew" for the three-mate crew, or null for
 * the template picker. `create.startAt`: "mate" when step one already picked this computer
 * (on another computer's page), so the New mate steps go on from the Mate step. `edit.mateId`: the mate (its Hub project id).
 */
export type MateEditorTarget =
  | {
      readonly mode: "create";
      readonly template: string | null;
      readonly startAt?: "mate";
    }
  | { readonly mode: "edit"; readonly mateId: ProjectId };

interface MateEditorState {
  readonly open: boolean;
  /** Kept after `close()` so the sheet keeps its content while it animates out. */
  readonly target: MateEditorTarget | null;
  /** Bumped on every open: a fresh form per open. */
  readonly session: number;
  /** A save or remove is in flight: Escape and the backdrop do not close the sheet. */
  readonly busy: boolean;
  readonly openCreate: (options?: {
    readonly template?: string;
    readonly startAt?: "mate";
  }) => void;
  readonly openEdit: (mateId: string) => void;
  readonly close: () => void;
  readonly setBusy: (busy: boolean) => void;
}

export const useMateEditor = create<MateEditorState>()((set) => ({
  open: false,
  target: null,
  session: 0,
  busy: false,
  openCreate: (options) =>
    set((state) => ({
      open: true,
      target: {
        mode: "create",
        template: options?.template ?? null,
        ...(options?.startAt ? { startAt: options.startAt } : {}),
      },
      session: state.session + 1,
    })),
  openEdit: (mateId) =>
    set((state) => ({
      open: true,
      target: { mode: "edit", mateId: ProjectId.makeUnsafe(mateId) },
      session: state.session + 1,
    })),
  close: () => set({ open: false }),
  setBusy: (busy) => set({ busy }),
}));
