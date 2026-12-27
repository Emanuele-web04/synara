import fs from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { writeFileStringAtomically } from "./atomicWrite";

export type RemoteDocumentStatus = "fresh" | "cached" | "unavailable";

export interface RemoteDocument<T> {
  readonly value: T | null;
  readonly status: RemoteDocumentStatus;
  readonly fetchedAt: string | null;
}

export interface RemoteJsonDocumentSource<T> {
  /** Serves the current document and revalidates it in the background; waits only when nothing is cached. */
  readonly load: () => Promise<RemoteDocument<T>>;
  /** Serves the current document without waiting, starting a background revalidation when it is stale. */
  readonly peek: () => Promise<RemoteDocument<T>>;
  /** Fetches now unless a fetch finished within `forceRefreshMinIntervalMs`. */
  readonly refresh: () => Promise<RemoteDocument<T>>;
  readonly close: () => Promise<void>;
}

interface StoredDocument {
  readonly fetchedAt: string;
  readonly document: unknown;
}

export async function downloadJsonDocument(input: {
  readonly url: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly maxBytes: number;
}): Promise<unknown> {
  const timeout = AbortSignal.timeout(input.timeoutMs);
  const response = await fetch(input.url, {
    signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`Request for ${input.url} failed: ${response.status}`);
  if (Number(response.headers.get("content-length") ?? 0) > input.maxBytes) {
    await response.body?.cancel();
    throw new Error(`Document at ${input.url} is too large.`);
  }
  const body = await response.text();
  if (body.length > input.maxBytes) throw new Error(`Document at ${input.url} is too large.`);
  return JSON.parse(body) as unknown;
}

export function makeRemoteJsonDocumentSource<T>(options: {
  readonly filePath: string;
  readonly fetchDocument: (signal: AbortSignal) => Promise<unknown>;
  /** Returns null for a document that must not replace the current one. */
  readonly parse: (document: unknown) => T | null;
  readonly refreshAfterMs: number;
  readonly retryAfterMs: number;
  readonly forceRefreshMinIntervalMs?: number;
  readonly now?: () => number;
}): RemoteJsonDocumentSource<T> {
  const now = options.now ?? Date.now;
  const controller = new AbortController();
  const unavailable: RemoteDocument<T> = { value: null, status: "unavailable", fetchedAt: null };

  let current: RemoteDocument<T> | null = null;
  let currentFetchedMs = 0;
  let lastAttemptMs = Number.NEGATIVE_INFINITY;
  let storedRead: Promise<void> | null = null;
  let inFlight: Promise<RemoteDocument<T>> | null = null;

  const readStored = () =>
    (storedRead ??= (async () => {
      try {
        const stored = JSON.parse(
          await fs.readFile(options.filePath, "utf8"),
        ) as Partial<StoredDocument>;
        if (typeof stored.fetchedAt !== "string") return;
        const value = options.parse(stored.document);
        if (value === null) return;
        current = { value, status: "cached", fetchedAt: stored.fetchedAt };
        currentFetchedMs = Date.parse(stored.fetchedAt) || 0;
      } catch {}
    })());

  const fetchNow = async (): Promise<RemoteDocument<T>> => {
    const nowMs = now();
    lastAttemptMs = nowMs;
    try {
      const document = await options.fetchDocument(controller.signal);
      if (controller.signal.aborted) return current ?? unavailable;
      const value = options.parse(document);
      if (value === null) throw new Error("Remote document failed validation.");
      const fetchedAt = new Date(nowMs).toISOString();
      current = { value, status: "fresh", fetchedAt };
      currentFetchedMs = nowMs;
      await fs
        .mkdir(nodePath.dirname(options.filePath), { recursive: true })
        .then(() =>
          Effect.runPromise(
            writeFileStringAtomically({
              filePath: options.filePath,
              contents: JSON.stringify({ fetchedAt, document } satisfies StoredDocument),
            }),
          ),
        )
        .catch(() => undefined);
    } catch {
      if (current) current = { ...current, status: "cached" };
    }
    return current ?? unavailable;
  };

  const startFetch = () => {
    if (controller.signal.aborted) return Promise.resolve(current ?? unavailable);
    inFlight ??= fetchNow().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const revalidateIfStale = (): Promise<RemoteDocument<T>> | null => {
    const nowMs = now();
    const stale = current === null || nowMs - currentFetchedMs >= options.refreshAfterMs;
    if (!stale || nowMs - lastAttemptMs < options.retryAfterMs) return null;
    return startFetch();
  };

  return {
    close: async () => {
      controller.abort();
      await Promise.all([storedRead, inFlight]);
    },
    load: async () => {
      await readStored();
      const revalidation = revalidateIfStale();
      if (current) return current;
      return (await (revalidation ?? inFlight)) ?? unavailable;
    },
    peek: async () => {
      await readStored();
      void revalidateIfStale();
      return current ?? unavailable;
    },
    refresh: async () => {
      await readStored();
      if (inFlight) return inFlight;
      if (now() - lastAttemptMs < (options.forceRefreshMinIntervalMs ?? 0)) {
        return current ?? unavailable;
      }
      return startFetch();
    },
  };
}
