/**
 * ADR 0007 fixes the path order loopback > LAN > Tailscale > SSH > relay, not latency.
 * ADR 0010: the result carries every attempt.
 */

export type TransportKind = "loopback" | "lan" | "tailscale" | "ssh" | "cloudflare" | "relay";

export const TRANSPORT_PREFERENCE: readonly TransportKind[] = [
  "loopback",
  "lan",
  "tailscale",
  "ssh",
  "cloudflare",
  "relay",
];

export interface TransportCandidate {
  readonly kind: TransportKind;
  readonly url: string;
  readonly label?: string;
}

export function transportPreferenceRank(kind: TransportKind): number {
  const rank = TRANSPORT_PREFERENCE.indexOf(kind);
  return rank === -1 ? TRANSPORT_PREFERENCE.length : rank;
}

export function sortByTransportPreference(
  candidates: readonly TransportCandidate[],
): readonly TransportCandidate[] {
  return candidates
    .map((candidate, index) => ({ candidate, index }))
    .toSorted(
      (a, b) =>
        transportPreferenceRank(a.candidate.kind) - transportPreferenceRank(b.candidate.kind) ||
        a.index - b.index,
    )
    .map((entry) => entry.candidate);
}

export type TransportProbe = (
  candidate: TransportCandidate,
  signal: AbortSignal,
) => Promise<boolean>;

export type ScheduleTimeout = (callback: () => void, ms: number) => () => void;

export const DEFAULT_PROBE_TIMEOUT_MS = 1_500;
export const DEFAULT_RACE_DEADLINE_MS = 3_000;

export interface RaceTransportsOptions {
  readonly probeTimeoutMs?: number;
  readonly deadlineMs?: number;
  readonly schedule?: ScheduleTimeout;
}

export type TransportAttemptStatus = "reachable" | "unreachable" | "timed-out" | "cancelled";

export interface TransportAttempt {
  readonly candidate: TransportCandidate;
  readonly status: TransportAttemptStatus;
}

/** Three failure shapes render differently: merging refused and silent into "offline" would mislead captive-portal users. */
export type TransportRaceResult =
  | {
      readonly outcome: "reachable";
      readonly candidate: TransportCandidate;
      readonly attempts: readonly TransportAttempt[];
    }
  | { readonly outcome: "unreachable"; readonly attempts: readonly TransportAttempt[] }
  | { readonly outcome: "timed-out"; readonly attempts: readonly TransportAttempt[] }
  | { readonly outcome: "no-candidates"; readonly attempts: readonly TransportAttempt[] };

const defaultSchedule: ScheduleTimeout = (callback, ms) => {
  const handle = globalThis.setTimeout(callback, ms);
  return () => {
    globalThis.clearTimeout(handle);
  };
};

/** Short-circuits once nothing still running could beat what answered: a loopback win resolves at once, a relay win waits for direct paths. */
export function raceTransports(
  candidates: readonly TransportCandidate[],
  probe: TransportProbe,
  options: RaceTransportsOptions = {},
): Promise<TransportRaceResult> {
  if (candidates.length === 0) {
    return Promise.resolve({ outcome: "no-candidates", attempts: [] });
  }

  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const deadlineMs = options.deadlineMs ?? DEFAULT_RACE_DEADLINE_MS;
  const schedule = options.schedule ?? defaultSchedule;

  const ordered = sortByTransportPreference(candidates);

  return new Promise<TransportRaceResult>((resolve) => {
    const statuses: (TransportAttemptStatus | undefined)[] = ordered.map(() => undefined);
    const controllers = ordered.map(() => new AbortController());
    const cancels: (() => void)[] = [];
    let settled = false;

    const buildResult = (): TransportRaceResult => {
      const attempts: TransportAttempt[] = ordered.map((candidate, index) => ({
        candidate,
        status: statuses[index] ?? "cancelled",
      }));
      const winner = attempts.find((attempt) => attempt.status === "reachable");
      if (winner) return { outcome: "reachable", candidate: winner.candidate, attempts };
      const everyAttemptTimedOut = attempts.every((attempt) => attempt.status !== "unreachable");
      return { outcome: everyAttemptTimedOut ? "timed-out" : "unreachable", attempts };
    };

    const finish = (): void => {
      if (settled) return;
      settled = true;
      for (const cancel of cancels) cancel();
      for (const controller of controllers) controller.abort();
      resolve(buildResult());
    };

    const checkCompletion = (): void => {
      const firstPendingIndex = statuses.findIndex((status) => status === undefined);
      const firstReachableIndex = statuses.findIndex((status) => status === "reachable");
      if (firstPendingIndex === -1) {
        finish();
        return;
      }
      if (firstReachableIndex !== -1 && firstReachableIndex < firstPendingIndex) finish();
    };

    const settleProbe = (index: number, status: TransportAttemptStatus): void => {
      if (settled || statuses[index] !== undefined) return;
      statuses[index] = status;
      checkCompletion();
    };

    cancels.push(schedule(finish, deadlineMs));

    ordered.forEach((candidate, index) => {
      const controller = controllers[index];
      if (!controller) return;
      let timedOut = false;
      const cancelTimeout = schedule(() => {
        timedOut = true;
        controller.abort();
        settleProbe(index, "timed-out");
      }, probeTimeoutMs);
      cancels.push(cancelTimeout);
      // Called directly so the probe starts in this tick; a synchronous throw is a failed probe, not a failed race.
      let pending: Promise<boolean>;
      try {
        pending = Promise.resolve(probe(candidate, controller.signal));
      } catch (cause) {
        pending = Promise.reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
      void pending.then(
        (reachable) => {
          cancelTimeout();
          settleProbe(index, reachable ? "reachable" : "unreachable");
        },
        () => {
          cancelTimeout();
          settleProbe(index, timedOut ? "timed-out" : "unreachable");
        },
      );
    });

    checkCompletion();
  });
}
