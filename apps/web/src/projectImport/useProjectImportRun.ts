// FILE: useProjectImportRun.ts
// Purpose: Runs an import queue with one request per conversation, so progress, "stop
//          after current" and "retry failed" work between durable imports. Shared by the
//          import dialog and the onboarding step.
// Layer: Web hook

import {
  PROJECT_IMPORT_THREAD_PAGE_MAX,
  type ImportProjectResult,
  type NativeApi,
  type ProjectImportArchivedFilter,
  type ProjectImportProject,
  type ProjectImportCatalogThread,
} from "@synara/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAppSettings } from "~/appSettings";
import { useTranslation } from "~/i18n";
import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import {
  mergeProjectImportThreads,
  projectImportItemKey,
  projectImportPickItems,
  projectImportPickNeedsAllThreads,
  type ProjectImportDestinations,
  type ProjectImportPicks,
  type ProjectImportQueueItem,
  type ProjectImportScope,
} from "./logic";

export interface ProjectImportFailure {
  readonly key: string;
  readonly title: string;
  readonly error: string;
  /** Null when the project's conversations could not be listed; reselecting retries it. */
  readonly item: ProjectImportQueueItem | null;
}

export interface ProjectImportProgress {
  /** Null while the conversations of whole-project selections are being listed. */
  readonly current: number | null;
  readonly total: number;
  readonly title: string;
}

type Translate = ReturnType<typeof useTranslation>["t"];

export function projectImportItemTitle(item: ProjectImportQueueItem, t: Translate): string {
  if (item.threadTitle === null) return item.projectTitle;
  return `${item.projectTitle} · ${item.threadTitle || t("workspace:untitledConversation")}`;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Every conversation of a project, newest first, one bounded page at a time. */
async function listAllProjectImportThreads(
  api: NativeApi,
  projectKey: string,
  archived: ProjectImportArchivedFilter,
  isStopped: () => boolean,
): Promise<ProjectImportCatalogThread[] | null> {
  const threads: ProjectImportCatalogThread[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    if (isStopped()) break;
    const page = await api.orchestration.listProjectImportThreads({
      projectKey,
      limit: PROJECT_IMPORT_THREAD_PAGE_MAX,
      archived,
      ...(cursor ? { cursor } : {}),
    });
    threads.push(...page.threads);
    cursor = page.nextCursor ?? undefined;
    if (cursor && cursors.has(cursor)) return null;
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return threads;
}

/**
 * Turns the selection into requests. A project selected as a whole imports every
 * conversation it holds, not only the loaded ones, so its remaining pages are listed first.
 */
export async function prepareProjectImportQueue(input: {
  readonly projects: readonly ProjectImportProject[];
  readonly picks: ProjectImportPicks;
  readonly loadedThreads: (project: ProjectImportProject) => readonly ProjectImportCatalogThread[];
  readonly scope: ProjectImportScope;
  readonly remainingCatalogThreads?: (project: ProjectImportProject) => number;
  readonly relinkedRoots: Readonly<Record<string, string>>;
  /** The account each store's copies continue with; omit for the accounts they were found in. */
  readonly destinations?: ProjectImportDestinations;
  readonly isStopped: () => boolean;
  readonly t: Translate;
}): Promise<{ items: ProjectImportQueueItem[]; failures: ProjectImportFailure[] }> {
  const items: ProjectImportQueueItem[] = [];
  const failures: ProjectImportFailure[] = [];
  for (const project of input.projects) {
    const pick = input.picks.get(project.key);
    if (!pick || input.isStopped()) continue;
    let threads = input.loadedThreads(project);
    const needsPaging = input.remainingCatalogThreads
      ? pick.all && input.remainingCatalogThreads(project) > 0
      : projectImportPickNeedsAllThreads(project, threads, pick, input.scope);
    if (needsPaging) {
      try {
        const listed = await listAllProjectImportThreads(
          ensureNativeApi(),
          project.key,
          input.scope.includeArchived ? "include" : "exclude",
          input.isStopped,
        );
        if (input.isStopped()) break;
        if (!listed) throw new Error(input.t("workspace:projectImport_couldNotListConversations"));
        threads = mergeProjectImportThreads(listed, threads);
      } catch (error) {
        failures.push({
          key: projectImportItemKey(project.key, "*"),
          title: project.title,
          error: errorText(error, input.t("workspace:projectImport_couldNotListConversations")),
          item: null,
        });
        continue;
      }
    }
    items.push(
      ...projectImportPickItems(
        project,
        threads,
        pick,
        input.scope,
        input.relinkedRoots[project.key],
        input.destinations,
      ),
    );
  }
  return { items, failures };
}

export function useProjectImportRun(options: {
  readonly onBusyChange?: ((busy: boolean) => void) | undefined;
  readonly onResult?:
    | ((result: ImportProjectResult, item: ProjectImportQueueItem) => void)
    | undefined;
  /** After every batch, once the shell snapshot was refreshed. */
  readonly onFinished?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ProjectImportProgress | null>(null);
  const [stopRequested, setStopRequested] = useState(false);
  const [completed, setCompleted] = useState<ReadonlySet<string>>(new Set());
  const [failures, setFailures] = useState<readonly ProjectImportFailure[]>([]);
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef(false);
  const mountedRef = useRef(true);
  const runningRef = useRef(false);
  const syncSnapshot = useStore((store) => store.syncServerShellSnapshot);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const { onBusyChange } = options;
  useEffect(() => {
    onBusyChange?.(running);
  }, [running, onBusyChange]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopRef.current = true;
      // Leaving mid-batch stops after the current request; release the caller's guard.
      if (runningRef.current) optionsRef.current.onBusyChange?.(false);
    };
  }, []);

  const run = useCallback(
    async (
      prepare: (
        isStopped: () => boolean,
      ) => Promise<{ items: ProjectImportQueueItem[]; failures: ProjectImportFailure[] }>,
    ) => {
      if (runningRef.current) return;
      runningRef.current = true;
      stopRef.current = false;
      const isStopped = () => stopRef.current || !mountedRef.current;
      setStopRequested(false);
      setRunning(true);
      setError(null);
      setProgress({ current: null, total: 0, title: "" });
      try {
        const api = ensureNativeApi();
        const prepared = await prepare(isStopped);
        if (!mountedRef.current) return;
        // Keep failed items retryable until their own request finishes. A stop
        // during a retry must not discard the rest of the previous failures.
        if (prepared.failures.length) {
          const keys = new Set(prepared.failures.map((failure) => failure.key));
          setFailures((current) => [
            ...current.filter((failure) => !keys.has(failure.key)),
            ...prepared.failures,
          ]);
        }
        for (const [index, item] of prepared.items.entries()) {
          if (isStopped()) break;
          const title = projectImportItemTitle(item, t);
          setProgress({ current: index + 1, total: prepared.items.length, title });
          const projectFailure = projectImportItemKey(item.projectKey, "*");
          let result: ImportProjectResult;
          try {
            result = await api.orchestration.importProject(item.input);
          } catch (caught) {
            if (!mountedRef.current) return;
            const failure = {
              key: item.key,
              title,
              error: errorText(caught, t("workspace:projectImport_importFailed")),
              item,
            };
            setFailures((current) => [
              ...current.filter(({ key }) => key !== item.key && key !== projectFailure),
              failure,
            ]);
            continue;
          }
          if (!mountedRef.current) return;
          setCompleted((current) => new Set(current).add(item.key));
          setFailures((current) =>
            current.length
              ? current.filter(({ key }) => key !== item.key && key !== projectFailure)
              : current,
          );
          optionsRef.current.onResult?.(result, item);
        }
        setProgress((current) =>
          current ? { ...current, current: current.current ?? 0, title: "" } : current,
        );
        // Refresh once per batch. Import events also update the live store while it runs.
        try {
          const snapshot = await api.orchestration.getShellSnapshot();
          if (mountedRef.current) syncSnapshot(snapshot);
        } catch {
          // A reconnect hydrates the store; successful durable imports stay successful.
        }
      } catch (caught) {
        if (mountedRef.current) {
          setProgress(null);
          setError(errorText(caught, t("workspace:couldNotStartTheImport")));
        }
      } finally {
        runningRef.current = false;
        if (mountedRef.current) {
          setRunning(false);
          optionsRef.current.onFinished?.();
        }
      }
    },
    [syncSnapshot, t],
  );

  const stop = useCallback(() => {
    stopRef.current = true;
    setStopRequested(true);
  }, []);

  const retryable = failures.flatMap((failure) => (failure.item ? [failure.item] : []));
  const retry = () =>
    run(async () => ({
      items: retryable,
      failures: [],
    }));

  const reset = useCallback(() => {
    setProgress(null);
    setCompleted(new Set());
    setFailures([]);
    setError(null);
    setStopRequested(false);
  }, []);

  return {
    running,
    progress,
    stopRequested,
    completed,
    failures,
    retryable,
    error,
    run,
    retry,
    stop,
    reset,
  };
}

// Both entry points wait for the server preference to persist before enrolling
// any chats. A failed settings write must not silently create a static import.
export function useEnableImportSync() {
  const { settings, updateSettingsAndWait } = useAppSettings();
  return async () => {
    if (!settings.syncImportedTranscripts)
      await updateSettingsAndWait({ syncImportedTranscripts: true }, { requireServerAck: true });
  };
}
