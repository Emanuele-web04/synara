// FILE: EnvironmentPanel.tsx
// Purpose: Codex-style "Environment" panel. Consolidates the chat-header diff toggle,
//          the composer-footer env/branch pickers, the header git actions, and the
//          "Open in editor" controls into one vertical list of full-width rows. Always
//          rendered as the same rounded floating card; the only difference is whether it
//          overlays pinned top-right of the chat column (p-3 gutters). Full-width single
//          chat also reserves transcript/composer inset; split panes and an open right dock
//          use floating overlay only. The card surface and content are identical either way.
// Layer: Environment panel container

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
import type { ReactNode } from "react";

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
import { EnvironmentPullRequestSection } from "./EnvironmentPullRequestSection";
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

// Horizontal space (px) the docked card reserves on the right edge of the chat area.
// Mirrors the card footprint — w-72 (288px) plus the p-3 wrapper gutters — so insetting
// the chat content by this amount clears the overlay while leaving the transcript's
// scrollbar pinned to the viewport's far right.
// Leave enough room for the transcript and composer beside the docked card.
export const ENVIRONMENT_DOCKED_MIN_COLUMN_WIDTH_PX = 860;

export const ENVIRONMENT_DOCKED_CONTENT_INSET_PX = 312;

export interface EnvironmentPanelProps {
  activeProviderInstanceId?: string | undefined;
  rateLimitStatus?: RateLimitStatus | null;
  checkpointBaselineUnavailable?: boolean;
  /** Drives the slide-in/out transition; the panel stays mounted so CSS can interpolate. */
  open: boolean;
  /**
   * Both variants render the same top-right overlay card inside the chat column.
   * `docked` also reserves layout space via {@link ENVIRONMENT_DOCKED_CONTENT_INSET_PX};
   * `floating` is used when the column is narrow (split chat or right dock open) — overlay
   * only, no content inset.
   */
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
  /** Active provider for the usage row (same chip the header shows). */
  activeProvider: ProviderKind;
  /**
   * Whether the active thread is a group chat. Group chats show the Output section:
   * the Outbox files THIS chat produced, so its output stays attached to the chat.
   */
  isGroupChat: boolean;
  /** Ordinary cwd selected for this group chat; this is not a Git worktree. */
  groupFolderPath?: string | null;
  /** Whether the active runtime exposes git actions (hides "Commit and Push" otherwise). */
  showGitActions: boolean;
  /** Current diff-panel open state, so the "Changes" row reflects/toggles it. */
  diffOpen: boolean;
  /** Heartbeat automations whose target is the active thread. */
  threadAutomations: readonly EnvironmentAutomationPanelItem[];
  /** Child side chats for a host thread. Null suppresses the section in embedded side chats. */
  sidechats: readonly EnvironmentSidechatPanelItem[] | null;
  /**
   * Every subagent the thread (or, from a subagent thread, its parent) spawned. The panel
   * shows a compact summary that opens the full list in the right dock. Null hides it.
   */
  subagentRoster?: EnvironmentSubagentRoster | null;
  /** Non-null when the diff panel cannot be opened (e.g. no repo / no changes yet). */
  diffDisabledReason?: string | null;
  /** Shared diff totals from ChatView so the mounted panel does not duplicate patch parsing. */
  diffTotals: RepoDiffTotals;
  /** Env/branch picker config; null for sidechats that keep their assigned workspace. */
  branchToolbar: Omit<BranchToolbarProps, "variant"> | null;
  /** Compact idle-generated chat memory for the top of the panel. */
  recap?: {
    readonly text: string | null;
    readonly status: "idle" | "pending" | "error";
    readonly updatedAt: string | null;
  } | null;
  /**
   * Rail content rendered below the env card inside the overlay wrapper
   * (the ambient computer preview). The wrapper is a flex column, so this
   * stacks under the card; see AmbientRailSlot for the closed-state slide.
   */
  railBottom?: ReactNode;
  /** Per-thread pinned-message checklist (server-synced). */
  pinnedMessages: readonly PinnedMessage[];
  /** Live text of pinned messages still present in the transcript (for labels/availability). */
  pinnedMessageTextById: ReadonlyMap<MessageId, string>;
  /** Per-thread freeform scratchpad notes (server-synced). */
  notes: string;
  /** Active project whose local instructions should be edited. */
  activeProjectId: ProjectId | null;
  /** Per-project freeform instructions, persisted locally and optionally copied into notes. */
  projectInstructions: string;
  /** Whether the current thread is server-backed enough to accept notepad updates. */
  canCopyProjectInstructionsToNotes: boolean;
  /** Persist local project instruction edits. */
  onProjectInstructionsChange: (projectId: ProjectId, instructions: string) => void;
  /** Copy/append current project instructions into the active thread's notepad. */
  onCopyProjectInstructionsToNotes: () => void;
  /**
   * The active project's actions (scripts), shown in the Actions section — the one place the
   * first action can be created now that the top bar's "Add action" slot is the New thread
   * button. Undefined on non-project threads hides the section.
   */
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
  /** Toggle the Diff panel/route (same handler the header diff toggle used). */
  onToggleDiff: () => void;
  /** Open the right-dock Git pane and focus its commit history graph. */
  onOpenGitHistory: () => void;
  /** Open the shared automation editor for a thread-bound automation row. */
  onOpenAutomation: (definition: AutomationDefinition) => void;
  /** Open the repository URL in the in-app browser panel. */
  onOpenGithubRepository?: (url: string) => void;
  /** Open a thread this chat created (the Threads section). */
  onOpenThread?: ((threadId: ThreadId) => void) | undefined;
  /** Scroll the transcript to a pinned message. */
  onJumpToPinnedMessage: (messageId: MessageId) => void;
  /** Toggle a pinned message's done state (strikethrough; stays pinned). */
  onTogglePinnedMessageDone: (messageId: MessageId) => void;
  /** Remove a message from the pinned checklist. */
  onUnpinMessage: (messageId: MessageId) => void;
  /** Set (`null` clears to auto) a pinned message's label. */
  onRenamePinnedMessage: (messageId: MessageId, label: string | null) => void;
  /** Persist updated notes for the given thread (bound per section instance, not the active thread). */
  onNotesChange: (threadId: ThreadId, notes: string) => Promise<void>;
  /** Open the in-app editor workspace view (the Editor section's default first row). */
  onOpenEditorView?: (() => void) | null;
  /** Dismiss the panel overlay — invoked after actions that open the dock. */
  onClose: () => void;
  /** Registers the panel's "Commit and Push" row as the target for the global shortcut. */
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
  // Derived only while the panel is open; a closed panel needs no task list.
  const backgroundTasks = useThreadBackgroundTasks(open ? activeThreadId : null);
  const { additions, deletions, hasChanges } = diffTotals;

  // Disable the Changes row only when the diff cannot be opened *and* is not already open
  // (so an open diff stays toggleable closed even when there are no pending changes).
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
        {/*
          icon-xs centers the 14px gear inside a 28/24px box, insetting it ~7/5px from the
          content edge; pull it back so the glyph's right edge lines up with the rows' chevrons
          (which sit flush against the same px-2 gutter).
        */}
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
              // The host can change workspace after the side chat is created. The shared delete
              // helper prompts only if this side chat is now the last owner of its worktree.
              // An open dock pane is pruned once the thread disappears.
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

      {/* Read only while the panel is open, like the background tasks below. */}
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

      {/*
        Optional sections below the git block. Each renders its own leading divider only when it
        actually shows, so toggling any section via the header gear menu never leaves a doubled or
        dangling rule. Visibility is gated on the per-section AppSettings flags.
      */}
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

  // Top-right overlay pinned to the chat column with p-3 edge gutters (same footprint in
  // split panes and when the right dock is open). Docked mode additionally insets transcript
  // content; floating overlays only without stealing flex width from the narrow chat pane.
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
