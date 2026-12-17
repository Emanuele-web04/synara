import type { HostConnectionState } from "@synara/contracts";
import { isAccountRefusal } from "../accountRefusal";
import { exponentialBackoffMs, jitterMs } from "../backoff";
import { classifyConnectionFailure } from "./failure";
import type { HostConnectionsPort } from "./port";
import type { HostConnectionRegistry } from "./registry";

const FAST_RETRY_FAILURES = 10;
const SLOW_RETRY_MAX_MS = 5 * 60_000;
const ACTIVE_RECONCILE_INTERVAL_MS = 1_000;
const IDLE_EMPTY_RECONCILE_INTERVAL_MS = 30_000;
const IDLE_EMPTY_STREAK_THRESHOLD = 2;

const ATTENTION_STATES: ReadonlySet<HostConnectionState> = new Set([
  "needs-sign-in",
  "revoked",
  "incompatible",
  "stopped",
]);

export function backgroundRetryDelayMs(failures: number, error: unknown): number {
  if (isAccountRefusal(error)) return exponentialBackoffMs(failures, 60_000, SLOW_RETRY_MAX_MS);
  if (failures <= FAST_RETRY_FAILURES) return exponentialBackoffMs(failures + 1, 1_000, 30_000);
  return exponentialBackoffMs(failures - FAST_RETRY_FAILURES + 1, 30_000, SLOW_RETRY_MAX_MS);
}

/** Attention states are still retried slowly: a sleeping host or an auto-updating build can cause them too */
export function attentionRetryDelayMs(failures: number): number {
  return exponentialBackoffMs(failures, 60_000, SLOW_RETRY_MAX_MS);
}

export function superviseHostConnections(
  port: HostConnectionsPort,
  registry: HostConnectionRegistry,
): () => void {
  const pending = new Set<string>();
  const failures = new Map<
    string,
    { count: number; retryAt: number; state: HostConnectionState }
  >();
  const recordFailure = (hostId: string, state: HostConnectionState, error?: unknown) => {
    const previous = failures.get(hostId);
    const count = previous?.state === state ? previous.count + 1 : 1;
    const delay = jitterMs(
      ATTENTION_STATES.has(state)
        ? attentionRetryDelayMs(count)
        : backgroundRetryDelayMs(count, error),
    );
    failures.set(hostId, { count, retryAt: Date.now() + delay, state });
    if (previous?.state !== state)
      console.warn(
        `[synara] Remote computer ${hostId} is ${state}; retrying in the background in ${Math.round(delay / 1000)}s.`,
      );
  };
  let stopped = false;
  let reading = false;
  let emptyStreak = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (delayMs: number) => {
    if (stopped) return;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      void reconcile();
    }, delayMs);
    timer.unref();
  };
  const stopObserving = registry.onChange(() => {
    for (const id of failures.keys()) {
      const { state } = registry.status(id);
      if (state === "connected" || state === "idle") failures.delete(id);
    }
    emptyStreak = 0;
    if (!stopped && !reading) {
      schedule(ACTIVE_RECONCILE_INTERVAL_MS);
    }
  });
  const reconcile = async () => {
    if (stopped || reading) return;
    reading = true;
    let nextDelayMs = ACTIVE_RECONCILE_INTERVAL_MS;
    try {
      const { desiredHosts = [] } = await port.list();
      if (stopped) return;
      const desiredIds = new Set(desiredHosts.map((host) => host.hostId));
      for (const id of failures.keys()) if (!desiredIds.has(id)) failures.delete(id);
      if (desiredHosts.length === 0 && failures.size === 0 && pending.size === 0) {
        emptyStreak += 1;
        if (emptyStreak >= IDLE_EMPTY_STREAK_THRESHOLD) {
          nextDelayMs = IDLE_EMPTY_RECONCILE_INTERVAL_MS;
        }
      } else {
        emptyStreak = 0;
      }
      for (const host of desiredHosts.slice(0, 32)) {
        if (pending.size >= 2) break;
        if (pending.has(host.hostId) || (failures.get(host.hostId)?.retryAt ?? 0) > Date.now())
          continue;
        const status = registry.status(host.hostId);
        if (registry.hasConnector(host.hostId)) {
          if (ATTENTION_STATES.has(status.state)) {
            if (!failures.has(host.hostId)) {
              recordFailure(host.hostId, status.state);
              continue;
            }
          } else if (
            status.state !== "reconnecting" ||
            (status.nextRetryAt && Date.parse(status.nextRetryAt) > Date.now())
          )
            continue;
        }
        pending.add(host.hostId);
        void port
          .connect({ hostId: host.hostId })
          .then(
            () => {
              failures.delete(host.hostId);
              if (stopped) registry.remove(host.hostId);
            },
            (error) => {
              if (!stopped) recordFailure(host.hostId, classifyConnectionFailure(error), error);
            },
          )
          .finally(() => pending.delete(host.hostId));
      }
    } catch {
      /* Local account/trust storage may be temporarily unavailable. */
    } finally {
      reading = false;
      schedule(nextDelayMs);
    }
  };
  void reconcile();
  return () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    stopObserving();
    registry.closeAll();
  };
}
