import { GLASS_RAISED_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import type { ThreadId } from "@synara/contracts";

import {
  resolveThreadPullRequestFallback,
  type ThreadPullRequest,
} from "~/hooks/useThreadPullRequests";
import { PrStateChip } from "../pullRequest/PrStateChip";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { ThreadStatusPillChip } from "../ThreadStatusPillChip";
import { ProviderIcon } from "../ProviderIcon";
import {
  GitBranchIcon,
  LoaderIcon,
  PaperclipIcon,
  PinFilledIcon,
  TerminalIcon,
  WorktreeIcon,
} from "~/lib/icons";
import { resolveThreadEnvironmentPresentation } from "~/lib/threadEnvironment";
import { formatRelativeTime } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { formatElapsed } from "../../session-logic";
import { RAISED_SURFACE_CHROME_CLASS_NAME } from "../chat/composerPickerStyles";
import { KANBAN_ATTENTION_LABELS, KANBAN_COLUMN_V2_LABELS } from "@synara/shared/kanban";
import { KanbanStatusIcon } from "./KanbanStatusIcon";
import { kanbanThreadCardId, refineAttentionFlagsForLivePr, type KanbanCard } from "./kanban.logic";
import { useTranslation } from "~/i18n";

export type KanbanCardPrLookup = ReadonlyMap<ThreadId, ThreadPullRequest>;

export interface KanbanCardViewProps {
  card: KanbanCard;
  onOpen?: (card: KanbanCard) => void;
  onContextMenu?: (card: KanbanCard, event: React.MouseEvent) => void;
  onKeyDown?: (card: KanbanCard, event: React.KeyboardEvent) => void;
  prByThreadId: KanbanCardPrLookup;
  isOverlay?: boolean;
  isDragSource?: boolean;
  nowMs?: number;
}

function KanbanCardColumnLabel({ card }: { card: KanbanCard }) {
  const { t } = useTranslation();

  if (card.isTerminal) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-ui-sm leading-snug text-muted-foreground">
        <TerminalIcon className="size-3 shrink-0" aria-hidden />
        {t("workspace:viewportPane_terminal")}
      </span>
    );
  }
  return (
    <span className="flex shrink-0 items-center gap-1 text-ui-sm leading-snug text-muted-foreground">
      <KanbanStatusIcon column={card.column} className="size-3" />
      {KANBAN_COLUMN_V2_LABELS[card.column]}
    </span>
  );
}

const REDUNDANT_COLUMN_PILL_LABELS = new Set(["Working", "Connecting", "Completed"]);

function KanbanCardStatusPill({ card }: { card: KanbanCard }) {
  const pill = card.thread
    ? resolveThreadStatusPill({
        thread: card.thread,
        hasPendingApprovals: card.thread.hasPendingApprovals,
        hasPendingUserInput: card.thread.hasPendingUserInput,
      })
    : null;
  if (!pill || REDUNDANT_COLUMN_PILL_LABELS.has(pill.label)) {
    return null;
  }
  return <ThreadStatusPillChip pill={pill} />;
}

function KanbanCardAttentionPill({
  card,
  pr,
}: {
  card: KanbanCard;
  pr: ReturnType<typeof resolveThreadPullRequestFallback> | null;
}) {
  if (!card.attention || card.attention.length === 0) {
    return null;
  }
  const refinedFlags = refineAttentionFlagsForLivePr(
    card.attention,
    pr === null ? null : pr?.state,
  );
  const visibleFlags = refinedFlags.slice(0, 2);
  const tone = visibleFlags.some((flag) => flag === "failed" || flag === "stuck")
    ? "bg-destructive/8 text-destructive ring-destructive/30"
    : "bg-warning/8 text-warning ring-warning/30";
  const pillClassName = cn(
    "shrink-0 rounded-full px-2 py-0.5 text-ui-xs font-medium ring-1 ring-inset",
    tone,
  );
  return (
    <>
      {visibleFlags.map((flag) => (
        <span key={flag} className={pillClassName}>
          {KANBAN_ATTENTION_LABELS[flag]}
        </span>
      ))}
    </>
  );
}

function KanbanCardViewComponent({
  card,
  onOpen,
  onContextMenu,
  onKeyDown,
  prByThreadId,
  isOverlay: isOverlayProp,
  isDragSource: isDragSourceProp,
  nowMs,
}: KanbanCardViewProps) {
  const { t, formatLocale } = useTranslation();

  const isOverlay = isOverlayProp ?? false;
  const isDragSource = isDragSourceProp ?? false;
  const showDraftPreview =
    card.column === "draft" &&
    card.draftPrompt.length > 0 &&
    card.cardId === kanbanThreadCardId(card.threadId);

  const isForked = Boolean(card.thread?.forkSourceThreadId);
  const worktreeBadgeLabel = resolveThreadEnvironmentPresentation({
    envMode: card.envMode,
    worktreePath: card.worktreePath,
  }).worktreeBadgeLabel;
  const pr = card.thread
    ? prByThreadId.has(card.threadId)
      ? (prByThreadId.get(card.threadId) ?? null)
      : resolveThreadPullRequestFallback({
          branch: card.thread.branch,
          hasDedicatedWorktree: card.thread.worktreePath !== null,
          lastKnownPr: card.thread.lastKnownPr ?? null,
          pullRequests: card.thread.pullRequests,
        })
    : null;
  const activeWorkElapsed =
    card.activeWorkStartedAt && nowMs
      ? formatElapsed(card.activeWorkStartedAt, new Date(nowMs).toISOString())
      : null;

  return (
    <button
      type="button"
      tabIndex={isOverlay ? -1 : 0}
      onClick={onOpen ? () => onOpen(card) : undefined}
      onContextMenu={onContextMenu ? (event) => onContextMenu(card, event) : undefined}
      onKeyDown={onKeyDown ? (event) => onKeyDown(card, event) : undefined}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-1.5 rounded-lg bg-card/70 px-3 py-2.5 text-left transition-colors",
        RAISED_SURFACE_CHROME_CLASS_NAME,
        // The shared raised chrome drops its border in dark mode (shadow-only), leaving cards edgeless; re-add a faint hairline.
        "dark:border dark:border-white/[0.05]",
        "hover:bg-card focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
        isOverlay ? "bg-card shadow-lg dark:shadow-lg" : GLASS_RAISED_SURFACE_CLASS_NAME,
        isDragSource && "opacity-40",
      )}
    >
      <span className="flex min-w-0 items-start gap-1.5">
        <span className="line-clamp-2 min-w-0 flex-1 text-ui-lg leading-snug font-medium text-foreground">
          {card.title}
        </span>
        {card.thread?.isPinned ? (
          <span title={t("common:app_pinned")} className="flex shrink-0 items-center pt-0.5">
            <PinFilledIcon className="size-3 text-muted-foreground" aria-hidden />
          </span>
        ) : null}
      </span>
      {showDraftPreview ? (
        <span className="line-clamp-2 text-ui leading-snug text-muted-foreground">
          {card.draftPrompt}
        </span>
      ) : null}
      <span className="flex min-w-0 items-center gap-2 pt-0.5">
        {card.isTerminal ? null : (
          <ProviderIcon
            provider={card.provider}
            className="size-3.5 shrink-0 opacity-80"
            fallback={
              <span className="size-3.5 shrink-0 rounded-full border border-dashed border-muted-foreground/40" />
            }
          />
        )}
        {card.branch ? (
          <span className="flex min-w-0 items-center gap-1 text-ui-sm leading-snug text-muted-foreground">
            <GitBranchIcon className="size-3 shrink-0" aria-hidden />
            <span className="max-w-32 truncate">{card.branch}</span>
          </span>
        ) : null}
        {worktreeBadgeLabel ? (
          <span title={worktreeBadgeLabel} className="flex shrink-0 items-center">
            <WorktreeIcon className="size-3 text-muted-foreground" aria-hidden />
          </span>
        ) : null}
        {isForked ? (
          <span title={t("workspace:card_forkedThread")} className="flex shrink-0 items-center">
            <GitBranchIcon className="size-3 text-success" aria-hidden />
          </span>
        ) : null}
        {pr ? <PrStateChip pr={pr} /> : null}
        {card.draftHasAttachments ? (
          <PaperclipIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        ) : null}
        <span className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
          {card.isOptimisticDispatch ? (
            <>
              <span className="flex shrink-0 items-center gap-1.5 text-ui-sm leading-snug text-info">
                <LoaderIcon className="size-3 shrink-0 animate-spin" aria-hidden />
                {t("common:card_starting")}
              </span>
              {activeWorkElapsed ? (
                <span className="shrink-0 text-ui-sm leading-snug text-muted-foreground">
                  {t("common:workedFor")} {activeWorkElapsed}
                </span>
              ) : null}
            </>
          ) : (
            <>
              <KanbanCardStatusPill card={card} />
              {card.attention && card.attention.length > 0 ? (
                <KanbanCardAttentionPill card={card} pr={pr} />
              ) : null}
              {activeWorkElapsed ? (
                <span className="shrink-0 text-ui-sm leading-snug text-muted-foreground">
                  {t("common:workedFor")} {activeWorkElapsed}
                </span>
              ) : card.timestamp ? (
                <span className="shrink-0 text-ui-sm leading-snug text-muted-foreground">
                  {formatRelativeTime(card.timestamp, undefined, formatLocale)}
                </span>
              ) : null}
            </>
          )}
          <KanbanCardColumnLabel card={card} />
        </span>
      </span>
    </button>
  );
}

export const KanbanCardView = KanbanCardViewComponent;
