import type { Mate, ThreadId } from "@synara/contracts";

import { matesInOrder } from "./quickChatTargets";

/** Remembered in place of a mate when the last quick chat was a new one. */
export const QUICK_CHAT_NEW = "new";

/** The outline and the name at the pointer, when nobody with a color is asked. */
export const QUICK_CHAT_NEUTRAL_ACCENT = "#8d8d96";

/** Who Tab reaches next, wrapping around; null without mates. */
export function nextQuickChatMate(
  mates: readonly Mate[],
  currentThreadId: ThreadId | null,
  direction: 1 | -1,
): Mate | null {
  const order = matesInOrder(mates);
  const index = order.findIndex((mate) => mate.threadId === currentThreadId);
  if (index < 0) return order.at(direction === 1 ? 0 : -1) ?? null;
  return order[(index + direction + order.length) % order.length] ?? null;
}
