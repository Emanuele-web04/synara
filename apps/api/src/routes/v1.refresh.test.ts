import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { IdentityProviderError, RefreshRejectedError } from "../identity/interfaces";
import { createAccessMetrics } from "../remote/accessMetrics";
import { createV1Routes, REFRESH_RATE_LIMIT_PER_MINUTE } from "./v1";

describe("refresh admission", () => {
  it("distinguishes a pre-dispatch limit from an uncertain provider refusal", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const metrics = createAccessMetrics(() => 0);
      const refreshTokens = vi
        .fn()
        .mockRejectedValueOnce(new IdentityProviderError(429, "Upstream contention"))
        .mockRejectedValueOnce(new RefreshRejectedError())
        .mockResolvedValue({
          accessToken: "access-2",
          refreshToken: "refresh-2",
          user: { id: "user_1", email: "ada@example.com" },
        });
      const app = new Hono().use("*", metrics.middleware).route(
        "/api/v1",
        createV1Routes({
          verifier: {
            refreshTokens,
            verifyAccessToken: async () => ({ userId: "user_1", sessionId: "session_1" }),
          },
          accountDeletion: { isSessionFenced: async () => false },
          trustedProxyHops: 1,
        } as unknown as Parameters<typeof createV1Routes>[0]),
      );
      const refresh = () =>
        app.request("/api/v1/auth/refresh", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.75" },
          body: JSON.stringify({ refreshToken: "retained-token" }),
        });

      const upstream = await refresh();
      expect(upstream.status).toBe(429);
      expect(await upstream.json()).toMatchObject({ error: "rate_limited" });
      const rejected = await refresh();
      expect(rejected.status).toBe(401);
      expect(await rejected.json()).toMatchObject({ error: "unauthorized" });
      for (let attempt = 2; attempt < REFRESH_RATE_LIMIT_PER_MINUTE; attempt += 1) {
        expect((await refresh()).status).toBe(200);
      }
      const limited = await refresh();
      expect(limited.status).toBe(429);
      expect(await limited.json()).toMatchObject({ error: "refresh_not_attempted" });
      expect(limited.headers.get("retry-after")).toBe("60");
      expect(refreshTokens).toHaveBeenCalledTimes(REFRESH_RATE_LIMIT_PER_MINUTE);

      const write = vi.fn();
      metrics.flush(write);
      expect(JSON.parse(write.mock.calls[0]![0]).rows).toEqual([
        { stage: "refresh", status: 429, outcome: "rate_limited", count: 1, over2s: 0 },
        { stage: "refresh", status: 401, outcome: "unauthorized", count: 1, over2s: 0 },
        {
          stage: "refresh",
          status: 200,
          outcome: "ok",
          count: REFRESH_RATE_LIMIT_PER_MINUTE - 2,
          over2s: 0,
        },
        { stage: "refresh", status: 429, outcome: "refresh_not_attempted", count: 1, over2s: 0 },
      ]);

      vi.setSystemTime(Date.now() + 60_001);
      expect((await refresh()).status).toBe(200);
      expect(refreshTokens).toHaveBeenCalledTimes(REFRESH_RATE_LIMIT_PER_MINUTE + 1);
      expect(refreshTokens).toHaveBeenLastCalledWith(
        expect.objectContaining({ refreshToken: "retained-token" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
