export const DEFERRED_CHAT_MOUNT_FALLBACK_MS = 500;

export interface DeferredChatMountScheduler {
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(handle: number): void;
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(handle: number): void;
}

/** Wait two paints before mounting, but fall back to a timer so the loader never sticks when Chromium pauses animation frames. */
export function scheduleDeferredChatMount(
  scheduler: DeferredChatMountScheduler,
  onReady: () => void,
): () => void {
  let firstFrame = 0;
  let secondFrame = 0;
  let fallbackTimer = 0;
  let settled = false;

  const markReady = () => {
    if (settled) {
      return;
    }
    settled = true;
    scheduler.clearTimeout(fallbackTimer);
    onReady();
  };

  fallbackTimer = scheduler.setTimeout(markReady, DEFERRED_CHAT_MOUNT_FALLBACK_MS);
  firstFrame = scheduler.requestAnimationFrame(() => {
    if (settled) {
      return;
    }
    secondFrame = scheduler.requestAnimationFrame(markReady);
  });

  return () => {
    settled = true;
    scheduler.clearTimeout(fallbackTimer);
    scheduler.cancelAnimationFrame(firstFrame);
    scheduler.cancelAnimationFrame(secondFrame);
  };
}

export function scheduleAfterNextPaint(
  scheduler: DeferredChatMountScheduler,
  onReady: () => void,
): () => void {
  let frame = 0;
  let afterPaintTimer = 0;
  let fallbackTimer = 0;
  let settled = false;

  const markReady = () => {
    if (settled) {
      return;
    }
    settled = true;
    scheduler.clearTimeout(fallbackTimer);
    scheduler.clearTimeout(afterPaintTimer);
    onReady();
  };

  fallbackTimer = scheduler.setTimeout(markReady, DEFERRED_CHAT_MOUNT_FALLBACK_MS);
  frame = scheduler.requestAnimationFrame(() => {
    if (settled) {
      return;
    }
    afterPaintTimer = scheduler.setTimeout(markReady, 0);
  });

  return () => {
    settled = true;
    scheduler.clearTimeout(fallbackTimer);
    scheduler.clearTimeout(afterPaintTimer);
    scheduler.cancelAnimationFrame(frame);
  };
}
