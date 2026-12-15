/** True while an IME owns the key, so Enter or Escape must not act on the field. */
export function isImeComposingKeyEvent(
  event: Pick<KeyboardEvent, "isComposing" | "keyCode">,
): boolean {
  // Safari clears `isComposing` before the Enter that ends a composition; only keyCode 229 marks it.
  return event.isComposing || event.keyCode === 229;
}
