import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  emitProEntitlementChange,
  registerProEntitlement,
  type ProEntitlement,
  type ProEntitlementSource,
} from "../proEntitlementRegistry";

const state = vi.hoisted(() => ({ flavor: "production" as string }));

vi.mock("../betaFeatureGate", () => ({
  get SERVER_DESKTOP_FLAVOR() {
    return state.flavor;
  },
  isServerBetaFeatureEnabled: () => true,
}));

vi.mock("../projectAgent/groupsBetaGate", () => ({
  isServerGroupsEnabled: () => true,
}));

import {
  altoRefusal,
  checkServerAltoDecision,
  checkServerAltoAccess,
  onServerAltoAccessRevoked,
  requiresServerAlto,
} from "./matesGate";

const PRO: ProEntitlement = { pro: true, reason: "pro", validUntil: "2026-12-31T00:00:00.000Z" };
const LOCKED: ProEntitlement = { pro: false, reason: "not-subscribed", validUntil: null };

/** The shared Pro monitor as the gate sees it, with a billing read the test can hold open. */
function fakeMonitor(initial: ProEntitlement) {
  let decision = initial;
  let inFlight: Promise<void> | undefined;
  const set = (next: ProEntitlement) => {
    decision = next;
    emitProEntitlementChange();
  };
  const source: ProEntitlementSource = {
    current: () => decision,
    refresh: async () => undefined,
    signedOut: () => set({ pro: false, reason: "signed-out", validUntil: null }),
    observe: () => undefined,
    settled: () => inFlight ?? Promise.resolve(),
  };
  registerProEntitlement(source);
  return {
    source,
    set,
    /** Starts a billing read that lands `next` when the returned function is called. */
    read(next: ProEntitlement): () => void {
      let land: (() => void) | undefined;
      inFlight = new Promise<void>((resolve) => {
        land = () => {
          inFlight = undefined;
          set(next);
          resolve();
        };
      });
      return () => land?.();
    },
  };
}

describe("matesGate on the shared Pro decision", () => {
  beforeEach(() => {
    state.flavor = "production";
  });
  afterEach(() => {
    registerProEntitlement(undefined);
  });

  it.each(["canary", "development"])(
    "leaves Mates and chat recaps free on the %s flavor",
    (flavor) => {
      state.flavor = flavor;
      expect(requiresServerAlto()).toBe(false);
    },
  );

  it.each(["production", "unknown", "remote", "beta"])(
    "requires Alto on the %s flavor",
    (flavor) => {
      state.flavor = flavor;
      expect(requiresServerAlto()).toBe(true);
    },
  );

  it("answers no while no monitor is registered", async () => {
    expect(await checkServerAltoAccess()).toBe(false);
  });

  it("follows the Pro decision, which keeps a confirmed plan through an Account API outage", async () => {
    const monitor = fakeMonitor(PRO);
    expect(await checkServerAltoAccess()).toBe(true);
    monitor.set(LOCKED);
    expect(await checkServerAltoAccess()).toBe(false);
  });

  it("waits for a billing read in flight, so a checkout reaches the next request", async () => {
    const monitor = fakeMonitor(LOCKED);
    const finish = monitor.read(PRO);
    let answered = false;
    const check = checkServerAltoAccess().then((granted) => {
      answered = true;
      return granted;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(answered).toBe(false);
    finish();
    expect(await check).toBe(true);
  });

  it("waits for a billing read in flight, so a cancellation denies the next request", async () => {
    const monitor = fakeMonitor(PRO);
    const finish = monitor.read(LOCKED);
    let answered = false;
    const check = checkServerAltoAccess().then((granted) => {
      answered = true;
      return granted;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(answered).toBe(false);
    finish();
    expect(await check).toBe(false);
  });

  it("a slow verification supersedes an earlier denial, regardless of renewal", async () => {
    const monitor = fakeMonitor(LOCKED);
    const finish = monitor.read(PRO);
    vi.useFakeTimers();
    try {
      const decision = checkServerAltoDecision();
      await vi.advanceTimersByTimeAsync(10000);
      expect(altoRefusal("buy", await decision).code).toBe("billing-pending");
      finish();
      expect(await checkServerAltoAccess()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("only requests payment on confirmed absence", () => {
    expect(altoRefusal("buy", "not-subscribed").code).toBe("subscription-required");
    expect(altoRefusal("buy", "signed-out").code).toBe("sign-in-required");
    expect(altoRefusal("buy", "expired").code).toBe("billing-unavailable");
    expect(altoRefusal("buy", "unverified").code).toBe("billing-unavailable");
  });

  it("tells listeners when access is lost, not when it is granted", () => {
    const monitor = fakeMonitor(PRO);
    const revoked = vi.fn();
    const stop = onServerAltoAccessRevoked(revoked);
    monitor.set(LOCKED);
    expect(revoked).toHaveBeenCalledTimes(1);
    monitor.set(PRO);
    expect(revoked).toHaveBeenCalledTimes(1);
    monitor.source.signedOut();
    expect(revoked).toHaveBeenCalledTimes(2);
    stop();
    monitor.set(PRO);
    monitor.set(LOCKED);
    expect(revoked).toHaveBeenCalledTimes(2);
  });
});
