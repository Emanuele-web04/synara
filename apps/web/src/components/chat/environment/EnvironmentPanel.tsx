import { SidePanelOverlay } from "~/components/chat/SidePanelOverlay";
import type {
  AutomationDefinition,
  EditorId,
  MessageId,
  PinnedMessage,
  ProjectId,
  ProjectScript,
  ProviderKind,
  ResolvedKeybindingsConfig,
  ThreadId,
} from "@synara/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { lazy, type ReactNode } from "react";

import { useAppSettings } from "~/appSettings";
import { SETTINGS_TARGETS } from "~/settingsNavigation";
import BranchToolbar, { type BranchToolbarProps } from "~/components/BranchToolbar";
import ChatMarkdown from "~/components/ChatMarkdown";
import GitActionsControl from "~/components/GitActionsControl";
import { DiffStat } from "~/components/ui/diff-stat";
import { IconButton } from "~/components/ui/icon-button";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { basenameOfPath } from "~/file-icons";
import type { RepoDiffTotals } from "~/hooks/useRepoDiffTotals";
import { shortcutLabelForCommand } from "~/keybindings";
import {
  ChangesIcon,
  ExternalLinkIcon,
  FolderIcon,
  GitCommitIcon,
  GitHubIcon,
  SettingsIcon,
} from "~/lib/icons";
import { readNativeApi } from "~/nativeApi";
import { revealFolderInShell } from "~/lib/revealFolder";
import { deleteActiveThreadFromClient } from "~/lib/activeThreadDelete";
import { gitRemoveWorktreeMutationOptions } from "~/lib/gitReactQuery";
import { waitForSidechatCreator } from "~/lib/sidechatCreatorRegistry";
import { useComposerDraftStore } from "~/composerDraftStore";
import { showConfirmDialogFallback } from "~/confirmDialogFallback";
import { usePinnedThreadsStore } from "~/pinnedThreadsStore";
import { useSplitViewStore } from "~/splitViewStore";
import { useTerminalStateStore } from "~/terminalStateStore";
import { useTemporaryThreadStore } from "~/temporaryThreadStore";
import { useRightDockStore } from "~/rightDockStore";

import { EnvironmentEditorSection } from "./EnvironmentEditorSection";
import { EnvironmentActionsSection } from "./EnvironmentActionsSection";
import type { NewProjectScriptInput } from "../ProjectActionDialog";
import {
  EnvironmentAutomationsSection,
  type EnvironmentAutomationPanelItem,
} from "./EnvironmentAutomationsSection";
import { EnvironmentUsageSection } from "./EnvironmentUsageSection";
import { EnvironmentLocalServersSection } from "./EnvironmentLocalServersSection";
import { MountOnFirstOpen } from "~/components/MountOnFirstOpen";
import { EnvironmentStudioOutputsSection } from "./EnvironmentStudioOutputsSection";
import {
  EnvironmentSidechatsSection,
  type EnvironmentSidechatPanelItem,
} from "./EnvironmentSidechatsSection";
import { EnvironmentNotesSection } from "./EnvironmentNotesSection";
import { EnvironmentBackgroundTasksSection } from "./EnvironmentBackgroundTasksSection";
import { EnvironmentDelegatedThreadsSection } from "./EnvironmentDelegatedThreadsSection";
import { EnvironmentSubagentsSection } from "./EnvironmentSubagentsSection";
import { useThreadBackgroundTasks } from "../useThreadBackgroundTasks";
import type { EnvironmentSubagentRoster } from "./EnvironmentSubagentsSection.logic";
import { EnvironmentPinnedSection } from "./EnvironmentPinnedSection";
import { EnvironmentProjectInstructionsSection } from "./EnvironmentProjectInstructionsSection";
import { ENVIRONMENT_PANEL_RECAP_MARKDOWN_CLASS_NAME } from "./environmentPanelStyles";
import { shouldShowGroupFolderRow } from "./EnvironmentPanel.logic";
import {
  ENVIRONMENT_ROW_ICON_CLASS_NAME,
  EnvironmentCollapsibleSection,
  EnvironmentLabeledSection,
  EnvironmentPanelTitle,
  EnvironmentRow,
  EnvironmentSectionDivider,
} from "./EnvironmentRow";
import { useTranslation } from "~/i18n";
import type { RateLimitStatus } from "~/lib/rateLimitStatus";

const EnvironmentPullRequestSection = lazy(() =>
  import("./EnvironmentPullRequestSection").then((module) => ({
    default: module.EnvironmentPullRequestSection,
  })),
);

export const ENVIRONMENT_DOCKED_MIN_COLUMN_WIDTH_PX = 860;

export const ENVIRONMENT_DOCKED_CONTENT_INSET_PX = 312;

export interface EnvironmentPanelProps {
  activeProviderInstanceId?: string | undefined;
  rateLimitStatus?: RateLimitStatus | null;
  checkpointBaselineUnavailable?: boolean;
  open: boolean;
  variant: "docked" | "floating";
  gitCwd: string | null;
  openInTarget: string | null;
  githubRepository?: {
    readonly nameWithOwner: string;
    readonly url: string;
  } | null;
  githubRepositories?: ReadonlyArray<{ readonly nameWithOwner: string }>;
  isGitRepo: boolean;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  activeThreadId: ThreadId | null;
  activeProvider: ProviderKind;
  isGroupChat: boolean;
  groupFolderPath?: string | null;
  showGitActions: boolean;
  diffOpen: boolean;
  threadAutomations: readonly EnvironmentAutomationPanelItem[];
  sidechats: readonly EnvironmentSidechatPanelItem[] | null;
  subagentRoster?: EnvironmentSubagentRoster | null;
  diffDisabledReason?: string | null;
  diffTotals: RepoDiffTotals;
  branchToolbar: Omit<BranchToolbarProps, "variant"> | null;
  recap?: {
    readonly text: string | null;
    readonly status: "idle" | "pending" | "error";
    readonly updatedAt: string | null;
  } | null;
  railBottom?: ReactNode;
  pinnedMessages: readonly PinnedMessage[];
  pinnedMessageTextById: ReadonlyMap<MessageId, string>;
  notes: string;
  activeProjectId: ProjectId | null;
  projectInstructions: string;
  canCopyProjectInstructionsToNotes: boolean;
  onProjectInstructionsChange: (projectId: ProjectId, instructions: string) => void;
  onCopyProjectInstructionsToNotes: () => void;
  projectActions?: {
    readonly scripts: readonly ProjectScript[];
    readonly onRunScript: (script: ProjectScript) => void;
    readonly onAddScript: (input: NewProjectScriptInput) => Promise<void> | void;
    readonly onUpdateScript: (
      scriptId: string,
      input: NewProjectScriptInput,
    ) => Promise<void> | void;
    readonly onDeleteScript: (scriptId: string) => Promise<void> | void;
  };
  onToggleDiff: () => void;
  onOpenGitHistory: () => void;
  onOpenAutomation: (definition: AutomationDefinition) => void;
  onOpenGithubRepository?: (url: string) => void;
  onOpenThread?: ((threadId: ThreadId) => void) | undefined;
  onJumpToPinnedMessage: (messageId: MessageId) => void;
  onTogglePinnedMessageDone: (messageId: MessageId) => void;
  onUnpinMessage: (messageId: MessageId) => void;
  onRenamePinnedMessage: (messageId: MessageId, label: string | null) => void;
  onNotesChange: (threadId: ThreadId, notes: string) => Promise<void>;
  onOpenEditorView?: (() => void) | null;
  onClose: () => void;
  onRegisterCommitAndPushTrigger?: (trigger: (() => void) | null) => void;
}

function EnvironmentRecapSection({
  recap,
  markdownCwd,
}: {
  recap: NonNullable<EnvironmentPanelProps["recap"]>;
  markdownCwd: string | undefined;
}) {
  const { t } = useTranslation();

  return (
    <EnvironmentCollapsibleSection label={t("chat:recap_label")}>
      <div className="flex flex-col gap-1.5 pb-1.5">
        {recap.text ? (
          <div className="px-2">
            <ChatMarkdown
              text={recap.text}
              cwd={markdownCwd}
              isStreaming={false}
              className={ENVIRONMENT_PANEL_RECAP_MARKDOWN_CLASS_NAME}
            />
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 px-2" aria-hidden>
            <div className="h-2.5 w-full rounded bg-[var(--color-background-button-secondary-hover)]/45 motion-safe:animate-pulse" />
            <div className="h-2.5 w-4/5 rounded bg-[var(--color-background-button-secondary-hover)]/35 motion-safe:animate-pulse" />
          </div>
        )}
      </div>
    </EnvironmentCollapsibleSection>
  );
}

export function EnvironmentPanel({
  open,
  variant,
  gitCwd,
  openInTarget,
  githubRepository: githubRepositoryProp,
  githubRepositories: githubRepositoriesProp,
  isGitRepo,
  keybindings,
  availableEditors,
  activeThreadId,
  activeProvider,
  activeProviderInstanceId,
  rateLimitStatus,
  checkpointBaselineUnavailable,
  isGroupChat,
  groupFolderPath: groupFolderPathProp,
  showGitActions,
  diffOpen,
  threadAutomations,
  sidechats,
  subagentRoster: subagentRosterProp,
  diffDisabledReason: diffDisabledReasonProp,
  diffTotals,
  branchToolbar,
  recap: recapProp,
  pinnedMessages,
  pinnedMessageTextById,
  notes,
  activeProjectId,
  projectInstructions,
  canCopyProjectInstructionsToNotes,
  onProjectInstructionsChange,
  onCopyProjectInstructionsToNotes,
  projectActions,
  onToggleDiff,
  onOpenGitHistory,
  onOpenAutomation,
  onOpenGithubRepository,
  onOpenThread,
  onJumpToPinnedMessage,
  onTogglePinnedMessageDone,
  onUnpinMessage,
  onRenamePinnedMessage,
  onNotesChange,
  onOpenEditorView: onOpenEditorViewProp,
  onClose,
  onRegisterCommitAndPushTrigger,
  railBottom,
}: EnvironmentPanelProps) {
  const { t } = useTranslation();

  const githubRepository = githubRepositoryProp ?? null;
  const githubRepositories = githubRepositoriesProp ?? [];
  const groupFolderPath = groupFolderPathProp ?? null;
  const diffDisabledReason = diffDisabledReasonProp ?? null;
  const recap = recapProp ?? null;
  const subagentRoster = subagentRosterProp ?? null;
  const onOpenEditorView = onOpenEditorViewProp ?? null;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const removeWorktreeMutation = useMutation(gitRemoveWorktreeMutationOptions({ queryClient }));
  const { settings } = useAppSettings();
  const openRightDockPane = useRightDockStore((store) => store.openPane);
  const backgroundTasks = useThreadBackgroundTasks(open ? activeThreadId : null);
  const { additions, deletions, hasChanges } = diffTotals;

  const changesDisabled = diffDisabledReason !== null && !diffOpen;
  const gitHistoryShortcutLabel = shortcutLabelForCommand(keybindings, "git.history");
  const showRecap = Boolean(recap?.text) || recap?.status === "pending";
  const markdownCwd = openInTarget ?? gitCwd ?? undefined;
  const showGroupFolderRow = shouldShowGroupFolderRow({
    isGroupChat,
    groupFolderPath,
    nativeShellAvailable: isElectron,
  });

  const content = (
    <div className="flex flex-col gap-0.5 p-1.5">
      {threadAutomations.length > 0 ? (
        <>
          <EnvironmentAutomationsSection
            automations={threadAutomations}
            onOpenAutomation={(definition) => {
              onOpenAutomation(definition);
              onClose();
            }}
          />
          <EnvironmentSectionDivider />
        </>
      ) : null}

      <div className="flex items-center justify-between gap-2 px-2 pb-0.5 pt-0.5">
        <EnvironmentPanelTitle>{t("chat:general_environmentPanel")}</EnvironmentPanelTitle>
        {/* icon-xs insets the gear ~7/5px; the negative margin lines its right edge up with the row chevrons. */}
        <IconButton
          label={t("chat:panel_sections")}
          tooltip={t("chat:panel_sections")}
          className="-mr-[7px] sm:-mr-[5px]"
          onClick={() =>
            void navigate({
              to: "/settings",
              search: { section: "layout", target: SETTINGS_TARGETS.environmentPanel },
            })
          }
        >
          <SettingsIcon className="size-3.5" />
        </IconButton>
      </div>

      {showGroupFolderRow && groupFolderPath ? (
        <EnvironmentRow
          icon={<FolderIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />}
          label={
            <span className="truncate" title={groupFolderPath}>
              {basenameOfPath(groupFolderPath) || groupFolderPath}
            </span>
          }
          trailing={<ExternalLinkIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />}
          onClick={() => {
            revealFolderInShell({ path: groupFolderPath, onRevealed: onClose });
          }}
        />
      ) : null}

      {isGitRepo ? (
        <>
          <EnvironmentRow
            icon={<ChangesIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />}
            label={
              <span className="flex flex-col">
                <span>{t("git:panel_changes")}</span>
                {checkpointBaselineUnavailable ? (
                  <span className="whitespace-normal text-ui-xs text-muted-foreground">
                    {t("chat:checkpointBaselineUnavailable")}
                  </span>
                ) : null}
              </span>
            }
            trailing={hasChanges ? <DiffStat insertions={additions} deletions={deletions} /> : null}
            disabled={changesDisabled}
            onClick={() => {
              onToggleDiff();
              onClose();
            }}
          />
          <EnvironmentRow
            icon={<GitCommitIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />}
            label={<span className="truncate">{t("git:historyTabHistory")}</span>}
            trailing={
              gitHistoryShortcutLabel ? (
                <span className="shrink-0 text-ui-xs font-medium tracking-wide text-muted-foreground">
                  {gitHistoryShortcutLabel}
                </span>
              ) : null
            }
            onClick={() => {
              onOpenGitHistory();
              onClose();
            }}
          />
        </>
      ) : null}

      {isGitRepo && branchToolbar ? <BranchToolbar {...branchToolbar} variant="panel" /> : null}

      {showGitActions ? (
        <GitActionsControl
          gitCwd={gitCwd}
          activeThreadId={activeThreadId}
          variant="panel"
          onRegisterCommitAndPushTrigger={onRegisterCommitAndPushTrigger}
        />
      ) : null}

      {settings.showEnvironmentActions && projectActions ? (
        <EnvironmentActionsSection
          scripts={projectActions.scripts}
          keybindings={keybindings}
          onRunScript={projectActions.onRunScript}
          onAddScript={projectActions.onAddScript}
          onUpdateScript={projectActions.onUpdateScript}
          onDeleteScript={projectActions.onDeleteScript}
        />
      ) : null}

      <EnvironmentLocalServersSection enabled={open} />

      {sidechats && activeThreadId ? (
        <EnvironmentSidechatsSection
          sidechats={sidechats}
          onCreate={() => {
            void waitForSidechatCreator(activeThreadId)
              .then((createSidechat) => {
                if (!createSidechat) {
                  toastManager.add({
                    type: "warning",
                    title: t("chat:sideChatIsUnavailable"),
                    description: t("chat:openAServerBackedMainThreadBeforeStartingA2"),
                  });
                  return;
                }
                return createSidechat();
              })
              .catch((error) => {
                toastManager.add({
                  type: "error",
                  title: t("chat:couldNotStartSideChat2"),
                  description:
                    error instanceof Error
                      ? error.message
                      : t("chat:anErrorOccurredWhileCreatingTheSideChat"),
                });
              });
          }}
          onOpen={(sidechatThreadId) => {
            openRightDockPane(activeThreadId, {
              kind: "sidechat",
              threadId: sidechatThreadId,
            });
            onClose();
          }}
          onDelete={(sidechat) => {
            void (async () => {
              if (settings.confirmThreadDelete) {
                const confirmationMessage = [
                  `Delete side chat "${sidechat.title}"?`,
                  "This permanently clears conversation history for this side chat and its subagents.",
                ].join("\n");
                const api = readNativeApi();
                const confirmed = api
                  ? await api.dialogs.confirm(confirmationMessage)
                  : await showConfirmDialogFallback(confirmationMessage);
                if (!confirmed) return;
              }
              await deleteActiveThreadFromClient({
                threadId: sidechat.id,
                includeSubagentDescendants: true,
                onDeleted: ({ thread }) => {
                  usePinnedThreadsStore.getState().unpinThread(thread.id);
                  const drafts = useComposerDraftStore.getState();
                  drafts.clearDraftThread(thread.id);
                  drafts.clearProjectDraftThreadById(thread.projectId, thread.id);
                  useTerminalStateStore.getState().clearTerminalState(thread.id);
                  useSplitViewStore.getState().removeThreadFromSplitViews(thread.id);
                  useTemporaryThreadStore.getState().clearTemporaryThread(thread.id);
                },
                removeWorktree: (worktree) => removeWorktreeMutation.mutateAsync(worktree),
              });
            })().catch((error) => {
              toastManager.add({
                type: "error",
                title: t("chat:couldNotDeleteSideChat"),
                description:
                  error instanceof Error
                    ? error.message
                    : t("chat:anErrorOccurredWhileDeletingTheSideChat"),
              });
            });
          }}
        />
      ) : null}

      {open && activeThreadId && onOpenThread ? (
        <EnvironmentDelegatedThreadsSection
          creatorThreadId={activeThreadId}
          onOpenThread={(threadId) => {
            onOpenThread(threadId);
            onClose();
          }}
        />
      ) : null}

      {activeThreadId ? (
        <EnvironmentBackgroundTasksSection
          tasks={backgroundTasks}
          onOpenList={() => {
            openRightDockPane(activeThreadId, { kind: "backgroundTasks" });
            onClose();
          }}
        />
      ) : null}

      {settings.showEnvironmentSubagents && subagentRoster && activeThreadId ? (
        <EnvironmentSubagentsSection
          roster={subagentRoster}
          onOpenList={() => {
            openRightDockPane(activeThreadId, { kind: "subagents" });
            onClose();
          }}
        />
      ) : null}

      {settings.showEnvironmentUsage || rateLimitStatus ? (
        <EnvironmentUsageSection
          provider={activeProvider}
          activeInstanceId={activeProviderInstanceId}
          rateLimitStatus={rateLimitStatus}
        />
      ) : null}

      {settings.showEnvironmentRepository && githubRepository && onOpenGithubRepository ? (
        <EnvironmentLabeledSection label={t("git:general_repository")}>
          <EnvironmentRow
            icon={<GitHubIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />}
            label={<span className="truncate">{githubRepository.nameWithOwner}</span>}
            trailing={<ExternalLinkIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />}
            onClick={() => {
              onOpenGithubRepository(githubRepository.url);
              onClose();
            }}
          />
        </EnvironmentLabeledSection>
      ) : null}

      {settings.showEnvironmentPullRequest && isGitRepo && onOpenGithubRepository ? (
        <MountOnFirstOpen open={open}>
          <EnvironmentPullRequestSection
            gitCwd={gitCwd}
            enabled={open}
            activeThreadId={activeThreadId}
            projectId={activeProjectId}
            configuredRepositories={githubRepositories}
            showDiffColors={settings.showPullRequestDiffColors}
            onOpenUrl={onOpenGithubRepository}
            onClose={onClose}
          />
        </MountOnFirstOpen>
      ) : null}

      {isGroupChat && activeThreadId ? (
        <EnvironmentStudioOutputsSection threadId={activeThreadId} enabled={open} />
      ) : null}

      {settings.showEnvironmentEditor ? (
        <EnvironmentEditorSection
          keybindings={keybindings}
          availableEditors={availableEditors}
          openInTarget={openInTarget}
          {...(onOpenEditorView
            ? {
                onOpenEditorView: () => {
                  onOpenEditorView();
                  onClose();
                },
              }
            : {})}
        />
      ) : null}

      {settings.showEnvironmentRecap && showRecap && recap ? (
        <>
          <EnvironmentSectionDivider />
          <EnvironmentRecapSection recap={recap} markdownCwd={markdownCwd} />
        </>
      ) : null}

      {settings.showEnvironmentPinned && pinnedMessages.length > 0 ? (
        <>
          <EnvironmentSectionDivider />
          <EnvironmentPinnedSection
            pins={pinnedMessages}
            messageTextById={pinnedMessageTextById}
            onJump={onJumpToPinnedMessage}
            onToggleDone={onTogglePinnedMessageDone}
            onUnpin={onUnpinMessage}
            onRename={onRenamePinnedMessage}
          />
        </>
      ) : null}

      {settings.showEnvironmentInstructions && activeProjectId ? (
        <>
          <EnvironmentSectionDivider />
          <EnvironmentProjectInstructionsSection
            key={activeProjectId}
            projectId={activeProjectId}
            instructions={projectInstructions}
            threadNotes={notes}
            canCopyToThreadNotes={canCopyProjectInstructionsToNotes}
            onInstructionsChange={onProjectInstructionsChange}
            onCopyToThreadNotes={onCopyProjectInstructionsToNotes}
          />
        </>
      ) : null}

      {settings.showEnvironmentNotepad && activeThreadId ? (
        <>
          <EnvironmentSectionDivider />
          <EnvironmentNotesSection
            key={activeThreadId}
            threadId={activeThreadId}
            notes={notes}
            onChange={onNotesChange}
          />
        </>
      ) : null}
    </div>
  );

  return (
    <SidePanelOverlay
      open={open}
      variant={variant}
      className="items-end gap-3 overflow-y-auto"
      cardClassName="max-h-full w-72"
      trailing={railBottom}
    >
      <div className="min-h-0 overflow-y-auto">{content}</div>
    </SidePanelOverlay>
  );
}
