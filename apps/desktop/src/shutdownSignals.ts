export const SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM"] as const;

export type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number];

/** Electron installs its own SIGHUP/SIGINT/SIGTERM handlers after main runs and Node keeps one watcher per signal, so register after ready. */
export function installShutdownSignalHandlers(
  ready: Promise<unknown>,
  onSignal: (signal: ShutdownSignal) => void,
  target: Pick<NodeJS.Process, "on"> = process,
): void {
  void ready.then(() => {
    for (const signal of SHUTDOWN_SIGNALS) {
      target.on(signal, () => onSignal(signal));
    }
  });
}
