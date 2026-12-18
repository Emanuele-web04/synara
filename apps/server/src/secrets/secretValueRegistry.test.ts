import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSecretValueRegistry } from "./secretValueRegistry.ts";

describe("temporary secret registry", () => {
  const key = "fake-token-12345";
  const registry = makeSecretValueRegistry();

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    registry.clear();
    vi.useRealTimers();
  });

  it("masks repeated and overlapping values longest first without exposing them in JSON", () => {
    registry.register(` ${key}\n`);
    registry.register(key + "-extended");
    registry.register("short");
    expect(registry.scrub(`short: ${key}-extended ${key} ${key}`)).toBe(
      "short: [redacted] [redacted] [redacted]",
    );
    expect(JSON.stringify(registry)).not.toContain(key);
  });

  it("caps expiry at 24 hours and restores only the remaining lifetime", () => {
    registry.register(key, 5);
    registry.register(key, 1);
    registry.register("fake-day-key", 48 * 60 * 60 * 1000);
    vi.advanceTimersByTime(4);
    expect(registry.scrub(key)).toBe("[redacted]");
    vi.advanceTimersByTime(1);
    expect(registry.scrub(key)).toBe(key);
    expect(registry.scrub("fake-day-key")).toBe("[redacted]");
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    expect(registry.isEmpty()).toBe(true);
  });

  it("bounds retained values and clears timers on shutdown", () => {
    for (let i = 0; i <= 128; i++) registry.register(`example-${i}-token`);
    expect(vi.getTimerCount()).toBe(128);
    expect(registry.scrub("example-0-token example-128-token")).toBe("example-0-token [redacted]");
    registry.clear();
    expect(vi.getTimerCount()).toBe(0);
  });
});
