// FILE: pierreEdit.ts
// Purpose: The Pierre editing engine's lazy loader and history adapter. Pierre
//          is the gated alternative; the native engine is the default (betaFeatures.ts).
// Layer: Web editor runtime (Pierre engine)
// Exports: PierreEditor, loadPierreEdit, resetPierreEditLoad,
//          createCodeEditHistoryControls, readCodeEditHistoryState

import type { Editor } from "@pierre/diffs/edit";

import type { CodeEditHistoryControls, CodeEditHistoryState } from "./codeEditHistory";

export type PierreEditor = Editor<undefined>;

let editModule: Promise<typeof import("@pierre/diffs/edit")> | null = null;

export function loadPierreEdit(): Promise<typeof import("@pierre/diffs/edit")> {
  editModule ??= import("@pierre/diffs/edit");
  return editModule;
}

// A rejected import is cached forever by the dynamic-import registry, so the
// retry path clears the memoized promise to force a fresh load attempt.
export function resetPierreEditLoad(): void {
  editModule = null;
}

export function createCodeEditHistoryControls(editor: PierreEditor): CodeEditHistoryControls {
  return {
    undo: () => {
      editor.undo();
    },
    redo: () => {
      editor.redo();
    },
    revertTo: (value) => {
      if (editor.getText() === value) {
        return;
      }
      editor.applyEdits([
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: Number.MAX_SAFE_INTEGER, character: Number.MAX_SAFE_INTEGER },
          },
          newText: value,
        },
      ]);
    },
  };
}

export function readCodeEditHistoryState(editor: PierreEditor): CodeEditHistoryState {
  return { canUndo: editor.canUndo, canRedo: editor.canRedo };
}
