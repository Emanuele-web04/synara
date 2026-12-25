import { loadavg } from "node:os";
import {
  createHistogram,
  monitorEventLoopDelay,
  performance,
  type Histogram,
  type RecordableHistogram,
} from "node:perf_hooks";
import { Effect, Layer, ServiceMap } from "effect";
import type { ServerRuntimeStatus } from "@synara/contracts";
import { reportReliabilityIssue } from "./reliability";

const SAMPLE_MS = 1000;
const SUMMARY_MS = 30_000;
const STALL_MS = 2000;
const DEFAULT_INJECTED_RESOLUTION_MS = 20;
// A blocked tick's interval includes up to one resolution of healthy head, which the subtraction in
// sample() removes a second time: the measured stall is short by up to one resolution window, so the
// native timer stays at the documented 20 ms to keep real 2 s stalls measurable.
const NATIVE_RESOLUTION_MS = 20;
const IDLE_UTILIZATION_THRESHOLD = 0.01;
const IDLE_EXIT_UTILIZATION_THRESHOLD = 0.05;
const IDLE_BACKOFF_AFTER_SAMPLES = 3;

type DelayHistogram = Histogram & { enable(): boolean; disable(): boolean };
type Logger = {
  warn(message: string, payload: Record<string, unknown>): void;
  info(message: string, payload: Record<string, unknown>): void;
};

export const unavailableEventLoopStatus: ServerRuntimeStatus = {
  available: false,
  sampleWindowMs: 0,
  sampleCount: 0,
  delayP50Ms: 0,
  delayP99Ms: 0,
  delayMaxMs: 0,
  utilization: 0,
  stallWindowCount: 0,
  maxStallMs: 0,
  discardedIdleGapCount: 0,
  discardedIdleGapMs: 0,
  lastStall: null,
};

// An unreferenced immediate runs once per loop turn without waking the loop, so an idle server can
// time every turn exactly while no sampling timer is armed.
function makeLoopTurnProbe() {
  let turns: RecordableHistogram | null = null;
  let pending: NodeJS.Immediate | null = null;
  let lastAt = 0;
  let lastIdleMs = 0;
  let maxMs = 0;
  const measureTurn = () => {
    const at = performance.now();
    const idleMs = performance.eventLoopUtilization().idle;
    const activeMs = Math.max(0, at - lastAt - (idleMs - lastIdleMs));
    lastAt = at;
    lastIdleMs = idleMs;
    maxMs = Math.max(maxMs, activeMs);
    return activeMs;
  };
  const arm = () => {
    pending = setImmediate(() => {
      turns?.record(Math.max(1, Math.round(measureTurn() * 1e6)));
      arm();
    });
    pending.unref();
  };
  return {
    turns: () => turns,
    start() {
      turns ??= createHistogram({ figures: 2 });
      turns.reset();
      measureTurn();
      maxMs = 0;
      arm();
    },
    takeMaxMs() {
      measureTurn();
      const result = maxMs;
      maxMs = 0;
      return result;
    },
    stop() {
      if (pending !== null) clearImmediate(pending);
      pending = null;
    },
  };
}

export function makeEventLoopMonitor(
  input: {
    histogram?: DelayHistogram;
    summaryHistogram?: DelayHistogram;
    resolutionMs?: number;
    backOffWhenIdle?: boolean;
    now?: () => number;
    logger?: Logger;
    onStall?: (durationMs: number) => void;
    readLoop?: () => { activeMs: number; utilization: number };
  } = {},
) {
  const usesNativeHistograms =
    input.histogram === undefined && input.summaryHistogram === undefined;
  const resolutionMs =
    input.resolutionMs ??
    (usesNativeHistograms ? NATIVE_RESOLUTION_MS : DEFAULT_INJECTED_RESOLUTION_MS);
  const backOffWhenIdle = input.backOffWhenIdle ?? usesNativeHistograms;
  const histogram = input.histogram ?? monitorEventLoopDelay({ resolution: resolutionMs });
  const aggregate = input.summaryHistogram ?? monitorEventLoopDelay({ resolution: resolutionMs });
  const now = input.now ?? (() => performance.now());
  const logger = input.logger ?? console;
  let lastSample = now();
  let windowStart = lastSample;
  let previousElu = performance.eventLoopUtilization();
  let eluObservable = previousElu.active + previousElu.idle > 0;
  let previousUsage = process.resourceUsage();
  let firstSample = true;
  let lateActiveMs = 0;
  let countedDrift = false;
  let windowMaxMs = 0;
  let lastWarning = -Infinity;
  let lastStallAt: number | null = null;
  let lastStallMs = 0;
  let utilization = 0;
  let stallWindowCount = 0;
  let maxStallMs = 0;
  let suppressedStallWindows = 0;
  let suppressedMaxMs = 0;
  let discardedIdleGapCount = 0;
  let discardedIdleGapMs = 0;
  let lastIdleLog = -Infinity;
  let stopped = false;
  let idleProbing = false;
  let windowBusy = false;
  let consecutiveIdleSamples = 0;
  let lastLoggedStallWindowCount = 0;
  let lastLoggedDiscardedIdleGapCount = 0;
  let completed = {
    sampleWindowMs: 0,
    sampleCount: 0,
    delayP50Ms: 0,
    delayP99Ms: 0,
    delayMaxMs: 0,
  };

  histogram.enable();
  try {
    aggregate.enable();
  } catch (error) {
    histogram.disable();
    throw error;
  }
  const turnProbe = makeLoopTurnProbe();
  const windowStats = (elapsed: number) => {
    const turns = idleProbing ? turnProbe.turns() : null;
    const source = turns ?? aggregate;
    const baselineMs = turns ? 0 : resolutionMs;
    const percentile = (rank: number) =>
      source.count ? Math.max(0, source.percentile(rank) / 1e6 - baselineMs) : 0;
    return {
      sampleWindowMs: Math.round(elapsed),
      sampleCount: source.count,
      delayP50Ms: percentile(50),
      delayP99Ms: percentile(99),
      delayMaxMs: windowMaxMs,
    };
  };
  const resetSummary = () => {
    aggregate.reset();
    turnProbe.turns()?.reset();
    windowBusy = false;
  };
  const isIdle = () => backOffWhenIdle && consecutiveIdleSamples >= IDLE_BACKOFF_AFTER_SAMPLES;
  const selectDelaySource = () => {
    const idle = isIdle() && eluObservable;
    if (idle === idleProbing) return;
    idleProbing = idle;
    if (idle) {
      histogram.disable();
      aggregate.disable();
      turnProbe.start();
      return;
    }
    turnProbe.stop();
    for (const native of [histogram, aggregate]) {
      native.reset();
      native.enable();
    }
  };
  const getSnapshot = (): ServerRuntimeStatus => ({
    available: !stopped,
    ...completed,
    utilization,
    stallWindowCount,
    maxStallMs,
    discardedIdleGapCount,
    discardedIdleGapMs,
    lastStall:
      lastStallAt === null
        ? null
        : { durationMs: lastStallMs, ageMs: Math.round(Math.max(0, now() - lastStallAt)) },
  });
  return {
    getSnapshot,
    isIdle,
    sample(expectedIntervalMs = SAMPLE_MS) {
      if (stopped) return;
      const sampledAt = now();
      const elapsed = Math.max(0, sampledAt - lastSample);
      const histogramMs = idleProbing
        ? turnProbe.takeMaxMs()
        : histogram.count
          ? Math.max(0, histogram.max / 1e6 - resolutionMs)
          : 0;
      const driftMs = Math.max(0, elapsed - expectedIntervalMs);
      // The probe times every blocked turn, so a shorter drift while it runs is only timer slack.
      const maxMs =
        idleProbing && driftMs < STALL_MS ? histogramMs : Math.max(histogramMs, driftMs);
      const elu = performance.eventLoopUtilization();
      const delta = performance.eventLoopUtilization(elu, previousElu);
      const loop = input.readLoop?.() ?? { activeMs: delta.active, utilization: delta.utilization };
      // Bun does not implement eventLoopUtilization: it reports zeros, so loop activity cannot be
      // observed there and a blocked interval cannot be told apart from an idle gap.
      if (elu.active + elu.idle > 0) eluObservable = true;
      const activityObservable = input.readLoop !== undefined || eluObservable;
      utilization = loop.utilization;
      previousElu = elu;
      const usage = process.resourceUsage();
      const cpuUserMs = (usage.userCPUTime - previousUsage.userCPUTime) / 1000;
      const cpuSystemMs = (usage.systemCPUTime - previousUsage.systemCPUTime) / 1000;
      const resourceDelta = {
        cpuUserMs,
        cpuSystemMs,
        majorPageFaults: usage.majorPageFault - previousUsage.majorPageFault,
        minorPageFaults: usage.minorPageFault - previousUsage.minorPageFault,
        involuntaryContextSwitches:
          usage.involuntaryContextSwitches - previousUsage.involuntaryContextSwitches,
      };
      previousUsage = usage;
      const cpuPercent = elapsed > 0 ? ((cpuUserMs + cpuSystemMs) / elapsed) * 100 : 0;
      lastSample = sampledAt;
      if (firstSample) {
        firstSample = false;
        histogram.reset();
        aggregate.reset();
        windowStart = sampledAt;
        return;
      }
      // The native timers alone read as several percent of utilization on macOS, so CPU time decides too while they run.
      const lightLoad = idleProbing
        ? loop.utilization < IDLE_EXIT_UTILIZATION_THRESHOLD
        : Math.min(loop.utilization, cpuPercent / 100) < IDLE_UTILIZATION_THRESHOLD;
      const quiet = lightLoad && maxMs < 100;
      consecutiveIdleSamples = quiet ? consecutiveIdleSamples + 1 : 0;
      windowBusy ||= !quiet;
      const toleranceMs = Math.max(resolutionMs, maxMs * 0.002);
      const borrowed = loop.activeMs + toleranceMs < maxMs;
      const activeDelay =
        !activityObservable || loop.activeMs + lateActiveMs + toleranceMs >= maxMs ? maxMs : 0;
      const corroboration = borrowed && countedDrift && activeDelay >= STALL_MS;
      lateActiveMs = driftMs > resolutionMs ? loop.activeMs : 0;
      countedDrift = !corroboration && activeDelay >= STALL_MS && histogramMs < STALL_MS;
      histogram.reset();
      if (maxMs > resolutionMs && activeDelay === 0) {
        // ELU cannot distinguish suspend from descheduling while the loop is
        // idle. Retain ambiguous gaps instead of silently assuming sleep.
        if (maxMs >= STALL_MS) {
          discardedIdleGapCount++;
          discardedIdleGapMs += Math.round(maxMs);
          if (sampledAt - lastIdleLog >= SUMMARY_MS) {
            logger.info("[server-event-loop] idle gap", {
              gapDurationMs: Math.round(maxMs),
              discardedIdleGapCount,
              discardedIdleGapMs,
              utilization,
              ...resourceDelta,
              cpuPercent,
              loadAverage: loadavg(),
            });
            lastIdleLog = sampledAt;
          }
        }
        resetSummary();
        windowMaxMs = 0;
        windowStart = sampledAt;
        selectDelaySource();
        return;
      }
      windowMaxMs = Math.max(windowMaxMs, activeDelay);
      if (corroboration) {
        lastStallMs = Math.max(lastStallMs, activeDelay);
        maxStallMs = Math.max(maxStallMs, activeDelay);
      }
      if (activeDelay >= STALL_MS && !corroboration) {
        stallWindowCount++;
        maxStallMs = Math.max(maxStallMs, maxMs);
        lastStallAt = sampledAt;
        lastStallMs = maxMs;
        if (sampledAt - lastWarning >= SUMMARY_MS) {
          const memory = process.memoryUsage();
          logger.warn("[server-event-loop] stall", {
            stallDurationMs: Math.round(maxMs),
            sampleWindowMs: Math.round(elapsed),
            utilization,
            ...resourceDelta,
            cpuPercent,
            rssBytes: memory.rss,
            heapUsedBytes: memory.heapUsed,
            externalBytes: memory.external,
            loadAverage: loadavg(),
            stallWindowCount,
            suppressedStallWindows,
            suppressedMaxMs: Math.round(suppressedMaxMs),
          });
          input.onStall?.(Math.round(maxMs));
          lastWarning = sampledAt;
          suppressedStallWindows = 0;
          suppressedMaxMs = 0;
        } else {
          suppressedStallWindows++;
          suppressedMaxMs = Math.max(suppressedMaxMs, maxMs);
        }
      }
      completed = windowStats(sampledAt - windowStart);
      if (sampledAt - windowStart >= SUMMARY_MS) {
        const hasNewEvents =
          stallWindowCount !== lastLoggedStallWindowCount ||
          discardedIdleGapCount !== lastLoggedDiscardedIdleGapCount ||
          suppressedStallWindows > 0;
        if (windowBusy || !isIdle() || hasNewEvents) {
          logger.info("[server-event-loop] summary", {
            ...completed,
            utilization,
            stallWindowCount,
            maxStallMs,
            discardedIdleGapCount,
            discardedIdleGapMs,
            suppressedStallWindows,
            suppressedMaxMs,
          });
          lastLoggedStallWindowCount = stallWindowCount;
          lastLoggedDiscardedIdleGapCount = discardedIdleGapCount;
        }
        resetSummary();
        windowMaxMs = 0;
        windowStart = sampledAt;
      }
      selectDelaySource();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      turnProbe.stop();
      histogram.disable();
      aggregate.disable();
    },
  };
}

export function startEventLoopMonitor(
  monitor: ReturnType<typeof makeEventLoopMonitor>,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      monitor.sample(delayMs);
      schedule(SAMPLE_MS);
    }, delayMs);
    timer.unref();
  };
  schedule(SAMPLE_MS);
  return () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    monitor.stop();
  };
}

export class ServerEventLoopMonitor extends ServiceMap.Service<
  ServerEventLoopMonitor,
  { readonly getSnapshot: () => ServerRuntimeStatus }
>()("synara/ServerEventLoopMonitor") {}

export const ServerEventLoopMonitorLive = Layer.effect(
  ServerEventLoopMonitor,
  Effect.gen(function* () {
    try {
      const services = yield* Effect.services<never>();
      const log = Effect.runForkWith(services);
      const monitor = makeEventLoopMonitor({
        logger: {
          warn: (message, payload) => {
            log(
              Effect.logWarning(message, payload).pipe(
                Effect.withSpan("server.eventLoop.stall", {
                  root: true,
                  level: "Warn",
                  attributes: payload,
                }),
              ),
            );
          },
          info: (message, payload) => {
            log(Effect.logInfo(message, payload));
          },
        },
        onStall: () => {
          reportReliabilityIssue("backend.event_loop_stall");
        },
      });
      const stop = startEventLoopMonitor(monitor);
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      return monitor;
    } catch {
      yield* Effect.logWarning("Event-loop monitoring unavailable in this runtime");
      return { getSnapshot: () => unavailableEventLoopStatus };
    }
  }),
);

export const readEventLoopStatus = Effect.gen(function* () {
  const monitor = yield* Effect.serviceOption(ServerEventLoopMonitor);
  return monitor._tag === "Some" ? monitor.value.getSnapshot() : unavailableEventLoopStatus;
});
