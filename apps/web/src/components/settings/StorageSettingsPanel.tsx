import type {
  ServerCleanStorageInput,
  ServerStorageUsage,
  ServerStorageWorktree,
} from "@synara/contracts";
import { formatBytes } from "@synara/shared/formatBytes";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useContainerSize } from "~/hooks/useContainerSize";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { deleteArchivedThreadsFromClient } from "~/lib/archivedThreadDelete";
import { gitRemoveWorktreeMutationOptions } from "~/lib/gitReactQuery";
import { EllipsisIcon, RefreshCwIcon } from "~/lib/icons";
import { formatRelativeTimeAgo } from "~/lib/relativeTime";
import { serverQueryKeys, serverStorageUsageQueryOptions } from "~/lib/serverReactQuery";
import { cn } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import { createSidebarThreadSummariesSelector } from "~/storeSelectors";
import { isThreadAssociatedWithWorktree } from "~/worktreeCleanup";
import { SettingsSegmentedControl } from "./SettingControls";
import {
  SettingsCard,
  SettingsEmptyState,
  SettingsListRow,
  SettingsSection,
  SettingsSectionShell,
} from "./SettingsPanelPrimitives";
import { StorageGraph } from "./StorageGraph";
import {
  STORAGE_GRAPH_HEIGHT,
  STORAGE_GRAPH_MIN_WIDTH,
  storageFileCategories,
} from "./storageGraph.logic";
import {
  COLLAPSED_WORKTREE_COUNT,
  linkedStorageThreads,
  liveStorageChats,
  sortStorageWorktrees,
  STORAGE_CATEGORY_DESCRIPTION,
  STORAGE_CATEGORY_LABEL,
  storageChatTitles,
  type StorageSegmentId,
  storageSegments,
  summarizeSafeWorktrees,
} from "./storageSettings.logic";
import { StorageWorktreeMenu, worktreeFullName, WorktreeStatusChip } from "./StorageWorktreeMenu";

const STORAGE_VIEW_KEY = "synara:storage-view:v1";
const StorageViewSchema = Schema.Literals(["graph", "list"]);
type StorageView = typeof StorageViewSchema.Type;

const VIEW_OPTIONS: ReadonlyArray<{ readonly value: StorageView; readonly label: string }> = [
  { value: "graph", label: "settings:storage_viewGraph" },
  { value: "list", label: "workspace:list" },
];

const SEGMENT_COLOR_CLASS_NAME: Record<StorageSegmentId, string> = {
  worktrees: "bg-[#257de0] dark:bg-[#338ced]",
  database: "bg-[#f47230] dark:bg-[#e76624]",
  "database-backups": "bg-[#00b894] dark:bg-[#00a888]",
  accounts: "bg-[#f2a600] dark:bg-[#d28e05]",
  other: "bg-muted-foreground/50",
};

function StorageAmount({ bytes }: { readonly bytes: number | null }) {
  return (
    <span className="text-ui text-muted-foreground tabular-nums">
      {bytes === null ? "–" : formatBytes(bytes)}
    </span>
  );
}

function StorageToolbar({
  usage,
  view,
  onViewChange,
  onRefresh,
}: {
  readonly usage: ServerStorageUsage;
  readonly view: StorageView | null;
  readonly onViewChange: (view: StorageView) => void;
  readonly onRefresh: () => void;
}) {
  const { t, formatLocale } = useTranslation();
  const scanning = usage.scan !== null;
  return (
    <div className="flex items-center justify-between gap-4">
      {view === null ? null : (
        <SettingsSegmentedControl
          ariaLabel={t("common:diff_view")}
          value={view}
          options={VIEW_OPTIONS}
          onValueChange={onViewChange}
        />
      )}
      <div className="ms-auto flex shrink-0 items-center gap-1.5 text-ui-sm text-muted-foreground tabular-nums">
        <span aria-live="polite">
          {usage.scan !== null
            ? t("settings:storage_checkingProgress", {
                completed: usage.scan.completed,
                total: usage.scan.total,
              })
            : usage.scannedAt !== null
              ? t("settings:storage_checked", {
                  time: formatRelativeTimeAgo(usage.scannedAt, undefined, formatLocale),
                })
              : null}
        </span>
        <IconButton
          label={t("settings:storage_checkAgain")}
          tooltip={t("settings:storage_checkAgain")}
          disabled={scanning || usage.cleanup?.running}
          onClick={onRefresh}
        >
          {scanning ? <Spinner className="size-3.5" /> : <RefreshCwIcon />}
        </IconButton>
      </div>
    </div>
  );
}

function StorageSummary({ usage }: { readonly usage: ServerStorageUsage }) {
  const { t } = useTranslation();
  const { totalBytes, segments } = storageSegments(usage.categories);
  return (
    <SettingsCard divided={false} className="p-4">
      <div className="text-2xl font-medium tracking-tight text-foreground">
        {formatBytes(totalBytes)}
      </div>
      <div className="text-ui text-muted-foreground">
        {usage.freeBytes === null
          ? t("settings:storage_usedBySynara")
          : t("settings:storage_usedBySynaraWithFree", { free: formatBytes(usage.freeBytes) })}
      </div>
      {segments.length > 0 ? (
        <>
          <div className="mt-4 flex h-2 w-full gap-0.5" aria-hidden>
            {segments.map((segment) => (
              <span
                key={segment.id}
                className={cn("min-w-1 rounded-full", SEGMENT_COLOR_CLASS_NAME[segment.id])}
                style={{ flexGrow: segment.bytes, flexBasis: 0 }}
                title={`${t(STORAGE_CATEGORY_LABEL[segment.id])}: ${formatBytes(segment.bytes)}`}
              />
            ))}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
            {segments.map((segment) => (
              <li key={segment.id} className="flex items-center gap-1.5 text-ui-sm">
                <span
                  aria-hidden
                  className={cn("size-2 rounded-full", SEGMENT_COLOR_CLASS_NAME[segment.id])}
                />
                <span className="text-foreground">{t(STORAGE_CATEGORY_LABEL[segment.id])}</span>
                <span className="text-muted-foreground tabular-nums">
                  {formatBytes(segment.bytes)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </SettingsCard>
  );
}

function WorktreeRow({
  worktree,
  detail,
  disabled,
  onDelete,
}: {
  readonly worktree: ServerStorageWorktree;
  readonly detail: string | null;
  readonly disabled: boolean;
  readonly onDelete: () => void;
}) {
  const { t } = useTranslation();
  const name = worktreeFullName(worktree);
  return (
    <SettingsListRow
      inlineActions
      title={<span title={worktree.path}>{name}</span>}
      description={<WorktreeStatusChip worktree={worktree} detail={detail} />}
      actions={
        <>
          <StorageAmount bytes={worktree.bytes} />
          <StorageWorktreeMenu
            worktree={worktree}
            disabled={disabled}
            onDelete={onDelete}
            trigger={
              <IconButton
                size="icon-sm"
                shape="capsule"
                label={t("settings:storage_worktreeActions", { name })}
              >
                <EllipsisIcon className="size-4" />
              </IconButton>
            }
          />
        </>
      }
    />
  );
}

function StorageStatus({ children, error }: { children: ReactNode; error?: boolean }) {
  return (
    <SettingsEmptyState layout="status" tone={error ? "destructive" : "muted"}>
      {children}
    </SettingsEmptyState>
  );
}

export function StorageSettingsPanel({ defaults }: { readonly defaults?: ReactNode }) {
  const { t, formatLocale } = useTranslation();
  const queryClient = useQueryClient();
  const usageQuery = useQuery(serverStorageUsageQueryOptions());
  const usage = usageQuery.data;
  const threadSummaries = useStore(useMemo(() => createSidebarThreadSummariesSelector(), []));
  const removeDeletedThreadFromClientState = useStore(
    (store) => store.removeDeletedThreadFromClientState,
  );
  const [showAll, setShowAll] = useState(false);
  const [view, setView] = useLocalStorage<StorageView, StorageView>(
    STORAGE_VIEW_KEY,
    "graph",
    StorageViewSchema,
  );
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const width = useContainerSize(container)?.width ?? null;

  const publishUsage = (next: ServerStorageUsage) =>
    queryClient.setQueryData(serverQueryKeys.storageUsage(), next);
  const reportFailure = (error: unknown) =>
    toastManager.add({
      type: "error",
      title: t("settings:storage_cleanupFailed"),
      description: error instanceof Error ? error.message : t("settings:unableToDeleteTheWorktree"),
    });
  const refreshMutation = useMutation({
    mutationFn: () => ensureNativeApi().server.getStorageUsage({ refresh: true }),
    onSuccess: publishUsage,
    onError: reportFailure,
  });
  const cleanMutation = useMutation({
    mutationFn: (input: ServerCleanStorageInput) => ensureNativeApi().server.cleanStorage(input),
    onError: reportFailure,
  });
  const removeWorktreeMutation = useMutation(gitRemoveWorktreeMutationOptions({ queryClient }));

  const announcedCleanupId = useRef<string | null>(null);
  const cleanup = usage?.cleanup ?? null;
  useEffect(() => {
    if (cleanup === null || cleanup.running || announcedCleanupId.current !== cleanup.id) return;
    announcedCleanupId.current = null;
    const kept = cleanup.failures.length;
    toastManager.add({
      type: cleanup.removed === 0 && kept > 0 ? "error" : "success",
      title:
        cleanup.removed === 0 && kept > 0
          ? t("settings:storage_nothingDeleted")
          : t("settings:storage_freed", { size: formatBytes(cleanup.freedBytes) }),
      description:
        kept === 1
          ? `${cleanup.failures[0]!.name}: ${cleanup.failures[0]!.message}`
          : kept > 1
            ? t("settings:storage_keptCount", { count: kept })
            : undefined,
    });
  }, [cleanup, t]);

  if (usageQuery.isError && !usage) {
    return (
      <div className="space-y-6">
        <StorageStatus error>
          {usageQuery.error instanceof Error
            ? usageQuery.error.message
            : t("settings:storage_unableToLoad")}
        </StorageStatus>
        {defaults}
      </div>
    );
  }
  if (!usage) {
    return (
      <div className="space-y-6">
        <StorageStatus>{t("settings:storage_loading")}</StorageStatus>
        {defaults}
      </div>
    );
  }

  const liveChats = liveStorageChats(threadSummaries);
  const worktrees = sortStorageWorktrees(usage.worktrees);
  const visibleWorktrees = showAll ? worktrees : worktrees.slice(0, COLLAPSED_WORKTREE_COUNT);
  const safe = summarizeSafeWorktrees(worktrees);
  const cleaning = cleanup?.running === true;
  const busy = cleaning || cleanMutation.isPending || removeWorktreeMutation.isPending;
  const otherCategories = storageFileCategories(usage.categories);

  const startCleanup = async (input: ServerCleanStorageInput) => {
    const next = await cleanMutation.mutateAsync(input).catch(() => null);
    if (next === null) return;
    announcedCleanupId.current = next.cleanup?.id ?? null;
    publishUsage(next);
  };

  const deleteSafeWorktrees = async (paths: ReadonlyArray<string>, bytes: number) => {
    const confirmed = await ensureNativeApi().dialogs.confirm(
      t("settings:storage_confirmDeleteSafe", { count: paths.length, size: formatBytes(bytes) }),
    );
    if (confirmed) await startCleanup({ target: "worktrees", paths: [...paths] });
  };

  const forceDeleteWorktree = async (worktree: ServerStorageWorktree) => {
    const api = ensureNativeApi();
    const shell = await api.orchestration.getShellSnapshot().catch(() => null);
    if (shell === null) {
      toastManager.add({
        type: "error",
        title: t("settings:worktrees_couldNotVerifyConversations"),
        description: t("settings:retryOnceTheAppReconnectsToTheServer"),
      });
      return;
    }
    const linked = shell.threads.filter((thread) =>
      isThreadAssociatedWithWorktree(thread, worktree.path),
    );
    const archivedIds = linked.filter((thread) => thread.archivedAt).map((thread) => thread.id);
    const activeCount = linked.length - archivedIds.length;
    const confirmed = await api.dialogs.confirm(
      [
        t("settings:storage_confirmForceDelete", {
          name: `${worktree.project} / ${worktree.name}`,
        }),
        ...(activeCount > 0
          ? [t("settings:storage_confirmActiveChats", { count: activeCount })]
          : []),
        ...(archivedIds.length > 0
          ? [t("settings:storage_confirmArchivedChats", { count: archivedIds.length })]
          : []),
      ].join("\n\n"),
    );
    if (!confirmed) return;
    try {
      await deleteArchivedThreadsFromClient({
        api: api.orchestration,
        threadIds: archivedIds,
        removeDeletedThreadFromClientState,
      });
      await removeWorktreeMutation.mutateAsync({
        cwd: worktree.workspaceRoot,
        path: worktree.path,
        force: true,
        reclaimTemporaryBranch: false,
      });
      await queryClient.invalidateQueries({ queryKey: serverQueryKeys.storageUsage() });
      toastManager.add({ type: "success", title: t("settings:worktrees_worktreeDeleted") });
    } catch (error) {
      reportFailure(error);
    }
  };

  const describeLinkedChats = (worktree: ServerStorageWorktree): string | null => {
    const { active, archived } = linkedStorageThreads(threadSummaries, worktree.path);
    const chats = active.length > 0 ? active : archived;
    const first = chats[0];
    if (!first) return worktree.status === "safe" ? t("settings:storage_noChats") : null;
    const title =
      chats.length > 1
        ? t("settings:storage_chatAndMore", { title: first.title, count: chats.length - 1 })
        : first.title;
    return active.length > 0 || !first.archivedAt
      ? title
      : t("settings:storage_archivedChat", {
          title,
          time: formatRelativeTimeAgo(first.archivedAt, undefined, formatLocale),
        });
  };

  const deleteWorktree = (worktree: ServerStorageWorktree) =>
    void (worktree.status === "safe"
      ? deleteSafeWorktrees([worktree.path], worktree.bytes ?? 0)
      : forceDeleteWorktree(worktree));
  const deleteOldLogs = () => void startCleanup({ target: "logs" });
  const deleteAllSafe = () => void deleteSafeWorktrees(safe.paths, safe.bytes);

  const graphFits = worktrees.length > 0 && (width === null || width >= STORAGE_GRAPH_MIN_WIDTH);
  const listView = (
    <>
      <StorageSummary usage={usage} />
      <SettingsSectionShell
        title={t("settings:storage_worktreesWithCount", { count: worktrees.length })}
        translateTitle={false}
        action={
          cleaning && cleanup.target === "worktrees" ? (
            <span
              role="status"
              className="flex items-center gap-1.5 text-ui-sm text-muted-foreground"
            >
              <Spinner className="size-3.5" />
              {t("settings:storage_deletingProgress", {
                completed: cleanup.completed,
                total: cleanup.total,
              })}
            </span>
          ) : safe.paths.length > 0 ? (
            <Button
              size="xs"
              variant="destructive"
              disabled={busy || usage.scan !== null}
              onClick={deleteAllSafe}
            >
              {t("settings:storage_deleteSafe", {
                count: safe.paths.length,
                size: formatBytes(safe.bytes),
              })}
            </Button>
          ) : null
        }
      >
        {worktrees.length === 0 ? (
          <StorageStatus>
            {t(
              usage.scan === null
                ? "settings:noAppManagedWorktreesFoundYet"
                : "settings:loadingManagedWorktrees",
            )}
          </StorageStatus>
        ) : (
          <SettingsCard>
            {visibleWorktrees.map((worktree) => (
              <WorktreeRow
                key={worktree.path}
                worktree={worktree}
                detail={describeLinkedChats(worktree)}
                disabled={busy}
                onDelete={() => deleteWorktree(worktree)}
              />
            ))}
            {worktrees.length > COLLAPSED_WORKTREE_COUNT ? (
              <div className="flex justify-center p-1.5">
                <Button size="xs" variant="ghost" onClick={() => setShowAll((value) => !value)}>
                  {showAll
                    ? t("settings:storage_showFewer")
                    : t("settings:storage_showAll", { count: worktrees.length })}
                </Button>
              </div>
            ) : null}
          </SettingsCard>
        )}
      </SettingsSectionShell>
    </>
  );

  return (
    <div ref={setContainer} className="space-y-6">
      <div className="space-y-3">
        <StorageToolbar
          usage={usage}
          view={graphFits ? view : null}
          onViewChange={setView}
          onRefresh={() => refreshMutation.mutate()}
        />
        {usage.scanError ? (
          <p role="alert" className="text-ui-sm text-destructive">
            {usage.scanError}
          </p>
        ) : null}
        {!graphFits || view === "list" ? (
          <div className="space-y-6">{listView}</div>
        ) : width === null ? (
          <div style={{ height: STORAGE_GRAPH_HEIGHT }} />
        ) : (
          <StorageGraph
            usage={usage}
            width={width}
            liveChats={liveChats}
            chatTitles={storageChatTitles(threadSummaries)}
            describeChats={describeLinkedChats}
            busy={busy}
            onDelete={deleteWorktree}
            onDeleteSafe={(paths, bytes) => void deleteSafeWorktrees(paths, bytes)}
            onDeleteLogs={deleteOldLogs}
            fallback={<div className="space-y-6">{listView}</div>}
          />
        )}
        {usage.sharedDependenciesExcluded && worktrees.length > 0 ? (
          <p className="px-2 text-ui-sm text-muted-foreground">
            {t("settings:storage_sharedDependenciesNote")}
          </p>
        ) : null}
      </div>

      {otherCategories.length > 0 ? (
        <SettingsSection title="settings:storage_otherFiles">
          {otherCategories.map((category) => (
            <SettingsListRow
              key={category.id}
              inlineActions={category.id !== "logs"}
              title={t(STORAGE_CATEGORY_LABEL[category.id])}
              description={t(STORAGE_CATEGORY_DESCRIPTION[category.id])}
              actions={
                <>
                  {category.id === "logs" && usage.removableLogBytes > 0 ? (
                    <Button size="xs" variant="outline" disabled={busy} onClick={deleteOldLogs}>
                      {t("settings:storage_deleteOldLogs", {
                        size: formatBytes(usage.removableLogBytes),
                      })}
                    </Button>
                  ) : null}
                  <StorageAmount bytes={category.bytes} />
                </>
              }
            />
          ))}
        </SettingsSection>
      ) : null}

      {defaults}
    </div>
  );
}
