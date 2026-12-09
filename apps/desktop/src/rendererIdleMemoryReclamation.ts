// FILE: rendererIdleMemoryReclamation.ts
// Purpose: Event-driven idle memory reclamation for the desktop renderer (V8 + Oilpan + Blink WebCache).
// Layer: Desktop preload memory controller
// Exports: Pure decision state machine and timer-free-at-rest reclamation controller.

const MB = 1024 * 1024;

export const DEFAULT_VISIBLE_QUIET_DELAY_MS = 20_000;
export const DEFAULT_HIDDEN_QUIET_DELAY_MS = 30_000;
export const DEFAULT_USER_INPUT_QUIET_MS = 10_000;
export const DEFAULT_MIN_COOLDOWN_MS = 30_000;
export const DEFAULT_MAX_COOLDOWN_MS = 5 * 60_000;
export const SLOW_RECLAMATION_BACKOFF_MULTIPLIER = 500;

export const MIN_UNUSED_JS_HEAP_BYTES = 12 * MB;
export const MIN_JS_HEAP_GROWTH_BYTES = 16 * MB;
export const MIN_BLINK_GROWTH_BYTES = 4 * MB;
export const MIN_RECLAIMABLE_WEBCACHE_BYTES = 4 * MB;

export interface RendererMemorySample {
  readonly nowMs: number;
  readonly jsHeapUsedBytes: number;
  readonly jsHeapTotalBytes: number;
  readonly blinkTotalBytes: number;
  readonly reclaimableWebCacheBytes: number;
  readonly hidden?: boolean;
}

export interface RendererIdleReclamationState {
  readonly baselineJsHeapTotalBytes: number;
  readonly baselineBlinkTotalBytes: number;
  readonly nextAllowedAtMs: number;
}

export type RendererReclamationReason =
  | "hidden"
  | "unused-js-heap"
  | "js-heap-growth"
  | "blink-growth"
  | "webcache"
  | null;

export interface RendererIdleReclamationDecision {
  readonly shouldReclaim: boolean;
  readonly reason: RendererReclamationReason;
  readonly nextState: RendererIdleReclamationState;
}

export const INITIAL_RENDERER_IDLE_RECLAMATION_STATE: RendererIdleReclamationState = {
  baselineJsHeapTotalBytes: 0,
  baselineBlinkTotalBytes: 0,
  nextAllowedAtMs: 0,
};

export interface EvaluateRendererIdleReclamationOptions {
  readonly minUnusedJsHeapBytes?: number;
  readonly minJsHeapGrowthBytes?: number;
  readonly minBlinkGrowthBytes?: number;
  readonly minReclaimableWebCacheBytes?: number;
}

export function evaluateRendererIdleReclamation(
  state: RendererIdleReclamationState,
  sample: RendererMemorySample,
  options: EvaluateRendererIdleReclamationOptions = {},
): RendererIdleReclamationDecision {
  const minUnusedJsHeapBytes = options.minUnusedJsHeapBytes ?? MIN_UNUSED_JS_HEAP_BYTES;
  const minJsHeapGrowthBytes = options.minJsHeapGrowthBytes ?? MIN_JS_HEAP_GROWTH_BYTES;
  const minBlinkGrowthBytes = options.minBlinkGrowthBytes ?? MIN_BLINK_GROWTH_BYTES;
  const minReclaimableWebCacheBytes =
    options.minReclaimableWebCacheBytes ?? MIN_RECLAIMABLE_WEBCACHE_BYTES;

  // Lower baselines opportunistically if natural GC already shrank the heap so
  // subsequent growth is measured from the true quiet floor.
  const nextState: RendererIdleReclamationState = {
    baselineJsHeapTotalBytes:
      state.baselineJsHeapTotalBytes === 0
        ? sample.jsHeapTotalBytes
        : Math.min(state.baselineJsHeapTotalBytes, sample.jsHeapTotalBytes),
    baselineBlinkTotalBytes:
      state.baselineBlinkTotalBytes === 0
        ? sample.blinkTotalBytes
        : Math.min(state.baselineBlinkTotalBytes, sample.blinkTotalBytes),
    nextAllowedAtMs: state.nextAllowedAtMs,
  };

  if (sample.hidden) {
    return { shouldReclaim: true, reason: "hidden", nextState };
  }

  if (sample.nowMs < state.nextAllowedAtMs) {
    return { shouldReclaim: false, reason: null, nextState };
  }

  const unusedJsBytes = Math.max(0, sample.jsHeapTotalBytes - sample.jsHeapUsedBytes);
  if (unusedJsBytes >= minUnusedJsHeapBytes) {
    return { shouldReclaim: true, reason: "unused-js-heap", nextState };
  }

  if (
    state.baselineJsHeapTotalBytes > 0 &&
    sample.jsHeapTotalBytes - state.baselineJsHeapTotalBytes >= minJsHeapGrowthBytes
  ) {
    return { shouldReclaim: true, reason: "js-heap-growth", nextState };
  }

  if (
    state.baselineBlinkTotalBytes > 0 &&
    sample.blinkTotalBytes - state.baselineBlinkTotalBytes >= minBlinkGrowthBytes
  ) {
    return { shouldReclaim: true, reason: "blink-growth", nextState };
  }

  if (sample.reclaimableWebCacheBytes >= minReclaimableWebCacheBytes) {
    return { shouldReclaim: true, reason: "webcache", nextState };
  }

  return { shouldReclaim: false, reason: null, nextState };
}

export function recordRendererIdleReclamation(
  state: RendererIdleReclamationState,
  input: {
    readonly nowMs: number;
    readonly durationMs: number;
    readonly jsHeapTotalBytes: number;
    readonly blinkTotalBytes: number;
    readonly minCooldownMs?: number;
    readonly maxCooldownMs?: number;
  },
): RendererIdleReclamationState {
  const minCooldownMs = input.minCooldownMs ?? DEFAULT_MIN_COOLDOWN_MS;
  const maxCooldownMs = input.maxCooldownMs ?? DEFAULT_MAX_COOLDOWN_MS;
  const cooldownMs = Math.min(
    maxCooldownMs,
    Math.max(minCooldownMs, Math.round(input.durationMs * SLOW_RECLAMATION_BACKOFF_MULTIPLIER)),
  );
  return {
    ...state,
    baselineJsHeapTotalBytes: input.jsHeapTotalBytes,
    baselineBlinkTotalBytes: input.blinkTotalBytes,
    nextAllowedAtMs: input.nowMs + cooldownMs,
  };
}

export interface RendererIdleReclamationController {
  readonly notifyCandidate: () => void;
  readonly setBusy: (busy: boolean) => void;
  readonly recordUserInput: () => void;
  readonly onVisibilityChange: (hidden: boolean) => void;
  readonly dispose: () => void;
}

export interface StartRendererIdleMemoryReclamationOptions {
  readonly enabled: boolean;
  readonly sampleMemory: () => Omit<RendererMemorySample, "nowMs" | "hidden">;
  readonly clearCache: () => void;
  readonly collectGarbage?: (() => void) | null;
  readonly now?: () => number;
  readonly scheduleIdle?: (run: () => void) => () => void;
  readonly visibleQuietDelayMs?: number;
  readonly hiddenQuietDelayMs?: number;
  readonly userInputQuietMs?: number;
  readonly minCooldownMs?: number;
  readonly maxCooldownMs?: number;
  readonly thresholds?: EvaluateRendererIdleReclamationOptions;
}

export function createRendererIdleMemoryReclamation(
  options: StartRendererIdleMemoryReclamationOptions,
): RendererIdleReclamationController {
  const now = options.now ?? (() => Date.now());
  const visibleQuietDelayMs = options.visibleQuietDelayMs ?? DEFAULT_VISIBLE_QUIET_DELAY_MS;
  const hiddenQuietDelayMs = options.hiddenQuietDelayMs ?? DEFAULT_HIDDEN_QUIET_DELAY_MS;
  const userInputQuietMs = options.userInputQuietMs ?? DEFAULT_USER_INPUT_QUIET_MS;
  const scheduleIdle =
    options.scheduleIdle ??
    ((run: () => void) => {
      const timer = setTimeout(run, 0);
      return () => clearTimeout(timer);
    });

  let state = INITIAL_RENDERER_IDLE_RECLAMATION_STATE;
  let disposed = false;
  let busy = false;
  let hidden = false;
  let candidatePending = false;
  // A hidden pass that met a running turn cleared the cache only; the collection is owed.
  let hiddenCollectionDeferred = false;
  let lastInputAtMs = Number.NEGATIVE_INFINITY;
  let visibleTimer: ReturnType<typeof setTimeout> | null = null;
  let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelPendingIdle: (() => void) | null = null;

  const clearVisibleTimer = () => {
    if (visibleTimer !== null) {
      clearTimeout(visibleTimer);
      visibleTimer = null;
    }
  };

  const clearHiddenTimer = () => {
    if (hiddenTimer !== null) {
      clearTimeout(hiddenTimer);
      hiddenTimer = null;
    }
  };

  const clearIdleCallback = () => {
    if (cancelPendingIdle !== null) {
      cancelPendingIdle();
      cancelPendingIdle = null;
    }
  };

  const runReclamationPass = (forceHidden: boolean) => {
    if (disposed) return;
    if (!forceHidden && busy) {
      // Keep candidatePending=true so reclamation arms immediately once work settles.
      return;
    }

    const currentNow = now();
    if (!forceHidden) {
      const sinceInputMs = currentNow - lastInputAtMs;
      if (sinceInputMs < userInputQuietMs) {
        armVisibleTimer(userInputQuietMs - sinceInputMs);
        return;
      }
      if (currentNow < state.nextAllowedAtMs) {
        armVisibleTimer(state.nextAllowedAtMs - currentNow);
        return;
      }
    }

    const sample = options.sampleMemory();
    const decision = evaluateRendererIdleReclamation(
      state,
      { ...sample, nowMs: currentNow, hidden: forceHidden },
      options.thresholds,
    );
    state = decision.nextState;
    candidatePending = false;

    if (!decision.shouldReclaim) {
      return;
    }

    clearIdleCallback();
    cancelPendingIdle = scheduleIdle(() => {
      cancelPendingIdle = null;
      if (disposed) return;
      if (!forceHidden && (busy || now() - lastInputAtMs < userInputQuietMs)) {
        candidatePending = true;
        armVisibleTimer(visibleQuietDelayMs);
        return;
      }
      const startMs = now();
      try {
        options.clearCache();
      } catch {
        // Best-effort Blink cache purge.
      }
      if (forceHidden && busy) {
        // A hidden window keeps the cache purge it always had, but a turn streaming in
        // the background is not paused for a full collection. That runs once it settles.
        hiddenCollectionDeferred = true;
        candidatePending = true;
        return;
      }
      hiddenCollectionDeferred = false;
      try {
        options.collectGarbage?.();
      } catch {
        // Best-effort V8/Oilpan collection.
      }
      const endMs = now();
      const after = options.sampleMemory();
      state = recordRendererIdleReclamation(state, {
        nowMs: endMs,
        durationMs: Math.max(0, endMs - startMs),
        jsHeapTotalBytes: after.jsHeapTotalBytes,
        blinkTotalBytes: after.blinkTotalBytes,
        ...(options.minCooldownMs !== undefined ? { minCooldownMs: options.minCooldownMs } : {}),
        ...(options.maxCooldownMs !== undefined ? { maxCooldownMs: options.maxCooldownMs } : {}),
      });
    });
  };

  const armVisibleTimer = (delayMs: number) => {
    if (disposed || !options.enabled || hidden || busy) return;
    clearVisibleTimer();
    visibleTimer = setTimeout(
      () => {
        visibleTimer = null;
        runReclamationPass(false);
      },
      Math.max(0, delayMs),
    );
  };

  const armHiddenTimer = () => {
    clearHiddenTimer();
    hiddenTimer = setTimeout(() => {
      hiddenTimer = null;
      if (!disposed && hidden) {
        if (options.enabled) {
          runReclamationPass(true);
        } else {
          // Preserve the baseline hidden Blink WebCache purge even if idle GC is disabled.
          try {
            options.clearCache();
          } catch {
            // ignore
          }
        }
      }
    }, hiddenQuietDelayMs);
  };

  return {
    notifyCandidate() {
      if (disposed || !options.enabled) return;
      candidatePending = true;
      if (!busy && !hidden) {
        armVisibleTimer(visibleQuietDelayMs);
      }
    },
    setBusy(nextBusy: boolean) {
      if (disposed || !options.enabled) return;
      const wasBusy = busy;
      busy = nextBusy;
      if (nextBusy) {
        clearVisibleTimer();
        clearIdleCallback();
        return;
      }
      if (wasBusy) {
        // Work just finished (e.g., streaming turns settled): schedule one quiet check.
        candidatePending = true;
      }
      if (candidatePending && !hidden) {
        armVisibleTimer(visibleQuietDelayMs);
      } else if (hidden && hiddenCollectionDeferred) {
        armHiddenTimer();
      }
    },
    recordUserInput() {
      if (disposed || !options.enabled) return;
      lastInputAtMs = now();
      // Only postpone an already-armed timer; never arm a fresh timer from bare typing.
      if (visibleTimer !== null) {
        armVisibleTimer(visibleQuietDelayMs);
      }
    },
    onVisibilityChange(nextHidden: boolean) {
      if (disposed) return;
      const returningToVisible = hidden && !nextHidden;
      hidden = nextHidden;
      clearHiddenTimer();
      // A scheduled hidden pass bypasses the foreground quiet and memory checks.
      // Keep the candidate so it is sampled again under the foreground policy.
      if (returningToVisible && cancelPendingIdle !== null) {
        clearIdleCallback();
        candidatePending = true;
      }
      if (nextHidden) {
        clearVisibleTimer();
        armHiddenTimer();
      } else if (options.enabled && candidatePending && !busy) {
        armVisibleTimer(visibleQuietDelayMs);
      }
    },
    dispose() {
      disposed = true;
      clearVisibleTimer();
      clearHiddenTimer();
      clearIdleCallback();
    },
  };
}
