// FILE: SkillsSettingsPanel.tsx
// Purpose: Settings -> Skills manager. Lists every cross-provider skill copy,
//          reports folders that are not valid skills, and safely creates, edits,
//          imports, reveals, and trashes skills in Synara-owned roots.
// Layer: Settings UI components

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { ServerSettings, ServerSettingsPatch } from "@synara/contracts";
import { setSkillNameDisabled } from "@synara/shared/skills";

import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import { useFocusedChatContext } from "~/focusedChatContext";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import {
  copySkill,
  createSkill,
  deleteSkill,
  importSkill,
  invalidateSkillsQueries,
  skillMutationErrorMessage,
  skillTargetFor,
  skillsInventoryQueryOptions,
  writeSkill,
} from "~/lib/skillsReactQuery";
import { serverQueryKeys, serverSettingsQueryOptions } from "~/lib/serverReactQuery";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { SearchInput } from "~/components/ui/search-input";
import { SelectItem } from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { toastManager } from "~/components/ui/toast";
import { DownloadIcon, FolderOpenIcon, PlusIcon, RefreshCwIcon } from "~/lib/icons";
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
  buildSkillIssueSummary,
  buildSkillManagerView,
  canDeleteEntry,
  canEditEntry,
  canRevealEntry,
  skillVisibilityForScope,
  type SkillManagerEntry as SkillEntryView,
} from "./skillsSettingsModel";
import { SkillDeleteDialog } from "./skills/SkillDeleteDialog";
import { SkillManagerRow } from "./skills/SkillManagerRow";
import { SkillDetailSheet } from "./skills/SkillDetailSheet";
import { SkillEditorDialog } from "./skills/SkillEditorDialog";
import { SkillImportDialog } from "./skills/SkillImportDialog";
import { relativeSkillPath, skillContentFor } from "./skills/skillEditor";
import { useTranslation } from "~/i18n";

export function SkillsSettingsPanel() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const projects = useStore((store) => store.projects);
  const focused = useFocusedChatContext();
  const [scope, setScope] = useState<"global" | "project">("global");
  const [selectedProjectCwd, setSelectedProjectCwd] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<{
    mode: "create" | "edit";
    entry: SkillEntryView | null;
  } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [detailEntry, setDetailEntry] = useState<SkillEntryView | null>(null);
  const [deleteEntry, setDeleteEntry] = useState<SkillEntryView | null>(null);
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set());

  const fallbackProjectCwd = focused.activeProject?.cwd ?? projects[0]?.cwd ?? null;
  const projectCwd = selectedProjectCwd ?? fallbackProjectCwd;
  const selectedProject = projects.find((project) => project.cwd === projectCwd) ?? null;
  const projectName =
    selectedProject?.localName?.trim() || selectedProject?.name || projects[0]?.name || null;
  const activeProvider =
    focused.activeThread?.modelSelection.provider ??
    focused.activeProject?.defaultModelSelection?.provider ??
    undefined;

  const inventoryQuery = useQuery(
    skillsInventoryQueryOptions({
      cwd: scope === "project" ? projectCwd : null,
      provider: activeProvider ?? null,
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
            selectedProvider: undefined,
          })
        : null,
    [inventory, query, scope],
  );
  const issueSummary = useMemo(
    () => (inventory ? buildSkillIssueSummary(inventory) : []),
    [inventory],
  );
  const enabledCount = inventory?.entries.filter((entry) => !entry.disabled).length ?? 0;
  const totalCount = inventory?.entries.length ?? 0;
  const issueCount = issueSummary.reduce((total, issue) => total + issue.count, 0);

  const setPending = (key: string, pending: boolean) => {
    setPendingKeys((current) => {
      const next = new Set(current);
      if (pending) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const updateSettings = async (patch: ServerSettingsPatch) => {
    const next = await ensureNativeApi().server.updateSettings(patch);
    queryClient.setQueryData(serverQueryKeys.settings(), next);
    await invalidateSkillsQueries(queryClient);
    return next;
  };

  const toggleSkill = async (entry: SkillEntryView, checked: boolean) => {
    if (!settings) return;
    const latest = queryClient.getQueryData<ServerSettings>(serverQueryKeys.settings()) ?? settings;
    const projectKey = inventory?.projectCwd ?? projectCwd;
    setPending(entry.key, true);
    try {
      if (scope === "global") {
        await updateSettings({
          skills: {
            ...latest.skills,
            disabled: setSkillNameDisabled(latest.skills.disabled, entry.name, !checked),
          },
        });
      } else {
        if (!projectKey) throw new Error(t("settings:skillsManager_scopeProjectHint"));
        const hasGlobalCopy = entry.copies.some((copy) => copy.scope !== "project");
        const nextGlobal =
          checked && !hasGlobalCopy
            ? latest.skills.disabled.filter(
                (name) => name.trim().toLowerCase() !== entry.name.trim().toLowerCase(),
              )
            : latest.skills.disabled;
        await updateSettings({
          skills: {
            ...latest.skills,
            disabled: nextGlobal,
            projectDisabled: {
              ...latest.skills.projectDisabled,
              [projectKey]: setSkillNameDisabled(
                latest.skills.projectDisabled[projectKey] ?? [],
                entry.name,
                !checked,
              ),
            },
          },
        });
      }
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: t("settings:skillsManager_toggleFailed"),
        description: skillMutationErrorMessage(cause),
      });
    } finally {
      setPending(entry.key, false);
    }
  };

  const rootForEntry = (entry: SkillEntryView) => {
    const copy = entry.actionCopy;
    if (!copy) return null;
    return inventory?.roots.find((root) => root.id === copy.rootId) ?? null;
  };

  const targetForEntry = (entry: SkillEntryView) => {
    const copy = entry.actionCopy;
    const root = rootForEntry(entry);
    if (!copy || !root) throw new Error(t("settings:skillsManager_targetMissing"));
    return skillTargetFor(
      copy.scope,
      inventory?.projectCwd ?? projectCwd,
      relativeSkillPath(root.path, copy.directory),
    );
  };

  const revealEntry = async (entry: SkillEntryView) => {
    const copy = entry.primaryCopy;
    if (!copy) return;
    const canReveal =
      typeof window !== "undefined" &&
      Boolean(window.desktopBridge?.showInFolder) &&
      !readWorkspaceFrame();
    if (!canReveal) {
      toastManager.add({
        type: "info",
        title: t("settings:skillsManager_revealUnavailable"),
        description: t("settings:skillsManager_revealUnavailableHint"),
      });
      return;
    }
    await ensureNativeApi()
      .shell.showInFolder(copy.directory)
      .catch(() => {
        toastManager.add({
          type: "error",
          title: t("settings:skillsManager_revealFailed"),
        });
      });
  };

  const openFolder = async () => {
    if (!inventory?.synaraSkillsDir) return;
    const canReveal =
      typeof window !== "undefined" &&
      Boolean(window.desktopBridge?.showInFolder) &&
      !readWorkspaceFrame();
    if (!canReveal) {
      toastManager.add({
        type: "info",
        title: t("settings:skillsManager_revealUnavailable"),
        description: inventory.synaraSkillsDir,
      });
      return;
    }
    await ensureNativeApi()
      .shell.showInFolder(inventory.synaraSkillsDir)
      .catch(() => {
        toastManager.add({
          type: "error",
          title: t("settings:skillsManager_revealFailed"),
        });
      });
  };

  const handleCreate = async (input: {
    name: string;
    description: string;
    instructions: string;
  }) => {
    try {
      const target = skillTargetFor(scope, projectCwd, input.name);
      await createSkill(queryClient, {
        target,
        contents: skillContentFor(input),
      });
    } catch (cause) {
      throw new Error(skillMutationErrorMessage(cause), { cause });
    }
    toastManager.add({ type: "success", title: t("settings:skillsManager_created") });
  };

  const handleSave = async (input: { contents: string; expectedVersion: string }) => {
    if (!editor?.entry) return;
    try {
      await writeSkill(queryClient, {
        target: targetForEntry(editor.entry),
        contents: input.contents,
        expectedVersion: input.expectedVersion,
      });
    } catch (cause) {
      throw new Error(skillMutationErrorMessage(cause), { cause });
    }
    toastManager.add({ type: "success", title: t("settings:skillsManager_saved") });
    setDetailEntry(null);
  };

  const handleDelete = async () => {
    if (!deleteEntry) return;
    try {
      const target = targetForEntry(deleteEntry);
      const expectedVersion =
        deleteEntry.actionCopy?.link === "real" ? deleteEntry.actionCopy.version : null;
      await deleteSkill(queryClient, {
        target,
        ...(expectedVersion ? { expectedVersion } : {}),
      });
    } catch (cause) {
      throw new Error(skillMutationErrorMessage(cause), { cause });
    }
    toastManager.add({ type: "success", title: t("settings:skillsManager_deleted") });
    setDetailEntry(null);
  };

  const handleImport = async (input: {
    sourcePath: string;
    folderName: string;
    overwrite: boolean;
  }) => {
    let result;
    try {
      const target = skillTargetFor(scope, projectCwd, input.folderName);
      result = await importSkill(queryClient, {
        sourcePath: input.sourcePath,
        target,
        overwrite: input.overwrite,
      });
    } catch (cause) {
      throw new Error(skillMutationErrorMessage(cause), { cause });
    }
    toastManager.add({
      type: "success",
      title: t("settings:skillsManager_imported"),
      description:
        result.warnings.length > 0
          ? t("settings:skillsManager_importedWithWarnings", { count: result.warnings.length })
          : undefined,
    });
  };

  const handleCopy = async (entry: SkillEntryView) => {
    const copy = entry.primaryCopy;
    if (!copy) return;
    const sourceCwd = copy.scope === "project" ? (inventory?.projectCwd ?? projectCwd) : null;
    try {
      await copySkill(queryClient, {
        sourcePath: copy.directory,
        ...(sourceCwd ? { sourceCwd } : {}),
        target: skillTargetFor("global", null, entry.name),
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

  const scopeOptions = [
    { value: "global", label: "settings:skillsManager_scopeComputer" },
    ...(projects.length > 0
      ? [{ value: "project", label: "settings:skillsManager_scopeProject" }]
      : []),
  ] as const;

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <SettingsSegmentedControl
            value={scope}
            onValueChange={(value) => setScope(value as "global" | "project")}
            options={scopeOptions}
            ariaLabel={t("settings:skillsManager_scopeLabel")}
          />
          {scope === "project" && projects.length > 1 ? (
            <SettingsSelectControl
              value={projectCwd}
              onValueChange={setSelectedProjectCwd}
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
          <div className="flex-1" />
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
          <IconButton
            label={t("settings:skillsManager_refresh")}
            onClick={() => void inventoryQuery.refetch()}
            disabled={inventoryQuery.isFetching}
          >
            <RefreshCwIcon className={inventoryQuery.isFetching ? "animate-spin" : undefined} />
          </IconButton>
        </div>
        <SearchInput
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("settings:skillsManager_search")}
          aria-label={t("settings:skillsManager_search")}
        />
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

      <SettingsSection title="settings:skillsManager_library">
        <SettingsRow
          id="setting-synara-skills-folder"
          title="settings:skillsManager_folderTitle"
          description="settings:skillsManager_folderDescription"
          status={
            <span className="flex flex-col gap-1">
              <code className="break-all text-ui-sm text-muted-foreground">
                {inventory?.synaraSkillsDir ?? "…"}
              </code>
              <span className="text-ui-sm text-muted-foreground">
                {t("settings:skillsManager_enabledCount", {
                  enabled: enabledCount,
                  total: totalCount,
                })}
              </span>
            </span>
          }
          control={
            <Button size="sm" variant="outline" onClick={() => void openFolder()}>
              <FolderOpenIcon className="size-4" />
              {t("settings:skillsManager_openFolder")}
            </Button>
          }
        />
      </SettingsSection>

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
        <SettingsSectionShell
          title="settings:skillsManager_needsAttention"
          action={
            <Badge variant="warning" size="sm">
              {issueCount}
            </Badge>
          }
        >
          <SettingsCard>
            {issueSummary.map((issue) => (
              <SettingsListRow
                key={issue.code}
                title={issue.label}
                description={
                  issue.paths.length > 0
                    ? `${issue.paths.slice(0, 2).join(" · ")}${issue.paths.length > 2 ? " …" : ""}`
                    : t("settings:skillsManager_issueNoPath")
                }
                actions={
                  <Badge variant={issue.code === "root-unreadable" ? "error" : "outline"} size="sm">
                    {issue.count}
                  </Badge>
                }
              />
            ))}
          </SettingsCard>
        </SettingsSectionShell>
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
            <SettingsSection key={section.key} title={section.title} translateTitle={false}>
              {section.entries.map((entry) => {
                const visibility = inventory
                  ? skillVisibilityForScope(inventory, entry, scope)
                  : { checked: false, disabled: true };
                const resolvedVisibility = settings
                  ? visibility
                  : { ...visibility, disabled: true };
                return (
                  <SkillManagerRow
                    key={entry.key}
                    entry={entry}
                    visibility={resolvedVisibility}
                    pending={pendingKeys.size > 0 || inventoryQuery.isPlaceholderData}
                    canEdit={canEditEntry(entry)}
                    canDelete={canDeleteEntry(entry)}
                    canReveal={canRevealEntry(entry)}
                    canCopy={
                      entry.primaryCopy !== null &&
                      entry.primaryCopy.link !== "broken" &&
                      !entry.copies.some(
                        (copy) => copy.scope === "global" && copy.origin === "synara",
                      )
                    }
                    onToggle={(checked) => void toggleSkill(entry, checked)}
                    onDetails={() => setDetailEntry(entry)}
                    onEdit={() => setEditor({ mode: "edit", entry })}
                    onDelete={() => setDeleteEntry(entry)}
                    onReveal={() => void revealEntry(entry)}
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
              {query.trim().length > 0
                ? t("settings:skillsManager_noMatches")
                : t("settings:skillsManager_empty")}
            </p>
            <p>{t("settings:skillsManager_emptyHint")}</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditor({ mode: "create", entry: null })}
            >
              <PlusIcon className="size-4" />
              {t("settings:skillsManager_add")}
            </Button>
          </div>
        </SettingsEmptyState>
      ) : null}

      <SkillDetailSheet
        entry={detailEntry}
        inventory={inventory}
        cwd={inventory?.projectCwd ?? projectCwd}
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
          if (detailEntry) void revealEntry(detailEntry);
        }}
      />

      <SkillEditorDialog
        mode={editor?.mode ?? "create"}
        open={editor !== null}
        entry={editor?.entry ?? null}
        scope={scope}
        cwd={inventory?.projectCwd ?? projectCwd}
        projectName={projectName}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        onCreate={handleCreate}
        onSave={handleSave}
      />

      <SkillImportDialog
        open={importOpen}
        scope={scope}
        projectName={projectName}
        onOpenChange={setImportOpen}
        onImport={handleImport}
      />

      <SkillDeleteDialog
        entry={deleteEntry}
        open={deleteEntry !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteEntry(null);
        }}
        onDelete={handleDelete}
      />
    </div>
  );
}
