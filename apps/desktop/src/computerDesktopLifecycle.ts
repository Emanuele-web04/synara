/** Translate OS desktop availability into independent, composable input gates. */
export interface ComputerDesktopLifecycleHost {
  pauseDesktop(reason: string): Promise<void>;
  resumeDesktop(reason: string): void;
}

const STARTUP_LOCK_PROBE_INTERVAL_MS = 1_000;
const STARTUP_LOCK_PROBE_ATTEMPTS = 10;

interface DesktopPowerMonitor {
  on(event: string, listener: () => void): unknown;
  removeListener(event: string, listener: () => void): unknown;
  getSystemIdleState(seconds: number): string;
}

export function registerComputerDesktopLifecycle(
  monitor: DesktopPowerMonitor,
  host: ComputerDesktopLifecycleHost,
  onError: (error: unknown) => void,
  readSessionLocked?: () => boolean | null,
): () => void {
  const registrations: Array<readonly [string, () => void]> = [];
  const register = (event: string, listener: () => void) => {
    monitor.on(event, listener);
    registrations.push([event, listener]);
  };
  const pause = (reason: string) => {
    void host.pauseDesktop(reason).catch(onError);
  };
  let startupProbe: ReturnType<typeof setInterval> | undefined;
  const stopStartupProbe = () => {
    clearInterval(startupProbe);
    startupProbe = undefined;
  };
  register("lock-screen", () => {
    stopStartupProbe();
    pause("screen-lock");
  });
  register("unlock-screen", () => {
    stopStartupProbe();
    host.resumeDesktop("screen-lock");
  });
  for (const [pauseEvent, resumeEvent, reason] of [
    ["suspend", "resume", "system-sleep"],
    ["user-did-resign-active", "user-did-become-active", "user-session"],
  ] as const) {
    register(pauseEvent, () => pause(reason));
    register(resumeEvent, () => host.resumeDesktop(reason));
  }
  // Electron can report idle on a locked Mac. Only retry a missing native
  // startup sample, and give explicit lock and unlock events precedence.
  const startupLocked = monitor.getSystemIdleState(1) === "locked" ? true : readSessionLocked?.();
  if (startupLocked === true || startupLocked === null) pause("screen-lock");
  if (startupLocked === null && readSessionLocked) {
    let attemptsLeft = STARTUP_LOCK_PROBE_ATTEMPTS;
    startupProbe = setInterval(() => {
      const locked = monitor.getSystemIdleState(1) === "locked" ? true : readSessionLocked();
      if (locked !== null || --attemptsLeft === 0) stopStartupProbe();
      if (locked === false) host.resumeDesktop("screen-lock");
    }, STARTUP_LOCK_PROBE_INTERVAL_MS);
    startupProbe.unref();
  }
  return () => {
    stopStartupProbe();
    for (const [event, listener] of registrations) monitor.removeListener(event, listener);
  };
}
