// FILE: ConversationStorageSettingsPanels.tsx
// Purpose: Own settings panels for managed worktrees and archived conversations.
// Layer: Settings UI components
// Exports: WorktreesSettingsPanel, ArchivedSettingsPanel

import type { ThreadId } from "@synara/contracts";
import { pluralize } from "~/i18n/pluralize";
import { collectSubagentDescendants } from "@synara/shared/threadHierarchy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useDeferredValue, useMemo, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { SearchInput } from "~/components/ui/search-input";
import { Switch } from "~/components/ui/switch";
import { gitRemoveWorktreeMutationOptions } from "~/lib/gitReactQuery";
import { ArchiveIcon } from "~/lib/icons";
import { deleteArchivedThreadsFromClient } from "~/lib/archivedThreadDelete";
import { formatRelativeTime } from "~/lib/relativeTime";
import {
  serverQueryKeys,
  serverSettingsQueryOptions,
  serverWorktreesQueryOptions,
} from "~/lib/serverReactQuery";
import { unarchiveThreadFromClient } from "~/lib/threadArchive";
import { cn } from "~/lib/utils";
import { ensureNativeApi, readNativeApi } from "~/nativeApi";
import { SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME } from "~/settingsPanelStyles";
import { useStore } from "~/store";
import { createThreadShellsSelector } from "~/storeSelectors";
import { formatWorktreePathForDisplay, isThreadAssociatedWithWorktree } from "~/worktreeCleanup";
import { toastManager } from "../ui/toast";
import { SettingsEmptyState, SettingsListRow, SettingsSection } from "./SettingsPanelPrimitives";
import { useTranslation } from "~/i18n";

type ArchivedSortableThread = {
  id: string;
  archivedAt?: string | null | undefined;
  updatedAt?: string | null | undefined;
  createdAt: string;
};

function compareArchivedThreads(left: ArchivedSortableThread, right: ArchivedSortableThread) {
  const leftKey = left.archivedAt ?? left.updatedAt ?? left.createdAt;
  const rightKey = right.archivedAt ?? right.updatedAt ?? right.createdAt;
  return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
}

function WorktreesStatus(props: { children: string; error?: boolean }) {
  return (
    <SettingsEmptyState layout="status" tone={props.error ? "destructive" : "muted"}>
      {props.children}
    </SettingsEmptyState>
  );
}

function WorktreeMergeCleanupSetting() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const settings = useQuery(serverSettingsQueryOptions());
  const update = useMutation({
    mutationFn: (enabled: boolean) =>
      ensureNativeApi().server.updateSettings({ worktrees: { pruneAfterMerge: enabled } }),
    onSuccess: (next) => {
      queryClient.setQueryData(serverQueryKeys.settings(), next);
    },
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: t("settings:couldNotUpdateWorktreeCleanup"),
        description: error.message,
      }),
  });
  return (
    <SettingsSection title={t("settings:automaticWorktreeCleanup")}>
      <SettingsListRow
        title={t("settings:removeArchivedWorktreesAfterMerge")}
        description={t("settings:removeArchivedWorktreesAfterMergeDescription")}
        actions={
          <Switch
            aria-label={t("settings:removeArchivedWorktreesAfterMerge")}
            checked={settings.data?.worktrees.pruneAfterMerge ?? false}
            disabled={!settings.data || update.isPending}
            onCheckedChange={(value) => update.mutate(Boolean(value))}
          />
        }
      />
    </SettingsSection>
  );
}

/** What the last automatic cleanup removed, above the inventory it removed it from. */
function WorktreeCleanupNotice() {
  const { t } = useTranslation();
  const cleanup = useQuery(serverWorktreesQueryOptions()).data?.cleanup;
  if (!cleanup) return null;
  const count = cleanup.removedPaths.length;
  return (
    <Alert variant="info">
      <AlertTitle>
        {t("settings:worktreeCleanupAfterMergeTitle", {
          value0: count,
          value1: pluralize(count, "worktree"),
        })}
      </AlertTitle>
      <AlertDescription>
        <div>{t("settings:worktreeCleanupAfterMergeReason")}</div>
        <div className="space-y-1">
          {cleanup.removedPaths.slice(0, 3).map((path) => (
            <div
              key={path}
              className={cn(SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME, "truncate font-mono")}
            >
              {path}
            </div>
          ))}
          {count > 3 ? (
            <div>{t("settings:worktreeCleanupAfterMergeMore", { value0: count - 3 })}</div>
          ) : null}
        </div>
        <div>
          {t("settings:worktreeCleanupAfterMergeSnapshots")}
          <span className="ms-1 font-mono break-all">{cleanup.snapshotsDir}</span>
        </div>
      </AlertDescription>
    </Alert>
  );
}

export function WorktreesSettingsPanel({ active }: { readonly active: boolean }) {
  if (!active) return null;
  return (
    <div className="space-y-6">
      <WorktreeMergeCleanupSetting />
      <WorktreeCleanupNotice />
      <WorktreesInventoryPanel />
    </div>
  );
}

function WorktreesInventoryPanel() {
  const { t } = useTranslation();

  const queryClient = useQueryClient();
  const worktreesQuery = useQuery(serverWorktreesQueryOptions());
  const removeWorktreeMutation = useMutation(gitRemoveWorktreeMutationOptions({ queryClient }));
  const removeDeletedThreadFromClientState = useStore(
    (store) => store.removeDeletedThreadFromClientState,
  );
  // Shell metadata is enough for association labels and avoids rerendering on transcript ticks.
  const threadShells = useStore(useMemo(() => createThreadShellsSelector(), []));

  const worktreesByWorkspaceRoot = useMemo(() => {
    type WorktreeGroup = {
      workspaceRoot: string;
      worktrees: Array<{
        path: string;
        linkedThreads: typeof threadShells;
      }>;
    };
    const groups: WorktreeGroup[] = [];
    const groupByRoot = new Map<string, WorktreeGroup>();
    for (const worktree of worktreesQuery.data?.worktrees ?? []) {
      const nextWorktree = {
        path: worktree.path,
        linkedThreads: threadShells.filter((thread) =>
          isThreadAssociatedWithWorktree(thread, worktree.path),
        ),
      };
      const existingGroup = groupByRoot.get(worktree.workspaceRoot);
      if (existingGroup) {
        existingGroup.worktrees.push(nextWorktree);
        continue;
      }
      const group: WorktreeGroup = {
        workspaceRoot: worktree.workspaceRoot,
        worktrees: [nextWorktree],
      };
      groups.push(group);
      groupByRoot.set(worktree.workspaceRoot, group);
    }
    return groups;
  }, [threadShells, worktreesQuery.data?.worktrees]);

  const deleteManagedWorktree = useCallback(
    async (input: { workspaceRoot: string; worktreePath: string }) => {
      const api = readNativeApi() ?? ensureNativeApi();
      const displayName = formatWorktreePathForDisplay(input.worktreePath);
      const snapshot = await api.orchestration.getShellSnapshot().catch(() => null);
      if (snapshot === null) {
        toastManager.add({
          type: "error",
          title: t("settings:worktrees_couldNotVerifyConversations"),
          description: t("settings:retryOnceTheAppReconnectsToTheServer"),
        });
        return;
      }

      const linkedThreads = snapshot.threads.filter((thread) =>
        isThreadAssociatedWithWorktree(thread, input.worktreePath),
      );
      const linkedArchivedThreadIds = linkedThreads
        .filter((thread) => (thread.archivedAt ?? null) !== null)
        .map((thread) => thread.id);
      const linkedActiveThreadCount = linkedThreads.length - linkedArchivedThreadIds.length;
      const linkedConversationCount = linkedThreads.length;
      const confirmed = await api.dialogs.confirm(
        linkedConversationCount > 0
          ? [
              `Delete worktree "${displayName}"?`,
              "",
              `${linkedActiveThreadCount} active and ${linkedArchivedThreadIds.length} archived ${pluralize(linkedConversationCount, "conversation is", "conversations are")} linked to this worktree.`,
              linkedArchivedThreadIds.length > 0
                ? "Archived conversations will be deleted first."
                : "Deleting it can break reopening those chats in the same workspace.",
              "",
              "Delete the worktree anyway?",
            ].join("\n")
          : [`Delete worktree "${displayName}"?`, "This removes the Git worktree from disk."].join(
              "\n",
            ),
      );
      if (!confirmed) return;

      try {
        await deleteArchivedThreadsFromClient({
          api: api.orchestration,
          threadIds: linkedArchivedThreadIds,
          removeDeletedThreadFromClientState,
        });
        await removeWorktreeMutation.mutateAsync({
          cwd: input.workspaceRoot,
          path: input.worktreePath,
          force: true,
        });
        await queryClient.invalidateQueries({ queryKey: serverQueryKeys.worktrees() });
        toastManager.add({
          type: "success",
          title: t("settings:worktrees_worktreeDeleted"),
          description:
            linkedArchivedThreadIds.length > 0
              ? t("settings:wasRemovedAndArchivedWereDeleted", {
                  value0: displayName,
                  value1: linkedArchivedThreadIds.length,
                  value2: pluralize(linkedArchivedThreadIds.length, "conversation"),
                })
              : t("settings:wasRemoved", { value0: displayName }),
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: t("settings:worktrees_couldNotDeleteWorktree"),
          description:
            error instanceof Error ? error.message : t("settings:unableToDeleteTheWorktree"),
        });
      }
    },
    [queryClient, removeDeletedThreadFromClientState, removeWorktreeMutation, t],
  );

  if (worktreesQuery.isLoading) {
    return <WorktreesStatus>{t("settings:loadingManagedWorktrees")}</WorktreesStatus>;
  }
  if (worktreesQuery.isError) {
    return (
      <WorktreesStatus error>
        {worktreesQuery.error instanceof Error
          ? worktreesQuery.error.message
          : t("settings:unableToLoadWorktrees")}
      </WorktreesStatus>
    );
  }
  if (worktreesByWorkspaceRoot.length === 0) {
    return <WorktreesStatus>{t("settings:noAppManagedWorktreesFoundYet")}</WorktreesStatus>;
  }

  return (
    <div className="space-y-6">
      {worktreesByWorkspaceRoot.map((group) => (
        <SettingsSection key={group.workspaceRoot} title={group.workspaceRoot}>
          {group.worktrees.map((worktree) => (
            <SettingsListRow
              key={worktree.path}
              align="start"
              title={t("common:worktreeMode_worktree")}
              description={
                <div className="space-y-2">
                  <div
                    className={cn(SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME, "truncate font-mono")}
                  >
                    {worktree.path}
                  </div>
                  <div className="space-y-1">
                    <div className="text-ui-sm font-medium text-muted-foreground">
                      {t("settings:worktrees_conversations")}
                    </div>
                    {worktree.linkedThreads.length > 0 ? (
                      <div className="space-y-1">
                        {worktree.linkedThreads.map((thread) => (
                          <div
                            key={thread.id}
                            className={cn(
                              SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME,
                              "text-foreground",
                            )}
                          >
                            {thread.title}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className={SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME}>
                        {t("settings:noConversationsLinkedToThisWorktree")}
                      </div>
                    )}
                  </div>
                </div>
              }
              actions={
                <div className="flex flex-col items-end gap-2">
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={removeWorktreeMutation.isPending}
                    onClick={() =>
                      void deleteManagedWorktree({
                        workspaceRoot: group.workspaceRoot,
                        worktreePath: worktree.path,
                      })
                    }
                  >
                    {t("computer:detail_delete")}
                  </Button>
                  {worktree.linkedThreads.length > 0 ? (
                    <p
                      className={cn(
                        SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME,
                        "max-w-40 text-right",
                      )}
                    >
                      {t("settings:linkedConversationsExistDeletingWillAskForConfirmation")}
                    </p>
                  ) : null}
                </div>
              }
            />
          ))}
        </SettingsSection>
      ))}
    </div>
  );
}

export function ArchivedSettingsPanel({ active }: { readonly active: boolean }) {
  const { t, formatLocale } = useTranslation();

  const removeDeletedThreadFromClientState = useStore(
    (store) => store.removeDeletedThreadFromClientState,
  );
  const threadShells = useStore(useMemo(() => createThreadShellsSelector(), []));
  const projects = useStore((store) => store.projects);
  const archivedGroups = useMemo(() => {
    // Represent each archived subtree once. Normally that is a top-level thread;
    // a child whose parent is still active/missing is also a root and must remain
    // visible so legacy retention state can be recovered.
    const archivedThreadIds = new Set(
      threadShells.filter((thread) => thread.archivedAt != null).map((thread) => thread.id),
    );
    const archivedThreads = threadShells.filter((thread) => {
      if (thread.archivedAt == null) return false;
      const parentThreadId = thread.parentThreadId ?? null;
      return parentThreadId === null || !archivedThreadIds.has(parentThreadId);
    });
    const knownProjectIds = new Set(projects.map((project) => project.id));
    const groups: Array<{
      project: (typeof projects)[number] | null;
      threads: typeof archivedThreads;
    }> = projects.map((project) => ({
      project,
      threads: archivedThreads
        .filter((thread) => thread.projectId === project.id)
        .toSorted(compareArchivedThreads),
    }));
    const orphanedThreads = archivedThreads
      .filter((thread) => !knownProjectIds.has(thread.projectId))
      .toSorted(compareArchivedThreads);
    if (orphanedThreads.length > 0) {
      groups.push({ project: null, threads: orphanedThreads });
    }
    return groups.filter((group) => group.threads.length > 0);
  }, [projects, threadShells]);

  const [searchQuery, setSearchQuery] = useState("");
  const trimmedSearchQuery = useDeferredValue(searchQuery).trim();
  const isSearching = trimmedSearchQuery.length > 0;
  const unknownProjectLabel = t("workspace:list_unknownProject");
  // Match the text each row shows: a project-name hit keeps its whole group.
  const visibleArchivedGroups = useMemo(() => {
    const needle = trimmedSearchQuery.toLowerCase();
    if (needle.length === 0) return archivedGroups;
    return archivedGroups.flatMap((group) => {
      const groupTitle = group.project?.name ?? unknownProjectLabel;
      if (groupTitle.toLowerCase().includes(needle)) return [group];
      const threads = group.threads.filter((thread) => thread.title.toLowerCase().includes(needle));
      return threads.length > 0 ? [{ ...group, threads }] : [];
    });
  }, [archivedGroups, trimmedSearchQuery, unknownProjectLabel]);

  const unarchiveThread = useCallback(
    async (threadId: ThreadId) => {
      const api = readNativeApi();
      if (!api) return;
      try {
        await unarchiveThreadFromClient(api.orchestration, threadId);
        toastManager.add({
          type: "success",
          title: t("settings:archived_threadRestored"),
          description: t("settings:theThreadHasBeenMovedBackToTheSidebar"),
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: t("settings:archived_couldNotRestore"),
          description:
            error instanceof Error ? error.message : t("settings:toast_unableToRestoreThread"),
        });
      }
    },
    [t],
  );

  // Subagent threads are hidden from this list and unreachable without their
  // parent, so deleting the parent removes the whole subtree. Children go
  // first so a mid-flight failure cannot strand them without a parent entry.
  const collectSubtreeDeletionOrder = useCallback(
    (threadId: ThreadId): ThreadId[] => [
      ...collectSubagentDescendants(threadShells, threadId)
        .map((thread) => thread.id)
        .toReversed(),
      threadId,
    ],
    [threadShells],
  );

  const deleteArchivedThread = useCallback(
    async (threadId: ThreadId, threadTitle: string) => {
      const api = readNativeApi();
      if (!api) return;
      const confirmed = await api.dialogs.confirm(
        t("settings:permanentlyDeleteThisWillRemoveTheThreadAndIts", { value0: threadTitle }),
      );
      if (!confirmed) return;
      try {
        await deleteArchivedThreadsFromClient({
          api: api.orchestration,
          threadIds: collectSubtreeDeletionOrder(threadId),
          removeDeletedThreadFromClientState,
        });
        toastManager.add({
          type: "success",
          title: t("settings:archived_threadDeleted"),
          description: t("settings:theArchivedThreadHasBeenPermanentlyRemoved"),
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: t("settings:archived_couldNotDelete"),
          description:
            error instanceof Error ? error.message : t("settings:unableToDeleteTheThread"),
        });
      }
    },
    [collectSubtreeDeletionOrder, removeDeletedThreadFromClientState, t],
  );

  const archivedThreadCount = archivedGroups.reduce(
    (count, group) => count + group.threads.length,
    0,
  );
  const visibleArchivedThreadCount = visibleArchivedGroups.reduce(
    (count, group) => count + group.threads.length,
    0,
  );
  const [isDeletingAll, setIsDeletingAll] = useState(false);
  const deleteAllArchivedThreads = useCallback(async () => {
    const api = readNativeApi();
    if (!api) return;
    const rootThreadIds = archivedGroups.flatMap((group) =>
      group.threads.map((thread) => thread.id),
    );
    if (rootThreadIds.length === 0) return;
    const confirmed = await api.dialogs.confirm(
      t("settings:permanentlyDeleteAllArchivedThisWillRemoveThemAnd", {
        value0: rootThreadIds.length,
        value1: pluralize(rootThreadIds.length, "thread"),
      }),
    );
    if (!confirmed) return;
    setIsDeletingAll(true);
    // `.finally` instead of try/finally: React Compiler skips components that use it.
    await (async () => {
      try {
        await deleteArchivedThreadsFromClient({
          api: api.orchestration,
          threadIds: rootThreadIds.flatMap(collectSubtreeDeletionOrder),
          removeDeletedThreadFromClientState,
        });
        toastManager.add({
          type: "success",
          title: t("settings:archivedThreadsDeleted"),
          description: t("settings:archivedPermanentlyRemoved", {
            value0: rootThreadIds.length,
            value1: pluralize(rootThreadIds.length, "thread was", "threads were"),
          }),
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: t("settings:couldNotDeleteAllArchivedThreads"),
          description:
            error instanceof Error ? error.message : t("settings:unableToDeleteTheThreads"),
        });
      }
    })().finally(() => {
      setIsDeletingAll(false);
    });
  }, [archivedGroups, collectSubtreeDeletionOrder, removeDeletedThreadFromClientState, t]);

  const handleContextMenu = useCallback(
    async (threadId: ThreadId, threadTitle: string, position: { x: number; y: number }) => {
      const api = readNativeApi();
      if (!api) return;
      const clicked = await api.contextMenu.show(
        [
          { id: "restore", label: t("common:app_restore") },
          { id: "delete", label: t("computer:detail_delete"), destructive: true },
        ],
        position,
      );
      if (clicked === "restore") {
        await unarchiveThread(threadId);
      } else if (clicked === "delete") {
        await deleteArchivedThread(threadId, threadTitle);
      }
    },
    [deleteArchivedThread, unarchiveThread, t],
  );

  if (!active) return null;

  if (archivedGroups.length === 0) {
    return (
      <SettingsEmptyState>
        <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-full border border-border bg-background/70 text-muted-foreground">
          <ArchiveIcon className="size-5" />
        </div>
        <div className="text-ui-lg font-medium text-foreground">
          {t("settings:archived_noArchivedThreads")}
        </div>
        <div className="mt-1 text-ui leading-snug text-muted-foreground">
          {t("settings:archivedThreadsWillAppearHereAndCanBeRestored")}
        </div>
      </SettingsEmptyState>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <SearchInput
          type="search"
          nativeInput
          placeholder={t("settings:searchArchivedThreads")}
          aria-label={t("settings:searchArchivedThreads")}
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && searchQuery.length > 0) {
              event.preventDefault();
              event.stopPropagation();
              setSearchQuery("");
            }
          }}
        />
        {/* min-h matches the xs button, so the row keeps its height while Delete all is hidden. */}
        <div className="flex min-h-7 items-center justify-between gap-2 sm:min-h-6">
          <span className="text-ui-sm text-muted-foreground">
            {isSearching ? (
              t("settings:archivedSearchMatches", {
                matches: visibleArchivedThreadCount,
                total: archivedThreadCount,
                count: archivedThreadCount,
              })
            ) : (
              <>
                {archivedThreadCount} {t("workspace:archived")}{" "}
                {pluralize(archivedThreadCount, "thread")}
              </>
            )}
          </span>
          {/* Delete all covers every archived thread, so hide it while the list is filtered. */}
          {isSearching ? null : (
            <Button
              size="xs"
              variant="destructive"
              disabled={isDeletingAll}
              onClick={() => void deleteAllArchivedThreads()}
            >
              {t("settings:deleteAll")}
            </Button>
          )}
        </div>
      </div>
      {visibleArchivedGroups.length === 0 ? (
        <SettingsEmptyState>
          {t("settings:noArchivedThreadsMatchQuery", { query: trimmedSearchQuery })}
        </SettingsEmptyState>
      ) : null}
      {visibleArchivedGroups.map(({ project, threads }) => (
        <SettingsSection
          key={project?.id ?? "unknown-project"}
          translateTitle={false}
          title={project?.name ?? unknownProjectLabel}
        >
          {threads.map((thread) => (
            <SettingsListRow
              key={thread.id}
              title={thread.title}
              description={t("settings:archivedRelativeTime", {
                time: formatRelativeTime(
                  thread.archivedAt ?? thread.createdAt,
                  undefined,
                  formatLocale,
                ),
              })}
              onContextMenu={(event) => {
                event.preventDefault();
                void handleContextMenu(thread.id, thread.title, {
                  x: event.clientX,
                  y: event.clientY,
                });
              }}
              actions={
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void unarchiveThread(thread.id)}
                  >
                    {t("common:app_restore")}
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive"
                    onClick={() => void deleteArchivedThread(thread.id, thread.title)}
                  >
                    {t("computer:detail_delete")}
                  </Button>
                </>
              }
            />
          ))}
        </SettingsSection>
      ))}
    </div>
  );
}
