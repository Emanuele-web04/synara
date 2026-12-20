interface IntervalBucket {
  readonly listeners: Set<() => void>;
  intervalId: number | null;
}

interface DocumentScheduler {
  readonly doc: Document;
  readonly buckets: Map<number, IntervalBucket>;
  readonly pendingRefresh: Set<() => void>;
  refreshId: number | null;
  isVisible: boolean;
  listening: boolean;
  readonly onVisibilityChange: () => void;
}

const schedulersByDocument = new WeakMap<Document, DocumentScheduler>();

function scheduleRefresh(scheduler: DocumentScheduler, onTick: () => void): void {
  scheduler.pendingRefresh.add(onTick);
  if (scheduler.refreshId !== null) return;
  // Keep the initial refresh asynchronous for React Compiler, as useNowMs did.
  // The same refresh makes elapsed labels current immediately after resuming.
  scheduler.refreshId = window.setTimeout(() => {
    scheduler.refreshId = null;
    const callbacks = [...scheduler.pendingRefresh];
    scheduler.pendingRefresh.clear();
    for (const callback of callbacks) {
      callback();
    }
  }, 0);
}

function stopBucket(bucket: IntervalBucket): void {
  if (bucket.intervalId !== null) {
    window.clearInterval(bucket.intervalId);
    bucket.intervalId = null;
  }
}

function startBucket(intervalMs: number, bucket: IntervalBucket): void {
  if (bucket.intervalId !== null || bucket.listeners.size === 0) return;
  bucket.intervalId = window.setInterval(() => {
    for (const listener of [...bucket.listeners]) {
      if (bucket.listeners.has(listener)) {
        listener();
      }
    }
  }, intervalMs);
}

function stopAllTimers(scheduler: DocumentScheduler): void {
  if (scheduler.refreshId !== null) {
    window.clearTimeout(scheduler.refreshId);
    scheduler.refreshId = null;
  }
  scheduler.pendingRefresh.clear();
  for (const bucket of scheduler.buckets.values()) {
    stopBucket(bucket);
  }
}

function getScheduler(doc: Document): DocumentScheduler {
  const existing = schedulersByDocument.get(doc);
  if (existing) return existing;

  const scheduler: DocumentScheduler = {
    doc,
    buckets: new Map(),
    pendingRefresh: new Set(),
    refreshId: null,
    isVisible: doc.visibilityState === "visible",
    listening: false,
    onVisibilityChange: () => {
      const visible = doc.visibilityState === "visible";
      if (!visible) {
        scheduler.isVisible = false;
        stopAllTimers(scheduler);
        return;
      }
      if (scheduler.isVisible) {
        return;
      }
      scheduler.isVisible = true;
      for (const [intervalMs, bucket] of scheduler.buckets) {
        for (const listener of bucket.listeners) {
          scheduleRefresh(scheduler, listener);
        }
        startBucket(intervalMs, bucket);
      }
    },
  };
  schedulersByDocument.set(doc, scheduler);
  return scheduler;
}

export function startVisibleInterval(onTick: () => void, intervalMs: number): () => void {
  const doc = document;
  const scheduler = getScheduler(doc);
  let active = true;

  const tick = () => {
    if (!active) return;
    try {
      onTick();
    } catch (error) {
      // A shared interval must isolate failures just like separate browser timers.
      globalThis.reportError(error);
    }
  };

  if (!scheduler.listening) {
    scheduler.isVisible = doc.visibilityState === "visible";
    doc.addEventListener("visibilitychange", scheduler.onVisibilityChange);
    scheduler.listening = true;
  }

  let bucket = scheduler.buckets.get(intervalMs);
  if (!bucket) {
    bucket = { listeners: new Set(), intervalId: null };
    scheduler.buckets.set(intervalMs, bucket);
  }
  bucket.listeners.add(tick);

  if (doc.visibilityState === "visible") {
    scheduler.isVisible = true;
    scheduleRefresh(scheduler, tick);
    startBucket(intervalMs, bucket);
  } else {
    scheduler.isVisible = false;
  }

  return () => {
    if (!active) return;
    active = false;
    scheduler.pendingRefresh.delete(tick);
    if (scheduler.pendingRefresh.size === 0 && scheduler.refreshId !== null) {
      window.clearTimeout(scheduler.refreshId);
      scheduler.refreshId = null;
    }
    const currentBucket = scheduler.buckets.get(intervalMs);
    if (currentBucket) {
      currentBucket.listeners.delete(tick);
      if (currentBucket.listeners.size === 0) {
        stopBucket(currentBucket);
        scheduler.buckets.delete(intervalMs);
      }
    }
    if (scheduler.buckets.size === 0 && scheduler.listening) {
      doc.removeEventListener("visibilitychange", scheduler.onVisibilityChange);
      scheduler.listening = false;
      stopAllTimers(scheduler);
    }
  };
}
