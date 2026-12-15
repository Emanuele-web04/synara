let nudge: (() => void) | undefined;

export function registerAccountUsageReporterNudge(fn: (() => void) | undefined): void {
  nudge = fn;
}

/** Never throws: sign-in must not fail because usage sync is unavailable. */
export function nudgeAccountUsageReporter(): void {
  try {
    nudge?.();
  } catch {}
}
