// FILE: SkillsSettingsPanel.tsx
// Purpose: Settings -> Skills manager. Lists every cross-provider skill copy,
//          reports folders that are not valid skills, and safely creates, edits,
//          imports, reveals, and trashes skills in Synara-owned roots.
// Layer: Settings UI components

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { PROVIDER_DISPLAY_NAMES, type ServerSettings, ThreadId } from "@synara/contracts";
import { disabledSkillNameSets, setSkillNamesDisabled } from "@synara/shared/skills";

import { ensureNativeApi } from "~/nativeApi";
import { settleAttempt } from "~/lib/settle";
import { useStore } from "~/store";
import { useChatContextForRoute } from "~/focusedChatContext";
import { readSidebarUiState } from "~/components/Sidebar.uiState";
import { ensureHomeChatProject } from "~/lib/chatProjects";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useComposerDraftStore } from "~/composerDraftStore";
import { requestComposerFocus } from "~/composerFocusRequestStore";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import {
  deleteSkill,
  importSkill,
  invalidateSkillsQueries,
  portableSkillFolderName,
  skillMutationErrorMessage,
  skillTargetFor,
  skillsInventoryQueryOptions,
  writeSkill,
} from "~/lib/skillsReactQuery";
import { serverQueryKeys, serverSettingsQueryOptions } from "~/lib/serverReactQuery";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { DisclosureChevron } from "~/components/ui/DisclosureChevron";
import { CopyTextButton } from "~/components/ui/copyTextButton";
import { DEFAULT_PROVIDER_ORDER, isProviderKind } from "~/providerOrdering";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { Menu, MenuItem, MenuPopupBase, MenuTrigger } from "~/components/ui/menu";
import { SearchInput } from "~/components/ui/search-input";
import { SelectItem } from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { toastManager } from "~/components/ui/toast";
import { DownloadIcon, FolderOpenIcon, PlusIcon, RefreshCwIcon, SparklesIcon } from "~/lib/icons";
import { SettingsSegmentedControl, SettingsSelectControl } from "./SettingControls";
import {
  SettingsCard,
  SettingsEmptyState,
  SettingsListRow,
  SettingsRow,
  SettingsSection,
  SettingsSectionShell,
} from "./SettingsPanelPrimitives";
import {
  formatSkillOriginLabel,
  buildSkillIssueSummary,
  buildSkillManagerView,
  canCopyEntry,
  skillCopySelection,
  type SkillManagerViewOptions,
  canDeleteEntry,
  canEditEntry,
  canRevealEntry,
  skillVisibilityForScope,
  type SkillManagerEntry as SkillEntryView,
} from "./skillsSettingsModel";
import { SkillTrashDialog } from "./skills/SkillTrashDialog";
import { SkillDeleteDialog } from "./skills/SkillDeleteDialog";
import { SkillManagerRow } from "./skills/SkillManagerRow";
import { SkillDetailSheet } from "./skills/SkillDetailSheet";
import { SkillEditorDialog } from "./skills/SkillEditorDialog";
import { SkillImportDialog } from "./skills/SkillImportDialog";
import { relativeSkillPath } from "./skills/skillEditor";
import { useTranslation } from "~/i18n";

export function SkillsSettingsPanel() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const allProjects = useStore((store) => store.projects);
  const projects = allProjects.filter((project) => project.kind === "project");
  const { handleNewThread } = useHandleNewThread();
  const [starting, setStarting] = useState(false);
  // Settings has no thread parameter. Resolve the chat that was open before navigation.
  const [route] = useState(() => readSidebarUiState().lastThreadRoute);
  const focused = useChatContextForRoute(
    route ? ThreadId.makeUnsafe(route.threadId) : null,
    route?.splitViewId ?? null,
  );
  const drafts = useComposerDraftStore((state) => state.draftsByThreadId);
  const draftThreads = useComposerDraftStore((state) => state.draftThreadsByThreadId);
  const draft = focused.focusedThreadId && drafts[focused.focusedThreadId];
  const draftSelection = draft?.activeProvider
    ? draft.modelSelectionByProvider[draft.activeProvider]
    : null;
  const [scope, setScope] = useState<"global" | "project">("global");
  const [selectedProjectCwd, setSelectedProjectCwd] = useState<string | null>(null);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [preview, setPreview] = useState("auto");
  const [filter, setFilter] = useState<NonNullable<SkillManagerViewOptions["filter"]>>("all");
  const [trashOpen, setTrashOpen] = useState(false);
  const [source, setSource] = useState("");
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<{
    mode: "create" | "edit";
    entry: SkillEntryView | null;
  } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [detailEntry, setDetailEntry] = useState<SkillEntryView | null>(null);
  const [deleteEntry, setDeleteEntry] = useState<SkillEntryView | null>(null);
  const [updatingVisibility, setUpdatingVisibility] = useState(false);

  const fallbackProjectCwd =
    projects.find((project) => project.cwd === focused.activeProject?.cwd)?.cwd ??
    projects[0]?.cwd ??
    null;
  const projectCwd = selectedProjectCwd ?? fallbackProjectCwd;
  const selectedProject = projects.find((project) => project.cwd === projectCwd) ?? null;
  const projectName =
    selectedProject?.localName?.trim() || selectedProject?.name || projectCwd || null;
  const modelSelection =
    (scope === "global" || projectCwd === focused.activeProject?.cwd
      ? (draftSelection ?? focused.activeThread?.modelSelection)
      : null) ?? selectedProject?.defaultModelSelection;
  const activeProvider = isProviderKind(preview) ? preview : modelSelection?.provider;

  const inventoryQuery = useQuery(
    skillsInventoryQueryOptions({
      cwd: scope === "project" ? projectCwd : null,
      provider: activeProvider ?? null,
      instanceId: isProviderKind(preview) ? null : (modelSelection?.instanceId ?? null),
      enabled: scope === "global" || Boolean(projectCwd),
    }),
  );
  const settingsQuery = useQuery(serverSettingsQueryOptions());
  const inventory = inventoryQuery.data;
  const settings = settingsQuery.data;

  const view = useMemo(
    () =>
      inventory
        ? buildSkillManagerView(inventory, {
            query,
            scope,
            source,
            filter,
          })
        : null,
    [inventory, query, scope, filter, source],
  );
  const issueSummary = useMemo(
    () => (inventory ? buildSkillIssueSummary(inventory) : []),
    [inventory],
  );
  const enabledCount = inventory?.entries.filter((entry) => !entry.disabled).length ?? 0;
  const totalCount = inventory?.entries.length ?? 0;
  const issueCount = issueSummary.reduce((total, issue) => total + issue.count, 0);

  const scopeCwd = scope === "project" ? (inventory?.projectCwd ?? projectCwd) : null;

  const toggleSkills = async (entries: readonly SkillEntryView[], checked: boolean) => {
    if (!settings || !entries.length || updatingVisibility) return;
    const latest = queryClient.getQueryData<ServerSettings>(serverQueryKeys.settings()) ?? settings;
    const cwd = scopeCwd;
    setUpdatingVisibility(true);
    await settleAttempt(
      async () => {
        if (scope === "project" && !cwd)
          throw new Error(t("settings:skillsManager_scopeProjectHint"));
        const current = cwd ? (latest.skills.projectDisabled[cwd] ?? []) : latest.skills.disabled;
        const names = setSkillNamesDisabled(
          current,
          entries.map((entry) => entry.name),
          !checked,
        );
        const next = await ensureNativeApi().server.updateSettings({
          skills: {
            ...latest.skills,
            ...(cwd
              ? { projectDisabled: { ...latest.skills.projectDisabled, [cwd]: names } }
              : { disabled: names }),
          },
        });
        queryClient.setQueryData(serverQueryKeys.settings(), next);
        await invalidateSkillsQueries(queryClient);
        setSelection(null);
      },
      (cause) => {
        toastManager.add({
          type: "error",
          title: t("settings:skillsManager_toggleFailed"),
          description: skillMutationErrorMessage(cause),
        });
      },
      () => setUpdatingVisibility(false),
    );
  };

  const targetForEntry = (entry: SkillEntryView) => {
    const copy = entry.actionCopy;
    const root = inventory?.roots.find((item) => item.id === copy?.rootId);
    const relativePath = copy && root ? relativeSkillPath(root.path, copy.directory) : null;
    if (!copy || !relativePath) throw new Error(t("settings:skillsManager_targetMissing"));
    return skillTargetFor(copy.scope, scopeCwd, relativePath);
  };

  const revealFolder = async (directory: string | undefined) => {
    if (!directory) return;
    if (!canReveal) {
      toastManager.add({
        type: "info",
        title: t("settings:skillsManager_revealUnavailable"),
        description: t("settings:skillsManager_revealUnavailableHint"),
      });
      return;
    }
    await ensureNativeApi()
      .shell.showInFolder(directory)
      .catch(() => {
        toastManager.add({
          type: "error",
          title: t("settings:skillsManager_revealFailed"),
        });
      });
  };

  const goal =
    scope === "global"
      ? t("settings:skillsManager_creatorGlobal")
      : t("settings:skillsManager_creatorProject");
  const creatorPrompt = goal + " " + t("settings:skillsManager_creatorPrompt");
  const creatorDrafts = Object.entries(draftThreads).flatMap(([threadId, thread]) => {
    if (thread.promotedTo || thread.entryPoint !== "chat") return [];
    if (scope === "project" && thread.projectId !== selectedProject?.id) return [];
    if (thread.skillCreatorScope && thread.skillCreatorScope !== scope) return [];
    const prompt = drafts[ThreadId.makeUnsafe(threadId)]?.prompt;
    if (!prompt?.trim()) return [];
    // Earlier builds seeded the same prompt without tagging the draft.
    const seeded = prompt.startsWith(creatorPrompt);
    if (!thread.skillCreatorScope && !seeded) return [];
    if (
      scope === "global" &&
      !allProjects.some((item) => item.id === thread.projectId && item.kind === "chat")
    )
      return [];
    const label = (seeded ? prompt.slice(creatorPrompt.length) : prompt).trim();
    return [{ threadId, label: label || new Date(thread.createdAt).toLocaleString() }];
  });

  const startCreator = async () => {
    if (starting) return;
    setStarting(true);
    await settleAttempt(
      async () => {
        const projectId =
          scope === "global"
            ? await ensureHomeChatProject(useWorkspacePathsStore.getState())
            : selectedProject?.id;
        if (!projectId) throw new Error(t("chat:unableToPrepareANewChat"));
        const threadId = await handleNewThread(
          projectId,
          scope === "global" ? { envMode: "local", branch: null, worktreePath: null } : undefined,
          { skillCreatorScope: scope },
        );
        if (!threadId) return;
        const store = useComposerDraftStore.getState();
        if (store.draftsByThreadId[threadId]?.prompt) return;
        store.setPrompt(threadId, creatorPrompt);
        requestComposerFocus(threadId);
      },
      () => toastManager.add({ type: "error", title: t("chat:unableToPrepareANewChat") }),
      () => setStarting(false),
    );
  };

  const handleSave = async (input: { contents: string; expectedVersion: string }) => {
    if (!editor?.entry) throw new Error(t("settings:skillsManager_targetMissing"));
    await writeSkill(queryClient, { target: targetForEntry(editor.entry), ...input });
    toastManager.add({ type: "success", title: t("settings:skillsManager_saved") });
  };

  const handleDelete = async () => {
    if (!deleteEntry) return;
    const copy = deleteEntry.actionCopy;
    await deleteSkill(queryClient, {
      target: targetForEntry(deleteEntry),
      ...(copy?.link === "real" ? { expectedVersion: copy.version } : {}),
    });
    toastManager.add({ type: "success", title: t("settings:skillsManager_deleted") });
    setDetailEntry(null);
  };

  const handleImport = async (input: {
    sourcePath: string;
    folderName: string;
    overwrite: boolean;
  }) => {
    const { warnings } = await importSkill(queryClient, {
      sourcePath: input.sourcePath,
      target: skillTargetFor(scope, scopeCwd, input.folderName),
      overwrite: input.overwrite,
    });
    toastManager.add({
      type: "success",
      title: t("settings:skillsManager_imported"),
      description: warnings.length
        ? t("settings:skillsManager_importedWithWarnings", { count: warnings.length })
        : undefined,
    });
  };

  const handleCopy = async (entry: SkillEntryView) => {
    const copy = entry.primaryCopy;
    if (!copy) return;
    try {
      await importSkill(queryClient, {
        ...(/[/\\]SKILL\.md$/iu.test(copy.path)
          ? { sourcePath: copy.directory }
          : { sourcePath: copy.path, standalone: true }),
        target: skillTargetFor("global", null, portableSkillFolderName(entry.name)),
      });
      toastManager.add({ type: "success", title: t("settings:skillsManager_copied") });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: t("settings:skillsManager_copyFailed"),
        description: skillMutationErrorMessage(cause),
      });
    }
  };

  const filters = {
    all: t("settings:skillsManager_all"),
    visible: t("settings:skillsManager_visible"),
    hidden: t("settings:skillsManager_hidden"),
    editable: t("settings:skillsManager_editable"),
    duplicates: t("settings:skillsManager_duplicates"),
  };
  const filtering = Boolean(source || query.trim()) || filter !== "all";
  const sources = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const entry of inventory?.entries ?? []) {
      for (const origin of new Set(entry.copies.map((copy) => copy.origin))) {
        counts.set(origin, {
          label: formatSkillOriginLabel(origin),
          count: (counts.get(origin)?.count ?? 0) + 1,
        });
      }
    }
    return counts;
  }, [inventory]);
  const disabledNames = useMemo(
    () => (inventory ? disabledSkillNameSets(inventory.disabled) : undefined),
    [inventory],
  );
  const selectable =
    selection && inventory && settings
      ? (view?.entries.filter(
          (entry) => !skillVisibilityForScope(inventory, entry, scope, disabledNames).disabled,
        ) ?? [])
      : [];
  const selected = selectable.filter((entry) => selection?.has(entry.key));
  const resetSelection = () => setSelection((current) => (current ? new Set<string>() : null));
  const folder =
    scope === "global"
      ? inventory?.synaraSkillsDir
      : inventory?.roots.find((root) => root.scope === "project" && root.writable)?.path;
  const canReveal =
    typeof window !== "undefined" &&
    Boolean(window.desktopBridge?.showInFolder) &&
    !readWorkspaceFrame();
  const scopeOptions = [
    { value: "global", label: "settings:skillsManager_scopeComputer" },
    ...(projects.length > 0
      ? [{ value: "project", label: "settings:skillsManager_scopeProject" }]
      : []),
  ] as const;

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <SettingsSegmentedControl
            value={scope}
            onValueChange={(value) => {
              if (value === "project")
                setSelectedProjectCwd(selectedProject?.cwd ?? fallbackProjectCwd);
              setScope(value as "global" | "project");
              setSelection(null);
              setSource("");
            }}
            options={scopeOptions}
            ariaLabel={t("settings:skillsManager_scopeLabel")}
          />
          {scope === "project" && projects.length > 0 ? (
            <SettingsSelectControl
              value={projectCwd}
              onValueChange={(value) => {
                setSelectedProjectCwd(value);
                setSelection(null);
                setSource("");
              }}
              ariaLabel={t("settings:skillsManager_projectLabel")}
              valueContent={projectName ?? t("settings:skillsManager_scopeProject")}
            >
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.cwd}>
                  {project.localName?.trim() || project.name}
                </SelectItem>
              ))}
            </SettingsSelectControl>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={scope === "project" && !projectCwd}
            onClick={() => setTrashOpen(true)}
          >
            {t("settings:skillsManager_trash")}
          </Button>
          <IconButton
            label={t("settings:skillsManager_refresh")}
            onClick={() => void invalidateSkillsQueries(queryClient)}
            disabled={inventoryQuery.isFetching}
          >
            <RefreshCwIcon className={inventoryQuery.isFetching ? "animate-spin" : undefined} />
          </IconButton>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={starting || (scope === "project" && !selectedProject)}
            onClick={startCreator}
          >
            <SparklesIcon className="size-4" />
            {t("settings:skillsManager_createWithAgent")}
          </Button>
          {creatorDrafts.length > 0 && (
            <Menu>
              <MenuTrigger render={<Button size="sm" variant="outline" />}>
                {t("settings:skillsManager_resumeDraft")}
              </MenuTrigger>
              <MenuPopupBase align="start">
                {creatorDrafts.map(({ threadId, label }) => (
                  <MenuItem key={threadId} render={<Link to="/$threadId" params={{ threadId }} />}>
                    <span className="max-w-64 truncate">{label}</span>
                  </MenuItem>
                ))}
              </MenuPopupBase>
            </Menu>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setEditor({ mode: "create", entry: null })}
          >
            <PlusIcon className="size-4" />
            {t("settings:skillsManager_add")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
            <DownloadIcon className="size-4" />
            {t("settings:skillsManager_import")}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-[1_1_14rem]">
            <SearchInput
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                resetSelection();
              }}
              placeholder={t("settings:skillsManager_search")}
              aria-label={t("settings:skillsManager_search")}
            />
          </div>
          <SettingsSelectControl
            value={filter}
            onValueChange={(value) => {
              setFilter(value as typeof filter);
              resetSelection();
            }}
            ariaLabel={t("settings:skillsManager_filter")}
            valueContent={filters[filter]}
            triggerClassName="w-auto"
          >
            {Object.entries(filters).map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SettingsSelectControl>
          <SettingsSelectControl
            value={source || "all"}
            onValueChange={(value) => {
              setSource(value === "all" ? "" : value);
              resetSelection();
            }}
            ariaLabel={t("settings:skillsManager_source")}
            triggerClassName="w-auto"
            valueContent={sources.get(source)?.label ?? t("settings:skillsManager_sources")}
          >
            <SelectItem value="all">{t("settings:skillsManager_sources")}</SelectItem>
            {Array.from(sources, ([origin, item]) => (
              <SelectItem key={origin} value={origin}>
                {item.label} · {item.count}
              </SelectItem>
            ))}
          </SettingsSelectControl>
          <SettingsSelectControl
            value={preview}
            onValueChange={(value) => {
              setPreview(value);
              resetSelection();
            }}
            ariaLabel={t("settings:skillsManager_preview")}
            triggerClassName="w-auto"
            valueContent={
              activeProvider
                ? t("settings:skillsManager_as", {
                    provider: PROVIDER_DISPLAY_NAMES[activeProvider],
                  })
                : t("settings:skillsManager_auto")
            }
          >
            <SelectItem value="auto">{t("settings:skillsManager_auto")}</SelectItem>
            {DEFAULT_PROVIDER_ORDER.map((provider) => (
              <SelectItem key={provider} value={provider}>
                {PROVIDER_DISPLAY_NAMES[provider]}
              </SelectItem>
            ))}
          </SettingsSelectControl>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-ui-sm text-muted-foreground">
          <span role="status">
            {inventory &&
              (filtering
                ? t("settings:skillsManager_results", {
                    count: view?.entries.length ?? 0,
                    total: totalCount,
                  })
                : t("settings:skillsManager_enabledCount", {
                    enabled: enabledCount,
                    total: totalCount,
                  }))}
          </span>
          {selection && (
            <div className="flex flex-wrap items-center gap-1">
              <span role="status">
                {t("settings:skillsManager_selected", { total: selected.length })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={updatingVisibility || !selectable.length}
                onClick={() =>
                  setSelection(
                    new Set(
                      selected.length === selectable.length
                        ? []
                        : selectable.map((entry) => entry.key),
                    ),
                  )
                }
              >
                {selected.length && selected.length === selectable.length
                  ? t("settings:skillsManager_none")
                  : t("settings:skillsManager_every")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!selected.length || updatingVisibility}
                onClick={() => void toggleSkills(selected, true)}
              >
                {t("settings:skillsManager_show")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!selected.length || updatingVisibility}
                onClick={() => void toggleSkills(selected, false)}
              >
                {t("settings:skillsManager_hide")}
              </Button>
            </div>
          )}
          <div className="flex items-center gap-1">
            {filtering && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                  setSource("");
                  resetSelection();
                }}
              >
                {t("settings:skillsManager_clear")}
              </Button>
            )}
            {selection || view?.entries.length ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={!settings || updatingVisibility}
                onClick={() => setSelection(selection ? null : new Set<string>())}
              >
                {selection ? t("common:form_cancel") : t("settings:skillsManager_select")}
              </Button>
            ) : null}
          </div>
        </div>
        <p className="text-ui-sm text-muted-foreground">
          {scope === "global"
            ? t("settings:skillsManager_globalHint")
            : t("settings:skillsManager_projectHint")}
        </p>
        {scope === "project" && !projectCwd ? (
          <p className="text-ui-sm text-muted-foreground">
            {t("settings:skillsManager_scopeProjectHint")}
          </p>
        ) : null}
        {settingsQuery.isError ? (
          <p className="flex flex-wrap items-center gap-2 text-ui-sm text-destructive">
            {t("settings:skillsManager_settingsFailed")}
            <Button size="sm" variant="outline" onClick={() => void settingsQuery.refetch()}>
              {t("settings:skillsManager_retry")}
            </Button>
          </p>
        ) : null}
      </div>

      {inventoryQuery.isError ? (
        <SettingsSectionShell title="settings:skillsManager_loadFailed">
          <SettingsEmptyState tone="destructive">
            <div className="space-y-2">
              <p>{t("settings:skillsManager_loadFailedHint")}</p>
              <Button size="sm" variant="outline" onClick={() => void inventoryQuery.refetch()}>
                {t("settings:skillsManager_retry")}
              </Button>
            </div>
          </SettingsEmptyState>
        </SettingsSectionShell>
      ) : null}

      {issueSummary.length > 0 ? (
        <Collapsible open={issuesOpen} onOpenChange={setIssuesOpen}>
          <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-lg py-1 text-ui font-medium">
            <DisclosureChevron open={issuesOpen} className="size-4" />
            {t("settings:skillsManager_needsAttention")}{" "}
            <Badge variant="warning" size="sm">
              {issueCount}
            </Badge>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <SettingsCard>
              {issueSummary.map((issue) => (
                <SettingsListRow
                  key={issue.code}
                  title={issue.label}
                  description={
                    issue.paths.length > 0 ? (
                      <span className="break-all">{issue.paths.join(" · ")}</span>
                    ) : (
                      t("settings:skillsManager_issueNoPath")
                    )
                  }
                  actions={
                    <Badge
                      variant={issue.code === "root-unreadable" ? "error" : "outline"}
                      size="sm"
                    >
                      {issue.count}
                    </Badge>
                  }
                />
              ))}
            </SettingsCard>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}

      {inventoryQuery.isLoading && !inventory ? (
        <div className="space-y-2">
          {["1", "2", "3"].map((key) => (
            <Skeleton key={key} className="h-20 w-full rounded-xl" />
          ))}
        </div>
      ) : view && !view.empty ? (
        <>
          {view.sections.map((section) => (
            <SettingsSection
              key={section.key}
              title={
                section.key === "results"
                  ? t("settings:skillsManager_searchResults")
                  : section.title
              }
              translateTitle={false}
            >
              {section.entries.map((entry) => {
                const visibility = inventory
                  ? skillVisibilityForScope(inventory, entry, scope, disabledNames)
                  : { checked: false, disabled: true };
                const resolvedVisibility = settings
                  ? visibility
                  : { ...visibility, disabled: true };
                return (
                  <SkillManagerRow
                    key={entry.key}
                    selected={selection?.has(entry.key) ?? null}
                    onSelect={(checked) =>
                      setSelection((current) => {
                        const next = new Set(current);
                        if (checked) next.add(entry.key);
                        else next.delete(entry.key);
                        return next;
                      })
                    }
                    showSource={
                      section.key === "results" ||
                      section.key === "issues" ||
                      section.key === "project" ||
                      entry.copies.length > 1
                    }
                    entry={entry}
                    visibility={resolvedVisibility}
                    pending={updatingVisibility || inventoryQuery.isPlaceholderData}
                    canEdit={canEditEntry(entry)}
                    canDelete={canDeleteEntry(entry)}
                    canReveal={canReveal && canRevealEntry(entry)}
                    canCopy={
                      canCopyEntry(entry) &&
                      !entry.copies.some(
                        (copy) => copy.scope === "global" && copy.origin === "synara",
                      )
                    }
                    onToggle={(checked) => void toggleSkills([entry], checked)}
                    onDetails={() => setDetailEntry(entry)}
                    onEdit={() => setEditor({ mode: "edit", entry })}
                    onDelete={() => setDeleteEntry(entry)}
                    onReveal={() => void revealFolder(entry.primaryCopy?.directory)}
                    onCopy={() => void handleCopy(entry)}
                  />
                );
              })}
            </SettingsSection>
          ))}
        </>
      ) : inventory && !inventoryQuery.isLoading ? (
        <SettingsEmptyState>
          <div className="space-y-2">
            <p className="text-ui font-medium text-foreground">
              {filtering
                ? t("settings:skillsManager_noMatches")
                : t("settings:skillsManager_empty")}
            </p>
            {!filtering && (
              <>
                <p>{t("settings:skillsManager_emptyHint")}</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setEditor({ mode: "create", entry: null })}
                >
                  <PlusIcon className="size-4" />
                  {t("settings:skillsManager_add")}
                </Button>
              </>
            )}
          </div>
        </SettingsEmptyState>
      ) : null}

      <SettingsSection title="settings:skillsManager_library">
        <SettingsRow
          id="setting-synara-skills-folder"
          title="settings:skillsManager_folderTitle"
          description="settings:skillsManager_folderDescription"
          status={
            <span className="flex flex-col gap-1">
              <code className="break-all text-ui-sm text-muted-foreground">{folder ?? "…"}</code>
            </span>
          }
          control={
            <div className="flex items-center gap-2">
              {folder && (
                <CopyTextButton
                  text={folder}
                  label={t("settings:skillsManager_folderPath")}
                  iconOnly
                />
              )}
              {canReveal && folder && (
                <Button size="sm" variant="outline" onClick={() => void revealFolder(folder)}>
                  <FolderOpenIcon className="size-4" />
                  {t("settings:skillsManager_openFolder")}
                </Button>
              )}
            </div>
          }
        />
      </SettingsSection>

      {trashOpen && (scope === "global" || projectCwd) && (
        <SkillTrashDialog
          cwd={scopeCwd}
          scopeLabel={
            scope === "project" ? (projectName ?? "") : t("settings:skillsManager_scopeComputer")
          }
          onClose={() => setTrashOpen(false)}
        />
      )}
      <SkillDetailSheet
        key={detailEntry?.key ?? "closed"}
        entry={detailEntry}
        cwd={scopeCwd}
        canReveal={canReveal}
        onSelect={(copy) => {
          if (detailEntry) setDetailEntry({ ...detailEntry, ...skillCopySelection(copy) });
        }}
        open={detailEntry !== null}
        onOpenChange={(open) => {
          if (!open) setDetailEntry(null);
        }}
        onEdit={() => {
          if (!detailEntry) return;
          setEditor({ mode: "edit", entry: detailEntry });
          setDetailEntry(null);
        }}
        onDelete={() => {
          if (!detailEntry) return;
          setDeleteEntry(detailEntry);
        }}
        onReveal={() => {
          void revealFolder(detailEntry?.primaryCopy?.directory);
        }}
      />

      <SkillEditorDialog
        key={
          editor?.entry?.actionCopy?.path ??
          JSON.stringify([editor?.mode, scope, scope === "project" ? projectCwd : null])
        }
        mode={editor?.mode ?? "create"}
        open={editor !== null}
        entry={editor?.entry ?? null}
        scope={editor?.entry?.actionCopy?.scope ?? scope}
        cwd={scopeCwd}
        projectName={projectName}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        onSave={handleSave}
      />

      {importOpen && (
        <SkillImportDialog
          scope={scope}
          projectName={projectName}
          onOpenChange={setImportOpen}
          onImport={handleImport}
        />
      )}

      {deleteEntry && (
        <SkillDeleteDialog
          entry={deleteEntry}
          onClose={() => setDeleteEntry(null)}
          onDelete={handleDelete}
        />
      )}
    </div>
  );
}
