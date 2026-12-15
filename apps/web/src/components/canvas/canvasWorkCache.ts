import type { CanvasChangedEvent, CanvasWork } from "@synara/contracts";
import { applyDesignLayerEdits } from "@synara/shared/designCanvasLayers";
import { replaceEqualDeep, type QueryClient } from "@tanstack/react-query";
import { ensureNativeApi } from "~/nativeApi";

export const canvasQueryKey = ["canvas-library"] as const;
export const canvasWorkQueryKey = (workId: string) => [...canvasQueryKey, "work", workId] as const;
export const canvasTurnActivityQueryKey = (threadId: string) =>
  [...canvasQueryKey, "turns", threadId] as const;

const isOlder = (a: CanvasWork, b: CanvasWork) => Date.parse(a.updatedAt) < Date.parse(b.updatedAt);

function keepNewestWork(previous: unknown, next: unknown): unknown {
  const before = previous as CanvasWork | undefined;
  const after = next as CanvasWork;
  if (before && after && isOlder(after, before)) return before;
  return replaceEqualDeep(before, after);
}

export function canvasWorkQueryOptions(workId: string) {
  return {
    queryKey: canvasWorkQueryKey(workId),
    queryFn: () => ensureNativeApi().canvas.get({ workId }),
    structuralSharing: keepNewestWork,
  };
}

export function storeCanvasWork(client: QueryClient, work: CanvasWork) {
  client.setQueryData<CanvasWork>(
    canvasWorkQueryKey(work.id),
    (current) => keepNewestWork(current, work) as CanvasWork,
  );
}

type WorkSync = {
  writes: number;
  refetching: boolean;
  queue: CanvasChangedEvent[];
};
const syncs = new WeakMap<QueryClient, Map<string, WorkSync>>();
const writeListeners = new Set<() => void>();

export const canvasWritesInFlight = (client: QueryClient, workId: string) =>
  syncs.get(client)?.get(workId)?.writes ?? 0;

export function subscribeCanvasWrites(listener: () => void) {
  writeListeners.add(listener);
  return () => {
    writeListeners.delete(listener);
  };
}
const writesChanged = () => {
  for (const listener of writeListeners) listener();
};
const listTimers = new WeakMap<QueryClient, ReturnType<typeof setTimeout>>();
const MAX_QUEUED_EVENTS = 64;

function syncFor(client: QueryClient, workId: string): WorkSync {
  let works = syncs.get(client);
  if (!works) syncs.set(client, (works = new Map()));
  let sync = works.get(workId);
  if (!sync) works.set(workId, (sync = { writes: 0, refetching: false, queue: [] }));
  return sync;
}

export function applyCanvasFrameDelta(
  work: CanvasWork,
  event: CanvasChangedEvent,
): CanvasWork | null {
  const { delta, pageId, frameId, revision, updatedAt, previousUpdatedAt } = event;
  if (!delta || !pageId || !frameId || !revision || !updatedAt) return null;
  if (previousUpdatedAt !== work.updatedAt) return null;
  const page = work.pages.find((item) => item.id === pageId);
  const frame = page?.frames.find((item) => item.id === frameId);
  if (!page || !frame || frame.revision !== revision - 1) return null;
  let layers;
  try {
    layers = applyDesignLayerEdits(frame.layers, delta.operations);
  } catch {
    return null;
  }
  const { style: _style, ...rest } = frame;
  const next = {
    ...rest,
    ...(delta.style ? { style: delta.style } : {}),
    revision,
    layers,
    lastLayerEdit: delta.lastLayerEdit,
  };
  return {
    ...work,
    updatedAt,
    pages: work.pages.map((item) =>
      item === page
        ? {
            ...page,
            frames: page.frames.map((candidate) => (candidate === frame ? next : candidate)),
          }
        : item,
    ),
  };
}

function refetchWork(client: QueryClient, workId: string, sync: WorkSync) {
  sync.refetching = true;
  void client
    .invalidateQueries({ queryKey: canvasWorkQueryKey(workId), exact: true })
    .catch(() => {})
    .finally(() => {
      sync.refetching = false;
      drain(client, workId, sync);
    });
}

function applyWorkEvent(client: QueryClient, event: CanvasChangedEvent): boolean {
  const key = canvasWorkQueryKey(event.workId!);
  const cached = client.getQueryData<CanvasWork>(key);
  if (!cached) return true;
  if (event.updatedAt && Date.parse(event.updatedAt) <= Date.parse(cached.updatedAt)) return true;
  const next = applyCanvasFrameDelta(cached, event);
  if (!next) return false;
  client.setQueryData<CanvasWork>(key, next);
  return true;
}

function drain(client: QueryClient, workId: string, sync: WorkSync) {
  if (sync.writes > 0 || sync.refetching) return;
  const queued = sync.queue.splice(0);
  if (queued.some((event) => !applyWorkEvent(client, event))) refetchWork(client, workId, sync);
}

function invalidateSummaries(client: QueryClient, everything = false) {
  if (listTimers.has(client)) return;
  listTimers.set(
    client,
    setTimeout(() => {
      listTimers.delete(client);
      void client.invalidateQueries({
        queryKey: canvasQueryKey,
        ...(everything ? {} : { predicate: (query) => query.queryKey[1] !== "work" }),
      });
    }, 120),
  );
}

export function handleCanvasChanged(client: QueryClient, event: CanvasChangedEvent) {
  if (event.scope === "library") return invalidateSummaries(client);
  if (event.scope !== "work" || !event.workId) {
    clearTimeout(listTimers.get(client));
    listTimers.delete(client);
    return invalidateSummaries(client, true);
  }
  invalidateSummaries(client);
  const sync = syncFor(client, event.workId);
  if (sync.writes > 0 || sync.refetching) {
    if (sync.queue.length >= MAX_QUEUED_EVENTS) sync.queue.splice(1);
    sync.queue.push(event);
    return;
  }
  if (!applyWorkEvent(client, event)) refetchWork(client, event.workId, sync);
}

export async function runCanvasWrite<A>(
  client: QueryClient,
  workId: string,
  task: () => Promise<A>,
  savedWork: (result: A) => CanvasWork = (result) => result as CanvasWork,
): Promise<A> {
  const sync = syncFor(client, workId);
  sync.writes++;
  writesChanged();
  try {
    const result = await task();
    storeCanvasWork(client, savedWork(result));
    return result;
  } finally {
    sync.writes--;
    writesChanged();
    drain(client, workId, sync);
  }
}
