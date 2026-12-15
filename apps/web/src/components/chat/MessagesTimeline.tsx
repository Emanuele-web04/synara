// FILE: MessagesTimeline.tsx
// Purpose: Renders the chat transcript rows and lets LegendList own scrolling/follow behavior.
// Layer: Web chat presentation component
// Exports: MessagesTimeline

import {
  MATE_DELEGATION_MESSAGE_PREFIX,
  type EditorId,
  type HubWorkItem,
  type MessageId,
  type ProviderMentionReference,
  type ResolvedKeybindingsConfig,
  ThreadId,
  type ThreadGoalAchievement,
  type TurnId,
} from "@synara/contracts";
import { pluralize } from "~/i18n/pluralize";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ComponentProps,
  type Dispatch,
  type KeyboardEvent,
  type RefObject,
  type ReactNode,
  type ReactElement,
  type SetStateAction,
} from "react";
import {
  deriveTimelineEntries,
  formatClockDuration,
  formatClockElapsed,
  isFileChangeWorkLogEntry,
  type WorkLogEntry,
} from "../../session-logic";
import type { WorkLogUserInputExchangeItem } from "../../workLog";
import {
  type TurnDiffSummary,
  type WorktreeSetupResolutionAction,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStep,
} from "../../types";
import { HubWorkItemCards } from "./group/HubWorkItemCard";
import { AsyncUserInputCard } from "./AsyncUserInputCard";
import ChatMarkdown from "../ChatMarkdown";
import {
  SubagentBriefCard,
  SubagentDeliveredNote,
  type SubagentThreadPresentation,
} from "./SubagentThreadIntro";
import { isWaitingOnUserWorkingLabel, type WorkingLabel } from "../ChatView.logic";
import { InlineLinkChip } from "../InlineLinkChip";
import {
  ActivityLoadingIcon,
  BotIcon,
  ChangesIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  GitForkIcon,
  GoalIcon,
  MessageDeliveryCheckIcon,
  type LucideIcon,
  PencilIcon,
  PinIcon,
  SteerIcon,
  Undo2Icon,
  WorktreeIcon,
} from "~/lib/icons";
import { pinActionLabel } from "~/lib/pin";
import { syncAnimationsToTimelineOrigin } from "~/lib/animationTimelineSync";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useExecutionImageSource } from "~/hooks/useExecutionImageSource";
import { mapsEqual, setsEqual, useStableValue } from "~/hooks/useStableValue";
import { MCP_CONNECTORS_ON } from "~/betaFeatures";
import { McpConnectorProposalCard } from "../settings/McpConnectorProposalCard";
import { Button } from "../ui/button";
import { LiveStatusSpinner } from "../ui/spinner";
import { composerOverlayScrollFadeVars } from "./composerOverlay";
import { CrossTaskOriginLabel, type CrossTaskOrigin } from "./CrossTaskOriginLabel";
import { ForkSourceDivider, type ForkSourceReference } from "./ForkSourceDivider";
import { ProviderHandoffDivider } from "./ProviderHandoffDivider";
import { UsageLimitPauseDivider } from "./UsageLimitPauseDivider";
import { ThreadErrorBanner } from "./ThreadErrorBanner";
import { SynaraThreadCreationCard } from "./SynaraThreadCreationCard";
import { CanvasTurnCard } from "../canvas/CanvasTurnCard";
import { WorkerMonitorNoticePill } from "./WorkerMonitorNoticePill";
import { hubWorkBriefFromPrompt } from "~/mates/mateThread.logic";
import { mateByThreadId } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";

const LazyMatesNoticeRow = lazy(() =>
  import("../mates/MatesNoticeRow").then((mod) => ({ default: mod.MatesNoticeRow })),
);
const LazyMatesMessageFromRow = lazy(() =>
  import("../mates/MatesNoticeRow").then((mod) => ({ default: mod.MatesMessageFromRow })),
);
const LazyMatesHubBriefRow = lazy(() =>
  import("../mates/MatesNoticeRow").then((mod) => ({ default: mod.MatesHubBriefRow })),
);
import { buildExpandedImagePreview, ExpandedImagePreview } from "./ExpandedImagePreview";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { InlineVisual } from "./InlineVisual";
import { InlineVisualEmbedContext } from "./inlineVisualEmbedContext";
import { DiffStatLabel } from "./DiffStatLabel";
import { ReviewChangesButton } from "./ReviewChangesButton";
import { FileEntryIcon } from "./FileEntryIcon";
import { InlineMentionChip } from "./InlineMentionChip";
import { InlineSkillChip } from "./InlineSkillChip";
import { InlineSlashCommandChip } from "./InlineSlashCommandChip";
import { InlineAgentChip } from "./InlineAgentChip";
import { EditedFileRow } from "./EditedFileRow";
import { MessageActionButton, MESSAGE_ACTION_ICON_CLASS_NAME } from "./MessageActionButton";
import { MessageCopyButton } from "./MessageCopyButton";
import { mergeSubagentRunEntries } from "./SubagentRunCard.logic";
import { AssistantSelectionsSummaryChip } from "./AssistantSelectionsSummaryChip";
import { FileAttachmentChip } from "./FileAttachmentChip";
import { FileCommentsSummaryChip } from "./FileCommentsSummaryChip";
import { BrowserAnnotationStrip } from "./BrowserAnnotationStrip";
import { UserMessagePastedTextCard } from "./PastedTextChip";
import { UserMessagePullRequestContextCard } from "./PullRequestContextCard";
import {
  EditedFileRowContent,
  renderWorkEntryIcon,
  TimelineWorkEntryRow,
} from "./TimelineWorkEntryRow";
import {
  hasLeadingUserMedia,
  resolveUserTurnMarker,
  type UserTurnMarkerKind,
} from "./userTurnMarker";
import {
  collectAbsoluteFilePathsFromWorkEntries,
  collectInlineVisuals,
  collectInlineVisualEmbedOwners,
  canSubmitUserMessageEdit,
  capOpenWorkEntryRenderChunks,
  collapsibleHiddenRowCount,
  isFoldedWorkEntryChunk,
  chunkCollapsedTurnItems,
  computeStableMessagesTimelineRows,
  deriveMessagesTimelineRowsIncremental,
  formatTurnHeaderLabel,
  inlineWorkGroupListEntries,
  isPinnedSubagentRunEntry,
  isWorkRowYieldedToLiveToolCall,
  MAX_VISIBLE_WORK_LOG_ENTRIES,
  planWorkEntryRenderChunks,
  type CollapsedTurnChunk,
  type CollapsedTurnItem,
  type MessagesTimelineRow,
  resolveAssistantMessageCopyState,
  resolveAssistantMessageDisplayText,
  resolveThreadFindJumpTarget,
  resolveWorkEntryJumpTarget,
  resolveLiveTailClaim,
  standaloneWorkGroupListEntries,
  synaraThreadCreationsOf,
  type MessagesTimelineRowsCache,
  type MessagesTimelineRowsInput,
  type StableMessagesTimelineRowsState,
  type TurnTiming,
  withoutLiveToolCallRun,
} from "./MessagesTimeline.logic";
import { rewriteThreadIdsAsMarkdownLinks } from "./project/projectPanel.logic";
import { summarizeToolCallGroup } from "./toolCallGroup.logic";
import { LiveToolCallLine, ToolCallGroupSummaryRow } from "./ToolCallGroupSummaryRow";
import { TurnHeaderLine } from "./TurnHeaderLine";
import { useTailAnchorScroll } from "./useTailAnchorScroll";
import { useTimelineRowOverlapGuard } from "./useTimelineRowOverlapGuard";
import { useTimelineRowHeightHints } from "./useTimelineRowHeightHints";
import {
  deriveDisplayedUserMessageState,
  type ParsedTerminalContextEntry,
} from "~/lib/terminalContext";
import { cn } from "~/lib/utils";
import { MUTED_LABEL_TEXT_CLASS_NAME, MUTED_LABEL_TEXT_COLOR } from "~/surfaceStyles";
import {
  DEFAULT_CHAT_FONT_SIZE_PX,
  normalizeChatFontSizePx,
  type TimestampFormat,
  DEFAULT_TRANSCRIPT_DETAIL,
  type TranscriptDetail,
} from "../../appSettings";
import {
  CHAT_COLUMN_FRAME_CLASS_NAME,
  CHAT_COLUMN_GUTTER_CLASS_NAME,
  ENVIRONMENT_CONTENT_INSET_MOTION_CLASS,
} from "./composerPickerStyles";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { resolveUserMessageMarkdownText } from "./userMessageTerminalContexts";
import { splitPromptIntoDisplaySegments } from "~/composer-editor-mentions";
import {
  getChatMessageFooterTextStyle,
  getChatTranscriptTextStyle,
  getChatTranscriptUserMessageLineHeightPx,
  getChatTranscriptUserMessageTextStyle,
  USER_MESSAGE_BUBBLE_BACKGROUND_CLASS_NAME,
  USER_MESSAGE_BUBBLE_MULTILINE_RADIUS_CLASS_NAME,
  USER_MESSAGE_BUBBLE_RADIUS_CLASS_NAME,
  USER_MESSAGE_BUBBLE_SHELL_CHROME_CLASS_NAME,
  USER_INPUT_EXCHANGE_BUBBLE_CLASS_NAME,
  userMessageBubbleBorderClassName,
  WORK_ROW_DISCLOSED_CLASS_NAME,
  WORK_ROW_STACK_CLASS_NAME,
} from "./chatTypography";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  DISCLOSURE_CLEANUP_BUFFER_MS,
  DISCLOSURE_TRANSITION_MS,
  disclosureContentClassName,
} from "~/lib/disclosureMotion";
import { getAppTypographyScale } from "../../lib/appTypography";
import { UserMessageCollapsibleText } from "./UserMessageCollapsibleText";
import {
  resolveActiveTrailSnapshot,
  type ActiveTrailSnapshot,
  type MessageTrailAnchor,
} from "./messageTrail.logic";
import {
  applyActiveChatFindMatch,
  collectCaseInsensitiveSubstringRanges,
  splitTextWithFindMatches,
  threadFindMarkdownProps,
  type ThreadFindHighlight,
  type ThreadFindMatch,
} from "./threadFind.logic";
import { useTranslation } from "~/i18n";

const MAX_VISIBLE_INLINE_TOOL_ENTRIES = 4;
const EMPTY_EDITOR_KEYBINDINGS: ResolvedKeybindingsConfig = [];
const EMPTY_AVAILABLE_EDITORS: ReadonlyArray<EditorId> = [];
// Changed-files list in the per-turn card is capped so large turns stay compact;
// the rest are revealed via an inline "Show more" row.
const MAX_VISIBLE_CHANGED_FILES = 5;
// The composer overlaps the transcript by design, so the list needs extra tail
// space beyond the overlap to keep final cards from sitting flush against it.
const BOTTOM_CONTENT_INSET_PX = 64;
const MESSAGE_HOVER_REVEAL_CLASS_NAME =
  "opacity-0 transition-opacity pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto";
// How long a jumped-to message keeps its highlight tint before fading back out.
const JUMP_HIGHLIGHT_DURATION_MS = 1200;
const FIND_FINE_SCROLL_RETRY_TIMEOUT_MS = 900;
const FIND_FINE_SCROLL_MAX_RETRY_FRAMES = 90;
const MESSAGE_SEND_ENTER_ANIMATION_MS = 180;
const MESSAGE_SEND_ENTER_CLEANUP_BUFFER_MS = 60;
// Treat any partially visible row (>= 1px) as in view, so the navigation trail's
// "active" tick tracks the topmost rendered row rather than waiting for a turn to
// be substantially on-screen.
const TRAIL_VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 0 } as const;
const EMPTY_GOAL_ACHIEVEMENTS: readonly ThreadGoalAchievement[] = [];
const EMPTY_GOAL_ACHIEVEMENTS_BY_TURN_ID = new Map<TurnId, ThreadGoalAchievement>();
const EMPTY_MESSAGE_ID_SET: ReadonlySet<MessageId> = new Set();

// Imperative LegendList access goes through these module-level helpers instead of
// inline `ref.current` reads. The timeline's list ref is `listRef ?? fallbackListRef`,
// which React Compiler cannot recognize as a ref, so an inline `.current` read makes it
// infer a `ref.current` dependency that no manual dep array can declare — and the whole
// component bails out with "Existing memoization could not be preserved". Behind an
// opaque module-level call the inferred dependency is the ref object itself, matching the
// hand-written dep arrays. See MessagesTimeline.compiler.test.ts.
function scrollLegendListToEnd(listRef: RefObject<LegendListRef | null>): void {
  void listRef.current?.scrollToEnd?.({ animated: false });
}

function scrollLegendListToIndex(
  listRef: RefObject<LegendListRef | null>,
  params: Parameters<LegendListRef["scrollToIndex"]>[0],
): void {
  void listRef.current?.scrollToIndex(params);
}

function readLegendListState(
  listRef: RefObject<LegendListRef | null>,
): ReturnType<NonNullable<LegendListRef["getState"]>> | undefined {
  return listRef.current?.getState?.();
}

/**
 * Imperative handle the transcript exposes so the Environment panel's pinned-message
 * checklist can scroll the virtualized list to (and briefly flash) a specific message.
 */
export interface MessagesTimelineController {
  scrollToMessage: (
    messageId: MessageId,
    options?: { segmentIndex?: number; fineScrollFind?: boolean },
  ) => void;
  setActiveFindMatch: (match: ThreadFindMatch | null) => void;
  /** Scrolls a work row (the subagent card) into view, unfolding its turn if needed. */
  scrollToWorkEntry: (entryId: string) => void;
}

// Keeps the origin/steer marker visually attached to the whole sent-message stack.
// Which marker (if any) applies comes from the shared resolveUserTurnMarker predicate.
const USER_TURN_MARKER_PRESENTATION: Record<
  UserTurnMarkerKind,
  { readonly Icon: LucideIcon; readonly label: string }
> = {
  automation: { Icon: ClockIcon, label: "Sent via Automation" },
  agent: { Icon: BotIcon, label: "Sent by agent" },
  steer: { Icon: SteerIcon, label: "Steering conversation" },
};

function UserDispatchModeChip({
  dispatchMode,
  dispatchOrigin,
  hasLeadingMedia,
}: {
  dispatchMode: TimelineMessage["dispatchMode"];
  dispatchOrigin: TimelineMessage["dispatchOrigin"];
  hasLeadingMedia: boolean;
}) {
  const markerKind = resolveUserTurnMarker({ dispatchMode, dispatchOrigin });
  if (!markerKind) {
    return null;
  }

  const { Icon, label } = USER_TURN_MARKER_PRESENTATION[markerKind];
  return (
    <div
      className={cn(
        "inline-flex items-center gap-1.5 self-end px-0 text-ui-sm font-normal tracking-[0.01em] text-[var(--color-text-foreground-tertiary)]",
        hasLeadingMedia ? "mb-3" : "mb-1.5",
      )}
    >
      <Icon className="size-3 shrink-0 text-[var(--color-text-foreground-tertiary)]" />
      <span>{label}</span>
    </div>
  );
}

function cssAttributeSelectorValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function getMonotonicTimeMs(): number {
  return typeof performance === "undefined" ? Date.now() : performance.now();
}

// Per-step status glyph for the worktree setup stepper. Mirrors the active
// task-list card: spinner while active, check when done, hollow node pending.
function WorktreeSetupStepGlyph({ status }: { status: WorktreeSetupStep["status"] }) {
  if (status === "done") {
    // Foreground (black) check, same box as the spinner so done/active nodes match.
    return <CircleCheckIcon className="size-2.5 text-[var(--color-text-foreground)]" />;
  }
  if (status === "active") {
    // Spinner sized to match the pending nodes, in foreground (black) so the
    // active step reads as the current work rather than an accent flourish.
    return <LiveStatusSpinner className="size-2.5 text-[var(--color-text-foreground)]" />;
  }
  if (status === "error") {
    return <CircleAlertIcon className="size-2.5 text-destructive" />;
  }
  // Lucide circles render at ~83% of their box, so an 8px ring matches the
  // visible diameter of the size-2.5 spinner/check glyphs.
  return <span className="block size-2 rounded-full border border-[color:var(--color-border)]" />;
}

// Transient "Preparing worktree..." panel: a compact bordered card with a
// git-branch header and a connected stepper. Hugs its content so it reads as a
// status chip rather than a full-width block.
function WorktreeSetupCard({
  steps,
  pendingAction,
  onResolve,
}: {
  steps: ReadonlyArray<WorktreeSetupStep>;
  pendingAction?: WorktreeSetupResolutionAction | null | undefined;
  onResolve?: ((action: WorktreeSetupResolutionAction) => void) | undefined;
}) {
  const { t } = useTranslation();

  // The send pipeline only honors a resolution at checkpoints before the turn
  // dispatch, so hide the actions once "Starting session" is underway (or the
  // setup already failed) rather than offering a cancel that can no longer win.
  const canResolve =
    onResolve !== undefined &&
    steps.every((step) => step.status !== "error") &&
    !steps.some((step) => step.id === "start-session" && step.status !== "pending");
  return (
    <div className="w-fit max-w-full rounded-xl border border-[color:var(--color-border-light)] bg-[var(--color-background-elevated-primary)] px-3.5 py-3 font-system-ui shadow-xs">
      <div className="flex items-center gap-2">
        <WorktreeIcon className="size-3.5 shrink-0 text-[var(--color-text-foreground-tertiary)]" />
        <span
          ref={syncAnimationsToTimelineOrigin}
          className="shimmer text-ui-lg font-medium text-muted-foreground"
        >
          {t("git:timeline_preparingWorktree")}
        </span>
      </div>
      <ol className="mt-2 flex flex-col">
        {steps.map((step, index) => {
          const isLast = index === steps.length - 1;
          return (
            <li key={step.id} className="relative flex items-center gap-2.5 py-[3px]">
              {isLast ? null : (
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute left-[6.5px] top-1/2 h-full w-px",
                    step.status === "done"
                      ? "bg-[var(--color-text-foreground)]"
                      : "bg-[color:var(--color-border)]",
                  )}
                />
              )}
              <span className="relative z-10 flex size-3.5 shrink-0 items-center justify-center rounded-full bg-[var(--color-background-elevated-primary)]">
                <WorktreeSetupStepGlyph status={step.status} />
              </span>
              <span
                className={cn(
                  "text-ui-lg leading-5",
                  step.status === "active" || step.status === "done"
                    ? "text-[var(--color-text-foreground)]"
                    : step.status === "error"
                      ? "text-destructive"
                      : "text-[var(--color-text-foreground-tertiary)] opacity-70",
                )}
              >
                {step.label}
                {step.status === "error" ? t("chat:timeline_failed") : ""}
              </span>
            </li>
          );
        })}
      </ol>
      {canResolve ? (
        <div className="mt-2.5 flex items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={pendingAction != null}
            onClick={() => onResolve("work-locally")}
          >
            {pendingAction === "work-locally" ? t("chat:switchingToLocal") : t("chat:workLocally")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={pendingAction != null}
            onClick={() => onResolve("cancel")}
          >
            {pendingAction === "cancel" ? t("chat:cancelling") : t("common:form_cancel")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

interface MessagesTimelineProps {
  hasMessages: boolean;
  /** Thread-owned namespace for safe reuse of immutable row measurements and of
   *  the derived row cache (a new scope drops it). */
  heightCacheScope?: string;
  isWorking: boolean;
  workingLabel?: WorkingLabel | undefined;
  activeTurnInProgress: boolean;
  /** Subagent rows with a child still at work, shown at the end of their answer. */
  liveSubagentRunEntryIds?: ReadonlySet<string>;
  /** How much of the turn's work the transcript shows. */
  transcriptDetail?: TranscriptDetail;
  activeTurnStartedAt: string | null;
  /** Transient "New worktree" setup progress; rendered as an ephemeral step card at the tail. */
  worktreeSetup?: WorktreeSetupSnapshot | null;
  /** Action already chosen from the worktree setup card; disables its buttons while it applies. */
  worktreeSetupPendingAction?: WorktreeSetupResolutionAction | null;
  /** Resolve the in-flight worktree preparation (cancel the send or fall back to the local checkout). */
  onResolveWorktreeSetup?: (action: WorktreeSetupResolutionAction) => void;
  followLiveOutput?: boolean;
  /** Normal sends ease into their anchor independently of end-follow ownership. */
  animateTailAnchorSlide?: boolean;
  emptyStateContent?: ReactNode;
  historyHeader?: ReactElement | undefined;
  listRef?: RefObject<LegendListRef | null>;
  /** Receives the scroll-to-message controller so the Environment panel can jump to a pin. */
  controllerRef?: RefObject<MessagesTimelineController | null>;
  /** Message ids currently pinned for the active thread (drives the footer pin toggle state). */
  pinnedMessageIds?: ReadonlySet<MessageId>;
  /** Excludes transient rows from persistent pin affordances. */
  canPinMessage?: (messageId: MessageId) => boolean;
  /** Toggle a message's pinned state from the assistant footer. */
  onTogglePinMessage?: (messageId: MessageId) => void;
  /** Fork the thread from the assistant footer, carrying the transcript up to that turn. */
  onForkFromMessage?: (messageId: MessageId) => void;
  /** Recorded goal achievements; each renders a footer badge on its turn's terminal assistant message. */
  goalAchievements?: readonly ThreadGoalAchievement[];
  /** User messages inserted locally by send actions, eligible for the subtle enter affordance. */
  enteringUserMessageIds?: ReadonlySet<MessageId>;
  /**
   * Just-sent user message to anchor at the top of the viewport for the live turn.
   * While set, the tail spacer reserves the space below it so the streaming response
   * fills the remaining viewport; null collapses the reserve (turn finished).
   */
  tailAnchorMessageId?: MessageId | null;
  /**
   * Shared flag set by ChatView on send and cleared by the tail-anchor hook once
   * the anchored slide settles; ChatView's auto-follow re-snaps pause while set.
   */
  tailAnchorScrollInFlightRef?: RefObject<boolean> | undefined;
  /** Provenance for a conversation created from another Synara task. */
  crossTaskOrigin?: CrossTaskOrigin | null;
  /** Set on a subagent's own thread: its brief renders as a card from the parent. */
  subagentThread?: SubagentThreadPresentation | null;
  /** Immediate source chat for a forked transcript. */
  forkSource?: ForkSourceReference | null;
  /** Marks the transcript as a temporary chat so user bubbles render the dashed primary outline. */
  isTemporaryThread?: boolean;
  timelineEntries: ReturnType<typeof deriveTimelineEntries>;
  /** Stable source messages, before plans/tools reshape the presentation rows. */
  messageChangeSignal?: unknown;
  hubWorkItemsByMessageId?: ReadonlyMap<MessageId, readonly HubWorkItem[]> | undefined;
  turnDiffSummaryByAssistantMessageId: Map<MessageId, TurnDiffSummary>;
  /** Real start/end/outcome per turn for settled "Worked for" headers. */
  turnTimingByTurnId?: ReadonlyMap<TurnId, TurnTiming> | undefined;
  /** Coordinator/bot chats hide tool rows and keep a text conversation. */
  conversationOnly?: boolean;
  recoverableTurnId?: TurnId | null;
  turnRecoveryDisabled?: boolean;
  onContinueFailedTurn?: (turnId: TurnId) => Promise<boolean>;
  onChangeRecoveryModel?: () => void;
  nowIso?: string;
  expandedWorkGroups?: Record<string, boolean>;
  onToggleWorkGroup?: (groupId: string) => void;
  onOpenAgentActivity?: (activityId: string) => void;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  onOpenThread?: (threadId: ThreadId) => void;
  /** Open an automation's detail page from a "created automation" transcript card. */
  onOpenAutomation?: (automationId: string) => void;
  /** Whether the composer currently has computer control on; flips denial cards to their confirmed state. */
  computerControlEnabled?: boolean;
  /** Switch computer control on from a "computer control denied" transcript card. */
  onEnableComputerControl?: () => void;
  revertTurnCountByUserMessageId: Map<MessageId, number>;
  onRevertUserMessage: (messageId: MessageId) => void;
  onUndoTurnFiles?: (turnCounts: readonly number[]) => void;
  onRespondToAsyncUserInput?: (messageId: MessageId, answers: readonly string[]) => Promise<void>;
  onEditUserMessage?: (messageId: MessageId, text: string) => boolean | Promise<boolean>;
  /**
   * The user message the edit affordance may target, resolved by the owner from
   * the raw thread messages (the same list the server-side edit policy
   * validates). The timeline must not re-derive this from its own rows: they are
   * createdAt-sorted and include optimistic/filtered entries, so a row-derived
   * target can point at a message the server rejects.
   */
  editableUserMessageId?: MessageId | null;
  activeTurnId?: TurnId | null;
  isRevertingCheckpoint: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onIsAtEndChange?: (isAtEnd: boolean) => void;
  onNavigate?: () => void;
  /** Emits current + visible sent-message anchors as the viewport scrolls (drives the trail). */
  onTrailHighlightsChange?: (snapshot: ActiveTrailSnapshot) => void;
  onMessagesClickCapture?: ComponentProps<typeof LegendList>["onClickCapture"];
  onMessagesMouseUp?: ComponentProps<typeof LegendList>["onMouseUp"];
  onMessagesPointerCancel?: ComponentProps<typeof LegendList>["onPointerCancel"];
  onMessagesPointerDown?: ComponentProps<typeof LegendList>["onPointerDown"];
  onMessagesPointerUp?: ComponentProps<typeof LegendList>["onPointerUp"];
  onMessagesScroll?: ComponentProps<typeof LegendList>["onScroll"];
  onMessagesTouchEnd?: ComponentProps<typeof LegendList>["onTouchEnd"];
  onMessagesTouchMove?: ComponentProps<typeof LegendList>["onTouchMove"];
  onMessagesTouchStart?: ComponentProps<typeof LegendList>["onTouchStart"];
  onMessagesWheel?: ComponentProps<typeof LegendList>["onWheel"];
  /**
   * Scroll gestures made over an inline visual's frame. They never reach the
   * list's own handlers, so the frame forwards them; they can only detach follow.
   */
  onEmbeddedScrollIntent?: ((upward: boolean) => void) | undefined;
  /** Sends an inline visual's follow-up choice as the reader's next message. */
  onSendVisualChoice?: ((message: string) => void) | undefined;
  /** The thread whose transcript this is; inline visual rows fetch their documents with it. */
  threadId?: string | null | undefined;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  chatFontSizePx?: number;
  timestampFormat: TimestampFormat;
  workspaceRoot: string | undefined;
  /** Already-loaded launcher config; avoids one config subscription per changed-file row. */
  keybindings?: ResolvedKeybindingsConfig;
  availableEditors?: ReadonlyArray<EditorId>;
  /**
   * Right padding (px) applied to the scroll viewport so transcript rows clear a right-edge
   * overlay (e.g. the docked Environment card). The scrollbar stays pinned to the viewport's
   * far right; only the content is inset.
   */
  contentInsetRightPx?: number | undefined;
  /**
   * Bottom padding (px) applied to the scroll viewport so transcript rows clear the
   * floating composer. Passed through `style` (not a class) on purpose: LegendList reads
   * style padding, so it can account for the inset in its own end-space math.
   */
  contentInsetBottomPx?: number | undefined;
  /** Measured distance from the composer's bottom edge to the top of its footer controls. */
  contentInsetBottomClearancePx?: number | undefined;
  /** In-thread find highlight; matching itself lives on projected messages, not the DOM. */
  findHighlight?: ThreadFindHighlight | null;
}

const EMPTY_LIVE_SUBAGENT_RUN_ENTRY_IDS: ReadonlySet<string> = new Set();

export const MessagesTimeline = memo(function MessagesTimeline({
  hasMessages,
  heightCacheScope,
  historyHeader,
  isWorking,
  workingLabel: workingLabelProp,
  activeTurnInProgress,
  liveSubagentRunEntryIds: liveSubagentRunEntryIdsProp,
  transcriptDetail,
  activeTurnStartedAt,
  worktreeSetup: worktreeSetupProp,
  worktreeSetupPendingAction: worktreeSetupPendingActionProp,
  onResolveWorktreeSetup,
  followLiveOutput: followLiveOutputProp,
  animateTailAnchorSlide,
  listRef,
  controllerRef,
  pinnedMessageIds,
  canPinMessage,
  onTogglePinMessage,
  onForkFromMessage: onForkFromMessageProp,
  goalAchievements: goalAchievementsProp,
  enteringUserMessageIds: enteringUserMessageIdsProp,
  tailAnchorMessageId: tailAnchorMessageIdProp,
  tailAnchorScrollInFlightRef,
  crossTaskOrigin: crossTaskOriginProp,
  subagentThread: subagentThreadProp,
  forkSource: forkSourceProp,
  isTemporaryThread: isTemporaryThreadProp,
  timelineEntries,
  messageChangeSignal: messageChangeSignalProp,
  hubWorkItemsByMessageId,
  turnDiffSummaryByAssistantMessageId,
  turnTimingByTurnId,
  conversationOnly: conversationOnlyProp,
  recoverableTurnId,
  turnRecoveryDisabled,
  onContinueFailedTurn,
  onChangeRecoveryModel: onChangeRecoveryModelProp,
  nowIso,
  expandedWorkGroups,
  onToggleWorkGroup,
  onOpenAgentActivity,
  onOpenTurnDiff,
  onOpenThread,
  onOpenAutomation,
  computerControlEnabled,
  onEnableComputerControl,
  revertTurnCountByUserMessageId,
  onRevertUserMessage: onRevertUserMessageProp,
  onUndoTurnFiles: onUndoTurnFilesProp,
  onEditUserMessage: onEditUserMessageProp,
  onRespondToAsyncUserInput,
  editableUserMessageId,
  activeTurnId,
  isRevertingCheckpoint,
  onImageExpand,
  onIsAtEndChange,
  onNavigate,
  onTrailHighlightsChange,
  onMessagesClickCapture,
  onMessagesMouseUp,
  onMessagesPointerCancel,
  onMessagesPointerDown,
  onMessagesPointerUp,
  onMessagesScroll,
  onMessagesTouchEnd,
  onMessagesTouchMove,
  onMessagesTouchStart,
  onMessagesWheel,
  onEmbeddedScrollIntent,
  onSendVisualChoice,
  threadId,
  markdownCwd,
  resolvedTheme,
  chatFontSizePx: chatFontSizePxProp,
  timestampFormat,
  workspaceRoot,
  keybindings,
  availableEditors,
  emptyStateContent,
  contentInsetRightPx,
  contentInsetBottomPx,
  contentInsetBottomClearancePx,
  findHighlight: findHighlightProp,
}: MessagesTimelineProps) {
  const { t, formatLocale } = useTranslation();

  // Prop defaults are resolved in the body rather than in the destructuring pattern:
  // an `AssignmentPattern` in the parameter list makes React Compiler bail out on the
  // entire component (silently, since `panicThreshold` is unset), which would drop
  // memoization for the whole transcript. See MessagesTimeline.compiler.test.ts.
  const workingLabel = workingLabelProp ?? t("chat:timeline_thinking");
  // "Thinking" reads as plain shimmering text, and gives way to the call of the
  // moment; loading, delivery checks and provider startup keep their icon. A
  // turn waiting on the user is stopped: its label neither shimmers nor wears
  // an icon.
  const workingIsThinking = workingLabelProp === undefined || workingLabelProp === "Thinking";
  const workingIsWaitingOnUser = isWaitingOnUserWorkingLabel(workingLabelProp);
  const workingIcon =
    workingIsThinking || workingIsWaitingOnUser
      ? null
      : workingLabel === "Checking message delivery…"
        ? MessageDeliveryCheckIcon
        : ActivityLoadingIcon;
  const worktreeSetup = worktreeSetupProp ?? null;
  const worktreeSetupPendingAction = worktreeSetupPendingActionProp ?? null;
  const followLiveOutput = followLiveOutputProp ?? false;
  const enteringUserMessageIds = enteringUserMessageIdsProp ?? EMPTY_MESSAGE_ID_SET;
  const tailAnchorMessageId = tailAnchorMessageIdProp ?? null;
  const forkSource = forkSourceProp ?? null;
  const isTemporaryThread = isTemporaryThreadProp ?? false;
  const findHighlight = findHighlightProp ?? null;
  // Event-only callbacks get one identity for the timeline's lifetime. Rows are cached by
  // LegendList and re-render only when something they read changes, and the owner rebuilds
  // these from the streaming thread on every flush, which would re-render every row.
  const onForkFromMessage = useOptionalEventCallback(onForkFromMessageProp);
  const onChangeRecoveryModel = useOptionalEventCallback(onChangeRecoveryModelProp);
  const onRevertUserMessage = useStableCallback(onRevertUserMessageProp);
  const onUndoTurnFiles = useOptionalEventCallback(onUndoTurnFilesProp);
  const onEditUserMessage = useOptionalEventCallback(onEditUserMessageProp);
  const editorKeybindings = keybindings ?? EMPTY_EDITOR_KEYBINDINGS;
  const installedEditors = availableEditors ?? EMPTY_AVAILABLE_EDITORS;
  const userMessageBubbleBorderClass = userMessageBubbleBorderClassName(isTemporaryThread);
  // The timeline remounts per thread (and when the agent-activity detail view
  // closes), but the anchor lives above it and survives those remounts. An
  // anchor that is already set at mount time therefore describes a slide that
  // has *already* played — re-entry must land at the anchored end directly
  // rather than replaying the glide from the top of the whole conversation.
  const [inheritedTailAnchorMessageId] = useState<MessageId | null>(
    () => tailAnchorMessageIdProp ?? null,
  );
  const hasInheritedTailAnchor =
    inheritedTailAnchorMessageId !== null && tailAnchorMessageId === inheritedTailAnchorMessageId;
  const [settledTailAnchorMessageId, setSettledTailAnchorMessageId] = useState<MessageId | null>(
    () => inheritedTailAnchorMessageId,
  );
  const tailAnchorSlideInFlight =
    tailAnchorMessageId !== null && tailAnchorMessageId !== settledTailAnchorMessageId;
  const handleTailAnchorSlideFinished = useCallback((messageId: MessageId) => {
    setSettledTailAnchorMessageId((current) => (current === messageId ? current : messageId));
  }, []);
  const crossTaskOrigin = crossTaskOriginProp ?? null;
  // A task thread a mate started shows its brief from that mate, not the Hub protocol.
  const matesSourceThreadId = crossTaskOrigin?.sourceThreadId ?? null;
  const matesSourceMate = useMatesStore((store) =>
    matesSourceThreadId ? mateByThreadId(store.data, matesSourceThreadId) : null,
  );
  const subagentThread = subagentThreadProp ?? null;
  const normalizedChatFontSizePx = normalizeChatFontSizePx(
    chatFontSizePxProp ?? DEFAULT_CHAT_FONT_SIZE_PX,
  );
  // Inset rows from the right (overriding the gutter's right padding) without moving the
  // scroll viewport, so the scrollbar stays pinned to the far right while content clears
  // any right-edge overlay. Kept stable so LegendList isn't re-rendered on unrelated updates.
  // The bottom inset clears the floating composer the transcript scrolls under; it is
  // padding on the scroll viewport (not a taller footer) so the list's own footer-layout
  // and initial-scroll machinery is never resized from outside. The fade variables move
  // the list's bottom edge fade up to the composer's top edge and add the dissolve that
  // keeps content clear of its footer controls (see composerOverlayScrollFadeVars).
  const listScrollStyle = useMemo(() => {
    if (!contentInsetRightPx && !contentInsetBottomPx) {
      return undefined;
    }
    const style: CSSProperties = {};
    if (contentInsetRightPx) {
      style.paddingRight = contentInsetRightPx;
    }
    if (contentInsetBottomPx) {
      style.paddingBottom = contentInsetBottomPx;
      Object.assign(
        style,
        composerOverlayScrollFadeVars(contentInsetBottomPx, contentInsetBottomClearancePx),
      );
    }
    return style;
  }, [contentInsetBottomClearancePx, contentInsetBottomPx, contentInsetRightPx]);
  const appTypographyScale = useMemo(
    () => getAppTypographyScale(normalizedChatFontSizePx),
    [normalizedChatFontSizePx],
  );
  const chatTypographyStyle = useMemo(
    () => getChatTranscriptTextStyle(normalizedChatFontSizePx),
    [normalizedChatFontSizePx],
  );
  const userMessageTypographyStyle = useMemo(
    () => getChatTranscriptUserMessageTextStyle(normalizedChatFontSizePx),
    [normalizedChatFontSizePx],
  );
  const chatMessageFooterStyle = useMemo(
    () => getChatMessageFooterTextStyle(normalizedChatFontSizePx),
    [normalizedChatFontSizePx],
  );
  const [localExpandedWorkGroups, setLocalExpandedWorkGroups] = useState<Record<string, boolean>>(
    {},
  );
  const expandedWorkGroupsState = expandedWorkGroups ?? localExpandedWorkGroups;
  const handleToggleWorkGroup = useCallback(
    (groupId: string) => {
      if (onToggleWorkGroup) {
        onToggleWorkGroup(groupId);
        return;
      }
      setLocalExpandedWorkGroups((current) => ({
        ...current,
        [groupId]: !(current[groupId] ?? false),
      }));
    },
    [onToggleWorkGroup],
  );
  const [expandedCollapsedWork, setExpandedCollapsedWork] = useState<Record<string, boolean>>({});
  const setCollapsedWorkExpanded = useCallback((messageId: string, open: boolean) => {
    setExpandedCollapsedWork((current) => ({
      ...current,
      [messageId]: open,
    }));
  }, []);
  // Manual open/closed overrides for the collapsed tool-group summary rows,
  // keyed per group. Deliberately separate from expandedWorkGroupsState, whose
  // meaning is "show rows past the live +N cap".
  const [toolGroupSummaryOverrides, setToolGroupSummaryOverrides] = useState<
    Record<string, boolean>
  >({});
  const setToolGroupSummaryOpen = useCallback((groupKey: string, open: boolean) => {
    setToolGroupSummaryOverrides((current) => ({
      ...current,
      [groupKey]: open,
    }));
  }, []);
  const [expandedFileChangesByTurnId, setExpandedFileChangesByTurnId] = useState<
    Record<string, boolean>
  >({});
  // Tracks which turns have their changed-files list expanded past MAX_VISIBLE_CHANGED_FILES.
  const [expandedFileListByTurnId, setExpandedFileListByTurnId] = useState<Record<string, boolean>>(
    {},
  );
  const [expandedUserMessagesById, setExpandedUserMessagesById] = useState<Record<string, boolean>>(
    {},
  );
  const [editingUserMessageId, setEditingUserMessageId] = useState<MessageId | null>(null);
  const [submittingEditedUserMessageId, setSubmittingEditedUserMessageId] =
    useState<MessageId | null>(null);
  // Transient highlight applied to a message jumped-to from the pinned-message checklist.
  const [highlightedMessageId, setHighlightedMessageId] = useState<MessageId | null>(null);
  // Index achievements by the turn whose completion achieved the goal, so each
  // badge anchors to that turn's terminal assistant message. Last one wins per
  // turn (a turn can only end one goal at a time anyway).
  const goalAchievements = goalAchievementsProp ?? EMPTY_GOAL_ACHIEVEMENTS;
  const goalAchievementByTurnId = useMemo<ReadonlyMap<TurnId, ThreadGoalAchievement>>(() => {
    if (goalAchievements.length === 0) {
      return EMPTY_GOAL_ACHIEVEMENTS_BY_TURN_ID;
    }
    const byTurnId = new Map<TurnId, ThreadGoalAchievement>();
    for (const achievement of goalAchievements) {
      if (achievement.turnId !== null) {
        byTurnId.set(achievement.turnId, achievement);
      }
    }
    return byTurnId;
  }, [goalAchievements]);
  const fallbackListRef = useRef<LegendListRef | null>(null);
  const resolvedListRef = listRef ?? fallbackListRef;
  const timelineRootRef = useRef<HTMLDivElement | null>(null);
  const activeFindMatchRef = useRef<ThreadFindMatch | null>(null);
  useLayoutEffect(() => {
    activeFindMatchRef.current = findHighlight?.activeMatch ?? null;
  }, [findHighlight]);
  const observeTimelineRow = useTimelineRowOverlapGuard();
  // Expanded/editing/context rows own presentation beyond their message content.
  const canRememberRowHeight = useCallback(
    (row: MessagesTimelineRow) =>
      row.kind === "message" &&
      !expandedUserMessagesById[row.message.id] &&
      editingUserMessageId !== row.message.id &&
      submittingEditedUserMessageId !== row.message.id &&
      !forkSource &&
      !crossTaskOrigin &&
      !subagentThread &&
      !hubWorkItemsByMessageId?.has(row.message.id),
    [
      expandedUserMessagesById,
      editingUserMessageId,
      submittingEditedUserMessageId,
      forkSource,
      crossTaskOrigin,
      subagentThread,
      hubWorkItemsByMessageId,
    ],
  );
  const rowHeightHints = useTimelineRowHeightHints(
    resolvedListRef,
    normalizedChatFontSizePx,
    heightCacheScope,
    canRememberRowHeight,
  );
  useTailAnchorScroll({
    listRef: resolvedListRef,
    timelineRootRef,
    // An inherited anchor already reached its resting position before this
    // mount; the list bootstraps there via `initialScrollAtEnd` instead.
    anchorMessageId: hasInheritedTailAnchor ? null : tailAnchorMessageId,
    anchorScrollInFlightRef: tailAnchorScrollInFlightRef,
    onAnchorSlideFinished: handleTailAnchorSlideFinished,
    contentChangeSignal: timelineEntries,
    messageChangeSignal: messageChangeSignalProp ?? timelineEntries,
    animateAnchorSlide: animateTailAnchorSlide ?? !followLiveOutput,
  });

  const presentedWorktreeSetup = useWorktreeSetupPresentation(worktreeSetup);
  const conversationOnly = conversationOnlyProp === true;
  const detail = transcriptDetail ?? DEFAULT_TRANSCRIPT_DETAIL;
  // Only the full level leaves a run in view: below it the cap and the folded
  // summaries apply, and reasoning is the one trace that opens there.
  const foldWork = detail !== "full";
  const maxVisibleWorkEntries = foldWork ? MAX_VISIBLE_WORK_LOG_ENTRIES : Number.POSITIVE_INFINITY;
  const maxVisibleInlineToolEntries = foldWork
    ? MAX_VISIBLE_INLINE_TOOL_ENTRIES
    : Number.POSITIVE_INFINITY;
  // Both maps are rebuilt from every streamed flush; keeping them identity-stable
  // while their contents match keeps `renderRowContent` (and so `extraData`) stable,
  // and passing `inlineVisualOwners` into `deriveMessagesTimelineRows` avoids a
  // second pass over `timelineEntries`.
  const derivedInlineVisualsById = useMemo(
    () => collectInlineVisuals(timelineEntries),
    [timelineEntries],
  );
  const inlineVisualsById = useStableValue(derivedInlineVisualsById, mapsEqual);
  const derivedInlineVisualOwners = useMemo(
    () => collectInlineVisualEmbedOwners(timelineEntries),
    [timelineEntries],
  );
  const inlineVisualOwners = useStableValue(derivedInlineVisualOwners, mapsEqual);
  const rowsInput = useMemo<MessagesTimelineRowsInput>(
    () => ({
      timelineEntries,
      isWorking,
      worktreeSetup: presentedWorktreeSetup?.snapshot ?? null,
      worktreeSetupOpen: presentedWorktreeSetup?.open ?? false,
      activeTurnInProgress,
      ...(transcriptDetail ? { transcriptDetail } : {}),
      activeTurnId,
      activeTurnStartedAt,
      turnDiffSummaryByAssistantMessageId,
      revertTurnCountByUserMessageId,
      ...(turnTimingByTurnId ? { turnTimingByTurnId } : {}),
      conversationOnly,
      embeddedVisualOwners: inlineVisualOwners,
    }),
    [
      timelineEntries,
      isWorking,
      presentedWorktreeSetup,
      activeTurnInProgress,
      transcriptDetail,
      activeTurnId,
      activeTurnStartedAt,
      turnDiffSummaryByAssistantMessageId,
      revertTurnCountByUserMessageId,
      turnTimingByTurnId,
      conversationOnly,
      inlineVisualOwners,
    ],
  );
  const rows = useTimelineRows(rowsInput, heightCacheScope);
  // Navigation and motion only need row structure. A text-only flush must
  // still reach the list, but needn't rebuild anchors or run layout effects.
  const structuralRows = useStableValue(rows, sameTimelineStructure);
  const canRenderForkSourceDivider = forkSource !== null && onOpenThread !== undefined;
  const forkSourceDivider = useMemo(
    () =>
      forkSource && onOpenThread ? (
        <ForkSourceDivider source={forkSource} onOpenSourceThread={onOpenThread} />
      ) : null,
    [forkSource, onOpenThread],
  );
  const forkDividerBeforeRowId = useMemo(() => {
    if (!canRenderForkSourceDivider) {
      return null;
    }
    let lastImportedMessageIndex = -1;
    for (let index = 0; index < structuralRows.length; index += 1) {
      const row = structuralRows[index]!;
      if (row.kind === "message" && row.message.source === "fork-import") {
        lastImportedMessageIndex = index;
      }
    }
    return structuralRows[lastImportedMessageIndex + 1]?.id ?? null;
  }, [canRenderForkSourceDivider, structuralRows]);
  const forkDividerAtEnd = canRenderForkSourceDivider && forkDividerBeforeRowId === null;
  // Fixed bottom content inset. The variable space that lets a just-sent
  // message anchor at the viewport top is reserved natively by LegendList's
  // `anchoredEndSpace` below, not by resizing this footer — resizing the footer
  // from outside fights the list's own footer-layout and initial-scroll
  // machinery (visible as send-time scroll jumps).
  const listFooter = useMemo(
    () => (
      <>
        {forkDividerAtEnd ? (
          <div className={cn(CHAT_COLUMN_FRAME_CLASS_NAME, "px-1")}>{forkSourceDivider}</div>
        ) : null}
        <div
          aria-hidden="true"
          data-tail-anchor-spacer="true"
          style={{ height: BOTTOM_CONTENT_INSET_PX }}
        />
      </>
    ),
    [forkDividerAtEnd, forkSourceDivider],
  );
  // Native reserve for the anchored send: LegendList sizes an end space so the
  // anchor row can sit at the viewport top when scrolled to the end, keeps that
  // reserve in sync with measured tail sizes inside its own layout pass, and
  // shrinks it to zero as the streaming response grows (automatic hand-off to
  // follow-the-tail). `anchorOffset` carries the container's own CSS vertical
  // padding, which the list cannot see (it only reads style props), so that
  // "at end" lands the anchor exactly one top-inset below the viewport top.
  const tailAnchorRowIndex = useMemo(() => {
    if (tailAnchorMessageId === null) {
      return -1;
    }
    return structuralRows.findIndex(
      (row) => row.kind === "message" && row.message.id === tailAnchorMessageId,
    );
  }, [structuralRows, tailAnchorMessageId]);
  const [anchorVerticalInsetPx, setAnchorVerticalInsetPx] = useState(0);
  useLayoutEffect(() => {
    if (tailAnchorMessageId === null) {
      return;
    }
    const node: unknown = resolvedListRef.current?.getScrollableNode?.();
    if (!(node instanceof HTMLElement)) {
      return;
    }
    const style = getComputedStyle(node);
    // Only the *class-based* padding belongs here. The composer inset is applied through
    // `style.paddingBottom`, which the list already reads and reserves for itself —
    // counting it twice would push the anchored message a composer-height off the top.
    const bottomPadding = Math.max(
      0,
      (Number.parseFloat(style.paddingBottom) || 0) - (contentInsetBottomPx ?? 0),
    );
    const inset = (Number.parseFloat(style.paddingTop) || 0) + bottomPadding;
    setAnchorVerticalInsetPx((current) => (Math.abs(current - inset) > 0.5 ? inset : current));
  }, [contentInsetBottomPx, resolvedListRef, tailAnchorMessageId]);
  const anchoredEndSpace = useMemo(
    () =>
      tailAnchorRowIndex < 0
        ? undefined
        : {
            anchorIndex: tailAnchorRowIndex,
            anchorOffset: anchorVerticalInsetPx,
          },
    [anchorVerticalInsetPx, tailAnchorRowIndex],
  );
  // `anchoredEndSpaceSize` is an internal LegendList signal used only to make
  // the native reserve observable to the browser regression harness. Its
  // public listener union deliberately omits it, so narrow the internal hook
  // locally rather than weakening the ref type throughout the transcript.
  useEffect(() => {
    const state = resolvedListRef.current?.getState?.();
    const listenForAnchoredEndSpace = state?.listen as
      | ((listenerType: "anchoredEndSpaceSize", callback: (size: number) => void) => () => void)
      | undefined;
    return listenForAnchoredEndSpace?.("anchoredEndSpaceSize", (size) => {
      timelineRootRef.current?.setAttribute("data-anchored-end-space", String(Math.round(size)));
    });
  }, [resolvedListRef]);
  // Only the Thinking indicator claims tool work. The group reads the claim's
  // IDs and scope, and the working row alone renders the live entry.
  const liveTailClaim = resolveLiveTailClaim(rows, workingIsThinking);
  const liveToolCallGroupId = liveTailClaim?.groupId ?? null;
  const liveToolCallChunkId = liveTailClaim?.chunkId ?? null;
  const liveToolCallEntryOnly = liveTailClaim?.entryOnly;
  const liveToolCallClaim = useMemo(
    () =>
      liveToolCallGroupId !== null && liveToolCallChunkId !== null
        ? {
            groupId: liveToolCallGroupId,
            chunkId: liveToolCallChunkId,
            entryOnly: liveToolCallEntryOnly,
          }
        : null,
    [liveToolCallGroupId, liveToolCallChunkId, liveToolCallEntryOnly],
  );
  const firstUserMessageId = useMemo(() => {
    for (const row of structuralRows) {
      if (row.kind === "message" && row.message.role === "user") {
        return row.message.id;
      }
    }
    return null;
  }, [structuralRows]);
  // On a subagent's thread, the answers to its parent's briefs went back to the
  // parent: the terminal answer after an agent-sent message carries that note.
  // Rows change on every streamed flush, so the Set is kept identity-stable while
  // its members are unchanged: it reaches LegendList's `extraData`, and a new
  // identity there re-renders every mounted row instead of just the streaming one.
  const derivedSubagentDeliveredMessageIds = useMemo((): ReadonlySet<MessageId> => {
    if (!subagentThread) return EMPTY_MESSAGE_ID_SET;
    const ids = new Set<MessageId>();
    let answeringParent = false;
    for (const row of structuralRows) {
      if (row.kind !== "message") continue;
      if (row.message.role === "user") {
        answeringParent = row.message.dispatchOrigin === "agent";
      } else if (answeringParent && row.message.role === "assistant") {
        ids.add(row.message.id);
      }
    }
    return ids;
  }, [structuralRows, subagentThread]);
  const subagentDeliveredMessageIds = useStableValue(derivedSubagentDeliveredMessageIds, setsEqual);
  // The scan rebuilds this set on every work-log change; keep its identity while
  // the live cards stay the same so streaming does not re-render every row.
  const liveSubagentRunEntryIds = useStableValue(
    liveSubagentRunEntryIdsProp ?? EMPTY_LIVE_SUBAGENT_RUN_ENTRY_IDS,
    setsEqual,
  );
  const settledTurnCollapseTransitions = useSettledTurnCollapseTransitions(structuralRows);
  const enteringMessageRowIds = useMessageSendEnterAnimations(
    structuralRows,
    enteringUserMessageIds,
  );
  // Latest rows kept in a ref so the imperative scroll controller can look up a message's
  // index lazily without re-installing the controller on every transcript change.
  const rowsRef = useRef(rows);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);
  const jumpHighlightTimeoutRef = useRef<number | null>(null);
  const findFineScrollFrameRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (jumpHighlightTimeoutRef.current !== null) {
        window.clearTimeout(jumpHighlightTimeoutRef.current);
      }
      if (findFineScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(findFineScrollFrameRef.current);
      }
    },
    [],
  );
  useEffect(() => {
    if (!controllerRef) {
      return;
    }
    const scrollToMessage = (
      messageId: MessageId,
      segmentIndex?: number,
    ): ReturnType<typeof resolveThreadFindJumpTarget> => {
      const target = resolveThreadFindJumpTarget(rowsRef.current, {
        messageId,
        ...(segmentIndex === undefined ? {} : { segmentIndex }),
      });
      if (!target) {
        return null;
      }
      onNavigate?.();
      if (target.expandCollapsedWorkMessageId) {
        setCollapsedWorkExpanded(target.expandCollapsedWorkMessageId, true);
      }
      setExpandedUserMessagesById((previous) => {
        const expandIds = [messageId, target.visibleMessageId];
        let changed = false;
        const next = { ...previous };
        for (const id of expandIds) {
          if (next[id] !== true) {
            next[id] = true;
            changed = true;
          }
        }
        return changed ? next : previous;
      });
      scrollLegendListToIndex(resolvedListRef, {
        index: target.rowIndex,
        animated: true,
        viewPosition: 0.2,
      });
      return target;
    };
    const clearJumpHighlightAfterDelay = () => {
      if (jumpHighlightTimeoutRef.current !== null) {
        window.clearTimeout(jumpHighlightTimeoutRef.current);
      }
      jumpHighlightTimeoutRef.current = window.setTimeout(() => {
        setHighlightedMessageId(null);
        jumpHighlightTimeoutRef.current = null;
      }, JUMP_HIGHLIGHT_DURATION_MS);
    };
    const cancelPendingFindFineScroll = () => {
      if (findFineScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(findFineScrollFrameRef.current);
        findFineScrollFrameRef.current = null;
      }
    };
    const applyActiveFindMatch = () => {
      const root = timelineRootRef.current;
      const match = activeFindMatchRef.current;
      applyActiveChatFindMatch(root, null);
      if (!root || match === null) {
        return;
      }
      const segmentSelector =
        match.segmentIndex === undefined
          ? ":not([data-chat-find-segment-index])"
          : `[data-chat-find-segment-index="${String(match.segmentIndex)}"]`;
      const scope = root.querySelector(
        `[data-chat-find-document-id="${cssAttributeSelectorValue(match.messageId)}"]${segmentSelector}`,
      );
      applyActiveChatFindMatch(scope, match);
    };
    const scheduleFindMatchFineScroll = (
      target: NonNullable<ReturnType<typeof resolveThreadFindJumpTarget>>,
    ) => {
      cancelPendingFindFineScroll();
      const deadlineMs = getMonotonicTimeMs() + FIND_FINE_SCROLL_RETRY_TIMEOUT_MS;
      let attempts = 0;
      const tick = () => {
        findFineScrollFrameRef.current = null;
        const root = timelineRootRef.current;
        if (!root) {
          return;
        }
        applyActiveFindMatch();
        const narrationId = target.collapsedNarrationMessageId;
        const scope =
          narrationId === undefined
            ? root
            : (root.querySelector(
                `[data-chat-find-narration-id="${cssAttributeSelectorValue(narrationId)}"]`,
              ) ?? root);
        const activeMatch = scope.querySelector('[data-chat-find-match="active"]');
        if (activeMatch instanceof HTMLElement) {
          activeMatch.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
          return;
        }
        if (narrationId !== undefined) {
          const narration = root.querySelector(
            `[data-chat-find-narration-id="${cssAttributeSelectorValue(narrationId)}"]`,
          );
          if (narration instanceof HTMLElement) {
            narration.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
            return;
          }
        }
        attempts += 1;
        if (getMonotonicTimeMs() <= deadlineMs && attempts < FIND_FINE_SCROLL_MAX_RETRY_FRAMES) {
          findFineScrollFrameRef.current = window.requestAnimationFrame(tick);
        }
      };
      findFineScrollFrameRef.current = window.requestAnimationFrame(tick);
    };
    const controller: MessagesTimelineController = {
      scrollToMessage: (messageId, options) => {
        cancelPendingFindFineScroll();
        const target = scrollToMessage(messageId, options?.segmentIndex);
        if (!target) {
          return;
        }
        setHighlightedMessageId(target.visibleMessageId);
        clearJumpHighlightAfterDelay();
        if (options?.fineScrollFind || target.collapsedNarrationMessageId) {
          scheduleFindMatchFineScroll(target);
        }
      },
      setActiveFindMatch: (match) => {
        activeFindMatchRef.current = match;
        applyActiveFindMatch();
      },
      scrollToWorkEntry: (entryId) => {
        const target = resolveWorkEntryJumpTarget(rowsRef.current, entryId);
        if (!target) return;
        onNavigate?.();
        const selector = `[data-subagent-run-card="${cssAttributeSelectorValue(target.cardEntryId)}"]`;
        const mounted = timelineRootRef.current?.querySelector(selector);
        // A card still at work is pinned under its folded turn's header: reach it
        // without opening "Worked for". Anything else in the fold opens it first.
        const pinnedOnScreen =
          mounted instanceof HTMLElement && !mounted.closest('[aria-hidden="true"], [inert]');
        if (target.expandCollapsedWorkMessageId && !pinnedOnScreen) {
          setCollapsedWorkExpanded(target.expandCollapsedWorkMessageId, true);
        }
        if (mounted instanceof HTMLElement) {
          mounted.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
          return;
        }
        // Not rendered yet (virtualized away): bring its row in, then center it.
        scrollLegendListToIndex(resolvedListRef, {
          index: target.rowIndex,
          animated: true,
          viewPosition: 0.3,
        });
      },
    };
    controllerRef.current = controller;
    return () => {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [controllerRef, onNavigate, resolvedListRef, setCollapsedWorkExpanded]);
  const tailContentRowId = useMemo(() => {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index]!;
      if (row.kind === "working" || row.kind === "worktree-setup") continue;
      // A work row emptied by the indicator's run is not content: the row above
      // keeps the live-tail spacing it had before the run started.
      if (isWorkRowYieldedToLiveToolCall(row, liveToolCallClaim)) continue;
      return row.id;
    }
    return null;
  }, [rows, liveToolCallClaim]);
  const tailScrollFrameRef = useRef<number | null>(null);
  const tailScrollTimeoutsRef = useRef<number[]>([]);
  const tailExpansionScrollSuppressedRef = useRef(false);
  const clearTailExpansionScrollTimers = useCallback(() => {
    if (tailScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(tailScrollFrameRef.current);
      tailScrollFrameRef.current = null;
    }
    for (const timeoutId of tailScrollTimeoutsRef.current) {
      window.clearTimeout(timeoutId);
    }
    tailScrollTimeoutsRef.current = [];
  }, []);
  const scrollTailExpansionToEnd = useCallback(() => {
    clearTailExpansionScrollTimers();
    if (tailExpansionScrollSuppressedRef.current) {
      return;
    }
    const scrollToEnd = () => {
      scrollLegendListToEnd(resolvedListRef);
    };
    tailScrollFrameRef.current = window.requestAnimationFrame(() => {
      tailScrollFrameRef.current = null;
      scrollToEnd();
    });
    for (const delay of [80, 180, 260]) {
      const timeoutId = window.setTimeout(scrollToEnd, delay);
      tailScrollTimeoutsRef.current.push(timeoutId);
    }
  }, [clearTailExpansionScrollTimers, resolvedListRef]);
  useEffect(() => clearTailExpansionScrollTimers, [clearTailExpansionScrollTimers]);
  const ignoreTimelineImageLoad = useCallback(() => {}, []);
  const latestEditableUserMessageId = editableUserMessageId ?? null;
  const previousRowCountRef = useRef(rows.length);
  useEffect(() => {
    const previousRowCount = previousRowCountRef.current;
    previousRowCountRef.current = rows.length;
    if (previousRowCount > 0 || rows.length === 0) {
      return;
    }
    onIsAtEndChange?.(true);
    const frameId = window.requestAnimationFrame(() => {
      scrollLegendListToEnd(resolvedListRef);
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [onIsAtEndChange, resolvedListRef, rows.length]);
  // Sent-message anchors (id + position in the virtualized row list) for the
  // navigation trail. Held in a ref so the viewability callback stays stable and
  // doesn't re-subscribe LegendList on every transcript change.
  const userMessageAnchors = useMemo<MessageTrailAnchor[]>(() => {
    const anchors: MessageTrailAnchor[] = [];
    structuralRows.forEach((row, index) => {
      if (row.kind === "message" && row.message.role === "user") {
        anchors.push({ id: row.message.id, rowIndex: index });
      }
    });
    return anchors;
  }, [structuralRows]);
  const userMessageAnchorsRef = useRef(userMessageAnchors);
  useLayoutEffect(() => {
    userMessageAnchorsRef.current = userMessageAnchors;
  }, [userMessageAnchors]);
  const emitTrailHighlightsForViewport = useCallback(
    (topRowIndex: number, bottomRowIndex: number) => {
      if (!onTrailHighlightsChange || !Number.isFinite(topRowIndex)) {
        return;
      }
      onTrailHighlightsChange(
        resolveActiveTrailSnapshot(userMessageAnchorsRef.current, topRowIndex, bottomRowIndex),
      );
    },
    [onTrailHighlightsChange],
  );
  // Scroll events can fire several times per frame (smooth scrolls, streaming
  // re-sticks); the trail-highlight derivation is coalesced to one per frame.
  // At-end ownership stays synchronous: ChatView's auto-follow layout effect
  // reads it via a ref in the same frame, and a deferred update would let a
  // scheduled scrollToEnd override a user gesture that just scrolled away.
  const listScrollFrameRef = useRef<number | null>(null);
  const scrollbarHideTimerRef = useRef<number | null>(null);
  const scrollbarElementRef = useRef<HTMLElement | null>(null);
  const revealChatScrollbar = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    scrollbarElementRef.current = element;
    if (!element.hasAttribute("data-chat-scrollbar-active")) {
      element.setAttribute("data-chat-scrollbar-active", "true");
    }
    if (scrollbarHideTimerRef.current !== null) {
      window.clearTimeout(scrollbarHideTimerRef.current);
    }
    scrollbarHideTimerRef.current = window.setTimeout(() => {
      scrollbarHideTimerRef.current = null;
      scrollbarElementRef.current?.removeAttribute("data-chat-scrollbar-active");
    }, 900);
  }, []);
  useEffect(() => {
    return () => {
      if (listScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(listScrollFrameRef.current);
        listScrollFrameRef.current = null;
      }
      if (scrollbarHideTimerRef.current !== null) {
        window.clearTimeout(scrollbarHideTimerRef.current);
        scrollbarHideTimerRef.current = null;
      }
      scrollbarElementRef.current?.removeAttribute("data-chat-scrollbar-active");
      scrollbarElementRef.current?.removeAttribute("data-chat-scrollbar-edge");
    };
  }, []);
  const handleListScroll = useCallback<NonNullable<MessagesTimelineProps["onMessagesScroll"]>>(
    (event) => {
      const target = scrollbarElementRef.current;
      if (
        target &&
        (target.hasAttribute("data-chat-scrollbar-active") ||
          target.hasAttribute("data-chat-scrollbar-edge") ||
          document.activeElement === target)
      ) {
        revealChatScrollbar(target);
      }
      onMessagesScroll?.(event);
      const state = readLegendListState(resolvedListRef);
      if (!state) {
        return;
      }
      tailExpansionScrollSuppressedRef.current = !state.isAtEnd;
      if (!state.isAtEnd) {
        clearTailExpansionScrollTimers();
      }
      onIsAtEndChange?.(state.isAtEnd);
      if (!onTrailHighlightsChange || listScrollFrameRef.current !== null) {
        return;
      }
      listScrollFrameRef.current = window.requestAnimationFrame(() => {
        listScrollFrameRef.current = null;
        const frameState = readLegendListState(resolvedListRef);
        if (frameState) {
          emitTrailHighlightsForViewport(frameState.start, frameState.end);
        }
      });
    },
    [
      clearTailExpansionScrollTimers,
      emitTrailHighlightsForViewport,
      onIsAtEndChange,
      onMessagesScroll,
      onTrailHighlightsChange,
      resolvedListRef,
      revealChatScrollbar,
    ],
  );
  const suppressTailExpansionScroll = useCallback(() => {
    tailExpansionScrollSuppressedRef.current = true;
    clearTailExpansionScrollTimers();
  }, [clearTailExpansionScrollTimers]);
  // These retries only preserve an existing bottom stick while tail content
  // settles. A direct user gesture owns the viewport immediately and must
  // cancel every delayed re-stick scheduled by an earlier image/disclosure.
  const handleMessagesPointerCancel = useCallback<
    NonNullable<MessagesTimelineProps["onMessagesPointerCancel"]>
  >(
    (event) => {
      clearTailExpansionScrollTimers();
      onMessagesPointerCancel?.(event);
    },
    [clearTailExpansionScrollTimers, onMessagesPointerCancel],
  );
  const handleMessagesPointerDown = useCallback<
    NonNullable<MessagesTimelineProps["onMessagesPointerDown"]>
  >(
    (event) => {
      clearTailExpansionScrollTimers();
      if (event.currentTarget instanceof HTMLElement) {
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX >= rect.right - 20) {
          revealChatScrollbar(event.currentTarget);
        }
      }
      onMessagesPointerDown?.(event);
    },
    [clearTailExpansionScrollTimers, onMessagesPointerDown, revealChatScrollbar],
  );
  const handleMessagesTouchMove = useCallback<
    NonNullable<MessagesTimelineProps["onMessagesTouchMove"]>
  >(
    (event) => {
      suppressTailExpansionScroll();
      if (event.currentTarget instanceof HTMLElement) {
        revealChatScrollbar(event.currentTarget);
      }
      onMessagesTouchMove?.(event);
    },
    [onMessagesTouchMove, revealChatScrollbar, suppressTailExpansionScroll],
  );
  const handleMessagesTouchStart = useCallback<
    NonNullable<MessagesTimelineProps["onMessagesTouchStart"]>
  >(
    (event) => {
      clearTailExpansionScrollTimers();
      onMessagesTouchStart?.(event);
    },
    [clearTailExpansionScrollTimers, onMessagesTouchStart],
  );
  const handleMessagesWheel = useCallback<NonNullable<MessagesTimelineProps["onMessagesWheel"]>>(
    (event) => {
      suppressTailExpansionScroll();
      if (event.currentTarget instanceof HTMLElement) {
        revealChatScrollbar(event.currentTarget);
      }
      onMessagesWheel?.(event);
    },
    [onMessagesWheel, revealChatScrollbar, suppressTailExpansionScroll],
  );
  const handleEmbeddedScrollIntent = useCallback(
    (upward: boolean) => {
      suppressTailExpansionScroll();
      onEmbeddedScrollIntent?.(upward);
    },
    [onEmbeddedScrollIntent, suppressTailExpansionScroll],
  );
  const inlineVisualActions = useMemo(
    () => ({ cwd: markdownCwd, onSendChoice: onSendVisualChoice }),
    [markdownCwd, onSendVisualChoice],
  );
  // Replies place visuals in their text with an embed fence; the markdown asks
  // for the visual by id and draws it right there, as part of the answer.
  const renderInlineVisual = useCallback(
    (visualId: string) => {
      const visual = inlineVisualsById.get(visualId);
      if (visual === undefined || !threadId) return null;
      return (
        <InlineVisual
          threadId={ThreadId.makeUnsafe(threadId)}
          visual={visual}
          actions={inlineVisualActions}
          onScrollIntent={handleEmbeddedScrollIntent}
        />
      );
    },
    [handleEmbeddedScrollIntent, inlineVisualActions, inlineVisualsById, threadId],
  );
  // One embed resolver per assistant message, so the context value a row hands its
  // memoized markdown keeps its identity whenever that row re-renders.
  const resolveInlineVisualEmbed = useMemo(
    () => createInlineVisualEmbedResolverCache(inlineVisualOwners, renderInlineVisual),
    [inlineVisualOwners, renderInlineVisual],
  );
  const handleViewableItemsChanged = useCallback<
    NonNullable<ComponentProps<typeof LegendList>["onViewableItemsChanged"]>
  >(
    ({ viewableItems }) => {
      let topIndex = Number.POSITIVE_INFINITY;
      let bottomIndex = Number.NEGATIVE_INFINITY;
      for (const token of viewableItems) {
        if (token.isViewable) {
          topIndex = Math.min(topIndex, token.index);
          bottomIndex = Math.max(bottomIndex, token.index);
        }
      }
      emitTrailHighlightsForViewport(topIndex, bottomIndex);
    },
    [emitTrailHighlightsForViewport],
  );
  useEffect(() => {
    if (!onTrailHighlightsChange) {
      return;
    }
    const frameId = window.requestAnimationFrame(() => {
      const state = readLegendListState(resolvedListRef);
      if (state) {
        emitTrailHighlightsForViewport(state.start, state.end);
      }
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [emitTrailHighlightsForViewport, onTrailHighlightsChange, resolvedListRef, rows.length]);
  const toggleFileChangesExpanded = useCallback((turnId: TurnId) => {
    setExpandedFileChangesByTurnId((current) => ({
      ...current,
      [turnId]: !(current[turnId] ?? true),
    }));
  }, []);
  const toggleFileListExpanded = useCallback((turnId: TurnId) => {
    setExpandedFileListByTurnId((current) => ({
      ...current,
      [turnId]: !(current[turnId] ?? false),
    }));
  }, []);
  const cancelUserMessageEdit = useCallback(() => {
    setEditingUserMessageId(null);
  }, []);
  const startUserMessageEdit = useCallback((messageId: MessageId) => {
    setEditingUserMessageId(messageId);
  }, []);
  const submitUserMessageEdit = useCallback(
    (messageId: MessageId, text: string, allowEmpty = false) => {
      if (!onEditUserMessage) {
        return Promise.resolve();
      }
      const nextText = text.trim();
      if (!nextText && !allowEmpty) {
        return Promise.resolve();
      }
      setSubmittingEditedUserMessageId(messageId);
      // Promise chain instead of async/try-finally: React Compiler does not yet
      // support try/finally, and it would skip optimizing this whole component.
      return Promise.resolve(onEditUserMessage(messageId, nextText))
        .then((saved) => {
          if (saved) {
            cancelUserMessageEdit();
          }
        })
        .finally(() => {
          setSubmittingEditedUserMessageId(null);
        });
    },
    [cancelUserMessageEdit, onEditUserMessage],
  );

  // The settled turn header ("Worked for" and its disclosure). It opens the response: the terminal message renders
  // it, unless the turn kept visuals, whose first row renders it instead so
  // the visuals and the answer read as one block below it.
  const renderSettledTurnHeader = (row: Extract<MessagesTimelineRow, { kind: "message" }>) => {
    const knownAbsoluteFilePaths = knownAbsoluteFilePathsForRow(row);
    const collapsedTurnItems = row.collapsedTurnItems?.filter(
      (item) =>
        item.kind !== "work" ||
        !(
          item.entry.synaraThreadCreation ||
          item.entry.canvasTurn ||
          item.entry.computerSetupRequired ||
          item.entry.computerControlDenied ||
          isPinnedSubagentRunEntry(item.entry, liveSubagentRunEntryIds)
        ),
    );
    const hasCollapsedWork = Boolean(collapsedTurnItems && collapsedTurnItems.length > 0);
    // A response a background task woke continues the reply above it; its
    // "Resumed: …" line marks where the new part starts even with no work to fold.
    const showsHeaderWithoutWork =
      row.turnHeader !== undefined &&
      (row.turnHeader.outcome !== "completed" || (row.turnHeader.resumedBy?.length ?? 0) > 0);
    const isCollapsedWorkExpanded = hasCollapsedWork
      ? (expandedCollapsedWork[row.message.id] ?? false)
      : false;
    const settledCollapseTransition = isCollapsedWorkExpanded
      ? undefined
      : settledTurnCollapseTransitions[row.message.id];
    const renderCollapsedTurnItem = (item: CollapsedTurnItem, keyPrefix: string) => {
      if (item.kind === "work") {
        const workRowKey = `${keyPrefix}:work:${row.message.id}:${item.id}`;
        return (
          <TimelineWorkEntryRow
            key={workRowKey}
            workEntry={item.entry}
            chatMetaFontSizePx={appTypographyScale.chatMetaPx}
            textFontSizePx={normalizedChatFontSizePx}
            density="compact"
            reasoningExpanded={!foldWork}
            mutedProse
            markdownCwd={markdownCwd}
            threadId={threadId}
            onImageExpand={onImageExpand}
            timestampFormat={timestampFormat}
            {...(onOpenAgentActivity ? { onOpenAgentActivity } : {})}
            {...(onOpenAutomation ? { onOpenAutomation } : {})}
            {...(computerControlEnabled !== undefined ? { computerControlEnabled } : {})}
            {...(onEnableComputerControl ? { onEnableComputerControl } : {})}
          />
        );
      }
      return (
        <div
          key={`${keyPrefix}:narration:${row.message.id}:${item.id}`}
          // The stack's 14px gap is the same step a live turn gives text.
          className={cn("first:pt-0.5", MUTED_LABEL_TEXT_CLASS_NAME)}
          data-chat-find-narration-id={item.message.id}
          data-chat-find-document-id={item.message.id}
        >
          <ChatMarkdown
            text={item.message.text}
            cwd={markdownCwd}
            threadId={threadId}
            imageAttachments={item.message.attachments}
            previewVideoLinks
            directionMode="auto-blocks"
            isStreaming={false}
            style={{ ...chatTypographyStyle, color: MUTED_LABEL_TEXT_COLOR }}
            shareParse
            onImageExpand={onImageExpand}
            knownAbsoluteFilePaths={knownAbsoluteFilePaths}
            {...threadFindMarkdownProps(findHighlight, item.message.id)}
          />
        </div>
      );
    };
    const renderCollapsedTurnChunk = (chunk: CollapsedTurnChunk, keyPrefix: string) => {
      if (chunk.kind === "item") {
        return renderCollapsedTurnItem(chunk.item, keyPrefix);
      }
      const summary = summarizeToolCallGroup(chunk.entries, t);
      if (!summary) {
        return chunk.entries.map((entry) =>
          renderCollapsedTurnItem({ kind: "work", id: entry.id, entry }, keyPrefix),
        );
      }
      const summaryOverrideKey = `turn:${row.message.id}:${chunk.id}`;
      return (
        <ToolCallGroupSummaryRow
          key={`${keyPrefix}:tool-group:${row.message.id}:${chunk.id}`}
          summary={summary}
          open={toolGroupSummaryOverrides[summaryOverrideKey] ?? false}
          onToggle={(open) => setToolGroupSummaryOpen(summaryOverrideKey, open)}
          fontSizePx={normalizedChatFontSizePx}
          renderChildren={() => (
            <div className={WORK_ROW_DISCLOSED_CLASS_NAME}>
              {chunk.entries.map((entry) =>
                renderCollapsedTurnItem({ kind: "work", id: entry.id, entry }, keyPrefix),
              )}
            </div>
          )}
        />
      );
    };
    return (
      <>
        {settledCollapseTransition && (
          <div
            aria-hidden="true"
            inert
            // The clone is visual-only for the entire close transition; keep it inert
            // even while the inner DisclosureRegion starts open for its first frame.
            className="pointer-events-none mb-3 select-none"
            data-settled-turn-collapse-transition="true"
          >
            <DisclosureRegion
              open={settledCollapseTransition.open}
              contentClassName={cn(WORK_ROW_STACK_CLASS_NAME, "pb-2.5")}
            >
              {chunkCollapsedTurnItems(settledCollapseTransition.items).map((chunk) =>
                renderCollapsedTurnChunk(chunk, "settling-turn-close"),
              )}
            </DisclosureRegion>
          </div>
        )}
        {row.turnHeader && (hasCollapsedWork || showsHeaderWithoutWork) && !conversationOnly && (
          <div className="mb-3">
            {hasCollapsedWork ? (
              <Collapsible
                className="group/collapsed-work"
                open={isCollapsedWorkExpanded}
                onOpenChange={(open) => {
                  setCollapsedWorkExpanded(row.message.id, open);
                }}
              >
                <TurnHeaderLine
                  kind="settled"
                  header={row.turnHeader}
                  fontSize={chatTypographyStyle.fontSize}
                  disclosure={{
                    open: isCollapsedWorkExpanded,
                    renderTrigger: (content) => (
                      <CollapsibleTrigger
                        // ChatView's click anchor preserves this trigger's screen position
                        // while the disclosure height animates, so opening it should not tail-scroll.
                        className="inline-flex min-w-0 items-center text-left transition-colors duration-200 hover:text-foreground"
                      >
                        {content}
                      </CollapsibleTrigger>
                    ),
                  }}
                />
                <CollapsiblePanel>
                  <div
                    className={disclosureContentClassName(
                      isCollapsedWorkExpanded,
                      cn(WORK_ROW_STACK_CLASS_NAME, "mb-2.5"),
                    )}
                  >
                    {chunkCollapsedTurnItems(collapsedTurnItems!).map((chunk) =>
                      renderCollapsedTurnChunk(chunk, "collapsed-panel"),
                    )}
                  </div>
                </CollapsiblePanel>
                {/* The hairline closes "Worked for"; a resumed turn's line stands alone. */}
                {row.turnHeader.resumedBy?.length ? null : (
                  <div className="h-px w-full bg-border" />
                )}
              </Collapsible>
            ) : showsHeaderWithoutWork ? (
              <TurnHeaderLine
                kind="settled"
                header={row.turnHeader}
                fontSize={chatTypographyStyle.fontSize}
              />
            ) : null}
          </div>
        )}
      </>
    );
  };

  // The threads a turn created: links in a conversation-only view, the live card otherwise.
  const renderSynaraThreadCreation = (
    creation: NonNullable<WorkLogEntry["synaraThreadCreation"]>,
  ) =>
    conversationOnly ? (
      <p key={creation.operationId} className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-ui">
        {creation.threads.map((thread) => (
          <button
            key={thread.threadId}
            type="button"
            className="text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground/70"
            onClick={() => onOpenThread?.(ThreadId.makeUnsafe(thread.threadId))}
          >
            {thread.title}
          </button>
        ))}
      </p>
    ) : (
      <div key={creation.operationId} className="mt-2 mb-4">
        <SynaraThreadCreationCard
          creation={creation}
          {...(onOpenThread
            ? {
                onOpenThread: (createdThreadId) =>
                  onOpenThread(ThreadId.makeUnsafe(createdThreadId)),
              }
            : {})}
        />
      </div>
    );

  const renderRowContent = (row: MessagesTimelineRow) => (
    <div
      ref={observeTimelineRow}
      className={cn(
        CHAT_COLUMN_FRAME_CLASS_NAME,
        "px-1 transition-colors duration-500",
        // The live tail keeps one 14px work-row step above "Thinking" (pb-3 plus the
        // assistant body's 2px bottom padding), the same rhythm tool rows keep.
        row.kind === "working"
          ? "pb-1"
          : isWorkRowYieldedToLiveToolCall(row, liveToolCallClaim)
            ? null
            : row.kind === "message" &&
                row.message.role === "assistant" &&
                row.assistantTurnInProgress &&
                row.id === tailContentRowId
              ? "pb-3"
              : row.kind === "work" || row.kind === "message-segment"
                ? "pb-3.5"
                : row.kind === "working-header" ||
                    (row.kind === "message" && row.message.role === "assistant") ||
                    row.kind === "inline-visual"
                  ? "pb-2"
                  : "pb-4",
        row.kind === "message" && row.message.role === "assistant" ? "group/assistant" : null,
        (row.kind === "message" || row.kind === "message-segment") &&
          row.message.id === highlightedMessageId
          ? "rounded-xl bg-[var(--color-background-elevated-secondary)]"
          : null,
        enteringMessageRowIds.has(row.id) ? "chat-message-send-enter" : null,
      )}
      data-timeline-row-kind={row.kind}
      data-message-id={
        row.kind === "message" || row.kind === "message-segment" ? row.message.id : undefined
      }
      data-message-role={
        row.kind === "message" || row.kind === "message-segment" ? row.message.role : undefined
      }
    >
      {forkDividerBeforeRowId === row.id ? forkSourceDivider : null}
      {row.kind === "work" &&
        row.groupedEntries.map((entry) =>
          entry.turnFailure?.usageLimit ? (
            <div key={entry.id} data-turn-failure={entry.turnId ?? entry.id}>
              <UsageLimitPauseDivider
                provider={entry.turnFailure.provider}
                createdAt={entry.createdAt}
                cause={entry.turnFailure.cause}
                timestampFormat={timestampFormat}
                onContinue={
                  entry.turnId && entry.turnId === recoverableTurnId && onContinueFailedTurn
                    ? () => {
                        void onContinueFailedTurn(entry.turnId!);
                      }
                    : undefined
                }
                continueDisabled={turnRecoveryDisabled ?? false}
              />
            </div>
          ) : entry.turnFailure ? (
            <div key={entry.id} data-turn-failure={entry.turnId ?? entry.id}>
              <ThreadErrorBanner
                title={t("chat:taskInterrupted")}
                error={entry.turnFailure.message}
                {...(entry.turnId && entry.turnId === recoverableTurnId && onContinueFailedTurn
                  ? {
                      onContinue: () => {
                        void onContinueFailedTurn(entry.turnId!);
                      },
                      ...(onChangeRecoveryModel ? { onChangeModel: onChangeRecoveryModel } : {}),
                    }
                  : {})}
                recoveryDisabled={turnRecoveryDisabled ?? false}
              />
            </div>
          ) : null,
        )}
      {row.kind === "work" &&
        row.groupedEntries.map((workEntry) =>
          workEntry.providerHandoff ? (
            <ProviderHandoffDivider
              key={`provider-handoff:${workEntry.id}`}
              info={workEntry.providerHandoff}
            />
          ) : null,
        )}
      {row.kind === "work" &&
        !conversationOnly &&
        (() => {
          const groupId = row.id;
          // Creation milestones render as their card after this list.
          // The provider's actual Synara MCP tool rows remain visible here.
          // Handoff boundaries render as the divider above, not as work rows.
          // The call the working indicator wears is left to it; the rest of its
          // run stays here, folded into a summary the reader can open.
          const groupedEntries = withoutLiveToolCallRun(
            standaloneWorkGroupListEntries(row.groupedEntries),
            groupId === liveToolCallGroupId ? liveToolCallChunkId : null,
            liveToolCallEntryOnly,
          );
          if (groupedEntries.length === 0) {
            return null;
          }
          const renderEntryRow = (workEntry: WorkLogEntry) => (
            <TimelineWorkEntryRow
              key={`work-row:${workEntry.id}`}
              workEntry={workEntry}
              chatMetaFontSizePx={appTypographyScale.chatMetaPx}
              textFontSizePx={normalizedChatFontSizePx}
              density="compact"
              reasoningExpanded={!foldWork}
              markdownCwd={markdownCwd}
              threadId={threadId}
              onImageExpand={onImageExpand}
              timestampFormat={timestampFormat}
              {...(onOpenAgentActivity ? { onOpenAgentActivity } : {})}
              {...(onOpenAutomation ? { onOpenAutomation } : {})}
              {...(computerControlEnabled !== undefined ? { computerControlEnabled } : {})}
              {...(onEnableComputerControl ? { onEnableComputerControl } : {})}
            />
          );
          if (groupedEntries.every((entry) => entry.subagentRun)) {
            return renderEntryRow(mergeSubagentRunEntries(groupedEntries));
          }
          const isExpanded = expandedWorkGroupsState[groupId] ?? false;
          const plannedRenderChunks = planWorkEntryRenderChunks(groupedEntries, foldWork);
          const cappedRenderPlan = capOpenWorkEntryRenderChunks(plannedRenderChunks, {
            expanded: isExpanded,
            maxVisibleEntries: maxVisibleWorkEntries,
            keep: "last",
            // The capability-denied card carries the only affordance to unblock
            // the agent, so it must never disappear behind the "Show more" cap.
            // Nor does the subagent card: the "N running" chip scrolls to it.
            shouldCapEntry: (workEntry) =>
              !workEntry.computerControlDenied &&
              !workEntry.computerSetupRequired &&
              !workEntry.subagentRun,
          });
          const renderChunks = cappedRenderPlan.chunks;
          const hasCollapsedChunk = renderChunks.some(isFoldedWorkEntryChunk);
          if (hasCollapsedChunk) {
            return (
              <div className={WORK_ROW_STACK_CLASS_NAME}>
                <div className={WORK_ROW_STACK_CLASS_NAME}>
                  {renderChunks.map((chunk) => {
                    const summary = chunk.summary;
                    if (!summary) return chunk.entries.map(renderEntryRow);
                    const summaryKey = `${groupId}:${chunk.id}`;
                    return (
                      <ToolCallGroupSummaryRow
                        key={`tool-summary:${summaryKey}`}
                        summary={summary}
                        open={toolGroupSummaryOverrides[summaryKey] ?? false}
                        onToggle={(open) => setToolGroupSummaryOpen(summaryKey, open)}
                        fontSizePx={normalizedChatFontSizePx}
                        renderChildren={() => (
                          <div className={WORK_ROW_DISCLOSED_CLASS_NAME}>
                            {chunk.entries.map(renderEntryRow)}
                          </div>
                        )}
                      />
                    );
                  })}
                </div>
                {cappedRenderPlan.hasOverflow && (
                  <div className="py-0.5">
                    <button
                      type="button"
                      className={cn(
                        "leading-5 transition-colors duration-150 hover:text-foreground",
                        MUTED_LABEL_TEXT_CLASS_NAME,
                      )}
                      style={{ fontSize: `${normalizedChatFontSizePx}px` }}
                      onClick={() => handleToggleWorkGroup(groupId)}
                    >
                      {isExpanded
                        ? t("workspace:timeline_showLess")
                        : t("chat:showMore", { value0: cappedRenderPlan.hiddenEntryCount })}
                    </button>
                  </div>
                )}
              </div>
            );
          }
          const hasOverflow =
            collapsibleHiddenRowCount(groupedEntries.length, maxVisibleWorkEntries) > 0;
          const visibleEntries =
            hasOverflow && !isExpanded
              ? groupedEntries.slice(-maxVisibleWorkEntries)
              : groupedEntries;
          const hiddenCount = groupedEntries.length - visibleEntries.length;
          const showOverflowToggle = hasOverflow;

          return (
            <div className={WORK_ROW_STACK_CLASS_NAME}>
              <div className={WORK_ROW_STACK_CLASS_NAME}>{visibleEntries.map(renderEntryRow)}</div>
              {showOverflowToggle && (
                <div className="py-0.5">
                  <button
                    type="button"
                    className={cn(
                      "leading-5 transition-colors duration-150 hover:text-foreground",
                      MUTED_LABEL_TEXT_CLASS_NAME,
                    )}
                    style={{ fontSize: `${normalizedChatFontSizePx}px` }}
                    onClick={() => handleToggleWorkGroup(groupId)}
                  >
                    {isExpanded
                      ? t("workspace:timeline_showLess")
                      : t("chat:showMore", { value0: hiddenCount })}
                  </button>
                </div>
              )}
            </div>
          );
        })()}
      {row.kind === "work" &&
        synaraThreadCreationsOf(row.groupedEntries).map(renderSynaraThreadCreation)}

      {row.kind === "work" &&
        conversationOnly &&
        (() => {
          // SynMate cards (delegations, choices, reports) read as part of the mate's chat.
          const matesNotices = row.groupedEntries.flatMap((workEntry) =>
            workEntry.matesNotice ? [{ entry: workEntry, notice: workEntry.matesNotice }] : [],
          );
          if (matesNotices.length === 0) {
            return null;
          }
          return (
            <div className="chat-message-segment flex w-full flex-col items-start gap-1.5 pl-[2px] pr-[2px]">
              <Suspense fallback={null}>
                {matesNotices.map(({ entry, notice }) => (
                  <LazyMatesNoticeRow
                    key={`mates:${entry.id}`}
                    entryId={entry.id}
                    notice={notice}
                    threadId={threadId ? ThreadId.makeUnsafe(threadId) : null}
                  />
                ))}
              </Suspense>
            </div>
          );
        })()}

      {row.kind === "work" &&
        conversationOnly &&
        (() => {
          // Server-posted coordinator monitor rows (worker settled / stuck /
          // batch roll-up) read as part of the coordinator's chat reply —
          // left-aligned body text in the message column, not centered pills
          // or work entries.
          const notices = row.groupedEntries.flatMap((workEntry) =>
            workEntry.synaraWorkerNotice
              ? [{ entry: workEntry, notice: workEntry.synaraWorkerNotice }]
              : [],
          );
          if (notices.length === 0) {
            return null;
          }
          return (
            <div className="chat-message-segment flex w-full flex-col items-start gap-1.5">
              {notices.map(({ entry, notice }) => (
                <WorkerMonitorNoticePill
                  key={`worker-monitor:${entry.id}`}
                  entry={entry}
                  notice={notice}
                  {...(onOpenThread ? { onOpenThread } : {})}
                />
              ))}
            </div>
          );
        })()}

      {row.kind === "message-segment" &&
        (() => {
          const segmentText =
            row.message.textSegments?.[row.segmentIndex]?.text ?? row.message.text;
          if (segmentText.trim().length === 0) {
            return null;
          }
          return (
            <div
              className="chat-message-segment flex flex-col gap-1.5"
              data-chat-find-document-id={row.message.id}
              data-chat-find-segment-index={row.segmentIndex}
            >
              {/* Interleaved slices are the assistant's own text: same tone and
                  left edge as its reply, so no inset of their own. */}
              <InlineVisualEmbedContext.Provider value={resolveInlineVisualEmbed(row.message.id)}>
                <ChatMarkdown
                  text={segmentText}
                  cwd={markdownCwd}
                  threadId={threadId}
                  imageAttachments={row.message.attachments}
                  previewVideoLinks
                  directionMode="auto-blocks"
                  isStreaming={false}
                  style={chatTypographyStyle}
                  shareParse
                  onImageExpand={onImageExpand}
                  {...threadFindMarkdownProps(findHighlight, row.message.id, row.segmentIndex)}
                />
              </InlineVisualEmbedContext.Provider>
            </div>
          );
        })()}
      {row.kind === "message" &&
        row.message.role === "user" &&
        (() => {
          // A mate's delegation arrives as a long prompt; show who asked and the brief instead.
          if (row.message.id.startsWith(MATE_DELEGATION_MESSAGE_PREFIX)) {
            return (
              <Suspense fallback={null}>
                <LazyMatesMessageFromRow messageId={row.message.id} />
              </Suspense>
            );
          }
          const userImages = (row.message.attachments ?? []).filter(
            (
              attachment,
            ): attachment is Extract<
              NonNullable<TimelineMessage["attachments"]>[number],
              { type: "image" }
            > => attachment.type === "image",
          );
          const assistantSelections = (row.message.attachments ?? []).filter(
            (
              attachment,
            ): attachment is Extract<
              NonNullable<TimelineMessage["attachments"]>[number],
              { type: "assistant-selection" }
            > => attachment.type === "assistant-selection",
          );
          const userFiles = (row.message.attachments ?? []).filter(
            (
              attachment,
            ): attachment is Extract<
              NonNullable<TimelineMessage["attachments"]>[number],
              { type: "file" }
            > => attachment.type === "file",
          );
          const displayedUserMessage = deriveDisplayedUserMessageState(row.message.text, {
            hideImageOnlyBootstrapPrompt:
              userImages.length > 0 || userFiles.length > 0 || assistantSelections.length > 0,
            messageId: row.message.id,
          });
          const renderedAssistantSelections =
            assistantSelections.length > 0
              ? assistantSelections
              : displayedUserMessage.assistantSelections.map((selection, index) => ({
                  type: "assistant-selection" as const,
                  id: `fallback-selection-${row.message.id}-${index}`,
                  assistantMessageId: selection.assistantMessageId,
                  text: selection.text,
                }));
          const terminalContexts = displayedUserMessage.contexts;
          const renderedFileComments = displayedUserMessage.fileComments;
          const renderedPastedTexts = displayedUserMessage.pastedTexts;
          const renderedPullRequestContexts = displayedUserMessage.pullRequestContexts;
          const renderedBrowserAnnotations = displayedUserMessage.browserAnnotations;
          const userMessageText = displayedUserMessage.visibleText;
          const messageWorkItems = hubWorkItemsByMessageId?.get(row.message.id);
          const userMessageExpanded = expandedUserMessagesById[row.message.id] ?? false;
          const showUserText = userMessageText.trim().length > 0 || terminalContexts.length > 0;
          const canRevertAgentWork = typeof row.revertTurnCount === "number";
          const isEditingThisMessage = editingUserMessageId === row.message.id;
          const isSubmittingThisEdit = submittingEditedUserMessageId === row.message.id;
          const showEditUserMessage =
            Boolean(onEditUserMessage) &&
            row.message.id === latestEditableUserMessageId &&
            (displayedUserMessage.copyText.trim().length > 0 ||
              renderedBrowserAnnotations.length > 0);
          const hasLeadingMedia = hasLeadingUserMedia({
            imageCount: userImages.length,
            fileCount: userFiles.length,
            assistantSelectionCount: renderedAssistantSelections.length,
            browserAnnotationCount: renderedBrowserAnnotations.length,
            fileCommentCount: renderedFileComments.length,
            pastedTextCount: renderedPastedTexts.length,
            pullRequestContextCount: renderedPullRequestContexts.length,
          });
          const isTailContentRow = row.id === tailContentRowId;
          const showCrossTaskOrigin =
            crossTaskOrigin !== null && row.message.id === firstUserMessageId;
          const matesHubBrief =
            showCrossTaskOrigin && matesSourceMate
              ? hubWorkBriefFromPrompt(row.message.text)
              : null;
          if (matesSourceMate && matesHubBrief !== null) {
            return (
              <Suspense fallback={null}>
                <LazyMatesHubBriefRow
                  mate={matesSourceMate}
                  brief={matesHubBrief}
                  sentAt={row.message.createdAt}
                  threadId={threadId ? ThreadId.makeUnsafe(threadId) : null}
                />
              </Suspense>
            );
          }
          // A subagent's brief (and later messages from its parent) came from the
          // launching agent, not the user: a card, not a sent bubble.
          if (subagentThread && row.message.dispatchOrigin === "agent") {
            return (
              <SubagentBriefCard
                parentTitle={subagentThread.parentTitle}
                text={userMessageText}
                timestamp={formatDayAwareTimestamp(
                  row.message.createdAt,
                  timestampFormat,
                  undefined,
                  formatLocale,
                )}
                markdownCwd={markdownCwd}
                textStyle={chatTypographyStyle}
              />
            );
          }
          return (
            <div className="flex w-full flex-col gap-3">
              {showCrossTaskOrigin ? (
                <CrossTaskOriginLabel
                  origin={crossTaskOrigin}
                  {...(onOpenThread ? { onOpenSourceThread: onOpenThread } : {})}
                />
              ) : null}
              <div className="flex w-full justify-end">
                <div
                  className={cn(
                    "group flex flex-col items-end gap-px",
                    isEditingThisMessage ? "w-full max-w-full" : "max-w-[80%]",
                  )}
                >
                  {/* Keep user-message chrome outside the bubble so the message reads as one simple block. */}
                  {/* The cross-task origin label already attributes this turn to another Synara thread,
                      so suppress the dispatch chip here to avoid a duplicate "Sent by …" marker. */}
                  {showCrossTaskOrigin ? null : (
                    <UserDispatchModeChip
                      dispatchMode={row.message.dispatchMode}
                      dispatchOrigin={row.message.dispatchOrigin}
                      hasLeadingMedia={hasLeadingMedia}
                    />
                  )}
                  {renderedAssistantSelections.length > 0 && (
                    <div className="mb-1 flex max-w-[240px] flex-wrap justify-end gap-1.5 self-end">
                      <AssistantSelectionsSummaryChip selections={renderedAssistantSelections} />
                    </div>
                  )}
                  {renderedBrowserAnnotations.length > 0 && (
                    <div className="mb-1 flex w-full max-w-[28rem] justify-end self-end">
                      <BrowserAnnotationStrip
                        annotations={renderedBrowserAnnotations}
                        className="justify-end"
                      />
                    </div>
                  )}
                  {renderedFileComments.length > 0 && (
                    <div className="mb-1 flex max-w-[240px] flex-wrap justify-end gap-1.5 self-end">
                      <FileCommentsSummaryChip comments={renderedFileComments} />
                    </div>
                  )}
                  {renderedPastedTexts.length > 0 && (
                    <div className="mb-1 flex max-w-full flex-col items-end gap-1.5 self-end">
                      {renderedPastedTexts.map((pasted) => (
                        <UserMessagePastedTextCard
                          key={pasted.index}
                          text={pasted.text}
                          metrics={{ lineCount: pasted.lineCount, charCount: pasted.charCount }}
                        />
                      ))}
                    </div>
                  )}
                  {renderedPullRequestContexts.length > 0 && (
                    <div className="mb-1 flex max-w-full flex-col items-end gap-1.5 self-end">
                      {renderedPullRequestContexts.map((context) => (
                        <UserMessagePullRequestContextCard
                          key={context.index}
                          scope={context.scope}
                          itemKind={context.itemKind}
                          title={context.title}
                          subtitle={context.subtitle}
                          text={context.text}
                        />
                      ))}
                    </div>
                  )}
                  {userFiles.length > 0 && (
                    <div className="mb-1 flex max-w-[280px] flex-wrap justify-end gap-1.5 self-end">
                      {userFiles.map((file) => (
                        <FileAttachmentChip key={file.id} file={file} />
                      ))}
                    </div>
                  )}
                  {userImages.length > 0 && (
                    <div
                      className={cn(
                        "flex max-w-[240px] flex-wrap justify-end gap-2 self-end",
                        showUserText && "mb-1",
                      )}
                    >
                      {userImages.map((image) => (
                        <UserImageAttachmentThumbnail
                          key={image.id}
                          image={image}
                          userImages={userImages}
                          onImageExpand={onImageExpand}
                          onTimelineImageLoad={
                            isTailContentRow ? scrollTailExpansionToEnd : ignoreTimelineImageLoad
                          }
                          resolvedTheme={resolvedTheme}
                        />
                      ))}
                    </div>
                  )}
                  {isEditingThisMessage ? (
                    <UserMessageEditForm
                      key={row.message.id}
                      initialValue={displayedUserMessage.copyText}
                      disabled={isSubmittingThisEdit || isRevertingCheckpoint}
                      allowEmpty={renderedBrowserAnnotations.length > 0}
                      chatTypographyStyle={userMessageTypographyStyle}
                      borderClassName={userMessageBubbleBorderClass}
                      onCancel={cancelUserMessageEdit}
                      onSubmit={(text) =>
                        void submitUserMessageEdit(
                          row.message.id,
                          text,
                          renderedBrowserAnnotations.length > 0,
                        )
                      }
                    />
                  ) : showUserText ? (
                    <UserMessageCollapsibleText
                      bubble={{
                        className: cn(
                          "w-max max-w-full min-w-0 self-end",
                          USER_MESSAGE_BUBBLE_BACKGROUND_CLASS_NAME,
                          userMessageBubbleBorderClass,
                          USER_MESSAGE_BUBBLE_SHELL_CHROME_CLASS_NAME,
                        ),
                        findDocumentId: row.message.id,
                      }}
                      text={userMessageText}
                      expanded={userMessageExpanded}
                      lineHeightPx={getChatTranscriptUserMessageLineHeightPx(
                        normalizedChatFontSizePx,
                      )}
                      toggleStyle={{ fontSize: `${normalizedChatFontSizePx}px` }}
                      onToggle={() => {
                        setExpandedUserMessagesById((previous) => ({
                          ...previous,
                          [row.message.id]: !(previous[row.message.id] ?? false),
                        }));
                      }}
                    >
                      <UserMessageBody
                        text={userMessageText}
                        mentionReferences={row.message.mentions ?? []}
                        terminalContexts={terminalContexts}
                        chatTypographyStyle={userMessageTypographyStyle}
                        resolvedTheme={resolvedTheme}
                        markdownCwd={markdownCwd}
                        {...threadFindMarkdownProps(findHighlight, row.message.id)}
                      />
                    </UserMessageCollapsibleText>
                  ) : null}
                  {!isEditingThisMessage && (
                    <div
                      className="flex items-center justify-end gap-2 pr-0.5 font-system-ui font-normal text-[var(--color-text-foreground-tertiary)]"
                      style={chatMessageFooterStyle}
                    >
                      <p className={cn("tabular-nums", MESSAGE_HOVER_REVEAL_CLASS_NAME)}>
                        {formatDayAwareTimestamp(
                          row.message.createdAt,
                          timestampFormat,
                          undefined,
                          formatLocale,
                        )}
                      </p>
                      <div className="flex items-center gap-2">
                        {displayedUserMessage.copyText && (
                          <MessageCopyButton
                            text={displayedUserMessage.copyText}
                            className={MESSAGE_HOVER_REVEAL_CLASS_NAME}
                          />
                        )}
                        {showEditUserMessage && (
                          <MessageActionButton
                            label={t("chat:timeline_editMessage")}
                            tooltip={t("chat:timeline_editAndResend")}
                            disabled={isRevertingCheckpoint}
                            className={cn(
                              MESSAGE_HOVER_REVEAL_CLASS_NAME,
                              "disabled:text-[var(--color-text-foreground-tertiary)]",
                            )}
                            onClick={() => startUserMessageEdit(row.message.id)}
                          >
                            <PencilIcon className={MESSAGE_ACTION_ICON_CLASS_NAME} />
                          </MessageActionButton>
                        )}
                        {canRevertAgentWork ? (
                          <MessageActionButton
                            label={t("chat:timeline_revertToThisMessage")}
                            tooltip={t("chat:timeline_revertToThisMessage")}
                            disabled={isRevertingCheckpoint || isWorking}
                            className={cn(
                              MESSAGE_HOVER_REVEAL_CLASS_NAME,
                              "disabled:text-[var(--color-text-foreground-tertiary)]",
                            )}
                            onClick={() => onRevertUserMessage(row.message.id)}
                          >
                            <Undo2Icon className={MESSAGE_ACTION_ICON_CLASS_NAME} />
                          </MessageActionButton>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              </div>
              {messageWorkItems?.length ? (
                <HubWorkItemCards items={messageWorkItems} onOpenThread={onOpenThread} />
              ) : null}
            </div>
          );
        })()}

      {row.kind === "message" &&
        row.message.role === "user" &&
        row.turnHeader &&
        row.turnHeader.outcome !== "completed" &&
        !conversationOnly && (
          <div className="pt-2">
            <TurnHeaderLine
              kind="settled"
              header={row.turnHeader}
              fontSize={chatTypographyStyle.fontSize}
            />
          </div>
        )}

      {row.kind === "message" &&
        row.message.role === "assistant" &&
        (() => {
          const messageText = resolveAssistantMessageDisplayText(row);
          const buildWorkDisplay = (allWorkEntries: WorkLogEntry[], workGroupId: string | null) => {
            // The call the working indicator wears is left to it; the rest of its
            // run stays here, folded into a summary the reader can open.
            const workEntries = withoutLiveToolCallRun(
              allWorkEntries,
              workGroupId !== null && workGroupId === liveToolCallGroupId
                ? liveToolCallChunkId
                : null,
              liveToolCallEntryOnly,
            );
            const displayEntries = workEntries.filter(
              (entry) => !entry.synaraThreadCreation && !entry.canvasTurn,
            );
            const toolEntries = displayEntries.filter((entry) => entry.tone === "tool");
            const statusEntries = displayEntries.filter((entry) => entry.tone !== "tool");
            const toolGroupId = toolEntries.length > 0 ? workGroupId : null;
            const toolExpanded =
              toolGroupId !== null ? (expandedWorkGroupsState[toolGroupId] ?? false) : false;
            const collapsibleToolCount = collapsibleHiddenRowCount(
              toolEntries.length,
              maxVisibleInlineToolEntries,
            );
            const visibleToolEntries =
              toolExpanded || collapsibleToolCount === 0
                ? toolEntries
                : activeTurnInProgress
                  ? toolEntries.slice(-maxVisibleInlineToolEntries)
                  : toolEntries.slice(0, maxVisibleInlineToolEntries);
            const hasGenericFileChangeEntry = toolEntries.some(
              (workEntry) =>
                isFileChangeWorkLogEntry(workEntry) && (workEntry.changedFiles?.length ?? 0) === 0,
            );
            const isRenderableToolEntry = (workEntry: WorkLogEntry) =>
              !(
                hasGenericFileChangeEntry &&
                isFileChangeWorkLogEntry(workEntry) &&
                (workEntry.changedFiles?.length ?? 0) === 0
              );
            return {
              toolEntries,
              statusEntries,
              toolGroupId,
              toolExpanded,
              // Ordered (tool + narration interleaved) so chunking sees the
              // thinking/info boundaries that split tool runs mid-turn.
              orderedRenderableEntries: inlineWorkGroupListEntries(workEntries),
              renderableToolEntries: toolEntries.filter(isRenderableToolEntry),
              visibleRenderableToolEntries: visibleToolEntries.filter(isRenderableToolEntry),
              hiddenToolCount: toolEntries.length - visibleToolEntries.length,
              hasToolOverflow: collapsibleToolCount > 0,
              hasGenericFileChangeEntry,
            };
          };
          const leadingWorkDisplay = buildWorkDisplay(
            row.leadingWorkEntries ?? [],
            row.leadingWorkGroupId ?? null,
          );
          const inlineWorkDisplay = buildWorkDisplay(
            row.inlineWorkEntries ?? [],
            row.inlineWorkGroupId ?? null,
          );
          // A background task carried this reply on: the reply's last answer owns
          // the time and the at-rest actions, so it ends once. This answer keeps
          // copy/fork/pin on hover, in the same row, so nothing shifts when the
          // woken response starts writing below it.
          const responseContinues = row.assistantResponseContinues === true;
          const responseActionClassName = responseContinues
            ? MESSAGE_HOVER_REVEAL_CLASS_NAME
            : undefined;
          const assistantCopyState = resolveAssistantMessageCopyState({
            text: row.assistantReplyCopyText ?? row.message.text ?? null,
            showCopyButton: row.showAssistantCopyButton,
            streaming: row.assistantCopyStreaming,
          });
          const messagePinned = pinnedMessageIds?.has(row.message.id) ?? false;
          const messageCanPin = canPinMessage?.(row.message.id) ?? true;
          // Offer the pin toggle wherever copy is offered (a complete, terminal answer);
          // keep it visible for an already-pinned message so it can always be unpinned.
          const showPinToggle =
            messageCanPin &&
            Boolean(onTogglePinMessage) &&
            (assistantCopyState.visible || messagePinned);
          // Fork rides the same "settled, persisted answer" signal as copy: an
          // ephemeral or still-streaming bubble has no turn to fork from.
          const showForkAction =
            messageCanPin && Boolean(onForkFromMessage) && assistantCopyState.visible;
          const turnSummary = row.assistantTurnDiffSummary;
          const fileDiffStatByPath = fileDiffStatByPathForTurnSummary(turnSummary);
          const inlineEditedFilesFromTurnSummary =
            (leadingWorkDisplay.hasGenericFileChangeEntry ||
              inlineWorkDisplay.hasGenericFileChangeEntry) &&
            (turnSummary?.files.length ?? 0) > 0
              ? turnSummary!.files
              : [];
          // Only the turn's final answer carries a timestamp. Intermediate
          // working preambles (and their inline tool calls) stay timestamp-free
          // so a live turn reads as one block, not a stack of timestamped
          // fragments. `showAssistantCopyButton` is exactly the terminal-message
          // signal (see deriveTerminalAssistantMessageIds).
          const isTerminalAssistantMessage =
            row.showAssistantCopyButton && !row.assistantTurnInProgress;
          const goalAchievement =
            isTerminalAssistantMessage && row.message.turnId
              ? (goalAchievementByTurnId.get(row.message.turnId) ?? null)
              : null;
          const showDeliveredNote =
            isTerminalAssistantMessage && subagentDeliveredMessageIds.has(row.message.id);
          const assistantMeta = [
            isTerminalAssistantMessage && !responseContinues
              ? formatDayAwareTimestamp(
                  row.message.createdAt,
                  timestampFormat,
                  undefined,
                  formatLocale,
                )
              : null,
          ]
            .filter((value): value is string => Boolean(value))
            .join(" • ");
          const allTurnWorkEntries = [
            ...(row.leadingWorkEntries ?? []),
            ...(row.inlineWorkEntries ?? []),
            ...(row.collapsedTurnItems ?? []).flatMap((item) =>
              item.kind === "work" ? [item.entry] : [],
            ),
          ];
          const knownAbsoluteFilePaths = knownAbsoluteFilePathsForRow(row);
          const synaraThreadCreationRecaps = synaraThreadCreationsOf(allTurnWorkEntries);
          // One canvas card per work per turn, available while the turn still runs.
          const canvasTurnRecaps = [
            ...new Map(
              allTurnWorkEntries.flatMap((entry) =>
                entry.canvasTurn ? [[entry.canvasTurn.workId, entry.canvasTurn] as const] : [],
              ),
            ).values(),
          ];
          // Computer setup/denied cards carry the only affordance to unblock the
          // agent, so a settled turn shows the latest of each after the answer
          // instead of burying it inside the closed "Worked for" disclosure.
          // Subagents still at work after the turn ended close the answer, right
          // before its actions and timestamp, until they settle into "Worked for".
          const pinnedSubagentEntries = (row.collapsedTurnItems ?? []).flatMap((item) =>
            item.kind === "work" && isPinnedSubagentRunEntry(item.entry, liveSubagentRunEntryIds)
              ? [item.entry]
              : [],
          );
          const collapsedComputerActionEntries = [
            ...new Map(
              (row.collapsedTurnItems ?? []).flatMap((item) =>
                item.kind === "work" &&
                (item.entry.computerSetupRequired || item.entry.computerControlDenied)
                  ? [[item.entry.computerSetupRequired ? "setup" : "denied", item.entry] as const]
                  : [],
              ),
            ).values(),
          ];
          const collapsedTurnItems = row.collapsedTurnItems?.filter(
            (item) =>
              item.kind !== "work" ||
              !(
                item.entry.synaraThreadCreation ||
                item.entry.canvasTurn ||
                item.entry.computerSetupRequired ||
                item.entry.computerControlDenied ||
                isPinnedSubagentRunEntry(item.entry, liveSubagentRunEntryIds)
              ),
          );
          const hasCollapsedWork = Boolean(collapsedTurnItems?.length);
          const isTailContentRow = row.id === tailContentRowId;
          const renderWorkDisplay = (
            display: typeof leadingWorkDisplay,
            placement: "leading" | "inline",
          ) => {
            const renderInlineToolRow = (workEntry: WorkLogEntry) => (
              <TimelineWorkEntryRow
                key={`${placement}-tool-row:${row.message.id}:${workEntry.id}`}
                workEntry={workEntry}
                chatMetaFontSizePx={appTypographyScale.chatMetaPx}
                textFontSizePx={normalizedChatFontSizePx}
                density="compact"
                reasoningExpanded={!foldWork}
                fileDiffStatByPath={fileDiffStatByPath}
                markdownCwd={markdownCwd}
                threadId={threadId}
                onImageExpand={onImageExpand}
                onOpenTurnDiff={onOpenTurnDiff}
                timestampFormat={timestampFormat}
                {...(onOpenAgentActivity ? { onOpenAgentActivity } : {})}
                {...(onOpenAutomation ? { onOpenAutomation } : {})}
                {...(computerControlEnabled !== undefined ? { computerControlEnabled } : {})}
                {...(onEnableComputerControl ? { onEnableComputerControl } : {})}
                {...(turnSummary?.turnId ? { turnId: turnSummary.turnId } : {})}
              />
            );
            const plannedRenderChunks = planWorkEntryRenderChunks(
              display.orderedRenderableEntries,
              foldWork,
            );
            const cappedRenderPlan = capOpenWorkEntryRenderChunks(plannedRenderChunks, {
              expanded: display.toolExpanded,
              maxVisibleEntries: maxVisibleInlineToolEntries,
              keep: activeTurnInProgress ? "last" : "first",
              shouldCapEntry: (workEntry) => workEntry.tone === "tool",
            });
            const renderChunks = cappedRenderPlan.chunks;
            const collapseAsSummary = renderChunks.some(isFoldedWorkEntryChunk);
            const showSummaryBlock =
              !hasCollapsedWork && collapseAsSummary && display.renderableToolEntries.length > 0;
            const showToolBlock =
              !hasCollapsedWork &&
              !collapseAsSummary &&
              display.visibleRenderableToolEntries.length > 0;
            const showStatusBlock = !hasCollapsedWork && display.statusEntries.length > 0;
            if (!showSummaryBlock && !showToolBlock && !showStatusBlock) return null;
            // Tool rows and status rows (subagents, notices) read as one stack of
            // 24px rows 14px apart; the text around the stack keeps the same 14px.
            return (
              <div
                className={cn(
                  WORK_ROW_STACK_CLASS_NAME,
                  placement === "leading" ? "mb-3.5" : "mt-3.5",
                )}
              >
                {showSummaryBlock && (
                  <div className={WORK_ROW_STACK_CLASS_NAME}>
                    <div className={WORK_ROW_STACK_CLASS_NAME}>
                      {renderChunks.map((chunk) => {
                        const summary = chunk.summary;
                        if (!summary) {
                          // Narration-tone entries render in the status block
                          // below; here they only serve as run boundaries.
                          return chunk.entries
                            .filter((workEntry) => workEntry.tone === "tool")
                            .map(renderInlineToolRow);
                        }
                        // Message ids stay stable while a live group's first-entry id can drift.
                        const summaryRowKey = `${placement}:${row.message.id}:${chunk.id}`;
                        return (
                          <ToolCallGroupSummaryRow
                            key={`inline-tool-summary:${summaryRowKey}`}
                            summary={summary}
                            open={toolGroupSummaryOverrides[summaryRowKey] ?? false}
                            onToggle={(open) => setToolGroupSummaryOpen(summaryRowKey, open)}
                            fontSizePx={normalizedChatFontSizePx}
                            renderChildren={() => (
                              <div className={WORK_ROW_DISCLOSED_CLASS_NAME}>
                                {chunk.entries.map(renderInlineToolRow)}
                              </div>
                            )}
                          />
                        );
                      })}
                    </div>
                    {display.toolGroupId && cappedRenderPlan.hasOverflow && (
                      <div className="py-0.5">
                        <button
                          type="button"
                          className={cn(
                            "leading-5 transition-colors duration-150 hover:text-foreground",
                            MUTED_LABEL_TEXT_CLASS_NAME,
                          )}
                          style={{ fontSize: `${normalizedChatFontSizePx}px` }}
                          onClick={() => handleToggleWorkGroup(display.toolGroupId!)}
                        >
                          {display.toolExpanded
                            ? t("workspace:timeline_showLess")
                            : t("chat:moreToolCalls", {
                                value0: cappedRenderPlan.hiddenEntryCount,
                              })}
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {showToolBlock && (
                  <div className={WORK_ROW_STACK_CLASS_NAME}>
                    <div className={WORK_ROW_STACK_CLASS_NAME}>
                      {display.visibleRenderableToolEntries.map(renderInlineToolRow)}
                    </div>
                    {display.toolGroupId && display.hasToolOverflow && (
                      <div className="py-0.5">
                        <button
                          type="button"
                          className={cn(
                            "leading-5 transition-colors duration-150 hover:text-foreground",
                            MUTED_LABEL_TEXT_CLASS_NAME,
                          )}
                          style={{ fontSize: `${normalizedChatFontSizePx}px` }}
                          onClick={() => handleToggleWorkGroup(display.toolGroupId!)}
                        >
                          {display.toolExpanded
                            ? t("workspace:timeline_showLess")
                            : t("chat:moreToolCalls", {
                                value0: display.hiddenToolCount,
                              })}
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {showStatusBlock && (
                  <div className={WORK_ROW_STACK_CLASS_NAME}>
                    {display.statusEntries.map((workEntry) => (
                      <TimelineWorkEntryRow
                        key={`${placement}-status-row:${row.message.id}:${workEntry.id}`}
                        workEntry={workEntry}
                        chatMetaFontSizePx={appTypographyScale.chatMetaPx}
                        textFontSizePx={normalizedChatFontSizePx}
                        density="compact"
                        reasoningExpanded={!foldWork}
                        markdownCwd={markdownCwd}
                        threadId={threadId}
                        onImageExpand={onImageExpand}
                        timestampFormat={timestampFormat}
                        {...(onOpenAgentActivity ? { onOpenAgentActivity } : {})}
                        {...(onOpenAutomation ? { onOpenAutomation } : {})}
                        {...(computerControlEnabled !== undefined
                          ? { computerControlEnabled }
                          : {})}
                        {...(onEnableComputerControl ? { onEnableComputerControl } : {})}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          };
          return (
            <>
              {row.turnHeaderRowId === undefined ? renderSettledTurnHeader(row) : null}
              <div className="group min-w-0 py-0.5">
                {conversationOnly ? null : renderWorkDisplay(leadingWorkDisplay, "leading")}
                {row.message.asyncUserInput ? (
                  <AsyncUserInputCard
                    key={row.message.id}
                    messageId={row.message.id}
                    input={row.message.asyncUserInput}
                    onRespond={onRespondToAsyncUserInput}
                  />
                ) : messageText !== null ? (
                  <div
                    data-assistant-message-id={row.message.id}
                    data-chat-find-document-id={row.message.id}
                  >
                    <InlineVisualEmbedContext.Provider
                      value={resolveInlineVisualEmbed(row.message.id)}
                    >
                      <ChatMarkdown
                        text={
                          conversationOnly
                            ? rewriteThreadIdsAsMarkdownLinks(
                                messageText,
                                synaraThreadCreationRecaps.flatMap((creation) =>
                                  creation.threads.map((thread) => ({
                                    id: thread.threadId,
                                    title: thread.title,
                                  })),
                                ),
                              )
                            : messageText
                        }
                        cwd={markdownCwd}
                        threadId={threadId}
                        imageAttachments={row.message.attachments}
                        previewVideoLinks
                        directionMode="auto-blocks"
                        isStreaming={Boolean(row.message.streaming)}
                        shareParse
                        style={chatTypographyStyle}
                        onImageExpand={onImageExpand}
                        knownAbsoluteFilePaths={knownAbsoluteFilePaths}
                        {...(conversationOnly && onOpenThread ? { onOpenThread } : {})}
                        {...threadFindMarkdownProps(findHighlight, row.message.id)}
                      />
                    </InlineVisualEmbedContext.Provider>
                  </div>
                ) : null}
                {conversationOnly ? null : renderWorkDisplay(inlineWorkDisplay, "inline")}
                {!conversationOnly && inlineEditedFilesFromTurnSummary.length > 0 && (
                  <div className="mt-2.5 space-y-0.5">
                    {inlineEditedFilesFromTurnSummary.map((file) => (
                      <button
                        key={`inline-summary-edit:${row.message.id}:${file.path}`}
                        type="button"
                        className="group/file-row flex w-full max-w-full items-center gap-2 px-0 py-1.5 text-left transition-colors duration-150 focus-visible:outline-none"
                        title={file.path}
                        onClick={() => onOpenTurnDiff(turnSummary!.turnId, file.path)}
                      >
                        <EditedFileRowContent
                          filePath={file.path}
                          additions={file.additions}
                          deletions={file.deletions}
                          fontSizePx={normalizedChatFontSizePx}
                          compact={false}
                        />
                      </button>
                    ))}
                  </div>
                )}
                {collapsedComputerActionEntries.map((workEntry) => (
                  <div key={`computer-action:${row.message.id}:${workEntry.id}`} className="mt-2">
                    <TimelineWorkEntryRow
                      workEntry={workEntry}
                      chatMetaFontSizePx={appTypographyScale.chatMetaPx}
                      textFontSizePx={normalizedChatFontSizePx}
                      density="compact"
                      reasoningExpanded={!foldWork}
                      markdownCwd={markdownCwd}
                      threadId={threadId}
                      onImageExpand={onImageExpand}
                      timestampFormat={timestampFormat}
                      {...(computerControlEnabled !== undefined ? { computerControlEnabled } : {})}
                      {...(onEnableComputerControl ? { onEnableComputerControl } : {})}
                    />
                  </div>
                ))}
                {synaraThreadCreationRecaps.map(renderSynaraThreadCreation)}
                {threadId &&
                  canvasTurnRecaps.map((canvas) => (
                    <div key={`canvas:${canvas.workId}`} className="mt-2 mb-4">
                      <CanvasTurnCard
                        threadId={ThreadId.makeUnsafe(threadId)}
                        turnId={canvas.turnId}
                        workId={canvas.workId}
                        workTitle={canvas.workTitle}
                        pageId={canvas.pageId}
                      />
                    </div>
                  ))}
                {MCP_CONNECTORS_ON &&
                  row.connectorProposalIds?.map((proposalId) => (
                    <div key={proposalId} className="mt-2">
                      <McpConnectorProposalCard proposalId={proposalId} />
                    </div>
                  ))}
                {(() => {
                  // Hold the end-of-turn changes card (Undo / Review) until the
                  // turn settles. While the turn is live the composer's own
                  // live-changes strip owns this surface; showing the card too
                  // would duplicate it and pre-empt the strip mid-turn.
                  if (conversationOnly || !turnSummary || row.assistantTurnInProgress) return null;
                  const checkpointFiles = turnSummary.files;
                  if (checkpointFiles.length === 0) return null;
                  const fileChangesExpanded =
                    expandedFileChangesByTurnId[turnSummary.turnId] ?? true;
                  const fileListExpanded = expandedFileListByTurnId[turnSummary.turnId] ?? false;
                  const fileListHasMounted = Object.hasOwn(
                    expandedFileListByTurnId,
                    turnSummary.turnId,
                  );
                  const checkpointTurnCount = turnSummary.checkpointTurnCount;
                  const checkpointTurnCounts =
                    turnSummary.checkpointTurnCounts ??
                    (checkpointTurnCount === undefined ? [] : [checkpointTurnCount]);
                  const canUndo =
                    turnSummary.status !== "missing" &&
                    turnSummary.status !== "error" &&
                    turnSummary.checkpointRef !== undefined &&
                    !turnSummary.checkpointRef.startsWith("provider-diff:") &&
                    checkpointTurnCounts.length > 0 &&
                    onUndoTurnFiles !== undefined;
                  const totalAdditions = checkpointFiles.reduce(
                    (sum, file) => sum + (file.additions ?? 0),
                    0,
                  );
                  const totalDeletions = checkpointFiles.reduce(
                    (sum, file) => sum + (file.deletions ?? 0),
                    0,
                  );
                  const editedFilesLabel = t("chat:edited2", {
                    value0: checkpointFiles.length,
                    value1: pluralize(checkpointFiles.length, "file"),
                  });
                  const visibleCheckpointFileCount =
                    collapsibleHiddenRowCount(checkpointFiles.length, MAX_VISIBLE_CHANGED_FILES) > 0
                      ? MAX_VISIBLE_CHANGED_FILES
                      : checkpointFiles.length;
                  const firstCheckpointFiles = checkpointFiles.slice(0, visibleCheckpointFileCount);
                  const overflowCheckpointFiles = checkpointFiles.slice(visibleCheckpointFileCount);
                  const renderCheckpointFileRow = (
                    file: (typeof checkpointFiles)[number],
                    withFirstReset: boolean,
                  ) => {
                    // Hoisted out of JSX: a `??` inside an `&&` test makes React Compiler
                    // bail out ("Unexpected terminal kind `logical` for logical test block").
                    const additions = file.additions ?? 0;
                    const deletions = file.deletions ?? 0;
                    const fileKind = file.kind ?? "modified";
                    return (
                      <EditedFileRow
                        key={file.path}
                        filePath={file.path}
                        fileKind={fileKind}
                        additions={additions}
                        deletions={deletions}
                        workspaceRoot={workspaceRoot}
                        keybindings={editorKeybindings}
                        availableEditors={installedEditors}
                        resolvedTheme={resolvedTheme}
                        fontSize={chatTypographyStyle.fontSize}
                        withFirstReset={withFirstReset}
                        onReview={() => onOpenTurnDiff(turnSummary.turnId, file.path)}
                      />
                    );
                  };
                  return (
                    <div className="mt-2 mb-1 overflow-hidden rounded-[0.65rem] border border-[color:var(--color-border-light)] dark:border-[color:color-mix(in_srgb,var(--color-border-light)_55%,transparent)]">
                      <div
                        className={cn(
                          "flex items-center justify-between gap-3 bg-[color:color-mix(in_srgb,var(--app-user-message-background)_40%,transparent)] px-3 py-1.5",
                          fileChangesExpanded &&
                            "border-b border-[color:var(--color-border-light)]",
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ChangesIcon className="size-3.5 shrink-0 text-[var(--color-text-foreground-tertiary)]" />
                          <div className="min-w-0">
                            <div
                              className="truncate font-normal text-foreground"
                              style={{ fontSize: chatTypographyStyle.fontSize }}
                            >
                              {editedFilesLabel}
                            </div>
                            {totalAdditions + totalDeletions > 0 ? (
                              <div
                                className="font-system-ui tabular-nums"
                                style={{ fontSize: chatTypographyStyle.fontSize }}
                              >
                                <DiffStatLabel
                                  additions={totalAdditions}
                                  deletions={totalDeletions}
                                />
                              </div>
                            ) : null}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {canUndo && (
                            <button
                              type="button"
                              className="flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
                              style={{ fontSize: chatTypographyStyle.fontSize }}
                              onClick={() => onUndoTurnFiles(checkpointTurnCounts)}
                            >
                              {t("workspace:toast_undo")}
                              <Undo2Icon className="size-3" />
                            </button>
                          )}
                          <ReviewChangesButton
                            style={{ fontSize: chatTypographyStyle.fontSize }}
                            onClick={() => onOpenTurnDiff(turnSummary.turnId)}
                          />
                          <button
                            type="button"
                            className="inline-flex items-center justify-center rounded-md p-1 text-[var(--color-text-foreground-tertiary)] transition-colors hover:bg-[var(--color-background-button-secondary-hover)] hover:text-muted-foreground"
                            aria-expanded={fileChangesExpanded}
                            aria-label={
                              fileChangesExpanded
                                ? t("chat:timeline_collapseChangedFilesList")
                                : t("chat:timeline_expandChangedFilesList")
                            }
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              if (!fileChangesExpanded && isTailContentRow) {
                                scrollTailExpansionToEnd();
                              }
                              toggleFileChangesExpanded(turnSummary.turnId);
                            }}
                            data-scroll-anchor-ignore={isTailContentRow ? true : undefined}
                          >
                            <DisclosureChevron
                              open={fileChangesExpanded}
                              className="dark:text-[var(--color-text-foreground-tertiary)]"
                            />
                          </button>
                        </div>
                      </div>
                      <DisclosureRegion open={fileChangesExpanded}>
                        {firstCheckpointFiles.map((file) => renderCheckpointFileRow(file, true))}
                        {overflowCheckpointFiles.length > 0 && fileListHasMounted ? (
                          <DisclosureRegion open={fileListExpanded}>
                            {overflowCheckpointFiles.map((file) =>
                              renderCheckpointFileRow(file, false),
                            )}
                          </DisclosureRegion>
                        ) : null}
                        {overflowCheckpointFiles.length > 0 ? (
                          <button
                            type="button"
                            className="flex w-full items-center justify-start gap-1.5 border-t border-[color:var(--color-border-light)] bg-transparent px-3 py-2 font-system-ui font-normal text-muted-foreground transition-colors hover:bg-[var(--color-background-button-secondary-hover)] hover:text-foreground"
                            style={{ fontSize: chatTypographyStyle.fontSize }}
                            aria-expanded={fileListExpanded}
                            onClick={() => toggleFileListExpanded(turnSummary.turnId)}
                          >
                            <DisclosureChevron open={fileListExpanded} />
                            <span>
                              {fileListExpanded
                                ? t("workspace:timeline_showLess")
                                : t("chat:showMore2", {
                                    value0: overflowCheckpointFiles.length,
                                    value1: pluralize(overflowCheckpointFiles.length, "file"),
                                  })}
                            </span>
                          </button>
                        ) : null}
                      </DisclosureRegion>
                    </div>
                  );
                })()}
                {pinnedSubagentEntries.length > 0 && !conversationOnly ? (
                  <div
                    className={cn(WORK_ROW_STACK_CLASS_NAME, "mt-3.5")}
                    data-pinned-subagent-runs="true"
                  >
                    {pinnedSubagentEntries.map((workEntry) => (
                      <TimelineWorkEntryRow
                        key={`pinned-subagent:${row.message.id}:${workEntry.id}`}
                        workEntry={workEntry}
                        chatMetaFontSizePx={appTypographyScale.chatMetaPx}
                        textFontSizePx={normalizedChatFontSizePx}
                        density="compact"
                        reasoningExpanded={!foldWork}
                        markdownCwd={markdownCwd}
                        threadId={threadId}
                        onImageExpand={onImageExpand}
                        timestampFormat={timestampFormat}
                      />
                    ))}
                  </div>
                ) : null}
                {(showPinToggle ||
                  showForkAction ||
                  assistantCopyState.visible ||
                  assistantMeta.length > 0 ||
                  goalAchievement !== null ||
                  showDeliveredNote) && (
                  // Turn-end actions read Copy → Fork → Pin → time and stay visible at
                  // rest: they belong to a settled turn, so hiding them behind hover made
                  // the whole row feel undiscoverable. The leading button pulls left by
                  // its own icon inset — (2em button − 1.125em glyph) / 2 — so the first
                  // glyph, not the invisible hit area, aligns with the message text. The
                  // margin matches the gap between the "Worked for" hairline and the answer.
                  <div
                    className="mt-2 flex items-center gap-2 font-system-ui font-normal text-muted-foreground [&>button:first-child]:-ml-[0.4375em]"
                    style={chatMessageFooterStyle}
                  >
                    {assistantCopyState.visible ? (
                      <MessageCopyButton
                        text={assistantCopyState.text ?? ""}
                        {...(responseActionClassName ? { className: responseActionClassName } : {})}
                      />
                    ) : null}
                    {showForkAction ? (
                      <MessageActionButton
                        label={t("chat:forkThreadFromThisTurn")}
                        tooltip={t("chat:forkFromHere")}
                        className={responseActionClassName}
                        onClick={() => onForkFromMessage?.(row.message.id)}
                      >
                        <GitForkIcon className={MESSAGE_ACTION_ICON_CLASS_NAME} />
                      </MessageActionButton>
                    ) : null}
                    {showPinToggle ? (
                      // Same Central pin glyph in both states — the darker tint is what
                      // signals "this message is pinned".
                      <MessageActionButton
                        label={pinActionLabel("message", messagePinned)}
                        tooltip={
                          messagePinned
                            ? t("chat:timeline_unpinFromPanel")
                            : t("chat:timeline_pinToPanel")
                        }
                        aria-pressed={messagePinned}
                        // A pinned answer keeps its pin visible so it can always be unpinned.
                        className={messagePinned ? "text-foreground" : responseActionClassName}
                        onClick={() => onTogglePinMessage?.(row.message.id)}
                      >
                        <PinIcon className={MESSAGE_ACTION_ICON_CLASS_NAME} />
                      </MessageActionButton>
                    ) : null}
                    {assistantMeta.length > 0 ? (
                      // Same tone as the Copy / Fork / Pin glyphs beside it and the tool rows.
                      <p className={cn("tabular-nums", MUTED_LABEL_TEXT_CLASS_NAME)}>
                        {assistantMeta}
                      </p>
                    ) : null}
                    {goalAchievement !== null ? (
                      // Divided off from the actions: the achieved goal is a durable fact
                      // about the turn, not something you can act on.
                      <>
                        <div aria-hidden className="h-3 w-px shrink-0 bg-border" />
                        <p
                          className="flex min-w-0 items-center gap-1.5 tabular-nums"
                          title={goalAchievement.goal}
                        >
                          <GoalIcon className={MESSAGE_ACTION_ICON_CLASS_NAME} />
                          <span className="truncate">
                            {goalAchievement.elapsedMs !== null
                              ? t("chat:goalAchievedIn", {
                                  value0: formatClockDuration(goalAchievement.elapsedMs),
                                })
                              : t("chat:goalAchieved")}
                          </span>
                        </p>
                      </>
                    ) : null}
                    {showDeliveredNote && subagentThread ? (
                      <SubagentDeliveredNote parentTitle={subagentThread.parentTitle} />
                    ) : null}
                  </div>
                )}
              </div>
            </>
          );
        })()}

      {row.kind === "proposed-plan" && (
        <div className="min-w-0 py-0.5">
          <ProposedPlanCard
            planMarkdown={row.proposedPlan.planMarkdown}
            cwd={markdownCwd}
            workspaceRoot={workspaceRoot}
            chatTypographyStyle={chatTypographyStyle}
          />
        </div>
      )}

      {row.kind === "inline-visual" && threadId ? (
        <>
          {/* Added above the frame when the turn settles; the frame's own
              element stays where it is, so its page keeps its state. */}
          {row.turnHeaderSource ? renderSettledTurnHeader(row.turnHeaderSource) : null}
          <div className="min-w-0">
            <InlineVisual
              threadId={ThreadId.makeUnsafe(threadId)}
              visual={row.visual}
              actions={inlineVisualActions}
              onScrollIntent={handleEmbeddedScrollIntent}
            />
          </div>
        </>
      ) : null}

      {row.kind === "user-input" && (
        <UserInputExchange
          items={row.entry.userInputExchange}
          chatTypographyStyle={chatTypographyStyle}
          answerTypographyStyle={userMessageTypographyStyle}
          labelStyle={chatMessageFooterStyle}
        />
      )}

      {(row.kind === "work" || row.kind === "message" || row.kind === "inline-visual") &&
        row.turnEndMarker !== undefined &&
        !conversationOnly && (
          <div
            className={cn("-ml-0.5 pt-1", MUTED_LABEL_TEXT_CLASS_NAME)}
            style={{ fontSize: chatTypographyStyle.fontSize }}
            data-stopped-turn={row.turnEndMarker.outcome === "stopped" ? "true" : undefined}
            data-interrupted-turn={row.turnEndMarker.outcome === "interrupted" ? "true" : undefined}
          >
            {formatTurnHeaderLabel({ ...row.turnEndMarker, resumedBy: null }, t)}
          </div>
        )}

      {row.kind === "working-header" && !conversationOnly && (
        // Non-collapsible twin of the settled turn header: same tone and size,
        // but counting up live.
        <TurnHeaderLine
          kind="live"
          startedAt={row.createdAt}
          nowLabel={nowIso ? (formatClockElapsed(row.createdAt, nowIso) ?? "0s") : null}
          resumedBy={row.resumedBy ?? null}
          fontSize={chatTypographyStyle.fontSize}
        />
      )}

      {row.kind === "working" &&
        (() => {
          // The claimed run's line, shown only while the indicator reads "Thinking".
          const liveToolCallDisplay = liveToolCallClaim
            ? (row.liveToolCall?.display ?? null)
            : null;
          const workingState = liveToolCallDisplay
            ? liveToolCallDisplay.tone === "failed"
              ? "tool-call-failed"
              : "tool-call"
            : workingIsWaitingOnUser
              ? "waiting"
              : workingIsThinking
                ? "thinking"
                : "label";
          // A failed call and a turn waiting on the user describe a stopped
          // state: they hold still instead of shimmering.
          const shimmers = workingState !== "tool-call-failed" && workingState !== "waiting";
          return (
            <div
              ref={syncAnimationsToTimelineOrigin}
              className={cn(
                // The 24px tool row shape (py-0.5 + leading-5), so it stacks like one
                // and keeps its height whichever line it wears.
                "flex w-fit max-w-full items-center gap-1.5 py-0.5 leading-5 font-system-ui",
                shimmers ? "shimmer-group" : null,
                // A failed call stays muted; only its "Failed" word is red.
                MUTED_LABEL_TEXT_CLASS_NAME,
              )}
              style={{ fontSize: `${appTypographyScale.chatPx}px` }}
              data-working-indicator="true"
              data-working-state={workingState}
            >
              {liveToolCallDisplay ? (
                <LiveToolCallLine
                  entry={liveToolCallDisplay.entry}
                  failed={liveToolCallDisplay.tone === "failed"}
                  threadId={threadId}
                />
              ) : (
                <>
                  {workingIcon ? (
                    <span aria-hidden="true" className="flex shrink-0">
                      {renderWorkEntryIcon(workingIcon, MESSAGE_ACTION_ICON_CLASS_NAME)}
                    </span>
                  ) : null}
                  <span>{workingLabel}</span>
                </>
              )}
            </div>
          );
        })()}

      {row.kind === "worktree-setup" && (
        <DisclosureRegion open={row.open}>
          <div className="pt-0.5 pb-1">
            <WorktreeSetupCard
              steps={row.steps}
              pendingAction={worktreeSetupPendingAction}
              onResolve={onResolveWorktreeSetup}
            />
          </div>
        </DisclosureRegion>
      )}
    </div>
  );

  // LegendList re-runs `renderItem` for a cached row only when that row's data or
  // `extraData` changes. `renderRowContent` is memoized (by React Compiler) on every
  // value a row reads, so carrying it here re-renders cached rows whenever any of
  // those values changes, while a streamed flush that only replaces one row object
  // re-renders just that row. Values derived from `rows`/`timelineEntries` that rows
  // read are therefore kept identity-stable (see subagentDeliveredMessageIds and the
  // inline visual maps): a fresh identity there re-renders the whole transcript.
  const timelineExtraData = useMemo(
    () => ({
      renderRowContent,
      hubWorkItemsByMessageId,
      crossTaskOrigin,
      subagentThread,
      subagentDeliveredMessageIds,
      editingUserMessageId,
      enteringMessageRowIds,
      expandedCollapsedWork,
      expandedFileChangesByTurnId,
      expandedFileListByTurnId,
      expandedUserMessagesById,
      expandedWorkGroupsState,
      findHighlight,
      firstUserMessageId,
      highlightedMessageId,
      liveToolCallChunkId,
      liveToolCallEntryOnly,
      liveToolCallGroupId,
      pinnedMessageIds,
      settledTurnCollapseTransitions,
      submittingEditedUserMessageId,
      toolGroupSummaryOverrides,
    }),
    [
      renderRowContent,
      hubWorkItemsByMessageId,
      crossTaskOrigin,
      subagentThread,
      subagentDeliveredMessageIds,
      editingUserMessageId,
      enteringMessageRowIds,
      expandedCollapsedWork,
      expandedFileChangesByTurnId,
      expandedFileListByTurnId,
      expandedUserMessagesById,
      expandedWorkGroupsState,
      findHighlight,
      firstUserMessageId,
      highlightedMessageId,
      liveToolCallChunkId,
      liveToolCallEntryOnly,
      liveToolCallGroupId,
      pinnedMessageIds,
      settledTurnCollapseTransitions,
      submittingEditedUserMessageId,
      toolGroupSummaryOverrides,
    ],
  );
  // Transient rows (for example failed first-send worktree setup) must be able
  // to render even when there are no persisted chat messages yet.
  const hasRenderableTranscriptContent =
    hasMessages || rows.length > 0 || canRenderForkSourceDivider;
  const hasScrollContainer = hasRenderableTranscriptContent || isWorking;
  useEffect(() => {
    if (!hasScrollContainer) return;
    const root = timelineRootRef.current;
    const scroller = root?.querySelector<HTMLElement>("[data-chat-scroll-container='true']");
    if (!scroller) return;
    scrollbarElementRef.current = scroller;
    let hoveringEdge = false;
    let cachedRightEdge: number | null = null;
    const measureRightEdge = () => {
      cachedRightEdge = scroller.getBoundingClientRect().right;
    };
    const resizeObserver =
      typeof ResizeObserver === "function" ? new ResizeObserver(measureRightEdge) : null;
    resizeObserver?.observe(scroller);
    const setEdgeHover = (next: boolean) => {
      if (hoveringEdge === next) return;
      hoveringEdge = next;
      if (next) {
        scroller.setAttribute("data-chat-scrollbar-edge", "true");
      } else {
        scroller.removeAttribute("data-chat-scrollbar-edge");
      }
    };
    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (cachedRightEdge === null) {
        measureRightEdge();
      }
      setEdgeHover(event.clientX >= (cachedRightEdge ?? 0) - 20);
    };
    const handlePointerLeave = () => {
      setEdgeHover(false);
    };
    window.addEventListener("resize", measureRightEdge, { passive: true });
    scroller.addEventListener("pointermove", handlePointerMove, { passive: true });
    scroller.addEventListener("pointerleave", handlePointerLeave, { passive: true });
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", measureRightEdge);
      scroller.removeEventListener("pointermove", handlePointerMove);
      scroller.removeEventListener("pointerleave", handlePointerLeave);
      scroller.removeAttribute("data-chat-scrollbar-edge");
    };
  }, [hasScrollContainer]);
  if (!hasScrollContainer) {
    return (
      <div className="flex h-full flex-col">
        {historyHeader}
        <div className="flex flex-1 items-center justify-center">
          {emptyStateContent ?? (
            <p className="text-ui leading-snug text-[var(--color-text-foreground-tertiary)]">
              {t("chat:timeline_sendMessageToStart")}
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <InlineVisualEmbedContext.Provider value={null}>
      <div ref={timelineRootRef} className="contents" data-messages-timeline-root="true">
        <LegendList<MessagesTimelineRow>
          ref={resolvedListRef}
          data={rows}
          keyExtractor={(row) => row.id}
          renderItem={({ item }) => renderRowContent(item)}
          estimatedItemSize={90}
          getEstimatedItemSize={rowHeightHints.getEstimatedItemSize}
          onItemSizeChanged={rowHeightHints.onItemSizeChanged}
          // LegendList caches rendered rows, so every local expansion map that changes row content
          // has to be surfaced through extraData.
          extraData={timelineExtraData}
          // Deliberately keyed off the *inherited* anchor rather than
          // `tailAnchorSlideInFlight`: LegendList re-targets the end on every data
          // change while this is true, which would yank a live post-send anchor
          // out of its hold. A remount that inherits an already-settled anchor has
          // no slide to preserve, so bootstrapping at the end is what we want.
          initialScrollAtEnd={tailAnchorMessageId === null || hasInheritedTailAnchor}
          {...(anchoredEndSpace ? { anchoredEndSpace } : {})}
          maintainScrollAtEnd={followLiveOutput && !tailAnchorSlideInFlight}
          maintainScrollAtEndThreshold={
            followLiveOutput && !tailAnchorSlideInFlight ? Number.POSITIVE_INFINITY : 0.1
          }
          {...(tailAnchorMessageId !== null
            ? { maintainVisibleContentPosition: false }
            : !followLiveOutput
              ? { maintainVisibleContentPosition: true }
              : {})}
          onClickCapture={onMessagesClickCapture}
          onMouseUp={onMessagesMouseUp}
          onPointerCancel={handleMessagesPointerCancel}
          onPointerDown={handleMessagesPointerDown}
          onPointerUp={onMessagesPointerUp}
          onScroll={handleListScroll}
          {...(onTrailHighlightsChange
            ? {
                onViewableItemsChanged: handleViewableItemsChanged,
                viewabilityConfig: TRAIL_VIEWABILITY_CONFIG,
              }
            : {})}
          onTouchEnd={onMessagesTouchEnd}
          onTouchMove={handleMessagesTouchMove}
          onTouchStart={handleMessagesTouchStart}
          onWheel={handleMessagesWheel}
          data-chat-scroll-container="true"
          // LegendList sets overflow inline, so a CSS class cannot keep this
          // vertical transcript from gaining a horizontal scrollbar.
          showsHorizontalScrollIndicator={false}
          ListFooterComponent={listFooter}
          ListHeaderComponent={historyHeader}
          // `scroll-edge-fade` (index.css) dissolves rows under the chat header and toward
          // the composer instead of cutting them. It is scroll-aware via
          // `animation-timeline: scroll()` and paint-only, so each edge clears once nothing
          // is scrolled past it (a pinned or non-scrollable transcript stays crisp) without
          // feeding back into auto-follow or list measurement. With the floating composer,
          // `listScrollStyle` moves the bottom fade up to the composer's top edge and
          // intersects the footer-controls dissolve.
          className={cn(
            "scroll-edge-fade h-full overscroll-y-contain py-3 [scrollbar-gutter:stable] sm:py-4",
            ENVIRONMENT_CONTENT_INSET_MOTION_CLASS,
            CHAT_COLUMN_GUTTER_CLASS_NAME,
          )}
          {...(listScrollStyle ? { style: listScrollStyle } : {})}
        />
      </div>
    </InlineVisualEmbedContext.Provider>
  );
});

type TimelineMessage = Extract<MessagesTimelineRow, { kind: "message" }>["message"];
type SettledTurnCollapseTransition = {
  open: boolean;
  items: readonly CollapsedTurnItem[];
};
type SettledTurnCollapseTimer = {
  closeFrame: number | null;
  cleanupTimeout: number | null;
};

// Derives the transcript's rows, then reuses stable row references so a streaming
// update only forces React work for rows whose visible content changed.
function useTimelineRows(
  input: MessagesTimelineRowsInput,
  scopeKey: string | undefined,
): MessagesTimelineRow[] {
  const rowsCacheRef = useRef<TimelineRowsCache>({
    derivation: null,
    stable: { byId: new Map<string, MessagesTimelineRow>(), result: [] },
  });

  return useMemo(() => reconcileTimelineRows(rowsCacheRef, input, scopeKey), [input, scopeKey]);
}

type TimelineRowsCache = {
  derivation: MessagesTimelineRowsCache | null;
  stable: StableMessagesTimelineRowsState;
};

// The derivation caches and the previous-state reconciliation both read and
// rewrite their ref during the memo, which the compiler rejects; keeping them in
// one module helper (module functions aren't compiled) holds that cost to this
// hook. The prefix cache lives beside the rows it produced, so a thread switch —
// a new scope or a remount — drops it, and the derivation re-validates every
// input the prefix was built from before reusing a single row.
function reconcileTimelineRows(
  rowsCacheRef: RefObject<TimelineRowsCache>,
  input: MessagesTimelineRowsInput,
  scopeKey: string | undefined,
): MessagesTimelineRow[] {
  const cache = rowsCacheRef.current;
  const derivation = deriveMessagesTimelineRowsIncremental(input, cache.derivation, scopeKey);
  const stable = computeStableMessagesTimelineRows(derivation.rows, cache.stable);
  cache.derivation = derivation.cache;
  cache.stable = stable;
  return stable.result;
}

// Deliberately excludes text and tool content. Never use the resulting
// snapshot to render row bodies or to resolve a find target.
function sameTimelineStructure(
  previous: readonly MessagesTimelineRow[],
  next: readonly MessagesTimelineRow[],
): boolean {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < next.length; i += 1) {
    const before = previous[i]!;
    const after = next[i]!;
    if (before === after) continue;
    if (before.id !== after.id || before.kind !== after.kind) return false;
    if (before.kind !== "message" || after.kind !== "message") continue;
    if (
      before.message.id !== after.message.id ||
      before.message.role !== after.message.role ||
      before.message.source !== after.message.source ||
      before.message.dispatchOrigin !== after.message.dispatchOrigin ||
      before.message.streaming !== after.message.streaming ||
      before.assistantTurnInProgress !== after.assistantTurnInProgress ||
      before.collapsedTurnItems !== after.collapsedTurnItems
    )
      return false;
  }
  return true;
}

// Animates only user rows that ChatView identifies as local optimistic sends;
// transcript hydration can add rows too, but should not replay send motion.
function useMessageSendEnterAnimations(
  rows: readonly MessagesTimelineRow[],
  enteringUserMessageIds: ReadonlySet<MessageId>,
): ReadonlySet<string> {
  const [enteringRowIds, setEnteringRowIds] = useState<ReadonlySet<string>>(() => new Set());
  const previousRowIdsRef = useRef<ReadonlySet<string> | null>(null);
  const cleanupTimeoutsRef = useRef<number[]>([]);

  useLayoutEffect(() => {
    applyMessageSendEnterAnimation({
      rows,
      enteringUserMessageIds,
      previousRowIdsRef,
      cleanupTimeoutsRef,
      setEnteringRowIds,
    });
  }, [enteringUserMessageIds, rows]);

  useEffect(
    () => () => {
      for (const timeoutId of cleanupTimeoutsRef.current) {
        window.clearTimeout(timeoutId);
      }
      cleanupTimeoutsRef.current = [];
    },
    [],
  );

  return enteringRowIds;
}

// The fresh-row detection compares against the previous layout pass and stamps the
// entering class before paint, so the send motion cannot flash. Running it from a
// module helper (which the compiler doesn't scan) keeps that synchronous setState
// out of the compiled hook without deferring it to a rAF/timeout that would paint a
// frame before the class lands.
function applyMessageSendEnterAnimation(params: {
  rows: readonly MessagesTimelineRow[];
  enteringUserMessageIds: ReadonlySet<MessageId>;
  previousRowIdsRef: RefObject<ReadonlySet<string> | null>;
  cleanupTimeoutsRef: RefObject<number[]>;
  setEnteringRowIds: Dispatch<SetStateAction<ReadonlySet<string>>>;
}): void {
  const { rows, enteringUserMessageIds, previousRowIdsRef, cleanupTimeoutsRef, setEnteringRowIds } =
    params;
  const currentRowIds = new Set(rows.map((row) => row.id));
  const previousRowIds = previousRowIdsRef.current;
  previousRowIdsRef.current = currentRowIds;
  if (enteringUserMessageIds.size === 0) return;

  const freshUserRowIds = rows
    .filter(
      (row) =>
        row.kind === "message" &&
        row.message.role === "user" &&
        enteringUserMessageIds.has(row.message.id) &&
        (previousRowIds === null || !previousRowIds.has(row.id)),
    )
    .map((row) => row.id);
  if (freshUserRowIds.length === 0) {
    return;
  }

  setEnteringRowIds((current) => {
    const next = new Set(current);
    for (const rowId of freshUserRowIds) {
      next.add(rowId);
    }
    return next;
  });

  const cleanupTimeout = window.setTimeout(() => {
    cleanupTimeoutsRef.current = cleanupTimeoutsRef.current.filter((id) => id !== cleanupTimeout);
    setEnteringRowIds((current) => {
      const next = new Set(current);
      for (const rowId of freshUserRowIds) {
        next.delete(rowId);
      }
      return next.size === current.size ? current : next;
    });
  }, MESSAGE_SEND_ENTER_ANIMATION_MS + MESSAGE_SEND_ENTER_CLEANUP_BUFFER_MS);
  cleanupTimeoutsRef.current.push(cleanupTimeout);
}

interface WorktreeSetupPresentation {
  snapshot: WorktreeSetupSnapshot;
  open: boolean;
}

// Keeps the transient worktree-setup card mounted through one shared-disclosure
// close animation after ChatView clears the snapshot, mirroring
// useSettledTurnCollapseTransitions' rAF-flip + delayed-cleanup shape.
function useWorktreeSetupPresentation(
  worktreeSetup: WorktreeSetupSnapshot | null,
): WorktreeSetupPresentation | null {
  const [presented, setPresented] = useState<WorktreeSetupPresentation | null>(null);
  const closeFrameRef = useRef<number | null>(null);
  const cleanupTimeoutRef = useRef<number | null>(null);

  const clearCloseTimers = useCallback(() => {
    if (closeFrameRef.current !== null) {
      window.cancelAnimationFrame(closeFrameRef.current);
      closeFrameRef.current = null;
    }
    if (cleanupTimeoutRef.current !== null) {
      window.clearTimeout(cleanupTimeoutRef.current);
      cleanupTimeoutRef.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    reconcileWorktreeSetupPresentation({
      worktreeSetup,
      presented,
      clearCloseTimers,
      closeFrameRef,
      cleanupTimeoutRef,
      setPresented,
    });
  }, [worktreeSetup, presented, clearCloseTimers]);

  useLayoutEffect(() => clearCloseTimers, [clearCloseTimers]);

  return presented;
}

// Opens synchronously so the card is mounted before paint, then hands the close off
// to a rAF-flip + delayed unmount. Isolated in a module helper (not compiled) so the
// synchronous open setState stays out of the compiled hook while its exact ordering
// against the close timers is preserved.
function reconcileWorktreeSetupPresentation(params: {
  worktreeSetup: WorktreeSetupSnapshot | null;
  presented: WorktreeSetupPresentation | null;
  clearCloseTimers: () => void;
  closeFrameRef: RefObject<number | null>;
  cleanupTimeoutRef: RefObject<number | null>;
  setPresented: Dispatch<SetStateAction<WorktreeSetupPresentation | null>>;
}): void {
  const {
    worktreeSetup,
    presented,
    clearCloseTimers,
    closeFrameRef,
    cleanupTimeoutRef,
    setPresented,
  } = params;
  if (worktreeSetup) {
    clearCloseTimers();
    setPresented((current) =>
      current?.open && current.snapshot === worktreeSetup
        ? current
        : { snapshot: worktreeSetup, open: true },
    );
    return;
  }
  if (!presented?.open || closeFrameRef.current !== null) {
    return;
  }
  closeFrameRef.current = window.requestAnimationFrame(() => {
    closeFrameRef.current = null;
    setPresented((current) => (current?.open ? { ...current, open: false } : current));
    cleanupTimeoutRef.current = window.setTimeout(() => {
      cleanupTimeoutRef.current = null;
      setPresented(null);
    }, DISCLOSURE_TRANSITION_MS + DISCLOSURE_CLEANUP_BUFFER_MS);
  });
}

// Keeps newly folded turn details mounted for one shared-disclosure close
// animation, so settled turns do not disappear in one height recalculation.
function useSettledTurnCollapseTransitions(
  rows: readonly MessagesTimelineRow[],
): Readonly<Record<string, SettledTurnCollapseTransition>> {
  const [transitions, setTransitions] = useState<Record<string, SettledTurnCollapseTransition>>({});
  const previousAssistantMessageIdsRef = useRef<ReadonlySet<string>>(new Set());
  const previousCollapsedItemsRef = useRef<ReadonlyMap<string, readonly CollapsedTurnItem[]>>(
    new Map(),
  );
  const watchedLiveMessageIdsRef = useRef(new Set<string>());
  const timersRef = useRef(new Map<string, SettledTurnCollapseTimer>());

  const clearTransitionTimer = useCallback((messageId: string) => {
    const timer = timersRef.current.get(messageId);
    if (!timer) {
      return;
    }
    if (timer.closeFrame !== null) {
      window.cancelAnimationFrame(timer.closeFrame);
    }
    if (timer.cleanupTimeout !== null) {
      window.clearTimeout(timer.cleanupTimeout);
    }
    timersRef.current.delete(messageId);
  }, []);

  const scheduleTransitionClose = useCallback(
    (messageId: string) => {
      clearTransitionTimer(messageId);
      const closeFrame = window.requestAnimationFrame(() => {
        const timer = timersRef.current.get(messageId);
        if (!timer) {
          return;
        }
        timersRef.current.set(messageId, { ...timer, closeFrame: null });
        setTransitions((current) => {
          const transition = current[messageId];
          if (!transition || !transition.open) {
            return current;
          }
          return {
            ...current,
            [messageId]: { ...transition, open: false },
          };
        });

        const cleanupTimeout = window.setTimeout(() => {
          timersRef.current.delete(messageId);
          setTransitions((current) => {
            if (!current[messageId]) {
              return current;
            }
            const next = { ...current };
            delete next[messageId];
            return next;
          });
        }, DISCLOSURE_TRANSITION_MS + DISCLOSURE_CLEANUP_BUFFER_MS);
        timersRef.current.set(messageId, { closeFrame: null, cleanupTimeout });
      });
      timersRef.current.set(messageId, { closeFrame, cleanupTimeout: null });
    },
    [clearTransitionTimer],
  );

  useLayoutEffect(() => {
    applySettledTurnCollapseTransitions({
      rows,
      previousAssistantMessageIdsRef,
      previousCollapsedItemsRef,
      watchedLiveMessageIdsRef,
      clearTransitionTimer,
      scheduleTransitionClose,
      setTransitions,
    });
  }, [clearTransitionTimer, rows, scheduleTransitionClose]);

  useEffect(
    () => () => {
      for (const messageId of Array.from(timersRef.current.keys())) {
        clearTransitionTimer(messageId);
      }
    },
    [clearTransitionTimer],
  );

  return transitions;
}

// Detects turns that just folded and drives their close animation. Kept in a module
// helper (not compiled) so the synchronous open setState stays out of the hook while
// its ordering against scheduleTransitionClose — which needs the open state committed
// before it schedules the closing rAF — is preserved exactly.
function applySettledTurnCollapseTransitions(params: {
  rows: readonly MessagesTimelineRow[];
  previousAssistantMessageIdsRef: RefObject<ReadonlySet<string>>;
  previousCollapsedItemsRef: RefObject<ReadonlyMap<string, readonly CollapsedTurnItem[]>>;
  watchedLiveMessageIdsRef: RefObject<Set<string>>;
  clearTransitionTimer: (messageId: string) => void;
  scheduleTransitionClose: (messageId: string) => void;
  setTransitions: Dispatch<SetStateAction<Record<string, SettledTurnCollapseTransition>>>;
}): void {
  const {
    rows,
    previousAssistantMessageIdsRef,
    previousCollapsedItemsRef,
    watchedLiveMessageIdsRef,
    clearTransitionTimer,
    scheduleTransitionClose,
    setTransitions,
  } = params;
  const currentAssistantMessageIds = new Set<string>();
  const currentCollapsed = new Map<string, readonly CollapsedTurnItem[]>();
  const watchedLiveMessageIds = watchedLiveMessageIdsRef.current;

  for (const row of rows) {
    if (row.kind !== "message" || row.message.role !== "assistant") {
      continue;
    }
    const messageId = row.message.id;
    currentAssistantMessageIds.add(messageId);
    // Only the assistant row belonging to the live turn has an expanded layout
    // on screen worth animating away. Thread-wide working state also covers
    // reconnects, approvals, and newer turns, so it must not qualify history.
    if (row.assistantTurnInProgress || row.message.streaming) {
      watchedLiveMessageIds.add(messageId);
    }
    if (row.collapsedTurnItems && row.collapsedTurnItems.length > 0) {
      currentCollapsed.set(messageId, row.collapsedTurnItems);
    }
  }

  for (const messageId of watchedLiveMessageIds) {
    if (!currentAssistantMessageIds.has(messageId)) {
      watchedLiveMessageIds.delete(messageId);
    }
  }

  const previousAssistantMessageIds = previousAssistantMessageIdsRef.current;
  const previousCollapsedItems = previousCollapsedItemsRef.current;
  const startedTransitions: Array<{
    messageId: string;
    items: readonly CollapsedTurnItem[];
  }> = [];

  for (const [messageId, items] of currentCollapsed) {
    if (
      watchedLiveMessageIds.has(messageId) &&
      previousAssistantMessageIds.has(messageId) &&
      !previousCollapsedItems.has(messageId)
    ) {
      startedTransitions.push({ messageId, items });
    }
  }

  previousAssistantMessageIdsRef.current = currentAssistantMessageIds;
  previousCollapsedItemsRef.current = currentCollapsed;

  setTransitions((current) => {
    let next: Record<string, SettledTurnCollapseTransition> | null = null;
    const ensureNext = () => {
      next ??= { ...current };
      return next;
    };

    for (const messageId of Object.keys(current)) {
      if (!currentCollapsed.has(messageId)) {
        clearTransitionTimer(messageId);
        delete ensureNext()[messageId];
      }
    }

    for (const transition of startedTransitions) {
      ensureNext()[transition.messageId] = {
        open: true,
        items: transition.items,
      };
    }

    return next ?? current;
  });

  for (const transition of startedTransitions) {
    scheduleTransitionClose(transition.messageId);
  }
}

// useStableCallback for an optional handler: presence still follows the prop, so
// "is this action offered" checks keep working, while the identity stays fixed.
function useOptionalEventCallback<Args extends unknown[], Result>(
  callback: ((...args: Args) => Result) | undefined,
): ((...args: Args) => Result) | undefined {
  const stableCallback = useStableCallback((...args: Args) => callback!(...args));
  return callback ? stableCallback : undefined;
}

type MessageTimelineRow = Extract<MessagesTimelineRow, { kind: "message" }>;
type FileDiffStat = { additions: number; deletions: number };

const EMPTY_FILE_DIFF_STATS: ReadonlyMap<string, FileDiffStat> = new Map();
const knownAbsoluteFilePathsByRow = new WeakMap<MessageTimelineRow, string[]>();
const fileDiffStatsByTurnSummary = new WeakMap<
  TurnDiffSummary,
  ReadonlyMap<string, FileDiffStat>
>();

// Rows keep their identity until their content changes (useStableRows), so caching
// per row object hands memoized markdown and tool rows the same array whenever a
// row re-renders for an unrelated reason (an expansion, a sibling's extraData).
function knownAbsoluteFilePathsForRow(row: MessageTimelineRow): string[] {
  const cached = knownAbsoluteFilePathsByRow.get(row);
  if (cached) return cached;
  const paths = collectAbsoluteFilePathsFromWorkEntries([
    ...(row.leadingWorkEntries ?? []),
    ...(row.inlineWorkEntries ?? []),
    ...(row.collapsedTurnItems ?? []).flatMap((item) => (item.kind === "work" ? [item.entry] : [])),
  ]);
  knownAbsoluteFilePathsByRow.set(row, paths);
  return paths;
}

function fileDiffStatByPathForTurnSummary(
  turnSummary: TurnDiffSummary | undefined,
): ReadonlyMap<string, FileDiffStat> {
  if (!turnSummary) return EMPTY_FILE_DIFF_STATS;
  const cached = fileDiffStatsByTurnSummary.get(turnSummary);
  if (cached) return cached;
  const stats = new Map(
    turnSummary.files.map((file) => [
      file.path,
      { additions: file.additions ?? 0, deletions: file.deletions ?? 0 },
    ]),
  );
  fileDiffStatsByTurnSummary.set(turnSummary, stats);
  return stats;
}

// Kept at module scope: the per-message cache is written while rows render, which
// React Compiler would reject inside the component. A new owners map or renderer
// builds a new cache, so stale resolvers are never reused.
function createInlineVisualEmbedResolverCache(
  owners: ReadonlyMap<string, string>,
  renderInlineVisual: (visualId: string) => ReactNode,
): (messageId: string) => (visualId: string) => ReactNode {
  const resolvers = new Map<string, (visualId: string) => ReactNode>();
  return (messageId) => {
    let resolver = resolvers.get(messageId);
    if (!resolver) {
      resolver = (visualId) =>
        owners.get(visualId) === messageId ? renderInlineVisual(visualId) : null;
      resolvers.set(messageId, resolver);
    }
    return resolver;
  };
}

const UserImageAttachmentThumbnail = memo(function UserImageAttachmentThumbnail(props: {
  image: Extract<NonNullable<TimelineMessage["attachments"]>[number], { type: "image" }>;
  userImages: Array<
    Extract<NonNullable<TimelineMessage["attachments"]>[number], { type: "image" }>
  >;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onTimelineImageLoad: () => void;
  resolvedTheme: "light" | "dark";
}) {
  const { t } = useTranslation();
  // The tile shows the small copy; the expanded preview keeps the original.
  const tileUrl = props.image.thumbnailUrl ?? props.image.previewUrl;

  const {
    ref: imageRef,
    src: imageSrc,
    error: imageError,
    onLoad: onImageLoad,
    onError: onImageError,
  } = useExecutionImageSource(tileUrl);
  return (
    <button
      type="button"
      className="flex size-15 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-background/82 text-left shadow-[0_1px_0_rgba(255,255,255,0.2)_inset] transition-colors hover:bg-background/94"
      aria-label={t("chat:preview", { value0: props.image.name })}
      title={props.image.name}
      onClick={() => {
        const preview = buildExpandedImagePreview(props.userImages, props.image.id);
        if (!preview) return;
        props.onImageExpand(preview);
      }}
    >
      {tileUrl && !imageError ? (
        <img
          ref={imageRef}
          src={imageSrc}
          alt={props.image.name}
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
          onLoad={(event) => {
            if (onImageLoad(event)) props.onTimelineImageLoad();
          }}
          onError={(event) => {
            if (onImageError(event)) props.onTimelineImageLoad();
          }}
        />
      ) : (
        <div className="flex size-full items-center justify-center">
          <FileEntryIcon
            pathValue={props.image.name}
            kind="file"
            theme={props.resolvedTheme}
            className="size-4 opacity-70"
          />
        </div>
      )}
    </button>
  );
});

// Renders read-only user text with the same inline skill pill treatment as the composer.
function renderFindWrappedText(
  text: string,
  keyPrefix: string,
  query: string | undefined,
  activeRange: { startOffset: number; endOffset: number } | null,
  sourceOffset = 0,
): ReactNode {
  if (!query) {
    return text;
  }
  const parts = splitTextWithFindMatches(text, query, activeRange, sourceOffset);
  if (parts.length === 1 && !parts[0]!.match) {
    return text;
  }
  return parts.map((part, partIndex) =>
    part.match ? (
      <span
        key={`${keyPrefix}:${partIndex}`}
        className={part.active ? "chat-find-match chat-find-match-active" : "chat-find-match"}
        data-chat-find-match={part.active ? "active" : "true"}
        data-chat-find-start={part.startOffset}
      >
        {part.text}
      </span>
    ) : (
      part.text
    ),
  );
}

function renderUserMessageInlineText(
  text: string,
  keyPrefix: string,
  resolvedTheme: "light" | "dark",
  mentionReferences: ReadonlyArray<ProviderMentionReference> = [],
  findQuery?: string,
  findActiveRange: { startOffset: number; endOffset: number } | null = null,
): ReactNode[] {
  let sourceOffset = 0;
  return splitPromptIntoDisplaySegments(text, mentionReferences).flatMap((segment, index) => {
    const key = `${keyPrefix}:${index}`;
    if (segment.type === "text") {
      const content =
        segment.text.length > 0
          ? [
              <span key={`${key}:text`}>
                {renderFindWrappedText(
                  segment.text,
                  `${key}:find`,
                  findQuery,
                  findActiveRange,
                  sourceOffset,
                )}
              </span>,
            ]
          : [];
      sourceOffset += segment.text.length;
      return content;
    }
    if (segment.type === "skill") {
      const chip = <InlineSkillChip skillName={segment.name} />;
      const highlighted =
        findQuery && collectCaseInsensitiveSubstringRanges(segment.name, findQuery).length > 0 ? (
          <span
            key={`${key}:skill`}
            className="chat-find-match"
            data-chat-find-match="true"
            data-chat-find-start={sourceOffset}
          >
            {chip}
          </span>
        ) : (
          <span key={`${key}:skill`}>{chip}</span>
        );
      sourceOffset += segment.name.length;
      return [highlighted];
    }
    if (segment.type === "mention") {
      return [
        <InlineMentionChip
          key={`${key}:mention`}
          path={segment.path}
          theme={resolvedTheme}
          mentionReferences={mentionReferences}
          {...(segment.kind ? { kind: segment.kind } : {})}
        />,
      ];
    }
    if (segment.type === "agent-mention") {
      return [<InlineAgentChip key={`${key}:agent`} alias={segment.alias} color={segment.color} />];
    }
    if (segment.type === "link") {
      return [<InlineLinkChip key={`${key}:link`} url={segment.url} interactive />];
    }
    if (segment.type === "slash-command") {
      return [<InlineSlashCommandChip key={`${key}:command`} command={segment.command} />];
    }
    return [];
  });
}

function hasOnlyInlineSkillChips(
  text: string,
  mentionReferences: ReadonlyArray<ProviderMentionReference> = [],
): boolean {
  const segments = splitPromptIntoDisplaySegments(text, mentionReferences);
  let skillCount = 0;

  for (const segment of segments) {
    if (segment.type === "skill") {
      skillCount += 1;
      continue;
    }
    if (segment.type === "text" && segment.text.trim().length === 0) {
      continue;
    }
    return false;
  }

  return skillCount > 0;
}

// Inline editor for replaying a user message after the following assistant turn is rolled back.
const UserMessageEditForm = memo(function UserMessageEditForm(props: {
  initialValue: string;
  disabled: boolean;
  allowEmpty: boolean;
  chatTypographyStyle: CSSProperties;
  borderClassName: string;
  onCancel: () => void;
  onSubmit: (value: string) => void;
}) {
  const { t } = useTranslation();

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(props.initialValue);
  const canSubmit = canSubmitUserMessageEdit({
    draft,
    allowEmpty: props.allowEmpty,
    disabled: props.disabled,
  });

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, []);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [draft]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      props.onCancel();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (canSubmit) {
        props.onSubmit(draft);
      }
    }
  };

  return (
    <form
      className={cn(
        "w-full",
        USER_MESSAGE_BUBBLE_BACKGROUND_CLASS_NAME,
        USER_MESSAGE_BUBBLE_MULTILINE_RADIUS_CLASS_NAME,
        props.borderClassName,
        USER_MESSAGE_BUBBLE_SHELL_CHROME_CLASS_NAME,
      )}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit) {
          props.onSubmit(draft);
        }
      }}
    >
      <textarea
        ref={textareaRef}
        value={draft}
        disabled={props.disabled}
        rows={1}
        aria-label={t("chat:timeline_editMessage")}
        className="max-h-60 min-h-0 w-full resize-none overflow-y-auto border-0 bg-transparent p-0 font-system-ui text-foreground outline-none placeholder:text-[var(--color-text-foreground-tertiary)] disabled:opacity-70"
        style={props.chatTypographyStyle}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="mt-2 flex justify-end gap-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="rounded-full px-2.5"
          style={props.chatTypographyStyle}
          disabled={props.disabled}
          onClick={props.onCancel}
        >
          {t("common:form_cancel")}
        </Button>
        <Button
          type="submit"
          size="xs"
          className="rounded-full px-2.5"
          style={props.chatTypographyStyle}
          disabled={!canSubmit}
        >
          {t("chat:send")}
        </Button>
      </div>
    </form>
  );
});

const UserMessageBody = memo(function UserMessageBody(props: {
  text: string;
  mentionReferences: ReadonlyArray<ProviderMentionReference>;
  terminalContexts: ParsedTerminalContextEntry[];
  chatTypographyStyle: CSSProperties;
  resolvedTheme: "light" | "dark";
  markdownCwd: string | undefined;
  findQuery?: string;
  findActiveRange?: { startOffset: number; endOffset: number } | null;
}) {
  if (props.terminalContexts.length > 0) {
    const markdownText = resolveUserMessageMarkdownText(props.text, props.terminalContexts);
    if (markdownText.length === 0) {
      return null;
    }
    return (
      <ChatMarkdown
        text={markdownText}
        cwd={props.markdownCwd}
        directionMode="auto-blocks"
        variant="user"
        mentionReferences={props.mentionReferences}
        terminalContexts={props.terminalContexts}
        className="font-system-ui wrap-break-word"
        style={props.chatTypographyStyle}
        findQuery={props.findQuery}
        findActiveRange={props.findActiveRange}
      />
    );
  }

  if (props.text.length === 0) {
    return null;
  }

  if (
    props.terminalContexts.length === 0 &&
    hasOnlyInlineSkillChips(props.text, props.mentionReferences)
  ) {
    return (
      <div
        className="flex max-w-full min-w-0 items-center leading-none text-foreground [&>span]:translate-y-0"
        style={props.chatTypographyStyle}
      >
        {renderUserMessageInlineText(
          props.text,
          "user-message-inline-chip-only",
          props.resolvedTheme,
          props.mentionReferences,
          props.findQuery,
          props.findActiveRange ?? null,
        )}
      </div>
    );
  }

  // Plain sent text renders as markdown (same pipeline as assistant messages);
  // the user variant keeps single newlines, skips math, and renders composer
  // tokens as chips via the composer-chips remark plugin.
  return (
    <ChatMarkdown
      variant="user"
      text={props.text}
      cwd={props.markdownCwd}
      directionMode="auto-blocks"
      isStreaming={false}
      mentionReferences={props.mentionReferences}
      className="font-system-ui"
      style={props.chatTypographyStyle}
      findQuery={props.findQuery}
      findActiveRange={props.findActiveRange}
    />
  );
});

// Show answered agent questions inline with the run that requested them.
function UserInputExchange(props: {
  items: ReadonlyArray<WorkLogUserInputExchangeItem>;
  chatTypographyStyle: CSSProperties;
  answerTypographyStyle: CSSProperties;
  labelStyle: CSSProperties;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex min-w-0 flex-col gap-2 py-0.5">
      {props.items.map((item) => {
        // Antigravity choice activities can store the question as both title and body.
        const compact =
          item.answer !== null &&
          item.options.length > 0 &&
          item.header.trim() === item.question.trim();
        const answer = (
          <p className="whitespace-pre-wrap break-words" style={props.answerTypographyStyle}>
            {item.answer ?? t("chat:noAnswer")}
          </p>
        );
        return (
          <div key={item.id} className="flex min-w-0 flex-col gap-2">
            <div className={cn(USER_INPUT_EXCHANGE_BUBBLE_CLASS_NAME, "self-start")}>
              {!compact && (
                <p className={MUTED_LABEL_TEXT_CLASS_NAME} style={props.labelStyle}>
                  {item.header}
                </p>
              )}
              <p className="whitespace-pre-wrap break-words" style={props.chatTypographyStyle}>
                {item.question}
              </p>
              {compact
                ? answer
                : item.options.length > 0 && (
                    <p className="text-muted-foreground" style={props.labelStyle}>
                      {item.options.join(" · ")}
                    </p>
                  )}
            </div>
            {!compact && (
              <div className={cn(USER_INPUT_EXCHANGE_BUBBLE_CLASS_NAME, "self-end")}>
                <p className={MUTED_LABEL_TEXT_CLASS_NAME} style={props.labelStyle}>
                  {t("chat:answer")}
                </p>
                {answer}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
