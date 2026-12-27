import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { makeRemoteJsonDocumentSource } from "./remoteJsonDocument";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "remote-json-document-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const parseCount = (document: unknown): number | null =>
  typeof document === "object" && document !== null && "count" in document
    ? Number((document as { count: unknown }).count)
    : null;

function makeSource(input: {
  fetchDocument: (signal: AbortSignal) => Promise<unknown>;
  parse?: typeof parseCount;
  now: () => number;
  forceRefreshMinIntervalMs?: number;
}) {
  return makeRemoteJsonDocumentSource({
    filePath: path.join(root, "doc.json"),
    fetchDocument: input.fetchDocument,
    parse: input.parse ?? parseCount,
    refreshAfterMs: 1_000,
    retryAfterMs: 100,
    ...(input.forceRefreshMinIntervalMs !== undefined
      ? { forceRefreshMinIntervalMs: input.forceRefreshMinIntervalMs }
      : {}),
    now: input.now,
  });
}

it("waits for the first download, then serves the stored copy across restarts", async () => {
  let nowMs = 10_000;
  const first = makeSource({ fetchDocument: async () => ({ count: 1 }), now: () => nowMs });
  expect(await first.load()).toMatchObject({ value: 1, status: "fresh" });

  const restarted = makeSource({
    fetchDocument: () => Promise.reject(new Error("offline")),
    now: () => nowMs,
  });
  expect(await restarted.load()).toMatchObject({ value: 1, status: "cached" });
  nowMs += 5_000;
  expect(await restarted.load()).toMatchObject({ value: 1, status: "cached" });
});

it("keeps the current document when a download fails validation", async () => {
  let nowMs = 10_000;
  const documents: unknown[] = [{ count: 1 }, { broken: true }];
  const source = makeSource({
    fetchDocument: async () => documents.shift(),
    now: () => nowMs,
  });
  expect((await source.load()).value).toBe(1);
  nowMs += 5_000;
  expect((await source.refresh()).value).toBe(1);
});

it("peeks without waiting and revalidates in the background", async () => {
  const pending = Promise.withResolvers<unknown>();
  const source = makeSource({ fetchDocument: () => pending.promise, now: () => 10_000 });
  expect(await source.peek()).toEqual({ value: null, status: "unavailable", fetchedAt: null });
  pending.resolve({ count: 7 });
  await expect.poll(async () => (await source.peek()).value).toBe(7);
  await source.close();
});

it("does not revalidate after shutdown races the initial cache read", async () => {
  let fetches = 0;
  const source = makeSource({ fetchDocument: async () => ({ count: ++fetches }), now: Date.now });
  await Promise.all([source.peek(), source.close()]);
  await source.refresh();
  expect(fetches).toBe(0);
});

it("discards a late response even if the download ignores cancellation", async () => {
  const pending = Promise.withResolvers<unknown>();
  const source = makeSource({ fetchDocument: () => pending.promise, now: Date.now });
  await source.peek();
  const closing = source.close();
  pending.resolve({ count: 7 });
  await closing;
  expect(existsSync(path.join(root, "doc.json"))).toBe(false);
});

it("finishes a cache write already underway before closing", async () => {
  const validated = Promise.withResolvers<void>();
  const source = makeSource({
    fetchDocument: async () => ({ count: 7 }),
    now: Date.now,
    parse: (document) => {
      validated.resolve();
      return parseCount(document);
    },
  });
  await source.peek();
  await validated.promise;
  await source.close();
  expect(JSON.parse(readFileSync(path.join(root, "doc.json"), "utf8"))).toMatchObject({
    document: { count: 7 },
  });
});

it("forces a download on refresh, at most once per minimum interval", async () => {
  let nowMs = 10_000;
  let fetches = 0;
  const source = makeSource({
    fetchDocument: async () => ({ count: ++fetches }),
    now: () => nowMs,
    forceRefreshMinIntervalMs: 500,
  });
  expect((await source.load()).value).toBe(1);
  expect((await source.refresh()).value).toBe(1);
  nowMs += 600;
  expect((await source.refresh()).value).toBe(2);
  expect(fetches).toBe(2);
});
