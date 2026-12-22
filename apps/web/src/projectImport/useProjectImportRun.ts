import {
  PROJECT_IMPORT_THREAD_PAGE_MAX,
  type ImportProjectResult,
  type NativeApi,
  type ProjectImportArchivedFilter,
  type ProjectImportProject,
  type ProjectImportCatalogThread,
} from "@synara/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { useTranslation } from "~/i18n";
import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import {
  forEachProjectImportItem,
  mergeProjectImportThreads,
  PROJECT_IMPORT_CONCURRENCY,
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
  readonly item: ProjectImportQueueItem | null;
}

export interface ProjectImportProgress {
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

async function listAllProjectImportThreads(
  api: NativeApi,
  projectKey: string,
  archived: ProjectImportArchivedFilter,
  isStopped: () => boolean,
): Promise<ProjectImportCatalogThread[]> {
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
    if (cursor && cursors.has(cursor)) break;
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return threads;
}

export async function prepareProjectImportQueue(input: {
  readonly projects: readonly ProjectImportProject[];
  readonly picks: ProjectImportPicks;
  readonly loadedThreads: (project: ProjectImportProject) => readonly ProjectImportCatalogThread[];
  readonly scope: ProjectImportScope;
  readonly remainingCatalogThreads?: (project: ProjectImportProject) => number;
  readonly relinkedRoots: Readonly<Record<string, string>>;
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
        threads = mergeProjectImportThreads(
          await listAllProjectImportThreads(
            ensureNativeApi(),
            project.key,
            input.scope.includeArchived ? "include" : "exclude",
            input.isStopped,
          ),
          threads,
        );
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
        const failed = new Map(prepared.failures.map((failure) => [failure.key, failure]));
        const succeeded = new Set<string>();
        const retried = new Set(
          prepared.items.flatMap((item) => [item.key, projectImportItemKey(item.projectKey, "*")]),
        );
        const publish = () => {
          setFailures((current) => [
            ...current.filter((failure) => !retried.has(failure.key) && !failed.has(failure.key)),
            ...failed.values(),
          ]);
          setCompleted((current) => new Set([...current, ...succeeded]));
        };
        publish();
        const total = prepared.items.length;
        const inFlight = new Map<number, string>();
        let settled = 0;
        const showProgress = () => {
          const [title] = inFlight.values();
          if (title !== undefined)
            setProgress({ current: Math.min(settled + 1, total), total, title });
        };
        await forEachProjectImportItem(
          prepared.items,
          PROJECT_IMPORT_CONCURRENCY,
          isStopped,
          async (item, index) => {
            const title = projectImportItemTitle(item, t);
            inFlight.set(index, title);
            showProgress();
            try {
              const result = await api.orchestration.importProject(item.input);
              if (!mountedRef.current) return;
              succeeded.add(item.key);
              failed.delete(item.key);
              optionsRef.current.onResult?.(result, item);
            } catch (caught) {
              if (!mountedRef.current) return;
              failed.set(item.key, {
                key: item.key,
                title,
                error: errorText(caught, t("workspace:projectImport_importFailed")),
                item,
              });
            }
            inFlight.delete(index);
            settled += 1;
            publish();
            showProgress();
          },
        );
        if (!mountedRef.current) return;
        setProgress((current) =>
          current ? { ...current, current: current.current ?? 0, title: "" } : current,
        );
        try {
          const snapshot = await api.orchestration.getShellSnapshot();
          if (mountedRef.current) syncSnapshot(snapshot);
        } catch {}
      } catch (caught) {
        if (mountedRef.current) setError(errorText(caught, t("workspace:couldNotStartTheImport")));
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
