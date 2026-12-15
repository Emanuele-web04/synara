// FILE: ProjectImportPanel.tsx
// Purpose: The Import projects surface: sources rail on the left, projects on the right,
//          a fixed footer with the selection, progress and actions. Scans on open and
//          preselects the recommended projects. Layout contract: header and footer never
//          shrink, and each pane has exactly one scroll region, so the list and the
//          footer buttons stay reachable at any window height.
// Layer: Web UI (project import)

import {
  PROJECT_IMPORT_THREAD_PAGE_MAX,
  PROJECT_IMPORT_THREAD_PREVIEW_LIMIT,
  type ImportProjectResult,
  type ListProjectImportsResult,
  type ProjectImportProject,
  type ProjectImportProvider,
  type ProjectImportSessionHit,
  type ProjectImportSourceSummary,
  type ProjectImportCatalogThread,
  type ProviderInstanceId,
} from "@synara/contracts";
import { parseProjectImportQuery } from "@synara/shared/projectImport";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { FilterPillGroup } from "~/components/FilterPillGroup";
import { Button } from "~/components/ui/button";
import { SearchInput } from "~/components/ui/search-input";
import { useTranslation } from "~/i18n";
import { RefreshCwIcon, LoaderCircleIcon } from "~/lib/icons";
import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import {
  effectiveProjectImportDestinations,
  IMPORT_PROVIDERS,
  isRecentProjectImport,
  mergeProjectImportThreads,
  pendingProjectImportCount,
  recommendedProjectImportPicks,
  retainProjectImportPicks,
  selectedProjectImportCount,
  setProjectImportPicked,
  setProjectImportThreadPicked,
  visibleProjectImports,
  withExactProjectImportHits,
  type ProjectImportDestinations,
  type ProjectImportPicks,
  type ProjectImportQueueItem,
  type ProjectImportScope,
  type ProjectImportView,
} from "./logic";
import { ProjectImportProjectRow, type ProjectImportThreadPage } from "./ProjectImportProjectRow";
import { ProjectImportRunStatus } from "./ProjectImportRunStatus";
import { ProjectImportSourcesRail } from "./ProjectImportSourcesRail";
import {
  prepareProjectImportQueue,
  useProjectImportRun,
  useEnableImportSync,
} from "./useProjectImportRun";

const LOOKUP_DEBOUNCE_MS = 250;

interface LoadedPage extends ProjectImportThreadPage {
  readonly cursor: string | null;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function ProjectImportPanel(props: {
  readonly onBusyChange: (busy: boolean) => void;
  readonly initialProviders?: readonly ProjectImportProvider[];
  /** Renders the dialog title row; receives the scan summary once known. */
  readonly header?: (summary: string | null) => ReactNode;
  readonly onClose?: () => void;
  /** Turns a disabled account on; the panel rescans afterwards. */
  readonly onEnableSource?: (source: ProjectImportSourceSummary) => Promise<void>;
  readonly onResult?: (result: ImportProjectResult, item: ProjectImportQueueItem) => void;
}) {
  const { t } = useTranslation();
  const [catalog, setCatalog] = useState<ListProjectImportsResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scannedAt, setScannedAt] = useState<string | null>(null);
  const [checkedSources, setCheckedSources] = useState<ReadonlySet<string>>(new Set());
  const [picks, setPicks] = useState<ProjectImportPicks>(new Map());
  const [view, setView] = useState<ProjectImportView>("all");
  const [search, setSearch] = useState("");
  const [relinkedRoots, setRelinkedRoots] = useState<Record<string, string>>({});
  const [destinationChoices, setDestinationChoices] = useState<ProjectImportDestinations>(
    new Map(),
  );
  const [pages, setPages] = useState<ReadonlyMap<string, LoadedPage>>(new Map());
  const [picking, setPicking] = useState(false);
  const [enabling, setEnabling] = useState<string | null>(null);
  const [lookup, setLookup] = useState<{
    query: string;
    keys: ReadonlySet<string> | null;
    error: string | null;
  } | null>(null);
  const mountedRef = useRef(true);
  const scanRequest = useRef(0);
  const knownSourcesRef = useRef<ReadonlySet<string> | null>(null);
  const scannedProjectsRef = useRef(new Map<string, ProjectImportProject>());
  const exactHitsRef = useRef(new Map<string, ProjectImportSessionHit>());
  const storeProjects = useStore((store) => store.projects);
  const initialProviders = useRef(props.initialProviders ?? IMPORT_PROVIDERS).current;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const scan = useCallback(async () => {
    const request = ++scanRequest.current;
    setScanning(true);
    setScanError(null);
    try {
      const result = await ensureNativeApi().orchestration.listProjectImports({
        providers: [...IMPORT_PROVIDERS],
        threadLimit: PROJECT_IMPORT_THREAD_PREVIEW_LIMIT,
      });
      if (!mountedRef.current || request !== scanRequest.current) return;
      const enabled = result.sources.filter((source) => source.enabled);
      const known = knownSourcesRef.current;
      setCheckedSources((current) => {
        if (known === null) {
          return new Set(
            enabled
              .filter((source) => initialProviders.includes(source.provider))
              .map((source) => source.providerInstanceId),
          );
        }
        // Keep the user's choices; an account that just appeared starts checked.
        return new Set(
          enabled
            .filter(
              (source) =>
                current.has(source.providerInstanceId) || !known.has(source.providerInstanceId),
            )
            .map((source) => source.providerInstanceId),
        );
      });
      knownSourcesRef.current = new Set(enabled.map((source) => source.providerInstanceId));
      scannedProjectsRef.current = new Map(
        result.projects.map((project) => [project.key, project]),
      );
      const projects = withExactProjectImportHits(result.projects, exactHitsRef.current.values());
      setPicks((current) =>
        known === null
          ? recommendedProjectImportPicks(projects)
          : retainProjectImportPicks(current, projects),
      );
      setCatalog({ ...result, projects });
      setPages(new Map());
      setScannedAt(new Date().toISOString());
    } catch (caught) {
      if (mountedRef.current && request === scanRequest.current)
        setScanError(errorText(caught, t("workspace:couldNotFindLocalProjects")));
    } finally {
      if (mountedRef.current && request === scanRequest.current) setScanning(false);
    }
  }, [initialProviders, t]);

  useEffect(() => {
    void scan();
  }, [scan]);

  const run = useProjectImportRun({
    onResult: (result, item) => {
      const key = item.input.threadKey;
      const hit = key === null ? undefined : exactHitsRef.current.get(key);
      if (hit && result.threadId !== null) {
        exactHitsRef.current.set(hit.thread.key, {
          ...hit,
          thread: { ...hit.thread, alreadyImported: true, importedThreadId: result.threadId },
        });
      }
      props.onResult?.(result, item);
    },
    onFinished: () => void scan(),
  });

  const busy = run.running || picking || enabling !== null;
  const { onBusyChange } = props;
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);

  const includeArchived = view === "archived";
  const scope: ProjectImportScope = useMemo(
    () => ({ sources: checkedSources, includeArchived }),
    [checkedSources, includeArchived],
  );
  const archivedFilter = includeArchived ? "include" : "exclude";
  const pageKey = (projectKey: string) => `${archivedFilter}:${projectKey}`;
  const loadedThreads = (project: ProjectImportProject): readonly ProjectImportCatalogThread[] => {
    const inline = project.threads.filter((thread) => includeArchived || !thread.archived);
    const page = pages.get(pageKey(project.key));
    return page ? mergeProjectImportThreads(page.threads, inline) : inline;
  };
  // An exact hit may add an out-of-catalog row. It cannot fill a catalog page.
  const incompleteScan = (project: ProjectImportProject) => {
    const scanned = scannedProjectsRef.current.get(project.key);
    if (!scanned) return null;
    const page = pages.get(pageKey(project.key));
    if (page && !page.loading && page.error === null && page.cursor === null) return null;
    const inline = scanned.threads.filter((thread) => includeArchived || !thread.archived);
    const threads = page ? mergeProjectImportThreads(page.threads, inline) : inline;
    const total = includeArchived
      ? scanned.threadCount
      : scanned.threadCount - scanned.archivedCount;
    const remaining = total - threads.length;
    return remaining > 0 ? { project: scanned, threads, remaining } : null;
  };
  const remainingCatalogThreads = (project: ProjectImportProject) =>
    incompleteScan(project)?.remaining ?? 0;

  const showMore = async (project: ProjectImportProject) => {
    const generation = scannedProjectsRef.current;
    const key = pageKey(project.key);
    const current = pages.get(key);
    const loaded = loadedThreads(project);
    const update = (page: LoadedPage) => setPages((previous) => new Map(previous).set(key, page));
    update({
      threads: current?.threads ?? [],
      cursor: current?.cursor ?? null,
      loading: true,
      error: null,
    });
    try {
      const result = await ensureNativeApi().orchestration.listProjectImportThreads(
        current?.cursor
          ? {
              projectKey: project.key,
              archived: archivedFilter,
              cursor: current.cursor,
              limit: PROJECT_IMPORT_THREAD_PREVIEW_LIMIT,
            }
          : {
              projectKey: project.key,
              archived: archivedFilter,
              limit: Math.min(
                PROJECT_IMPORT_THREAD_PAGE_MAX,
                loaded.length + PROJECT_IMPORT_THREAD_PREVIEW_LIMIT,
              ),
            },
      );
      if (!mountedRef.current || generation !== scannedProjectsRef.current) return;
      update({
        threads: current?.cursor ? [...current.threads, ...result.threads] : result.threads,
        cursor: result.nextCursor,
        loading: false,
        error: null,
      });
    } catch (caught) {
      if (!mountedRef.current || generation !== scannedProjectsRef.current) return;
      update({
        threads: current?.threads ?? [],
        cursor: current?.cursor ?? null,
        loading: false,
        error: errorText(caught, t("workspace:projectImport_couldNotListConversations")),
      });
    }
  };

  // A pasted conversation ID or transcript path finds its project through the lookup.
  const parsedQuery = parseProjectImportQuery(search);
  const lookupQuery = parsedQuery.kind === "id" || parsedQuery.kind === "path" ? search.trim() : "";
  const [debouncedLookup] = useDebouncedValue(lookupQuery, { wait: LOOKUP_DEBOUNCE_MS });
  useEffect(() => {
    if (!debouncedLookup) return;
    let cancelled = false;
    void ensureNativeApi()
      .orchestration.findProjectImportSessions({ query: debouncedLookup })
      .then((found) => {
        if (cancelled) return;
        // Keep selected exact matches when the input changes or the catalog refreshes.
        for (const hit of found.hits) exactHitsRef.current.set(hit.thread.key, hit);
        setCatalog((current) =>
          current
            ? { ...current, projects: withExactProjectImportHits(current.projects, found.hits) }
            : current,
        );
        setLookup({
          query: debouncedLookup,
          keys: new Set(found.hits.map((hit) => hit.project.key)),
          error: found.failedSources[0]?.error ?? null,
        });
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setLookup({
          query: debouncedLookup,
          keys: new Set(),
          error: errorText(caught, t("workspace:couldNotFindLocalProjects")),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedLookup, t]);
  const activeLookup = lookupQuery && lookup?.query === lookupQuery ? lookup : null;

  const projects = catalog?.projects ?? [];
  const now = Date.now();
  const visible = lookupQuery
    ? activeLookup
      ? visibleProjectImports(projects, {
          view,
          sources: checkedSources,
          query: "",
          matchedProjectKeys: activeLookup.keys,
          now,
        })
      : []
    : visibleProjectImports(projects, {
        view,
        sources: checkedSources,
        query: search,
        matchedProjectKeys: null,
        now,
      });
  const firstOlderIndex =
    view === "all" ? visible.findIndex((project) => !isRecentProjectImport(project, now)) : -1;

  const selectedCount = (project: ProjectImportProject) =>
    selectedProjectImportCount(
      project,
      loadedThreads(project),
      picks.get(project.key),
      scope,
      incompleteScan(project),
    );
  let selectedProjects = 0;
  let selectedConversations = 0;
  for (const project of projects) {
    const selected = selectedCount(project);
    if (selected === 0) continue;
    selectedProjects += 1;
    if (project.threadCount > 0) selectedConversations += selected;
  }

  // Choices the latest scan no longer allows fall back to the account a chat was found in.
  const destinations = effectiveProjectImportDestinations(
    catalog?.sources ?? [],
    destinationChoices,
  );

  const enableSync = useEnableImportSync();
  const startImport = (sync: boolean) =>
    void run.run(async (isStopped) => {
      const queue = await prepareProjectImportQueue({
        projects,
        picks,
        loadedThreads,
        remainingCatalogThreads,
        scope,
        relinkedRoots,
        destinations,
        isStopped,
        t,
      });
      if (sync && !isStopped() && queue.items.some((item) => item.input.threadKey !== null))
        await enableSync();
      return {
        ...queue,
        items: queue.items.map((item) => ({ ...item, input: { ...item.input, sync } })),
      };
    });

  const enableSource = props.onEnableSource
    ? async (source: ProjectImportSourceSummary) => {
        setEnabling(source.providerInstanceId);
        try {
          await props.onEnableSource?.(source);
          if (mountedRef.current) await scan();
        } catch (caught) {
          if (mountedRef.current)
            setScanError(errorText(caught, t("workspace:couldNotFindLocalProjects")));
        } finally {
          if (mountedRef.current) setEnabling(null);
        }
      }
    : undefined;

  const summary = catalog
    ? [
        t("workspace:projectImport_sourceCount", {
          count: catalog.sources.filter((source) => source.enabled).length,
        }),
        t("workspace:projectImport_projectCount", { count: projects.length }),
        t("workspace:projectImport_conversationCount", {
          count: projects.reduce((sum, project) => sum + project.threadCount, 0),
        }),
      ].join(" · ")
    : null;
  const existingNames = new Map(
    storeProjects.map((project) => [project.id as string, project.name]),
  );
  const controlsDisabled = busy || scanning;

  const emptyMessage = !catalog
    ? null
    : lookupQuery
      ? activeLookup
        ? (activeLookup.error ?? t("workspace:noLocalConversationMatches", { value0: lookupQuery }))
        : null
      : projects.length === 0
        ? t("workspace:noLocalProjectsFoundForTheseProviders")
        : search.trim()
          ? t("workspace:noProjectsMatchYourSearch")
          : view === "recent"
            ? t("workspace:projectImport_noRecentProjects")
            : view === "archived"
              ? t("workspace:projectImport_noArchivedConversations")
              : t("workspace:noProjectsMatchYourSearch");

  return (
    <div className="flex min-h-0 flex-1 flex-col text-ui">
      {props.header ? (
        <div className="flex shrink-0 items-baseline gap-3 border-b border-border px-6 py-4 pe-14">
          {props.header(summary)}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 max-sm:flex-col">
        <ProjectImportSourcesRail
          className="shrink-0 border-border max-sm:max-h-44 max-sm:border-b sm:w-[300px] sm:border-e"
          sources={
            catalog?.sources.toSorted(
              (a, b) => Number(b.sessionCount > 0) - Number(a.sessionCount > 0),
            ) ?? []
          }
          checked={checkedSources}
          onCheckedChange={(providerInstanceId, checked) =>
            setCheckedSources((current) => {
              const next = new Set(current);
              if (checked) next.add(providerInstanceId);
              else next.delete(providerInstanceId);
              return next;
            })
          }
          destinations={destinations}
          onDestinationChange={(source: ProviderInstanceId, destination: ProviderInstanceId) =>
            setDestinationChoices((current) => new Map(current).set(source, destination))
          }
          onEnable={enableSource}
          enabling={enabling}
          scanning={scanning}
          scannedAt={scannedAt}
          onRefresh={() => void scan()}
          disabled={controlsDisabled}
        />
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-4 pb-3">
            <div className="min-w-48 flex-1">
              <SearchInput
                aria-label={t("workspace:searchImportedProjects")}
                placeholder={t("workspace:projectImport_searchPlaceholder")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <FilterPillGroup
              ariaLabel={t("workspace:projectImport_filter")}
              value={view}
              onChange={setView}
              options={[
                { value: "recent", label: t("workspace:projectImport_viewRecent") },
                { value: "all", label: t("workspace:projectImport_viewAll") },
                { value: "archived", label: t("workspace:projectImport_viewArchived") },
              ]}
            />
          </div>
          <div
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2"
            aria-label={t("workspace:projectsAvailableToImport")}
            role="region"
          >
            {scanError ? (
              <p role="alert" className="px-3 py-2 text-ui-sm text-destructive">
                {scanError}
              </p>
            ) : null}
            {!catalog && scanning ? (
              <p className="flex items-center gap-2 px-3 py-6 text-muted-foreground">
                <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden />
                {t("workspace:findingProjects")}
              </p>
            ) : null}
            {visible.map((project, index) => (
              <Fragment key={project.key}>
                {index === firstOlderIndex && index > 0 ? (
                  <div className="flex items-center gap-3 px-3 pt-3 pb-1.5">
                    <span className="text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {t("workspace:projectImport_older")}
                    </span>
                    <span aria-hidden className="h-px flex-1 bg-foreground/8" />
                  </div>
                ) : null}
                <ProjectImportProjectRow
                  project={project}
                  threads={loadedThreads(project)}
                  page={pages.get(pageKey(project.key))}
                  remainingThreads={remainingCatalogThreads(project)}
                  pick={picks.get(project.key)}
                  pending={pendingProjectImportCount(
                    project,
                    scope,
                    remainingCatalogThreads(project) === 0 ? loadedThreads(project) : undefined,
                  )}
                  selected={selectedCount(project)}
                  scope={scope}
                  completed={run.completed}
                  existingProjectName={
                    project.existingProjectId
                      ? (existingNames.get(project.existingProjectId) ?? null)
                      : null
                  }
                  relinkedRoot={relinkedRoots[project.key]}
                  disabled={controlsDisabled}
                  onPickedChange={(checked) =>
                    setPicks((current) => setProjectImportPicked(current, project.key, checked))
                  }
                  onThreadPickedChange={(threadKey, checked) =>
                    setPicks((current) =>
                      setProjectImportThreadPicked(current, project.key, threadKey, checked),
                    )
                  }
                  onRelinkedRootChange={(path) =>
                    setRelinkedRoots((current) => ({ ...current, [project.key]: path }))
                  }
                  onShowMore={() => void showMore(project)}
                  onPickerBusyChange={setPicking}
                />
              </Fragment>
            ))}
            {visible.length === 0 && emptyMessage ? (
              <p className="px-3 py-6 text-center text-muted-foreground">{emptyMessage}</p>
            ) : null}
          </div>
        </section>
      </div>
      <footer className="flex shrink-0 flex-col gap-2.5 border-t border-border px-6 py-3">
        <ProjectImportRunStatus run={run} />
        <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-64">
            <p className="truncate font-medium text-foreground">
              {[
                t("workspace:projectImport_projectCount", { count: selectedProjects }),
                t("workspace:projectImport_conversationCount", { count: selectedConversations }),
              ].join(" · ")}
            </p>
            <p className="text-ui-sm text-muted-foreground">
              {selectedConversations > 0 && !destinations.size
                ? t("workspace:projectImport_syncHint")
                : t(
                    destinations.size > 0
                      ? "workspace:projectImport_ruleChosenAccounts"
                      : "workspace:projectImport_rule",
                  )}
            </p>
          </div>
          <div className="flex flex-wrap justify-end items-center gap-2">
            {props.onClose ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 rounded-lg px-3 font-normal"
                disabled={busy}
                onClick={props.onClose}
              >
                {t("common:form_cancel")}
              </Button>
            ) : null}
            {run.running ? (
              <Button
                variant="outline"
                size="sm"
                className="h-8 rounded-lg px-3 font-normal"
                disabled={run.stopRequested}
                onClick={run.stop}
              >
                {t("workspace:stopAfterCurrent")}
              </Button>
            ) : (
              <>
                {run.retryable.length > 0 ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 rounded-lg px-3 font-normal"
                    disabled={controlsDisabled}
                    onClick={() => void run.retry()}
                  >
                    {t("workspace:projectImport_retryFailed", { count: run.retryable.length })}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  className="h-8 rounded-lg px-3"
                  disabled={controlsDisabled || selectedProjects === 0}
                  variant={selectedConversations > 0 ? "outline" : "default"}
                  onClick={() => startImport(false)}
                >
                  {selectedProjects > 0
                    ? t("workspace:projectImport_importProjects", { count: selectedProjects })
                    : t("workspace:importProjects")}
                </Button>
                {selectedConversations > 0 ? (
                  <Button
                    size="sm"
                    className="h-8 gap-2 rounded-lg px-3"
                    disabled={controlsDisabled}
                    onClick={() => startImport(true)}
                  >
                    <RefreshCwIcon className="size-3.5" aria-hidden />
                    {t("workspace:projectImport_sync")}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
