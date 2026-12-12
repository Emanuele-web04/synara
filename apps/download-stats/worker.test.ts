import { describe, expect, it, vi } from "vitest";

import worker, {
  COUNT_START,
  STATS_KEY,
  countUniqueDownloads,
  parseStats,
  pendingWindows,
  romeHour,
  updateStats,
  type Env,
} from "./worker";

function memoryBucket(initial?: unknown) {
  const store = new Map<string, string>();
  if (initial !== undefined) store.set(STATS_KEY, JSON.stringify(initial));
  const bucket = {
    get: vi.fn(async (key: string) => {
      const value = store.get(key);
      return value === undefined ? null : { json: async () => JSON.parse(value) };
    }),
    put: vi.fn(async (key: string, value: string, _options?: R2PutOptions) => {
      store.set(key, value);
    }),
  };
  return { bucket, store };
}

function env(bucket: unknown, token?: string): Env {
  return {
    RELEASES: bucket as R2Bucket,
    ZONE_ID: "zone",
    DOWNLOAD_HOST: "downloads.trysynara.com",
    ...(token === undefined ? {} : { CF_ANALYTICS_TOKEN: token }),
  };
}

function graphqlResponse(rows: Array<[string, string]>, sampleInterval = 1) {
  return new Response(
    JSON.stringify({
      data: {
        viewer: {
          zones: [
            {
              httpRequestsAdaptiveGroups: rows.map(([clientIP, clientRequestPath]) => ({
                avg: { sampleInterval },
                dimensions: { clientIP, clientRequestPath },
              })),
            },
          ],
        },
      },
      errors: null,
    }),
  );
}

describe("download stats", () => {
  it("counts one download per IP and installer, ignoring manifests and probes", () => {
    expect(
      countUniqueDownloads([
        {
          clientIP: "1.1.1.1",
          clientRequestPath: "/releases/v1.7.0/Synara-1.7.0-x64.exe",
        },
        {
          clientIP: "1.1.1.1",
          clientRequestPath: "/releases/v1.7.0/Synara-1.7.0-x64.exe",
        },
        {
          clientIP: "1.1.1.1",
          clientRequestPath: "/releases/v1.7.0/Synara-1.7.0-arm64.dmg",
        },
        {
          clientIP: "2.2.2.2",
          clientRequestPath: "/releases/v1.7.0/Synara-1.7.0-x64.exe",
        },
        { clientIP: "3.3.3.3", clientRequestPath: "/releases/latest.json" },
        {
          clientIP: "3.3.3.3",
          clientRequestPath: "/releases/v1.7.0/../../.git/config",
        },
      ]),
    ).toBe(3);
  });

  it("splits pending time into UTC days and leaves today open", () => {
    expect(pendingWindows(COUNT_START, new Date("2026-12-02T08:00:00Z"))).toEqual([
      {
        start: "2026-11-30T10:40:00.000Z",
        end: "2026-12-01T00:00:00.000Z",
        day: "2026-11-30",
      },
      {
        start: "2026-12-01T00:00:00.000Z",
        end: "2026-12-02T00:00:00.000Z",
        day: "2026-12-01",
      },
    ]);
    expect(pendingWindows("2026-12-02T00:00:00.000Z", new Date("2026-12-02T08:00:00Z"))).toEqual(
      [],
    );
  });

  it("runs at 09:00 Rome time in both winter and summer", () => {
    expect(romeHour(new Date("2026-12-01T08:00:00Z"))).toBe(9);
    expect(romeHour(new Date("2026-12-01T07:00:00Z"))).toBe(8);
    expect(romeHour(new Date("2027-07-01T07:00:00Z"))).toBe(9);
    expect(romeHour(new Date("2027-07-01T08:00:00Z"))).toBe(10);
  });

  it("adds new days to the stored total and publishes it with a short cache", async () => {
    const { bucket, store } = memoryBucket({
      total: 10,
      countedThrough: "2026-12-01T00:00:00.000Z",
      days: { "2026-11-30": 10 },
      updatedAt: "2026-12-01T08:00:00.000Z",
    });
    const fetchImpl = vi.fn(async () =>
      graphqlResponse([
        ["1.1.1.1", "/releases/v1.7.0/Synara-1.7.0-arm64.dmg"],
        ["2.2.2.2", "/releases/v1.7.0/Synara-1.7.0-arm64.dmg"],
      ]),
    );

    const stats = await updateStats(
      env(bucket),
      "token",
      new Date("2026-12-02T08:00:00Z"),
      fetchImpl as unknown as typeof fetch,
    );

    expect(stats).toEqual({
      total: 12,
      countedThrough: "2026-12-02T00:00:00.000Z",
      days: { "2026-11-30": 10, "2026-12-01": 2 },
      updatedAt: "2026-12-02T08:00:00.000Z",
    });
    expect(parseStats(JSON.parse(store.get(STATS_KEY)!))).toEqual(stats);
    expect(bucket.put.mock.calls[0]![2]).toMatchObject({
      httpMetadata: {
        contentType: "application/json",
        cacheControl: "public, max-age=300",
      },
    });
    const body = JSON.parse(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.variables).toMatchObject({
      zone: "zone",
      host: "downloads.trysynara.com",
      start: "2026-12-01T00:00:00.000Z",
      end: "2026-12-02T00:00:00.000Z",
    });
  });

  it("keeps the published total when the analytics query fails", async () => {
    const { bucket } = memoryBucket();
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ data: null, errors: [{ message: "denied" }] })),
    );

    await expect(
      updateStats(
        env(bucket),
        "token",
        new Date("2026-12-02T08:00:00Z"),
        fetchImpl as unknown as typeof fetch,
      ),
    ).rejects.toThrow("Analytics query returned errors");
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("splits sampled windows and keeps every observed download", async () => {
    const exe = "/releases/v1.7.0/Synara-1.7.0-x64.exe";
    const fetchImpl = vi
      .fn()
      // Whole day: sampled, only one row.
      .mockResolvedValueOnce(graphqlResponse([["1.1.1.1", exe]], 10))
      // First half: exact.
      .mockResolvedValueOnce(
        graphqlResponse([
          ["1.1.1.1", exe],
          ["2.2.2.2", exe],
        ]),
      )
      // Second half: exact.
      .mockResolvedValueOnce(graphqlResponse([["3.3.3.3", exe]]));
    const { bucket } = memoryBucket({
      total: 0,
      countedThrough: "2026-12-01T00:00:00.000Z",
      days: {},
      updatedAt: "2026-12-01T08:00:00.000Z",
    });

    const stats = await updateStats(
      env(bucket),
      "token",
      new Date("2026-12-02T08:00:00Z"),
      fetchImpl,
    );

    expect(stats?.total).toBe(3);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("stops splitting after two levels and keeps the lower bound", async () => {
    const exe = "/releases/v1.7.0/Synara-1.7.0-x64.exe";
    let n = 0;
    const fetchImpl = vi.fn(async () => graphqlResponse([[`10.0.0.${(n += 1)}`, exe]], 10));
    const { bucket } = memoryBucket({
      total: 0,
      countedThrough: "2026-12-01T00:00:00.000Z",
      days: {},
      updatedAt: "2026-12-01T08:00:00.000Z",
    });

    const stats = await updateStats(
      env(bucket),
      "token",
      new Date("2026-12-02T08:00:00Z"),
      fetchImpl,
    );

    expect(fetchImpl).toHaveBeenCalledTimes(7);
    expect(stats?.total).toBe(7);
  });

  it("refuses to overwrite an unreadable stats file", async () => {
    const { bucket } = memoryBucket({ total: "lots" });
    await expect(
      updateStats(
        env(bucket),
        "token",
        new Date("2026-12-02T08:00:00Z"),
        vi.fn() as unknown as typeof fetch,
      ),
    ).rejects.toThrow("not a valid stats document");
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("only acts on the 09:00 Rome run and needs the token", async () => {
    const { bucket } = memoryBucket();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const controller = (iso: string) => ({ scheduledTime: Date.parse(iso) }) as ScheduledController;

    await worker.scheduled(controller("2026-12-02T07:00:00Z"), env(bucket));
    expect(bucket.get).not.toHaveBeenCalled();

    await worker.scheduled(controller("2026-12-02T08:00:00Z"), env(bucket));
    expect(warn).toHaveBeenCalledWith(
      "CF_ANALYTICS_TOKEN is not set; download stats were not updated",
    );
    expect(bucket.get).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
