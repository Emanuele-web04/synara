import {
  type AutomationDefinition,
  type ModelSelection,
  type ProjectId,
  type ProjectTask,
  type ThreadId,
} from "@synara/contracts";
import { SettingsSegmentedControl } from "~/components/settings/SettingControls";
import { Button } from "~/components/ui/button";
import { SidePanelOverlay } from "~/components/chat/SidePanelOverlay";
import { PROJECT_CONTEXT_PREVIEW_DOCUMENTS } from "@synara/shared/projectAgent";
import { resolveGroupCoordinatorStatus } from "@synara/shared/groupThreadState";
import { lazy, useEffect, useId, useMemo, useRef, useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { DisclosureChevron } from "~/components/ui/DisclosureChevron";
import { ProviderIcon } from "~/components/ProviderIcon";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { IconButton } from "~/components/ui/icon-button";
import { Textarea } from "~/components/ui/textarea";
import { ENVIRONMENT_PANEL_RECAP_MARKDOWN_CLASS_NAME } from "~/components/chat/environment/environmentPanelStyles";
import { useThreadPullRequests } from "~/hooks/useThreadPullRequests";
import { resolveGroupCoordinatorDisplayName } from "~/lib/groupCoordinatorName";
import { useThreadFastModeNotice } from "~/hooks/useThreadFastModeNotice";
import {
  FolderOpenIcon,
  PageTextIcon,
  BotIcon,
  PauseIcon,
  PlayIcon,
  SettingsIcon,
  XIcon,
} from "~/lib/icons";
import { FastModeBadgeIcon } from "../FastModeBadgeIcon";
import { formatThreadModelSummaryLabel, resolveThreadModelSummary } from "~/lib/threadModelSummary";
import { cn } from "~/lib/utils";
import { useAutomations } from "~/routes/-automations.shared";
import { useStore } from "~/store";
import { SOFT_SURFACE_FILL_CLASS_NAME } from "~/surfaceStyles";
import { createSidebarThreadSummariesSelector } from "~/storeSelectors";
import type { SidebarThreadSummary } from "~/types";

import {
  ENVIRONMENT_ROW_ICON_CLASS_NAME,
  EnvironmentPanelTitle,
  EnvironmentRow,
} from "../environment/EnvironmentRow";
import { HubWorkItemCards } from "../group/HubWorkItemCard";
import { MountOnFirstOpen } from "~/components/MountOnFirstOpen";
import type { GroupSettingsSection } from "../group/groupSettingsDialog.logic";
import {
  GroupAutomationsSection,
  GroupPullRequestsSection,
  GroupThreadsSection,
} from "./GroupOverview";
import { GROUP_PANEL_SECTIONS, type GroupPanelSectionId } from "./groupPanelSections";
import { projectAgentOverviewConfigured } from "./projectAgentOverview.logic";
import {
  buildGroupThreadRows,
  collectGroupAutomations,
  collectGroupPullRequestRows,
  collectGroupThreadSummaries,
  groupThreadNeedsAttention,
  partitionGroupThreadRows,
  type GroupPullRequestRow,
  type GroupThreadRow as GroupThreadRowData,
} from "./groupOverview.logic";
import {
  projectDigestFocusRows,
  sanitizeProjectDigestSummary,
  type ProjectFocusRow,
} from "./projectPanel.logic";
import { useProjectAgent } from "./useProjectAgent";
import { useProjectAgentSummaries } from "./useProjectAgentSummaries";
import { useTranslation } from "~/i18n";

const LazyGroupSettingsDialog = lazy(() =>
  import("../group/GroupSettingsDialog").then((module) => ({
    default: module.GroupSettingsDialog,
  })),
);
function GroupSettingsDialog(props: React.ComponentProps<typeof LazyGroupSettingsDialog>) {
  return (
    <MountOnFirstOpen open={props.open}>
      <LazyGroupSettingsDialog {...props} />
    </MountOnFirstOpen>
  );
}

const EMPTY_SIDEBAR_THREADS: readonly SidebarThreadSummary[] = [];
const EMPTY_GROUP_THREAD_ROWS: readonly GroupThreadRowData[] = [];
const EMPTY_GROUP_PULL_REQUEST_ROWS: readonly GroupPullRequestRow[] = [];
const EMPTY_AUTOMATION_DEFINITIONS: readonly AutomationDefinition[] = [];
/** The empty save queue every context file starts from; it is only ever chained from. */
const SETTLED_SAVE_QUEUE: Promise<void> = Promise.resolve();

const GROUP_PANEL_STATUS_DOT: Record<
  "waiting" | "working" | "paused" | "stopped" | "idle",
  { readonly dotClassName: string; readonly labelKey: string; readonly pulse: boolean }
> = {
  waiting: {
    dotClassName: "bg-amber-500 dark:bg-amber-300/90",
    labelKey: "workspace:needsYou",
    pulse: false,
  },
  working: {
    dotClassName: "bg-sky-500 dark:bg-sky-300/80",
    labelKey: "workspace:status_working",
    pulse: true,
  },
  paused: {
    dotClassName: "bg-muted-foreground/50",
    labelKey: "automation:detail_paused",
    pulse: false,
  },
  stopped: { dotClassName: "bg-muted-foreground/40", labelKey: "chat:stopped", pulse: false },
  idle: { dotClassName: "bg-muted-foreground/40", labelKey: "chat:idle", pulse: false },
};

export interface ProjectPanelProps {
  open: boolean;
  variant: "docked" | "floating";
  projectId: ProjectId | null;
  projectName: string;
  workspacePath: string;
  defaultModelSelection: ModelSelection | null;
  importedInstructions?: string;
  onOpenCoordinator: (threadId: ThreadId) => void;
  onOpenThread: (threadId: ThreadId) => void;
  onOpenFullThread?: ((threadId: ThreadId) => void) | undefined;
  onOpenThreadSplit: (threadId: ThreadId) => void;
  onOpenAutomation: (automationId: string) => void;
  onOpenLibrary?: () => void;
  onClose: () => void;
  settingsDialogOpen?: boolean;
  settingsInitialSection?: GroupSettingsSection | undefined;
  onSettingsDialogOpenChange?: (open: boolean) => void;
}

export function ProjectPanel({
  open,
  variant,
  projectId,
  projectName,
  workspacePath,
  defaultModelSelection,
  importedInstructions,
  onOpenCoordinator,
  onOpenThread,
  onOpenFullThread,
  onOpenThreadSplit,
  onOpenAutomation,
  onOpenLibrary,
  onClose,
  settingsDialogOpen,
  settingsInitialSection,
  onSettingsDialogOpenChange,
}: ProjectPanelProps) {
  const { t } = useTranslation();

  const [tab, setTab] = useState<"activity" | "context">("activity");
  const [contextSettings, setContextSettings] = useState<GroupSettingsSection>();
  const [internalDialogOpen, setInternalDialogOpen] = useState(false);
  const agentDialogOpen = settingsDialogOpen ?? internalDialogOpen;
  const setAgentDialogOpen = (open: boolean) => {
    if (!open) setContextSettings(undefined);
    setInternalDialogOpen(open);
    onSettingsDialogOpenChange?.(open);
  };
  const agent = useProjectAgent({
    projectId,
    enabled: open && projectId !== null,
  });
  const { summariesByProjectId } = useProjectAgentSummaries();
  const selectSidebarThreads = useMemo(() => createSidebarThreadSummariesSelector(), []);
  const sidebarThreads = useStore(selectSidebarThreads);
  const allProjects = useStore((state) => state.projects);
  const projectNameById = useMemo(
    () => new Map(allProjects.map((project) => [project.id, project.name] as const)),
    [allProjects],
  );
  const projectCwdById = useMemo(
    () => new Map(allProjects.map((project) => [project.id, project.cwd] as const)),
    [allProjects],
  );
  const summary = projectId ? summariesByProjectId.get(projectId) : undefined;
  const coordinatorThreadId =
    agent.overview?.config?.coordinatorThreadId ?? summary?.coordinatorThreadId ?? null;
  const queuedWorkItems = (agent.overview?.hubWorkItems ?? []).filter(
    (item) =>
      item.state === "queued" || (item.state === "starting" && item.workerThreadId === null),
  );
  const digestFocus = useMemo(
    () => projectDigestFocusRows(agent.overview?.digest?.focusItems ?? []),
    [agent.overview?.digest?.focusItems],
  );
  const memberThreadIds = useMemo(() => {
    const ids = new Set<ThreadId>(summary?.memberThreadIds);
    for (const item of agent.overview?.hubWorkItems ?? [])
      if (item.workerThreadId) ids.add(item.workerThreadId);
    for (const task of agent.tasks) {
      if (task.assignedThreadId) ids.add(task.assignedThreadId);
    }
    for (const entry of agent.threads) {
      if (!entry.excluded && !entry.archived) ids.add(entry.threadId);
      else ids.delete(entry.threadId);
    }
    if (coordinatorThreadId) ids.add(coordinatorThreadId);
    return ids;
  }, [agent.tasks, agent.threads, coordinatorThreadId, summary, agent.overview?.hubWorkItems]);
  const groupThreads = useMemo(
    () =>
      projectId === null
        ? []
        : collectGroupThreadSummaries({
            threads: sidebarThreads,
            groupProjectId: projectId,
            memberThreadIds,
            coordinatorThreadId,
          }),
    [sidebarThreads, projectId, memberThreadIds, coordinatorThreadId],
  );
  const contextDocuments = PROJECT_CONTEXT_PREVIEW_DOCUMENTS.filter(
    (document) => document.logicalPath !== "notes.md",
  );
  // Configured must not depend on the panel being open — the overview is only
  // loaded while open, so either feed decides it: the panel's own overview, or
  // the shared summaries store (fed by mutations, the config stream while the
  // panel is open, and debounced re-lists on automation events). A stale
  // unconfigured overview must not shadow a fresher configured summary.
  const configured =
    projectAgentOverviewConfigured(agent.overview) ||
    (projectId !== null && summariesByProjectId.get(projectId)?.configured === true);
  // The coordinator model line reads live state off the same sidebar thread
  // summary the thread list uses, so it reports "running" while a coordinator
  // turn is in flight instead of echoing the overview's slower goal value.
  const coordinatorThread = coordinatorThreadId
    ? (sidebarThreads.find((entry) => entry.id === coordinatorThreadId) ?? null)
    : null;
  const hubPaused = (agent.overview?.config ?? summary)?.pausedAt != null;
  const coordinatorStatus = (() => {
    if (!configured) {
      return "unconfigured";
    }
    return resolveGroupCoordinatorStatus({
      configured: true,
      hubPaused,
      goalStatus: agent.overview?.goal?.status ?? null,
      thread: coordinatorThread,
    });
  })();
  const coordinatorNeedsYou =
    coordinatorStatus !== "paused" && coordinatorThread
      ? groupThreadNeedsAttention(coordinatorThread)
      : false;
  const coordinatorStatusDot = !configured
    ? null
    : coordinatorNeedsYou
      ? GROUP_PANEL_STATUS_DOT.waiting
      : coordinatorStatus === "running"
        ? GROUP_PANEL_STATUS_DOT.working
        : coordinatorStatus === "paused"
          ? GROUP_PANEL_STATUS_DOT.paused
          : coordinatorStatus === "stopped"
            ? GROUP_PANEL_STATUS_DOT.stopped
            : GROUP_PANEL_STATUS_DOT.idle;
  const coordinatorModel =
    agent.overview?.config?.coordinatorModelSelection ?? defaultModelSelection;
  const coordinatorModelSummary = resolveThreadModelSummary(coordinatorModel, undefined, t);
  const coordinatorFastModeNotice = useThreadFastModeNotice(
    coordinatorModel?.provider === "claudeAgent" ? coordinatorThreadId : null,
  );
  const coordinatorDisplayName = resolveGroupCoordinatorDisplayName({
    coordinatorName: agent.overview?.config?.coordinatorName ?? null,
    threadTitle: coordinatorThread?.title ?? null,
    groupName: projectName,
    remoteName: projectId
      ? (allProjects.find((project) => project.id === projectId)?.remoteName ?? null)
      : null,
  });

  // Threads always shows: "what is running, what finished, what needs me" is
  // the first question the panel answers. The rows below it open one section.
  const [openSection, setOpenSection] = useState<GroupPanelSectionId | null>(null);
  const sectionsRegionId = useId();

  const pullRequestsByThreadId = useThreadPullRequests({
    // A closed (or unconfigured) panel registers zero queries — no work off-view.
    threads: open && configured ? groupThreads : EMPTY_SIDEBAR_THREADS,
    projectCwdById,
  });
  const automations = useAutomations();

  const taskByThreadId = useMemo(() => {
    const map = new Map<ThreadId, ProjectTask>();
    for (const task of agent.tasks) {
      if (task.assignedThreadId) map.set(task.assignedThreadId, task);
    }
    return map;
  }, [agent.tasks]);
  const indexArchivedThreadIds = useMemo(
    () => new Set(agent.threads.filter((entry) => entry.archived).map((entry) => entry.threadId)),
    [agent.threads],
  );
  const summaryNeedsYouThreadIds = projectId
    ? summariesByProjectId.get(projectId)?.needsYouThreadIds
    : undefined;
  const needsYouThreadIds = useMemo(
    () =>
      new Set(
        summaryNeedsYouThreadIds ??
          (agent.overview?.workers ?? [])
            .filter((worker) => worker.needsYou)
            .map((worker) => worker.threadId),
      ),
    [agent.overview?.workers, summaryNeedsYouThreadIds],
  );

  const threadRows = useMemo(
    () =>
      projectId === null
        ? EMPTY_GROUP_THREAD_ROWS
        : buildGroupThreadRows({
            threads: groupThreads,
            taskByThreadId,
            indexArchivedThreadIds,
            pullRequests: pullRequestsByThreadId,
            projectNameById,
            groupProjectId: projectId,
            groupProjectName: projectName,
            needsYouThreadIds,
          }),
    [
      projectId,
      groupThreads,
      taskByThreadId,
      indexArchivedThreadIds,
      pullRequestsByThreadId,
      projectNameById,
      projectName,
      needsYouThreadIds,
    ],
  );
  const threadSections = useMemo(() => partitionGroupThreadRows(threadRows), [threadRows]);
  const pullRequestRows = useMemo(
    () =>
      projectId === null
        ? EMPTY_GROUP_PULL_REQUEST_ROWS
        : collectGroupPullRequestRows({
            threads: groupThreads,
            pullRequests: pullRequestsByThreadId,
            projectNameById,
            groupProjectId: projectId,
            groupProjectName: projectName,
          }),
    [groupThreads, pullRequestsByThreadId, projectNameById, projectId, projectName],
  );
  const scopedAutomations = useMemo(
    () =>
      projectId === null
        ? EMPTY_AUTOMATION_DEFINITIONS
        : collectGroupAutomations({
            definitions: automations.data.definitions,
            groupProjectId: projectId,
            memberThreadIds,
          }),
    [automations.data.definitions, projectId, memberThreadIds],
  );
  const sectionCounts: Record<GroupPanelSectionId, number> = {
    "pull-requests": pullRequestRows.length,
    automations: scopedAutomations.length,
  };
  const focusSummary = sanitizeProjectDigestSummary(agent.overview?.digest?.summary ?? null);
  const focusUpdating =
    agent.overview?.digest?.generationState === "pending" ||
    agent.overview?.digest?.generationState === "running";

  const openCoordinatorThread = () => {
    if (coordinatorThreadId) {
      onOpenCoordinator(coordinatorThreadId);
    }
  };

  const content = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 px-3 pb-0.5 pt-1">
        <div className="min-w-0 truncate" title={projectName}>
          <EnvironmentPanelTitle>{projectName}</EnvironmentPanelTitle>
        </div>
        <div className="flex items-center gap-0.5">
          {configured ? (
            <>
              {!hubPaused && agent.overview?.goal?.status === "active" ? (
                <IconButton
                  type="button"
                  label={t("chat:pauseGoal")}
                  onClick={() => void agent.pauseGoal()}
                >
                  <PauseIcon className="size-3.5" />
                </IconButton>
              ) : null}
              {!hubPaused && agent.overview?.goal?.status === "paused" ? (
                <IconButton
                  type="button"
                  label={t("chat:resumeGoal")}
                  onClick={() => void agent.resumeGoal()}
                >
                  <PlayIcon className="size-3.5" />
                </IconButton>
              ) : null}
              <IconButton
                type="button"
                label={t("workspace:hubSettings")}
                tooltip={t("workspace:hubSettings")}
                onClick={() => setAgentDialogOpen(true)}
              >
                <SettingsIcon className="size-3.5" />
              </IconButton>
            </>
          ) : null}
          <IconButton
            type="button"
            label={t("workspace:closeHubPanel")}
            tooltip={t("common:app_close")}
            onClick={onClose}
          >
            <XIcon className="size-3.5" />
          </IconButton>
        </div>
      </div>

      {configured ? (
        <div className="flex px-3 pb-2">
          <SettingsSegmentedControl
            value={tab}
            onValueChange={setTab}
            options={[
              { value: "activity", label: t("workspace:hubActivity") },
              { value: "context", label: t("workspace:hubContext") },
            ]}
            ariaLabel={projectName}
          />
        </div>
      ) : null}
      {hubPaused ? (
        <p role="status" className="px-3 pb-2 text-ui-sm text-muted-foreground">
          {t("workspace:hubPausedHint")}
        </p>
      ) : null}
      {agent.error ? (
        <p className="px-3 text-ui-sm text-destructive" role="alert">
          {agent.error}{" "}
          <Button size="sm" variant="ghost" onClick={() => void agent.load()}>
            {t("workspace:hubRetry")}
          </Button>
        </p>
      ) : null}

      {/* Apple-style inset groups: soft tiles float on the panel and spacing, not
          rules, separates them. The header stays pinned; everything else scrolls. */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pb-2 pt-1">
        {configured && tab === "context" && projectId ? (
          <section aria-label={t("workspace:hubContext")} className="flex flex-col gap-3">
            <div className={GROUP_PANEL_TILE_CLASS_NAME}>
              {onOpenLibrary ? (
                <EnvironmentRow
                  icon={<FolderOpenIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} />}
                  label={t("workspace:hubLibrary")}
                  onClick={onOpenLibrary}
                />
              ) : null}
              <EnvironmentRow
                icon={<PageTextIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} />}
                label={t("workspace:hubMemory")}
                onClick={() => {
                  setContextSettings("memory");
                  setAgentDialogOpen(true);
                }}
              />
              <EnvironmentRow
                icon={<FolderOpenIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} />}
                label={t("workspace:linkedRepositories")}
                onClick={() => {
                  setContextSettings("environment");
                  setAgentDialogOpen(true);
                }}
                trailing={agent.overview?.linkedProjectIds.length}
              />
            </div>
            <div className={GROUP_PANEL_TILE_CLASS_NAME}>
              <div className="flex flex-col gap-0.5 pb-1">
                {contextDocuments.map((document) => (
                  <ProjectContextFile
                    key={document.logicalPath}
                    label={document.label}
                    logicalPath={document.logicalPath}
                    editable={document.editable}
                    enabled={open && tab === "context"}
                    projectId={projectId}
                    agent={agent}
                  />
                ))}
              </div>
            </div>
          </section>
        ) : !agent.overview && !configured ? (
          <p role="status" className="px-2 text-ui-sm text-muted-foreground">
            {agent.error ? null : t("workspace:loadingHub")}
          </p>
        ) : (
          <>
            {configured ? (
              <div className={GROUP_PANEL_TILE_CLASS_NAME}>
                <EnvironmentRow
                  icon={
                    coordinatorModelSummary ? (
                      <ProviderIcon
                        provider={coordinatorModelSummary.provider}
                        className={ENVIRONMENT_ROW_ICON_CLASS_NAME}
                      />
                    ) : (
                      <BotIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />
                    )
                  }
                  label={t("workspace:coordinator")}
                  aria-label={t("workspace:open", { value0: coordinatorDisplayName })}
                  title={coordinatorDisplayName}
                  onClick={openCoordinatorThread}
                  trailing={
                    <>
                      {coordinatorModelSummary ? (
                        <span className="max-w-36 truncate text-ui-sm text-muted-foreground">
                          {formatThreadModelSummaryLabel(coordinatorModelSummary)}
                        </span>
                      ) : null}
                      {coordinatorModelSummary?.fastMode ? (
                        <FastModeBadgeIcon
                          notice={coordinatorFastModeNotice}
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                      ) : null}
                      {coordinatorStatusDot ? (
                        <span
                          className="flex size-3 shrink-0 items-center justify-center"
                          aria-hidden
                        >
                          <span
                            className={cn(
                              "block size-1.5 rounded-full",
                              coordinatorStatusDot.dotClassName,
                              coordinatorStatusDot.pulse && "animate-pulse",
                            )}
                            title={t(coordinatorStatusDot.labelKey)}
                          />
                        </span>
                      ) : null}
                    </>
                  }
                />
                {/* The coordinator's digest reads as its status line, not a card of its own. */}
                {focusSummary ? (
                  <p className="px-2 pb-1.5 text-ui-sm leading-relaxed text-muted-foreground">
                    {focusSummary}
                  </p>
                ) : focusUpdating ? (
                  <p className="px-2 pb-1.5 text-ui-xs text-muted-foreground">
                    {t("workspace:updating")}
                  </p>
                ) : null}
                {digestFocus.length > 0 ? (
                  <ul className="flex flex-col gap-1 px-2 pb-1.5">
                    {digestFocus.map((item) => (
                      <li key={item.id} className="flex gap-2 text-ui-sm leading-snug">
                        <span
                          className="mt-1.5 size-1 shrink-0 rounded-full bg-foreground/40"
                          aria-hidden
                        />
                        <ProjectFocusLink row={item} onOpenThread={onOpenThread} />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : (
              <div className={GROUP_PANEL_TILE_CLASS_NAME}>
                <EnvironmentRow
                  icon={<BotIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />}
                  label={t("workspace:setUpCoordinator")}
                  onClick={() => setAgentDialogOpen(true)}
                />
              </div>
            )}

            {configured && projectId !== null ? (
              <>
                {agent.overview?.blockers.map((blocker) => (
                  <p key={blocker.taskId} className="px-2 text-ui-sm text-destructive">
                    {t("workspace:blocked")} {blocker.title} — {blocker.reason}
                  </p>
                ))}

                {queuedWorkItems.length > 0 ? (
                  <section aria-label={t("workspace:queuedWork")} className="space-y-2 px-2">
                    <p className="text-ui-sm font-medium text-muted-foreground">
                      {t("workspace:queuedWork2")}
                      {queuedWorkItems.length})
                    </p>
                    <HubWorkItemCards items={queuedWorkItems} onOpenThread={onOpenThread} />
                  </section>
                ) : null}

                <GroupThreadsSection
                  sections={threadSections}
                  agent={agent}
                  onOpenThread={onOpenThread}
                  onOpenFullThread={onOpenFullThread}
                  onOpenThreadSplit={onOpenThreadSplit}
                />

                <div className={GROUP_PANEL_TILE_CLASS_NAME}>
                  {GROUP_PANEL_SECTIONS.map((section) => {
                    const isOpen = openSection === section.id;
                    const regionId = `${sectionsRegionId}-${section.id}`;
                    const count = sectionCounts[section.id];
                    return (
                      <div key={section.id} className="flex flex-col">
                        <EnvironmentRow
                          icon={
                            <section.icon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />
                          }
                          label={section.label}
                          aria-expanded={isOpen}
                          aria-controls={regionId}
                          onClick={() => setOpenSection(isOpen ? null : section.id)}
                          trailing={
                            <>
                              {count > 0 ? (
                                <span className="text-ui-sm text-muted-foreground">{count}</span>
                              ) : null}
                              <DisclosureChevron
                                open={isOpen}
                                className="size-3 shrink-0 text-muted-foreground opacity-60"
                              />
                            </>
                          }
                        />
                        <DisclosureRegion open={isOpen} contentClassName="pb-1 pt-0.5">
                          <div id={regionId} role="region" aria-label={section.label}>
                            {section.id === "pull-requests" ? (
                              <GroupPullRequestsSection
                                rows={pullRequestRows}
                                onOpenThread={onOpenThread}
                              />
                            ) : null}
                            {section.id === "automations" ? (
                              <GroupAutomationsSection
                                definitions={scopedAutomations}
                                automations={automations}
                                onOpenAutomation={onOpenAutomation}
                              />
                            ) : null}
                          </div>
                        </DisclosureRegion>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <p className="px-2 py-1 text-ui text-muted-foreground">
                {t("workspace:threadsContextAndMemoryForTheHubLiveIn")}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );

  return (
    <>
      <SidePanelOverlay open={open} variant={variant} cardClassName="max-h-full w-72">
        {content}
      </SidePanelOverlay>
      {projectId !== null ? (
        <GroupSettingsDialog
          key={projectId}
          open={agentDialogOpen}
          mode={configured ? "edit" : "onboarding"}
          projectId={projectId}
          projectName={projectName}
          workspacePath={workspacePath}
          defaultModelSelection={defaultModelSelection}
          initialSection={contextSettings ?? settingsInitialSection}
          importedInstructions={importedInstructions}
          onOpenChange={setAgentDialogOpen}
          onSaved={(overview) => {
            if (configured) return;
            const coordinatorThreadId = overview.config?.coordinatorThreadId;
            if (coordinatorThreadId) onOpenCoordinator(coordinatorThreadId);
          }}
        />
      ) : null}
    </>
  );
}

// A soft grouped tile (Apple inset-group style): rows sit on a faint fill with
// no rules between them; hovering a row deepens the same fill.
const GROUP_PANEL_TILE_CLASS_NAME = cn(
  "flex flex-col rounded-xl p-1",
  SOFT_SURFACE_FILL_CLASS_NAME,
);

const CONTEXT_TEXTAREA_CLASS_NAME =
  "relative inline-flex w-full rounded-lg border border-[color:var(--color-border-light)] bg-transparent text-ui text-foreground transition-colors has-focus-visible:border-[color:var(--color-border-heavy)] [&_[data-slot=textarea]]:px-3 [&_[data-slot=textarea]]:py-2";

function ProjectFocusLink({
  row,
  onOpenThread,
}: {
  row: ProjectFocusRow;
  onOpenThread: (threadId: ThreadId) => void;
}) {
  const title = row.threadId ? (
    <button
      type="button"
      className="text-left font-medium text-foreground underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground/60"
      onClick={() => onOpenThread(row.threadId!)}
    >
      {row.title}
    </button>
  ) : (
    <span className="font-medium text-foreground">{row.title}</span>
  );
  return (
    <p className="min-w-0 text-ui leading-snug text-muted-foreground">
      {title}
      {row.detail ? <> — {row.detail}</> : null}
    </p>
  );
}

function ProjectContextFile({
  label,
  logicalPath,
  editable,
  enabled,
  projectId,
  agent,
}: {
  label: string;
  logicalPath: string;
  editable: boolean;
  enabled: boolean;
  projectId: ProjectId | null;
  agent: ReturnType<typeof useProjectAgent>;
}) {
  const { t } = useTranslation();

  const [body, setBody] = useState("");
  const [revision, setRevision] = useState(0);
  const [conflict, setConflict] = useState<string | null>(null);
  const generationRef = useRef(0);
  const debounceRef = useRef<number | null>(null);
  const revisionRef = useRef(0);
  const focusedRef = useRef(false);
  // Saves run one at a time per document: two overlapping writes with the same
  // expectedRevision would produce a false conflict. `lastRequested` is what the
  // latest input holds — a newer change supersedes an in-flight save.
  const saveQueueRef = useRef<Promise<void>>(SETTLED_SAVE_QUEUE);
  const lastRequestedRef = useRef<string | null>(null);
  const lastSavedRef = useRef<string | null>(null);
  const readDocument = agent.readDocument;

  useEffect(() => {
    revisionRef.current = revision;
  }, [revision]);

  useEffect(() => {
    if (!enabled || !projectId) return;
    const generation = ++generationRef.current;
    void (async () => {
      try {
        const read = await readDocument(logicalPath);
        if (generationRef.current !== generation || !read) return;
        if (!focusedRef.current) {
          setBody(read.document.content);
        }
        revisionRef.current = read.document.revision;
        setRevision(read.document.revision);
        lastRequestedRef.current = read.document.content;
        lastSavedRef.current = read.document.content;
        setConflict(
          read.head.conflictPending
            ? "This file changed outside Synara. Keep typing to overwrite, or reopen the panel."
            : null,
        );
      } catch (cause) {
        if (generationRef.current !== generation) return;
        setConflict(cause instanceof Error ? cause.message : "Failed to load this file.");
      }
    })();
  }, [readDocument, enabled, logicalPath, projectId]);

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    };
  }, []);

  const save = (content: string) => {
    lastRequestedRef.current = content;
    if (lastSavedRef.current === content) return;
    saveQueueRef.current = saveQueueRef.current.then(async () => {
      // A newer keystroke superseded this save while an earlier write was in flight.
      const pending = lastRequestedRef.current;
      if (pending === null || pending === lastSavedRef.current) return;
      try {
        const saved = await agent.writeDocument({
          logicalPath,
          content: pending,
          expectedRevision: revisionRef.current,
        });
        revisionRef.current = saved.revision;
        setRevision(saved.revision);
        lastSavedRef.current = pending;
        setConflict(null);
      } catch (cause) {
        setConflict(cause instanceof Error ? cause.message : "Could not save this file.");
      }
    });
  };

  return (
    <div className="px-2 pb-1">
      <p className="mb-1 mt-2 text-ui-sm font-medium">{label}</p>
      {conflict ? (
        <p className="pb-1 text-ui-sm text-destructive" role="alert">
          {conflict}
        </p>
      ) : null}
      {editable ? (
        <Textarea
          unstyled
          className={CONTEXT_TEXTAREA_CLASS_NAME}
          value={body}
          aria-label={label}
          disabled={revision === 0}
          placeholder={t("workspace:instructionsEveryThreadInThisHubFollows")}
          onFocus={() => {
            focusedRef.current = true;
          }}
          onBlur={() => {
            focusedRef.current = false;
            if (debounceRef.current !== null) {
              window.clearTimeout(debounceRef.current);
              debounceRef.current = null;
            }
            save(body);
          }}
          onChange={(event) => {
            const next = event.target.value;
            setBody(next);
            if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
            debounceRef.current = window.setTimeout(() => {
              debounceRef.current = null;
              save(next);
            }, 500);
          }}
        />
      ) : body.trim().length > 0 ? (
        <ChatMarkdown
          text={body}
          cwd={undefined}
          isStreaming={false}
          className={cn(ENVIRONMENT_PANEL_RECAP_MARKDOWN_CLASS_NAME, "pull-request-prose")}
        />
      ) : (
        <p className="text-ui text-muted-foreground">{t("workspace:nothingHereYet")}</p>
      )}
    </div>
  );
}
