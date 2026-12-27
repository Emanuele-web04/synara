import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createAccessMetrics, markAccessOutcome } from "./accessMetrics";

describe("remote access metrics", () => {
  it("counts completed requests by fixed outcome without reading bodies or recording identifiers", async () => {
    let time = 0;
    const metrics = createAccessMetrics(() => time);
    const write = vi.fn();
    const app = new Hono().use("*", metrics.middleware);
    app.post("/api/v1/hosts/:id/pairing-codes", (c) => {
      time += 2_001;
      return c.json({ code: "secret-code" });
    });
    app.get("/api/v1/hosts/:id/authorization", (c) => {
      markAccessOutcome(c, "billing_unavailable");
      return c.json({ message: "provider detail" }, 503);
    });
    app.get("/api/v1/remote/entitlement", (c) => {
      markAccessOutcome(c, "unexpected-secret" as never);
      return c.text("private", 500);
    });
    app.get("/api/v1/devices", (c) => c.json({ devices: [] }));

    for (const id of ["one", "two"]) {
      const response = await app.request(`/api/v1/hosts/${id}/pairing-codes?account=private`, {
        method: "POST",
        headers: { authorization: "Bearer private", "x-forwarded-for": "192.0.2.1" },
        body: "secret-proof",
      });
      expect(await response.json()).toEqual({ code: "secret-code" });
    }
    await app.request("/api/v1/hosts/private/authorization");
    await app.request("/api/v1/remote/entitlement");
    await app.request("/api/v1/devices");
    await app.request("/api/v1/unrecognized/private");
    metrics.flush(write);
    metrics.flush(write);
    expect(write).toHaveBeenCalledTimes(1);
    expect(JSON.parse(write.mock.calls[0]![0])).toEqual({
      event: "remote_access",
      windowMs: 4002,
      rows: [
        { stage: "publish_code", status: 200, outcome: "ok", count: 2, over2s: 2 },
        {
          stage: "authorize_host",
          status: 503,
          outcome: "billing_unavailable",
          count: 1,
          over2s: 0,
        },
        { stage: "entitlement", status: 500, outcome: "other_error", count: 1, over2s: 0 },
      ],
    });
  });
});
