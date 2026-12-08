// FILE: codeEditorFocus.ts
// Purpose: Whether the in-app code editor has keyboard focus, so a chord can yield to it.
// Layer: Web keyboard
// Exports: CODE_EDITOR_ATTRIBUTE, isCodeEditorFocused

/**
 * Marks a host element of an editable code surface (the native engine, the Pierre
 * engine, and the plain-textarea preview). The editor keeps its own key handling, so
 * a chord such as the save shortcut must resolve to the editor's command while focus
 * sits anywhere inside one of these hosts.
 */
export const CODE_EDITOR_ATTRIBUTE = "data-synara-code-editor";

export function isCodeEditorFocused(): boolean {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof HTMLElement)) return false;
  if (!activeElement.isConnected) return false;
  return activeElement.closest(`[${CODE_EDITOR_ATTRIBUTE}]`) !== null;
}
