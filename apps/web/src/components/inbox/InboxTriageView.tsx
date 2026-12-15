// FILE: InboxTriageView.tsx
// Purpose: The Inbox as a feed (Beta setting): one stream of events on a rail, under the same
//          page head as Tasks. Anything that waits on the user is open in place and answerable
//          there (an approval, an agent's update, a question); everything else is one line.
//          Today's to-dos are items too, each one carrying its chat; Enter opens a to-do's task
//          card over the stream. Acting leaves a one-line receipt at the top of the stream.
//          Needs you, Running and Done filter it; running work is never pushed, and agents' own
//          threads appear only when they ask. j/k move, e done, s snooze (a to-do moves to
//          tomorrow), a approve, r answer, Enter opens.
// Layer: Inbox route surface
// Exports: InboxTriageView

import type { ProviderApprovalDecision, ThreadId } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";

import { resolveThreadWorkspaceCwd } from "@synara/shared/threadEnvironment";

import { useAppSettings } from "~/appSettings";
import { INBOX_UPDATES_ON } from "~/betaFeatures";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { IconButton } from "~/components/ui/icon-button";
import { ShortcutKbd } from "~/components/ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useActivityThreads } from "~/hooks/useActivityThreads";
import { useDismissedThreadStatusKeys } from "~/hooks/useDismissedThreadStatusKeys";
import { useNowMs } from "~/hooks/useNowMs";
import { useTranslation } from "~/i18n";
import { pluralize } from "~/i18n/pluralize";
import { hasOpenDismissibleOverlay, isEditableEventTarget } from "~/lib/editableEventTarget";
import {
  CalendarIcon,
  ChatBubbleIcon,
  CheckIcon,
  ClockIcon,
  GitPullRequestIcon,
} from "~/lib/icons";
import { formatRelativeTime } from "~/lib/relativeTime";
import { resolveThreadDisplayProvider } from "~/lib/threadDisplayProvider";
import {
  dispatchThreadSnoozedUntil,
  formatSnoozeDeadline,
  resolveSnoozeDeadline,
} from "~/lib/threadSnooze";
import { showUndoToast } from "~/lib/threadUndoToast";
import { randomUUID } from "~/lib/utils";
import { useStore } from "~/store";
import type { Project, SidebarThreadSummary } from "~/types";
import { CountTabs } from "../CountTabs";
import { WorkspaceSurfaceComputerPicker } from "../hosts/ComputerPicker";
import { ProviderIcon } from "../ProviderIcon";
import { RouteInsetSurface } from "../RouteInsetSurface";
import { RouteSurface, RouteSurfaceHeader } from "../RouteSurface";
import { resolveThreadProjectLabel } from "../Sidebar.logic";
import { setThreadStatusDismissalOutsideSidebar } from "../Sidebar.uiState";
import { resolveActivityThreadReadAt } from "../SidebarActivityView.logic";
import { TaskCardSurface } from "../tasks/TaskCardSurface";
import { TaskStatusGlyph } from "../tasks/TaskGlyphs";
import {
  describeTaskMeta,
  formatDueLabel,
  NEEDS_APPROVAL_DETAIL,
  resolveDuePreset,
  type TaskMetaTone,
  type TaskRowModel,
  type TaskStatusKind,
} from "../tasks/tasks.logic";
import {
  buildInboxTriageFeed,
  resolveInboxDay,
  type InboxFeedItem,
  type NeedsYouKind,
} from "./inbox.logic";
import { InboxStreamApproval, InboxStreamItem, type StreamWord } from "./InboxStreamItem";
import { INBOX_UPDATE_STATUS, InboxUpdateBody } from "./InboxUpdateView";
import { useInboxAttentionLinks } from "./useInboxAttentionLinks";
import { useInboxTasks } from "./useInboxTasks";
import { useThreadInboxUpdate } from "./useThreadInboxUpdate";

type TriageTab = "needsYou" | "running" | "done";
type ThreadKind = NeedsYouKind | "running";
type ActionKey = "a" | "r" | "Enter";

type TriageRow =
  | {
      readonly source: "thread";
      readonly id: string;
      readonly kind: ThreadKind;
      readonly thread: SidebarThreadSummary;
      readonly dismissalKey?: string | undefined;
    }
  | {
      readonly source: "task";
      readonly id: string;
      readonly kind: TaskStatusKind;
      readonly task: TaskRowModel;
    }
  | {
      readonly source: "link";
      readonly id: "pull-requests" | "automations";
      readonly kind: "review";
      readonly title: string;
    };

/** What the user just did here, kept as a one-line receipt for this visit. */
interface Receipt {
  readonly key: string;
  readonly note: string;
  readonly row: TriageRow;
}

/** What waits on the user in an item: an approval (answered in place, `a` focuses it), a
 *  question or plan (its labelled action, `r`), or nothing beyond opening it (Enter). */
interface RowAction {
  readonly action: string | null;
  readonly key: ActionKey;
}

// The Tasks status language for each thread state: its glyph, its word and the word's tone.
const THREAD_STATUS: Record<
  ThreadKind,
  { readonly glyph: TaskStatusKind; readonly wordKey: string; readonly tone: TaskMetaTone }
> = {
  approval: { glyph: "needs", wordKey: "common:task_waitingApproval", tone: "attention" },
  input: { glyph: "needs", wordKey: "common:task_askedQuestion", tone: "attention" },
  plan: { glyph: "review", wordKey: "chat:planReady", tone: "review" },
  failed: { glyph: "stopped", wordKey: "chat:runStatus_failed", tone: "failure" },
  reminder: { glyph: "needs", wordKey: "workspace:reminder", tone: "attention" },
  unread: { glyph: "review", wordKey: "common:finished", tone: "review" },
  running: { glyph: "running", wordKey: "workspace:status_working", tone: "muted" },
};

const OPEN_ONLY: RowAction = { action: null, key: "Enter" };
const APPROVE: RowAction = { action: null, key: "a" };
const THREAD_ACTION: Partial<Record<ThreadKind, RowAction>> = {
  approval: APPROVE,
  input: { action: "workspace:inboxTriage_action_answer", key: "r" },
  plan: { action: "workspace:inboxTriage_action_reviewPlan", key: "r" },
};

const ASK_KINDS: ReadonlySet<string> = new Set(["approval", "input", "plan"]);
const SNOOZE_MINUTES = 60;
// Each live update keeps its chat's detail streaming: the first items of a tab only.
const LIVE_UPDATE_ITEMS = 12;
const RECEIPT_LIMIT = 5;
// Key caps, as typed.
const KEY_LABEL: Record<ActionKey | "e" | "s", string> = {
  a: "a",
  r: "r",
  Enter: "⏎",
  e: "e",
  s: "s",
};
const EMPTY_TEXT: Record<TriageTab, string> = {
  needsYou: "workspace:inboxTriage_empty_needsYou",
  running: "workspace:inboxTriage_empty_running",
  done: "workspace:inboxTriage_empty_done",
};
const RECEIPT_FOR_DECISION: Record<ProviderApprovalDecision, string> = {
  accept: "workspace:inboxTriage_receipt_approved",
  acceptForSession: "workspace:inboxTriage_receipt_approved",
  decline: "workspace:inboxTriage_receipt_declined",
  cancel: "workspace:inboxTriage_receipt_answered",
};

function toRow(item: InboxFeedItem): TriageRow {
  return item.type === "thread"
    ? { source: "thread", id: item.thread.id, ...item }
    : { source: "task", id: item.task.todo.id, kind: item.kind, task: item.task };
}

/** A to-do whose chat waits on an approval: the item answers it as a thread's would. */
function taskApprovalThreadId(row: TriageRow): ThreadId | null {
  return row.source === "task" &&
    row.kind === "needs" &&
    row.task.status.detail === NEEDS_APPROVAL_DETAIL &&
    row.task.thread
    ? row.task.thread.id
    : null;
}

function approvalThreadId(row: TriageRow): ThreadId | null {
  return row.source === "thread" && row.kind === "approval"
    ? row.thread.id
    : taskApprovalThreadId(row);
}

/** A to-do's question opens its task card: its answers, its agent, and the hand-off (⌘↵). */
function rowAction(row: TriageRow): RowAction {
  if (row.source === "thread") return THREAD_ACTION[row.kind] ?? OPEN_ONLY;
  if (row.source === "link") return OPEN_ONLY;
  if (taskApprovalThreadId(row)) return APPROVE;
  if (row.kind === "needs") return { action: "workspace:inboxTriage_action_answer", key: "r" };
  return OPEN_ONLY;
}

/** Done reads a finished thread, dismisses an ask (as the sidebar's pill does), or finishes a
 *  to-do that is ready or simply due. */
function canMarkDone(row: TriageRow): boolean {
  if (row.source === "task") return row.kind === "review" || row.kind === "todo";
  if (row.source === "link") return false;
  return row.kind === "failed" || row.kind === "reminder" || row.kind === "unread"
    ? true
    : ASK_KINDS.has(row.kind) && !!row.dismissalKey;
}

/** Snooze hides a thread for an hour; a due to-do moves to tomorrow. Subagents cannot be
 *  snoozed: they would leave every list. */
function canSnooze(row: TriageRow): boolean {
  if (row.source === "task") return row.kind === "todo";
  return row.source === "thread" && !row.thread.parentThreadId;
}

function rowTitle(row: TriageRow): string {
  if (row.source === "thread") return row.thread.title;
  if (row.source === "task") return row.task.todo.title;
  return row.title;
}

/** The chat whose state a row shows: its own thread, or a to-do's linked chat. */
function rowThread(row: TriageRow): SidebarThreadSummary | null {
  if (row.source === "thread") return row.thread;
  if (row.source === "task") return row.task.thread;
  return null;
}

/** The chat a row points at, when it has one. */
function rowThreadId(row: TriageRow): ThreadId | null {
  if (row.source === "thread") return row.thread.id;
  if (row.source === "task") return row.task.todo.threadId;
  return null;
}

/** The icon for a review waiting outside threads. */
function linkIcon(row: TriageRow): ReactNode {
  return row.id === "pull-requests" ? (
    <GitPullRequestIcon className="size-4 shrink-0 text-info" aria-hidden />
  ) : (
    <ClockIcon className="size-4 shrink-0 text-info" aria-hidden />
  );
}

/** A tooltip's content: the control's name, then its key cap. */
function ShortcutTip({ label, shortcut }: { label: string; shortcut: string }) {
  return (
    <span className="flex items-center gap-2">
      {label}
      <ShortcutKbd shortcutLabel={shortcut} />
    </span>
  );
}

/** What the stream does with an item; the view owns the state. */
interface StreamHandlers {
  readonly select: () => void;
  readonly open: () => void;
  readonly openChat: (threadId: ThreadId) => void;
  readonly runAction: () => void;
  readonly markDone: () => void;
  readonly snooze: () => void;
  readonly onAnswered: (decision: ProviderApprovalDecision) => void;
  readonly onReplied: (label: string) => void;
}

/** One row of the stream: its status, where and when, and its work when it waits on the user.
 *  An agent's update names the item (its headline) and gives it the update's status. */
function TriageStreamRow({
  row,
  live,
  selected,
  last,
  projectById,
  now,
  nowMs,
  itemRef,
  handlers,
}: {
  row: TriageRow;
  /** Loads the thread's update (the first items of a tab only). */
  live: boolean;
  selected: boolean;
  last: boolean;
  projectById: ReadonlyMap<string, Project>;
  now: Date;
  nowMs: number;
  itemRef: (element: HTMLElement | null) => void;
  handlers: StreamHandlers;
}) {
  const { t, formatLocale } = useTranslation();
  const approvalThread = approvalThreadId(row);
  const thread = rowThread(row);
  const project = thread ? projectById.get(thread.projectId) : undefined;
  const update = useThreadInboxUpdate(
    live && INBOX_UPDATES_ON && thread && !approvalThread ? thread.id : null,
    thread?.latestUserMessageAt,
  );
  const { action, key } = rowAction(row);
  const chatId = rowThreadId(row);

  let glyphKind: TaskStatusKind | null = null;
  let word: StreamWord | null = null;
  if (update) {
    const status = INBOX_UPDATE_STATUS[update.update.kind];
    glyphKind = status.glyph;
    word = { text: t(status.labelKey), tone: status.tone };
  } else if (row.source === "thread") {
    const status = THREAD_STATUS[row.kind];
    glyphKind = status.glyph;
    word = { text: t(status.wordKey), tone: status.tone, live: row.kind === "running" };
  } else if (row.source === "task") {
    // The same quiet word the Tasks list shows: the due day, or what the agent is doing.
    const { todo, status } = row.task;
    glyphKind = status.kind;
    word = describeTaskMeta(
      status,
      todo.dueDate ? formatDueLabel(todo.dueDate, now, t, formatLocale) : null,
      t,
    );
  } else {
    word = {
      text: row.id === "pull-requests" ? "GitHub" : t("workspace:inboxTriage_automations"),
      tone: "muted",
    };
  }
  const glyph = glyphKind ? <TaskStatusGlyph kind={glyphKind} /> : linkIcon(row);
  const meta = thread ? (
    <>
      <span key="where" className="flex min-w-0 items-center gap-1.5">
        <ProviderIcon
          provider={resolveThreadDisplayProvider(thread)}
          className="size-3 shrink-0 opacity-80"
        />
        <span className="truncate">
          {update ? rowTitle(row) : resolveThreadProjectLabel(project)}
        </span>
      </span>
      {row.source === "thread" ? (
        <span key="when" className="shrink-0 tabular-nums">
          {formatRelativeTime(thread.updatedAt ?? thread.createdAt, nowMs, formatLocale)}
        </span>
      ) : null}
    </>
  ) : null;

  const preview = thread?.latestReplyPreview?.trim();
  const body = approvalThread ? (
    <InboxStreamApproval
      key={approvalThread}
      threadId={approvalThread}
      onAnswered={handlers.onAnswered}
    />
  ) : update && thread ? (
    <InboxUpdateBody
      threadId={thread.id}
      entry={update}
      cwd={
        resolveThreadWorkspaceCwd({
          projectCwd: project?.cwd,
          envMode: thread.envMode,
          worktreePath: thread.worktreePath,
          workingDirectory: thread.workingDirectory,
        }) ?? undefined
      }
      onReplied={handlers.onReplied}
    />
  ) : action ? (
    <>
      {preview ? (
        <p className="line-clamp-4 text-ui whitespace-pre-wrap text-muted-foreground">{preview}</p>
      ) : null}
      <div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button size="xs" variant="outline" onClick={handlers.runAction}>
                {t(action)}
              </Button>
            }
          />
          <TooltipPopup side="bottom">
            <ShortcutTip label={t(action)} shortcut={KEY_LABEL[key]} />
          </TooltipPopup>
        </Tooltip>
      </div>
    </>
  ) : null;

  const snoozeLabel =
    row.source === "task"
      ? t("workspace:inboxTriage_moveToTomorrow")
      : t("workspace:inboxTriage_snooze");
  const actions = (
    <>
      {chatId ? (
        <IconButton
          label={
            row.source === "task" ? t("common:openChat") : t("workspace:inboxTriage_openThread")
          }
          tooltip={
            // A to-do's Enter opens its task card; this opens its chat.
            row.source === "task" ? (
              t("common:openChat")
            ) : (
              <ShortcutTip
                label={t("workspace:inboxTriage_openThread")}
                shortcut={KEY_LABEL.Enter}
              />
            )
          }
          tooltipSide="bottom"
          onClick={() => handlers.openChat(chatId)}
        >
          <ChatBubbleIcon />
        </IconButton>
      ) : null}
      {canSnooze(row) ? (
        <IconButton
          label={snoozeLabel}
          tooltip={<ShortcutTip label={snoozeLabel} shortcut={KEY_LABEL.s} />}
          tooltipSide="bottom"
          onClick={handlers.snooze}
        >
          {row.source === "task" ? <CalendarIcon /> : <ClockIcon />}
        </IconButton>
      ) : null}
      {canMarkDone(row) ? (
        <IconButton
          label={t("workspace:inboxTriage_markDone")}
          tooltip={
            <ShortcutTip label={t("workspace:inboxTriage_markDone")} shortcut={KEY_LABEL.e} />
          }
          tooltipSide="bottom"
          onClick={handlers.markDone}
        >
          <CheckIcon />
        </IconButton>
      ) : null}
    </>
  );

  return (
    <InboxStreamItem
      ref={itemRef}
      data-inbox-item={row.id}
      aria-label={rowTitle(row)}
      glyph={glyph}
      title={update ? update.update.title : rowTitle(row)}
      onOpenTitle={handlers.open}
      word={word}
      meta={meta}
      actions={actions}
      selected={selected}
      last={last}
      // A one-line item opens on click; an item with work selects, its controls do the rest.
      onClick={body ? handlers.select : handlers.open}
    >
      {body}
    </InboxStreamItem>
  );
}

export function InboxTriageView() {
  const { t, formatLocale } = useTranslation();
  const navigate = useNavigate();
  const nowMs = useNowMs(true, 60_000);
  const day = resolveInboxDay(nowMs);
  const { settings } = useAppSettings();
  const projects = useStore((store) => store.projects);
  const markThreadVisited = useStore((store) => store.markThreadVisited);
  const markThreadUnread = useStore((store) => store.markThreadUnread);
  const projectById = useMemo(
    () => new Map<string, Project>(projects.map((project) => [project.id, project])),
    [projects],
  );
  const dismissed = useDismissedThreadStatusKeys();
  const { visibleNonGroupThreads, displaySidebarThreads } = useActivityThreads({
    hideAutomationRunThreads: !settings.showAutomationRunThreads,
  });
  const { tasksAvailable, now, todoMutations, inboxTasks, taskSelection } = useInboxTasks(
    true,
    day,
  );
  const tasks = tasksAvailable ? inboxTasks : null;
  const feed = useMemo(
    () =>
      buildInboxTriageFeed({
        threads: visibleNonGroupThreads,
        allThreads: displaySidebarThreads,
        tasks,
        dismissed,
      }),
    [dismissed, displaySidebarThreads, tasks, visibleNonGroupThreads],
  );
  const { reviewRequests, automationAttention } = useInboxAttentionLinks(true);

  const needsYouRows = useMemo((): TriageRow[] => {
    const itemRows = feed.needsYou.map(toRow);
    const links: TriageRow[] = [
      ...(reviewRequests
        ? [
            {
              source: "link" as const,
              id: "pull-requests" as const,
              kind: "review" as const,
              title: t("common:toReview", {
                value0: reviewRequests.badge.text,
                value1: pluralize(reviewRequests.count, "pull request"),
              }),
            },
          ]
        : []),
      ...(automationAttention > 0
        ? [
            {
              source: "link" as const,
              id: "automations" as const,
              kind: "review" as const,
              title: t("common:toCheck", {
                value0: automationAttention,
                value1: pluralize(automationAttention, "automation run"),
              }),
            },
          ]
        : []),
    ];
    // Asks first, then reviews waiting outside threads, then the rest in the feed's order.
    const isAsk = (row: TriageRow) =>
      ASK_KINDS.has(row.kind) || (row.source === "task" && row.kind === "needs");
    return [...itemRows.filter(isAsk), ...links, ...itemRows.filter((row) => !isAsk(row))];
  }, [automationAttention, feed.needsYou, reviewRequests, t]);
  const rowsByTab: Record<TriageTab, readonly TriageRow[]> = {
    needsYou: needsYouRows,
    running: feed.running.map(toRow),
    done: feed.done.map(toRow),
  };
  const needsYouCount = feed.needsYou.length + (reviewRequests?.count ?? 0) + automationAttention;

  const [tab, setTab] = useState<TriageTab>("needsYou");
  // The selection follows its item; when the item leaves (done, snoozed, answered), the item
  // that takes its place is selected.
  const [selection, setSelection] = useState<{ id: string | null; index: number }>({
    id: null,
    index: 0,
  });
  const [receipts, setReceipts] = useState<readonly Receipt[]>([]);
  const rows = rowsByTab[tab];
  const foundIndex = rows.findIndex((row) => row.id === selection.id);
  const selectedIndex = foundIndex >= 0 ? foundIndex : Math.min(selection.index, rows.length - 1);
  const selected = rows[selectedIndex] ?? null;

  const streamRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLElement>());

  const select = (index: number, reveal: boolean) => {
    const row = rows[index];
    if (!row) return;
    setSelection({ id: row.id, index });
    // An open task card follows the selection, and closes on an item that is not a to-do.
    if (taskSelection.selectedTodoId !== null) {
      taskSelection.select(row.source === "task" ? row.task.todo.id : null);
    }
    if (!reveal) return;
    const item = itemRefs.current.get(row.id);
    item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: "nearest" });
  };
  const switchTab = (next: TriageTab) => {
    setTab(next);
    setSelection({ id: null, index: 0 });
  };
  const addReceipt = (row: TriageRow, note: string) => {
    const key = `${row.id}:${randomUUID()}`;
    setReceipts((current) => [{ key, note, row }, ...current].slice(0, RECEIPT_LIMIT));
    return key;
  };
  const dropReceipt = (key: string) =>
    setReceipts((current) => current.filter((receipt) => receipt.key !== key));

  const open = (row: TriageRow) => {
    if (row.source === "thread") {
      void navigate({ to: "/$threadId", params: { threadId: row.thread.id } });
    } else if (row.source === "task") {
      taskSelection.select(row.task.todo.id);
    } else if (row.id === "pull-requests") {
      void navigate({
        to: "/pull-requests",
        search: { type: "pullRequest", involvement: "reviewRequested", state: "open" },
      });
    } else {
      void navigate({ to: "/automations" });
    }
  };
  const openChat = (threadId: ThreadId) =>
    void navigate({ to: "/$threadId", params: { threadId } });
  const runAction = (row: TriageRow) => {
    if (approvalThreadId(row)) {
      // `a` moves to the approval's own answers and never approves on its own.
      setSelection({ id: row.id, index: rows.indexOf(row) });
      itemRefs.current
        .get(row.id)
        ?.querySelector<HTMLButtonElement>('[data-approval-decision="accept"]')
        ?.focus();
      return;
    }
    open(row);
  };
  const markDone = (row: TriageRow) => {
    if (!canMarkDone(row)) return;
    const receiptKey = addReceipt(row, t("workspace:inboxTriage_receipt_done"));
    const undoId = `inbox-done:${row.id}:${randomUUID()}`;
    const undoable = (undo: () => void) =>
      showUndoToast(undoId, {
        message: t("workspace:markedAsDone"),
        onUndo: () => {
          undo();
          dropReceipt(receiptKey);
          return true;
        },
      });
    if (row.source === "task") {
      const { id } = row.task.todo;
      todoMutations.updateTodo({ id, completed: true });
      undoable(() => todoMutations.updateTodo({ id, completed: false }));
    } else if (row.source === "thread") {
      const { thread } = row;
      if (row.kind === "failed" || row.kind === "reminder" || row.kind === "unread") {
        markThreadVisited(thread.id, resolveActivityThreadReadAt(thread));
        undoable(() => markThreadUnread(thread.id));
      } else {
        const previousKey = dismissed[thread.id] ?? null;
        setThreadStatusDismissalOutsideSidebar(thread.id, row.dismissalKey ?? null);
        undoable(() => setThreadStatusDismissalOutsideSidebar(thread.id, previousKey));
      }
    }
  };
  const snooze = (row: TriageRow) => {
    if (!canSnooze(row)) return;
    if (row.source === "task") {
      const { id, dueDate } = row.task.todo;
      todoMutations.updateTodo({ id, dueDate: resolveDuePreset("tomorrow", now) });
      const receiptKey = addReceipt(row, t("workspace:inboxTriage_receipt_tomorrow"));
      showUndoToast(`inbox-tomorrow:${id}:${randomUUID()}`, {
        message: t("workspace:inboxTriage_receipt_tomorrow"),
        onUndo: () => {
          todoMutations.updateTodo({ id, dueDate });
          dropReceipt(receiptKey);
          return true;
        },
      });
      return;
    }
    if (row.source !== "thread") return;
    const { thread } = row;
    const until = resolveSnoozeDeadline(SNOOZE_MINUTES, Date.now()).toISOString();
    const previous = thread.snoozedUntil ?? null;
    void dispatchThreadSnoozedUntil(thread.id, until).then((confirmed) => {
      if (!confirmed) return;
      const note = t("workspace:snoozedUntil", {
        value0: formatSnoozeDeadline(until, formatLocale),
      });
      const receiptKey = addReceipt(row, note);
      showUndoToast(`inbox-snooze:${thread.id}:${randomUUID()}`, {
        message: note,
        onUndo: () => {
          dropReceipt(receiptKey);
          return dispatchThreadSnoozedUntil(thread.id, previous);
        },
      });
    });
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableEventTarget(event) || hasOpenDismissibleOverlay(streamRef.current)) return;
    const target = event.target instanceof Element ? event.target : null;
    // The stream's keys; the open task card (beside the stream) keeps its own.
    const onStream =
      target === document.body || (!!target && !!streamRef.current?.contains(target));
    if (!onStream) return;
    const plain = target === document.body || !!target?.matches("[data-inbox-item]");
    const item = target?.closest<HTMLElement>("[data-inbox-item]");
    if (item && !plain) {
      // An item's own controls take the keys; Escape returns to the item.
      if (event.key === "Escape") {
        event.preventDefault();
        item.focus({ preventScroll: true });
      }
      return;
    }
    const key = event.key;
    if (key === "j" || key === "ArrowDown")
      select(Math.min(selectedIndex + 1, rows.length - 1), true);
    else if (key === "k" || key === "ArrowUp") select(Math.max(selectedIndex - 1, 0), true);
    else if (!selected) return;
    else if (key === "Enter" && plain) open(selected);
    else if (key === "e") markDone(selected);
    else if (key === "s") snooze(selected);
    else if ((key === "a" || key === "r") && rowAction(selected).key === key) runAction(selected);
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <RouteInsetSurface>
      <RouteSurface>
        <RouteSurfaceHeader divider={false}>
          <WorkspaceSurfaceComputerPicker path="/inbox" />
        </RouteSurfaceHeader>
        {/* A to-do's task card floats over the stream, as on Tasks. */}
        <TaskCardSurface selection={taskSelection} now={now} mutations={todoMutations}>
          <div
            ref={streamRef}
            className="@container mx-auto flex w-full max-w-[44rem] flex-col gap-6 px-3 pt-10 pb-20 sm:px-6"
          >
            <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 px-3">
              <div className="flex min-w-0 flex-col gap-1">
                <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                  {t("workspace:inbox")}
                </h1>
                {needsYouCount > 0 ? (
                  <p className="text-ui text-muted-foreground">
                    {t("workspace:inboxTriage_summary", { count: needsYouCount })}
                  </p>
                ) : null}
              </div>
              <CountTabs
                value={tab}
                ariaLabel={t("workspace:inboxTriage_tabs")}
                options={[
                  { value: "needsYou", label: t("workspace:needsYou"), count: needsYouCount },
                  {
                    value: "running",
                    label: t("workspace:inboxTriage_running"),
                    count: feed.running.length,
                  },
                  {
                    value: "done",
                    label: t("workspace:inboxTriage_done"),
                    count: feed.done.length,
                  },
                ]}
                onChange={switchTab}
              />
            </header>
            <section aria-label={t("workspace:inboxTriage_feed")} className="flex flex-col">
              {receipts.length > 0 || rows.length > 0 ? (
                <ol className="m-0 flex list-none flex-col p-0">
                  {receipts.map((receipt, index) => (
                    <InboxStreamItem
                      key={receipt.key}
                      data-inbox-receipt
                      className="opacity-70"
                      glyph={<TaskStatusGlyph kind="done" />}
                      title={rowTitle(receipt.row)}
                      onOpenTitle={() => open(receipt.row)}
                      onClick={() => open(receipt.row)}
                      word={{ text: receipt.note, tone: "muted" }}
                      last={index === receipts.length - 1 && rows.length === 0}
                    />
                  ))}
                  {rows.map((row, index) => (
                    <TriageStreamRow
                      key={row.id}
                      row={row}
                      live={index < LIVE_UPDATE_ITEMS}
                      selected={index === selectedIndex}
                      last={index === rows.length - 1}
                      projectById={projectById}
                      now={now}
                      nowMs={nowMs}
                      itemRef={(element) => {
                        if (element) itemRefs.current.set(row.id, element);
                        else itemRefs.current.delete(row.id);
                      }}
                      handlers={{
                        select: () => setSelection({ id: row.id, index }),
                        open: () => open(row),
                        openChat,
                        runAction: () => runAction(row),
                        markDone: () => markDone(row),
                        snooze: () => snooze(row),
                        onAnswered: (decision) =>
                          addReceipt(row, t(RECEIPT_FOR_DECISION[decision])),
                        onReplied: (label) =>
                          addReceipt(
                            row,
                            t("workspace:inboxTriage_receipt_replied", { value0: label }),
                          ),
                      }}
                    />
                  ))}
                </ol>
              ) : null}
              {rows.length === 0 ? (
                <Empty className="py-12">
                  <EmptyHeader>
                    <EmptyTitle>{t(EMPTY_TEXT[tab])}</EmptyTitle>
                    {tab === "needsYou" ? (
                      <EmptyDescription>
                        {t("workspace:inboxTriage_empty_needsYouDetail")}
                      </EmptyDescription>
                    ) : null}
                  </EmptyHeader>
                </Empty>
              ) : null}
            </section>
          </div>
        </TaskCardSurface>
      </RouteSurface>
    </RouteInsetSurface>
  );
}
