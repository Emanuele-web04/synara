export interface CodeEditHistoryControls {
  undo: () => void;
  redo: () => void;
  revertTo: (value: string) => void;
}

export interface CodeEditHistoryState {
  canUndo: boolean;
  canRedo: boolean;
}

export const INITIAL_CODE_EDIT_HISTORY_STATE: CodeEditHistoryState = {
  canUndo: false,
  canRedo: false,
};
