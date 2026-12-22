import { ProjectId } from "@synara/contracts";
import { create } from "zustand";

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
  readonly session: number;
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
