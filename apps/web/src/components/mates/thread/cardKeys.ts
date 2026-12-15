// Keys come from the card's own focused controls only, so a letter meant for a disabled composer cannot approve a command.

import type { KeyboardEvent } from "react";

import { isEditableEventTarget } from "~/lib/editableEventTarget";

export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function letterIndex(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & {
    readonly isComposing?: boolean;
  },
): number {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    event.isComposing ||
    event.key.length !== 1
  ) {
    return -1;
  }
  const code = event.key.toLowerCase().charCodeAt(0) - 97;
  return code >= 0 && code < 26 ? code : -1;
}

export function letterKeyHandler(
  count: number,
  pick: (index: number) => void,
): (event: KeyboardEvent<HTMLElement>) => void {
  return (event) => {
    if (count === 0 || event.defaultPrevented || isEditableEventTarget(event.nativeEvent)) return;
    const index = letterIndex({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      isComposing: event.nativeEvent.isComposing,
    });
    if (index < 0 || index >= count) return;
    event.preventDefault();
    pick(index);
  };
}

export function letterKeysFor<Item>(
  items: readonly Item[],
  enabled: boolean,
  pick: (item: Item) => void,
): (event: KeyboardEvent<HTMLElement>) => void {
  return letterKeyHandler(enabled ? items.length : 0, (index) => {
    const item = items[index];
    if (item !== undefined) pick(item);
  });
}
