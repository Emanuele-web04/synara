// FILE: providerSignInAttempts.ts
// Purpose: Remembers provider sign-in attempts so an automatic flow cannot reopen a CLI
//          and a browser page over and over. One attempt per user action, a cooling
//          period with backoff after a failed one, and a clean slate after success.
// Layer: Web domain helper (no React, no I/O beyond the storage handed in)
// Exports: signInCooldownRemainingMs, readSignInAttempt, recordSignInAttempt, recordSignInSuccess

export interface SignInAttemptRecord {
  readonly attempts: number;
  readonly lastAttemptAtMs: number;
}

export interface SignInAttemptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function getSignInAttemptStorage(): SignInAttemptStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Wait after the 1st, 2nd, 3rd… failed attempt; the last value repeats. */
const BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000] as const;

// Instance IDs identify accounts and preserve the existing keys for defaults.
const storageKey = (instanceId: string) => `synara.provider-sign-in-attempt.${instanceId}`;

export function readSignInAttempt(
  storage: SignInAttemptStorage,
  instanceId: string,
): SignInAttemptRecord | null {
  try {
    const raw = storage.getItem(storageKey(instanceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SignInAttemptRecord>;
    return typeof parsed.attempts === "number" &&
      Number.isSafeInteger(parsed.attempts) &&
      parsed.attempts > 0 &&
      typeof parsed.lastAttemptAtMs === "number" &&
      Number.isFinite(parsed.lastAttemptAtMs)
      ? { attempts: parsed.attempts, lastAttemptAtMs: parsed.lastAttemptAtMs }
      : null;
  } catch {
    return null;
  }
}

/**
 * How long an automatic sign-in must wait before it may start another attempt. A
 * account with no recorded failure is never held back; an explicit user action is
 * allowed to bypass this and always starts.
 */
export function signInCooldownRemainingMs(
  record: SignInAttemptRecord | null,
  nowMs: number,
): number {
  if (!record) return 0;
  const backoff = BACKOFF_MS[Math.min(record.attempts, BACKOFF_MS.length) - 1]!;
  // A future timestamp (clock moved backward, or a valid but absurd record) must
  // not disable the cooldown forever; cap the wait at the maximum backoff.
  return Math.min(Math.max(0, record.lastAttemptAtMs + backoff - nowMs), BACKOFF_MS.at(-1)!);
}

/** Whether a sign-in may start now; only automatic (non-click) starts respect the cooldown. */
export function signInStartDecision(input: {
  readonly record: SignInAttemptRecord | null;
  readonly nowMs: number;
  readonly automatic: boolean;
}): "start" | "cooldown" {
  if (!input.automatic) return "start";
  return signInCooldownRemainingMs(input.record, input.nowMs) > 0 ? "cooldown" : "start";
}

export function recordSignInAttempt(
  storage: SignInAttemptStorage,
  instanceId: string,
  nowMs: number,
): SignInAttemptRecord {
  const previous = readSignInAttempt(storage, instanceId);
  const record = { attempts: (previous?.attempts ?? 0) + 1, lastAttemptAtMs: nowMs };
  try {
    storage.setItem(storageKey(instanceId), JSON.stringify(record));
  } catch {
    // Storage being unavailable must never block a sign-in.
  }
  return record;
}

export function recordSignInSuccess(storage: SignInAttemptStorage, instanceId: string): void {
  try {
    storage.removeItem(storageKey(instanceId));
  } catch {
    // Ignore: a stale record only costs a cooldown, never a failed sign-in.
  }
}
