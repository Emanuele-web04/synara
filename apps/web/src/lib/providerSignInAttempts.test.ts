import { describe, expect, it } from "vitest";

import {
  getSignInAttemptStorage,
  readSignInAttempt,
  recordSignInAttempt,
  recordSignInSuccess,
  signInCooldownRemainingMs,
  signInStartDecision,
  type SignInAttemptStorage,
} from "./providerSignInAttempts";

function memoryStorage(): SignInAttemptStorage & { readonly size: () => number } {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
    size: () => values.size,
  };
}

describe("provider sign-in attempt ledger", () => {
  it("treats a restricted local-storage getter as unavailable", () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new DOMException("Storage access is denied", "SecurityError");
      },
    });
    try {
      expect(getSignInAttemptStorage()).toBeNull();
    } finally {
      if (previous) Object.defineProperty(globalThis, "localStorage", previous);
      else Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  it("starts a first attempt immediately and then cools down with backoff", () => {
    const storage = memoryStorage();
    const now = 1_000_000;
    expect(signInCooldownRemainingMs(readSignInAttempt(storage, "antigravity"), now)).toBe(0);

    recordSignInAttempt(storage, "antigravity", now);
    expect(signInCooldownRemainingMs(readSignInAttempt(storage, "antigravity"), now + 1)).toBe(
      29_999,
    );

    // A second failure waits longer than the first.
    recordSignInAttempt(storage, "antigravity", now + 60_000);
    expect(signInCooldownRemainingMs(readSignInAttempt(storage, "antigravity"), now + 60_001)).toBe(
      2 * 60_000 - 1,
    );
  });

  it("caps the backoff and never reports a negative wait", () => {
    const storage = memoryStorage();
    let at = 0;
    for (let attempt = 0; attempt < 10; attempt += 1)
      at = recordSignInAttempt(storage, "codex", at).lastAttemptAtMs + 1;
    expect(signInCooldownRemainingMs(readSignInAttempt(storage, "codex"), at)).toBeLessThanOrEqual(
      60 * 60_000,
    );
    expect(
      signInCooldownRemainingMs(readSignInAttempt(storage, "codex"), at + 2 * 60 * 60_000),
    ).toBe(0);
  });

  it("clears the ledger after a successful sign-in", () => {
    const storage = memoryStorage();
    recordSignInAttempt(storage, "opencode", 5_000);
    expect(storage.size()).toBe(1);
    recordSignInSuccess(storage, "opencode");
    expect(readSignInAttempt(storage, "opencode")).toBeNull();
    expect(signInCooldownRemainingMs(readSignInAttempt(storage, "opencode"), 5_001)).toBe(0);
  });

  it("ignores malformed or foreign records", () => {
    const storage = memoryStorage();
    storage.setItem("synara.provider-sign-in-attempt.claudeAgent", "{not json");
    expect(readSignInAttempt(storage, "claudeAgent")).toBeNull();
    storage.setItem(
      "synara.provider-sign-in-attempt.claudeAgent",
      JSON.stringify({ attempts: 0, lastAttemptAtMs: "soon" }),
    );
    expect(readSignInAttempt(storage, "claudeAgent")).toBeNull();
  });
});

describe("sign-in start decision", () => {
  it("lets a click start even inside the cooldown", () => {
    const storage = memoryStorage();
    const now = 10_000;
    recordSignInAttempt(storage, "antigravity", now);
    const record = readSignInAttempt(storage, "antigravity");
    expect(signInStartDecision({ record, nowMs: now + 1, automatic: false })).toBe("start");
    expect(signInStartDecision({ record, nowMs: now + 1, automatic: true })).toBe("cooldown");
    expect(signInStartDecision({ record, nowMs: now + 30_000, automatic: true })).toBe("start");
  });

  it("does not keep a cooldown running against a clock that moved backward", () => {
    const storage = memoryStorage();
    storage.setItem(
      "synara.provider-sign-in-attempt.codex",
      JSON.stringify({ attempts: 1, lastAttemptAtMs: 365 * 24 * 60 * 60 * 1000 }),
    );
    const now = 1_000;
    const record = readSignInAttempt(storage, "codex");
    expect(signInStartDecision({ record, nowMs: now, automatic: true })).toBe("start");
    const next = recordSignInAttempt(storage, "codex", now);
    expect(signInStartDecision({ record: next, nowMs: now + 1, automatic: true })).toBe("cooldown");
  });
});
