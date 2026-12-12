import { networkInterfaces } from "node:os";

export interface EndpointReporterOptions {
  readonly report: () => Promise<void>;
  readonly intervalMs?: number;
  readonly fingerprint?: () => string;
  readonly setIntervalFn?: typeof setInterval;
  readonly clearIntervalFn?: typeof clearInterval;
}

export function networkFingerprint(): string {
  return JSON.stringify(
    Object.entries(networkInterfaces())
      .flatMap(([name, addresses]) =>
        (addresses ?? []).map((address) => [
          name,
          address.address,
          address.family,
          address.internal,
          address.scopeid,
        ]),
      )
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
  );
}

/** Reports once on startup and again whenever the machine's network topology changes. */
export function startEndpointReporter(options: EndpointReporterOptions): () => void {
  const fingerprint = options.fingerprint ?? networkFingerprint;
  let previous = fingerprint();
  let phase: "idle" | "reporting" | "changed" | "retry" | "stopped" = "idle";

  const settle = (success: boolean) => {
    if (phase === "stopped") return;
    if (!success) {
      phase = "retry";
    } else if (phase === "changed") {
      void report();
    } else {
      phase = "idle";
    }
  };
  const report = async () => {
    // Starting the attempt consumes the retry. Only a new network change
    // during this attempt can require a second report after it succeeds.
    phase = "reporting";
    try {
      await options.report();
    } catch {
      settle(false);
      return;
    }
    settle(true);
  };
  void report();
  const interval = (options.setIntervalFn ?? setInterval)(() => {
    if (phase === "stopped") return;
    const current = fingerprint();
    if (current === previous && phase !== "retry") return;
    previous = current;
    if (phase === "reporting" || phase === "changed") {
      phase = "changed";
    } else {
      void report();
    }
  }, options.intervalMs ?? 10_000);
  interval.unref?.();
  return () => {
    phase = "stopped";
    (options.clearIntervalFn ?? clearInterval)(interval);
  };
}
