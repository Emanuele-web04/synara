import type { Mate, ThreadId } from "@synara/contracts";

import { matesInOrder } from "./quickChatTargets";

/** Remembered in place of a mate when the last quick chat was a new one. */
export const QUICK_CHAT_NEW = "new";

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
