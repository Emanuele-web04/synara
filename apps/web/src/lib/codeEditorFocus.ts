export const CODE_EDITOR_ATTRIBUTE = "data-synara-code-editor";

export function isCodeEditorFocused(): boolean {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof HTMLElement)) return false;
  if (!activeElement.isConnected) return false;
  return activeElement.closest(`[${CODE_EDITOR_ATTRIBUTE}]`) !== null;
}
