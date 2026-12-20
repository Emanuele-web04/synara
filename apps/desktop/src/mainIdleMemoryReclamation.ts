import { performance } from "node:perf_hooks";
import * as V8 from "node:v8";
import * as VM from "node:vm";

const MB = 1024 * 1024;
const BACKGROUND_SETTLE_DELAY_MS = 30_000;
const MIN_RECLAIM_COOLDOWN_MS = 60_000;
const MIN_CACHE_TRIM_COOLDOWN_MS = 5 * 60_000;
const MIN_HEAP_SLACK_BYTES = 16 * MB;
const PERIODIC_IDLE_CHECK_MS = 60_000;

export interface MainIdleMemoryReclamationController {
  readonly notifyBackgrounded: () => void;
  readonly notifyForegrounded: () => void;
  readonly dispose: () => void;
}

function resolveMemoryReducingGc(): (() => void) | null {
  try {
    V8.setFlagsFromString("--expose-gc");
    const gc: unknown = VM.runInNewContext("gc");
    V8.setFlagsFromString("--no-expose-gc");
    if (typeof gc !== "function") return null;
    return () => {
      gc({ type: "major", flavor: "last-resort" });
    };
  } catch {
    return null;
  }
}

export function startMainIdleMemoryReclamation(input: {
  readonly clearCaches?: () => Promise<void> | void;
  readonly collect?: (() => void) | null;
  readonly now?: () => number;
  readonly readMemory?: () => Pick<NodeJS.MemoryUsage, "heapTotal" | "heapUsed">;
  readonly backgroundSettleDelayMs?: number;
  readonly minCooldownMs?: number;
  readonly minCacheTrimCooldownMs?: number;
  readonly periodicCheckMs?: number;
}): MainIdleMemoryReclamationController {
  const collect = input.collect === undefined ? resolveMemoryReducingGc() : input.collect;
  const now = input.now ?? (() => performance.now());
  const readMemory = input.readMemory ?? (() => process.memoryUsage());
  const backgroundSettleDelayMs = input.backgroundSettleDelayMs ?? BACKGROUND_SETTLE_DELAY_MS;
  const minCooldownMs = input.minCooldownMs ?? MIN_RECLAIM_COOLDOWN_MS;
  const minCacheTrimCooldownMs = input.minCacheTrimCooldownMs ?? MIN_CACHE_TRIM_COOLDOWN_MS;
  const periodicCheckMs = input.periodicCheckMs ?? PERIODIC_IDLE_CHECK_MS;

  let disposed = false;
  let backgrounded = false;
  let backgroundTimer: ReturnType<typeof setTimeout> | null = null;
  let periodicTimer: ReturnType<typeof setInterval> | null = null;
  let lastReclaimAtMs = Number.NEGATIVE_INFINITY;
  let lastCacheTrimAtMs = Number.NEGATIVE_INFINITY;
  let lastCompactedHeapTotal = 0;

  const maybeReclaim = (forceOnBackground: boolean): void => {
    if (disposed || !collect) return;
    const currentMs = now();
    if (currentMs - lastReclaimAtMs < minCooldownMs) return;

    const mem = readMemory();
    const heapSlack = mem.heapTotal - mem.heapUsed;
    const heapGrew = mem.heapTotal - lastCompactedHeapTotal >= MIN_HEAP_SLACK_BYTES;
    if (!forceOnBackground && heapSlack < MIN_HEAP_SLACK_BYTES && !heapGrew) {
      return;
    }

    lastReclaimAtMs = currentMs;
    if (
      backgrounded &&
      input.clearCaches &&
      currentMs - lastCacheTrimAtMs >= minCacheTrimCooldownMs
    ) {
      lastCacheTrimAtMs = currentMs;
      void Promise.resolve(input.clearCaches()).catch(() => undefined);
    }

    collect();
    lastCompactedHeapTotal = readMemory().heapTotal;
  };

  if (collect) {
    periodicTimer = setInterval(() => {
      if (backgrounded) maybeReclaim(false);
    }, periodicCheckMs);
    periodicTimer.unref();
  }

  return {
    notifyBackgrounded() {
      if (disposed) return;
      backgrounded = true;
      if (backgroundTimer !== null) clearTimeout(backgroundTimer);
      backgroundTimer = setTimeout(() => {
        backgroundTimer = null;
        if (backgrounded) maybeReclaim(true);
      }, backgroundSettleDelayMs);
      backgroundTimer.unref();
    },
    notifyForegrounded() {
      backgrounded = false;
      if (backgroundTimer !== null) {
        clearTimeout(backgroundTimer);
        backgroundTimer = null;
      }
    },
    dispose() {
      disposed = true;
      backgrounded = false;
      if (backgroundTimer !== null) {
        clearTimeout(backgroundTimer);
        backgroundTimer = null;
      }
      if (periodicTimer !== null) {
        clearInterval(periodicTimer);
        periodicTimer = null;
      }
    },
  };
}
