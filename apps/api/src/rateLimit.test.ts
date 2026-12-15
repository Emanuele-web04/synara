import { describe, expect, it } from "vitest";
import { createRateLimiter } from "./rateLimit";

describe("createRateLimiter", () => {
  it("allows up to the limit and then refuses", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, now: () => 1_000 });

    expect(limiter.tryConsume("a")).toBe(true);
    expect(limiter.tryConsume("a")).toBe(true);
    expect(limiter.tryConsume("a")).toBe(true);
    expect(limiter.tryConsume("a")).toBe(false);
  });

  it("tracks keys independently", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: () => 1_000 });

    expect(limiter.tryConsume("a")).toBe(true);
    expect(limiter.tryConsume("a")).toBe(false);
    expect(limiter.tryConsume("b")).toBe(true);
  });

  it("slides: hits older than the window stop counting", () => {
    let clock = 0;
    const limiter = createRateLimiter({ limit: 2, windowMs: 1_000, now: () => clock });

    expect(limiter.tryConsume("a")).toBe(true);
    clock = 500;
    expect(limiter.tryConsume("a")).toBe(true);
    expect(limiter.tryConsume("a")).toBe(false);

    clock = 1_100;
    expect(limiter.tryConsume("a")).toBe(true);
    expect(limiter.tryConsume("a")).toBe(false);

    clock = 2_200;
    expect(limiter.tryConsume("a")).toBe(true);
  });

  it("keeps limiting correct while an expired burst is reclaimed incrementally", () => {
    let clock = 0;
    const limiter = createRateLimiter({
      limit: 2,
      windowMs: 1_000,
      now: () => clock,
      pruneThreshold: 4,
    });

    for (let i = 0; i < 100; i += 1) {
      expect(limiter.tryConsume(`burst-${i}`)).toBe(true);
    }
    clock = 5_000;
    expect(limiter.tryConsume("live")).toBe(true);
    expect(limiter.tryConsume("live")).toBe(true);
    expect(limiter.tryConsume("live")).toBe(false);

    for (let i = 0; i < 100; i += 1) {
      expect(limiter.tryConsume(`burst-${i}`)).toBe(true);
    }
    expect(limiter.tryConsume("live")).toBe(false);
  });
});
