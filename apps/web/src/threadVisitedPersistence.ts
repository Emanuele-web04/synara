import { hasUnseenCompletion, hasUnseenSnoozeReturn } from "./components/Sidebar.logic";
import { isPlainObject, sanitizeStringKeyedRecord } from "./persistedRecord";
import type { AppState } from "./storeState";
import type { SidebarThreadSummary } from "./types";

export const THREAD_VISITED_STORAGE_KEY = "synara:thread-visited:v1";
export const MAX_PERSISTED_VISITED_THREADS = 500;

interface PersistedThreadVisitedState {
  // Server time, not this device's clock, so clock skew cannot misplace the watermark.
  readonly watermarkAt: string | null;
  readonly byThreadId: Readonly<Record<string, string>>;
}

let persisted: PersistedThreadVisitedState | null = null;
let lastSavedSummaries: WeakRef<AppState["sidebarThreadSummaryById"]> | undefined;

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function readPersisted(): PersistedThreadVisitedState {
  if (persisted) return persisted;
  persisted = { watermarkAt: null, byThreadId: {} };
  if (typeof window === "undefined") return persisted;
  try {
    const raw = window.localStorage.getItem(THREAD_VISITED_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (isPlainObject(parsed)) {
      persisted = {
        watermarkAt: isTimestamp(parsed.watermarkAt) ? parsed.watermarkAt : null,
        byThreadId: sanitizeStringKeyedRecord(parsed.byThreadId, (entry) =>
          isTimestamp(entry) ? entry : null,
        ),
      };
    }
  } catch {}
  return persisted;
}

/** While restoring a session, updates up to the last save count as seen so turns finished while closed show unread; live new threads are new. */
export function resolveInitialLastVisitedAt(
  thread: ThreadServerTimes & { readonly id: string },
  options: { readonly restoringSession?: boolean } = {},
): string | undefined {
  const { watermarkAt, byThreadId } = readPersisted();
  const visitedAt = byThreadId[thread.id];
  if (visitedAt !== undefined) return visitedAt;
  const latestAt = latestServerTime(thread);
  if (
    options.restoringSession === true &&
    watermarkAt !== null &&
    latestAt !== undefined &&
    Date.parse(latestAt) > Date.parse(watermarkAt)
  ) {
    return watermarkAt;
  }
  return latestAt;
}

interface ThreadServerTimes {
  readonly updatedAt?: string | undefined;
  readonly latestTurn?: { readonly completedAt?: string | null | undefined } | null | undefined;
}

// Use the later of update and turn completion, or a thread seen up to its update alone could read as unread again.
function latestServerTime(thread: ThreadServerTimes): string | undefined {
  const completedAt = thread.latestTurn?.completedAt ?? undefined;
  return (Date.parse(completedAt ?? "") || 0) > (Date.parse(thread.updatedAt ?? "") || 0)
    ? completedAt
    : thread.updatedAt;
}

function latestServerTimeMs(thread: ThreadServerTimes): number {
  return Date.parse(latestServerTime(thread) ?? "") || 0;
}

function sameVisits(left: Readonly<Record<string, string>>, right: Record<string, string>) {
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every((threadId) => left[threadId] === right[threadId])
  );
}

export function persistThreadVisitedState(
  state: AppState,
  options: { readonly force?: boolean } = {},
): void {
  if (typeof window === "undefined" || !state.threadsHydrated) return;
  const summaries = state.sidebarThreadSummaryById;
  if (!options.force && lastSavedSummaries?.deref() === summaries) return;

  let watermarkMs = 0;
  let unread: SidebarThreadSummary[] = [];
  for (const thread of Object.values(summaries)) {
    watermarkMs = Math.max(watermarkMs, latestServerTimeMs(thread));
    if (
      thread.lastVisitedAt !== undefined &&
      (hasUnseenCompletion(thread) || hasUnseenSnoozeReturn(thread))
    ) {
      unread.push(thread);
    }
  }
  if (unread.length > MAX_PERSISTED_VISITED_THREADS) {
    unread = unread
      .toSorted((left, right) => latestServerTimeMs(right) - latestServerTimeMs(left))
      .slice(0, MAX_PERSISTED_VISITED_THREADS);
  }
  const byThreadId: Record<string, string> = {};
  for (const thread of unread) {
    byThreadId[thread.id] = thread.lastVisitedAt as string;
  }
  const previous = readPersisted();
  // The watermark never moves back, even when the thread that set it is gone.
  watermarkMs = Math.max(watermarkMs, Date.parse(previous.watermarkAt ?? "") || 0);
  const watermarkAt = watermarkMs > 0 ? new Date(watermarkMs).toISOString() : null;
  if (
    !options.force &&
    previous.watermarkAt === watermarkAt &&
    sameVisits(previous.byThreadId, byThreadId)
  ) {
    lastSavedSummaries = new WeakRef(summaries);
    return;
  }
  const next = { watermarkAt, byThreadId };
  try {
    window.localStorage.setItem(THREAD_VISITED_STORAGE_KEY, JSON.stringify(next));
    persisted = next;
    lastSavedSummaries = new WeakRef(summaries);
  } catch (error) {
    // Quota/private-mode failures only cost unread state after a reload.
    console.debug("Failed to persist thread visits", error);
  }
}
