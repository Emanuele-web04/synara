// FILE: DecisionsView.tsx
// Purpose: The Decisions surface: every chat grouped as Needs you, Running, Done since last
//          visit, or Idle, each card stating the decision or result in one line with the one
//          action it offers. Built from the server-derived inbox state on each thread, not
//          from status text. The Needs you group leads the page and is announced.
// Layer: Decisions route surface
// Exports: DecisionsView (default)

import type { ThreadId } from "@synara/contracts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { useShallow } from "zustand/react/shallow";

import { useAppSettings } from "~/appSettings";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useActivityThreads } from "~/hooks/useActivityThreads";
import {
  BellIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleQuestionIcon,
  GitPullRequestIcon,
  PlayIcon,
} from "~/lib/icons";
import { formatRelativeTime } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { SIDEBAR_ROW_FOCUS_CLASS_NAME } from "~/sidebarRowStyles";
import { useStore } from "~/store";
import { useComposerFocusRequestStore } from "~/composerFocusRequestStore";
import { createThreadSelector } from "~/storeSelectors";
import { retainThreadDetailSubscription } from "~/threadDetailSubscriptionRetention";
import { useTranslation } from "~/i18n";
import { resolveThreadProjectLabel } from "../Sidebar.logic";
import { buildDecisionGroups, countNeedsYou, type DecisionCard } from "./decisions.logic";
import { ComposerPendingApprovalPanel } from "../chat/ComposerPendingApprovalPanel";
import { respondToThreadApproval } from "../chat/respondToThreadApproval";
import { canSessionAnswerPendingRequests, derivePendingApprovals } from "~/session-logic";
import { RouteInsetSurface } from "../RouteInsetSurface";
import { RouteSurfaceHeader } from "../RouteSurface";
import { WorkspaceSurfaceComputerPicker } from "../hosts/ComputerPicker";
import { ProviderIcon } from "../ProviderIcon";
import { resolveThreadDisplayProvider } from "~/lib/threadDisplayProvider";

const IDLE_PREVIEW_LIMIT = 8;

const REASON_ICON: Record<
  DecisionCard["state"]["reason"],
  { icon: typeof CircleAlertIcon; className: string }
> = {
  approval: { icon: CircleAlertIcon, className: "text-warning" },
  question: { icon: CircleQuestionIcon, className: "text-info" },
  plan: { icon: CircleQuestionIcon, className: "text-info" },
  failed: { icon: CircleAlertIcon, className: "text-destructive" },
  completed: { icon: CircleCheckIcon, className: "text-status-success" },
  "pull-request": { icon: GitPullRequestIcon, className: "text-status-success" },
  running: { icon: PlayIcon, className: "text-muted-foreground" },
  idle: { icon: CircleCheckIcon, className: "text-muted-foreground/60" },
};

/** The one-line decision or result a card leads with. Wording follows the reason only. */
function decisionLine(card: DecisionCard, t: ReturnType<typeof useTranslation>["t"]): string {
  const { reason } = card.state;
  const pr = card.thread.lastKnownPr;
  switch (reason) {
    case "approval":
      return card.canAnswer
        ? t("workspace:decisionsLineApproval")
        : t("workspace:decisionsLineApprovalOffline");
    case "question":
      return card.canAnswer
        ? t("workspace:decisionsLineQuestion")
        : t("workspace:decisionsLineQuestionOffline");
    case "plan":
      return t("workspace:decisionsLinePlan");
    case "failed":
      return t("workspace:decisionsLineFailed");
    case "pull-request":
      return t("workspace:decisionsLinePullRequest", {
        value0: pr ? `#${pr.number}` : t("workspace:decisionsLineCompleted"),
      });
    case "completed":
      return card.thread.latestReplyPreview
        ? t("workspace:decisionsLineCompleted", { value0: card.thread.latestReplyPreview })
        : t("workspace:decisionsLineCompletedNoPreview");
    case "running":
      return t("workspace:decisionsLineRunning");
    case "idle":
      return t("workspace:decisionsLineIdle");
  }
}

function primaryLabel(card: DecisionCard, t: ReturnType<typeof useTranslation>["t"]): string {
  if (card.primaryAction === "approve") return t("workspace:decisionsActionApprove");
  if (card.primaryAction === "reply") return t("workspace:decisionsActionReply");
  return t("workspace:decisionsActionOpen");
}

/** The pending approval for one thread, answered in place (same helper as the chat). */
function InlineApproval({ threadId }: { threadId: ThreadId }) {
  const { t } = useTranslation();
  useEffect(() => retainThreadDetailSubscription(threadId), [threadId]);
  const thread = useStore(useMemo(() => createThreadSelector(threadId), [threadId]));
  const [responding, setResponding] = useState(false);
  if (!thread || !canSessionAnswerPendingRequests(thread.session)) return null;
  const approvals = derivePendingApprovals(thread.activities, thread.pendingInteractions, {
    authoritativeHasPending: thread.hasPendingApprovals,
    latestTurnId: thread.latestTurn?.turnId,
  });
  if (approvals.length === 0) {
    return (
      <p className="px-3 pb-2 text-ui-sm text-muted-foreground">{t("workspace:loadingApproval")}</p>
    );
  }
  return (
    <div className="px-3 pb-3">
      {approvals.map((approval) => (
        <ComposerPendingApprovalPanel
          key={`${approval.requestId}:${approval.lifecycleGeneration ?? ""}`}
          approval={approval}
          pendingCount={approvals.length}
          isResponding={responding}
          onRespond={async (_requestId, decision, lifecycleGeneration, requestKind) => {
            setResponding(true);
            try {
              await respondToThreadApproval({
                threadId: thread.id,
                requestId: approval.requestId,
                decision,
                lifecycleGeneration,
                requestKind,
                runtimeMode: thread.runtimeMode ?? "auto",
              });
            } catch (error) {
              toastManager.add({
                type: "error",
                title: t("workspace:couldnTSendYourAnswer"),
                description:
                  error instanceof Error ? error.message : t("workspace:tryAgainFromTheThread"),
              });
            } finally {
              setResponding(false);
            }
          }}
        />
      ))}
    </div>
  );
}

function DecisionRow({
  card,
  focused,
  expanded,
  onFocus,
  onPrimary,
  onOpen,
  onDismiss,
  onReply,
}: {
  card: DecisionCard;
  focused: boolean;
  expanded: boolean;
  onFocus: () => void;
  onPrimary: () => void;
  onOpen: () => void;
  onDismiss: () => void;
  onReply: () => void;
}) {
  const { t, formatLocale } = useTranslation();
  const project = useStore(
    useShallow((state) => state.projects.find((entry) => entry.id === card.thread.projectId)),
  );
  const tone = REASON_ICON[card.state.reason];
  const Icon = tone.icon;
  const isNeedsYou = card.bucket === "needs-you";
  return (
    <li
      data-decision-card
      data-bucket={card.bucket}
      tabIndex={focused ? 0 : -1}
      aria-label={`${decisionLine(card, t)} — ${card.thread.title}`}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onFocus();
      }}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.key !== "Enter") return;
        event.preventDefault();
        onPrimary();
      }}
      className={cn(
        "group flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-2xl border px-3 py-2.5 outline-none transition-colors",
        isNeedsYou ? "border-warning/35 bg-warning/6" : "border-border/60 bg-muted/40",
        "hover:bg-muted",
        SIDEBAR_ROW_FOCUS_CLASS_NAME,
      )}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="mt-0.5 flex shrink-0 items-center">
          {card.bucket === "running" ? (
            <Spinner className={cn("size-4", tone.className)} aria-hidden />
          ) : (
            <Icon className={cn("size-4", tone.className)} aria-hidden />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-ui leading-5 text-foreground">
            {decisionLine(card, t)}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-ui-sm text-muted-foreground">
            <ProviderIcon
              provider={resolveThreadDisplayProvider(card.thread)}
              className="size-3 shrink-0 opacity-80"
            />
            <span className="truncate">
              {card.thread.title}
              {project ? ` · ${resolveThreadProjectLabel(project)}` : ""}
            </span>
          </span>
        </div>
        <span className="mt-0.5 shrink-0 text-ui-sm tabular-nums text-muted-foreground">
          {formatRelativeTime(
            card.state.since ?? card.thread.updatedAt ?? card.thread.createdAt,
            undefined,
            formatLocale,
          )}
        </span>
      </div>
      <div className="flex items-center gap-1.5 pl-6.5">
        <Button
          size="xs"
          variant={isNeedsYou ? "default" : "outline"}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            onPrimary();
          }}
        >
          {primaryLabel(card, t)}
        </Button>
        {card.state.reason === "approval" ? null : (
          <Button
            size="xs"
            variant="ghost"
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              onReply();
            }}
          >
            {t("workspace:decisionsActionReply")}
          </Button>
        )}
        {card.canDismiss ? (
          <Button
            size="xs"
            variant="ghost"
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              onDismiss();
            }}
          >
            {t("workspace:decisionsActionDismiss")}
          </Button>
        ) : null}
        <span className="ml-auto text-ui-xs text-muted-foreground">
          {t(`workspace:decisionsReason_${card.state.reason}`)}
        </span>
      </div>
      {expanded && card.state.reason === "approval" ? (
        <div onClick={(event) => event.stopPropagation()}>
          <InlineApproval threadId={card.thread.id} />
        </div>
      ) : null}
    </li>
  );
}

function GroupSection({
  id,
  label,
  cards,
  children,
}: {
  id: string;
  label: string;
  cards: readonly DecisionCard[];
  children: ReactNode;
}) {
  if (cards.length === 0) return null;
  return (
    <section aria-labelledby={`decisions-${id}`} className="flex flex-col gap-2">
      <h2
        id={`decisions-${id}`}
        className="flex items-center gap-2 px-1 text-ui-lg font-medium text-foreground"
      >
        {label}
        <span className="text-ui-sm font-normal tabular-nums text-muted-foreground">
          {cards.length}
        </span>
      </h2>
      {children}
    </section>
  );
}

export default function DecisionsView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { settings } = useAppSettings();
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const markThreadVisited = useStore((store) => store.markThreadVisited);
  const requestComposerFocus = useComposerFocusRequestStore((store) => store.requestFocus);
  const { visibleNonGroupThreads } = useActivityThreads({
    hideAutomationRunThreads: !settings.showAutomationRunThreads,
  });
  const groups = useMemo(
    () => buildDecisionGroups(visibleNonGroupThreads),
    [visibleNonGroupThreads],
  );
  const needsYouCount = countNeedsYou(groups);
  const [expandedThreadId, setExpandedThreadId] = useState<string | null>(null);
  const [showAllIdle, setShowAllIdle] = useState(false);
  const [focusIndex, setFocusIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const idleCards = showAllIdle ? groups.idle : groups.idle.slice(0, IDLE_PREVIEW_LIMIT);
  const visibleCardCount =
    groups.needsYou.length + groups.running.length + groups.done.length + idleCards.length;
  const maxFocusIndex = Math.max(visibleCardCount - 1, 0);
  const clampedFocusIndex = Math.min(focusIndex, maxFocusIndex);

  const openThread = useCallback(
    (threadId: ThreadId, reply: boolean) => {
      if (reply) requestComposerFocus(threadId);
      void navigate({ to: "/$threadId", params: { threadId } });
    },
    [navigate, requestComposerFocus],
  );

  const runPrimary = useCallback(
    (card: DecisionCard) => {
      if (card.primaryAction === "approve") {
        setExpandedThreadId((current) => (current === card.thread.id ? null : card.thread.id));
        return;
      }
      openThread(card.thread.id, card.primaryAction === "reply");
    },
    [openThread],
  );

  const dismiss = useCallback(
    (card: DecisionCard) => {
      // Reading a result at its completion time moves it out of "Done since last visit".
      markThreadVisited(card.thread.id, card.state.since);
    },
    [markThreadVisited],
  );

  const markAllDone = useCallback(() => {
    for (const card of groups.done) {
      if (card.canDismiss) markThreadVisited(card.thread.id, card.state.since);
    }
  }, [groups.done, markThreadVisited]);

  const moveFocus = useCallback(
    (delta: number) => {
      setFocusIndex((current) => {
        const currentVisibleIndex = Math.min(current, maxFocusIndex);
        return Math.min(Math.max(currentVisibleIndex + delta, 0), maxFocusIndex);
      });
    },
    [maxFocusIndex],
  );

  useEffect(() => {
    const list = listRef.current;
    const active = document.activeElement;
    if (!list || !active?.matches("[data-decision-card]") || !list.contains(active)) return;
    const next = list.querySelector<HTMLElement>(`[data-decision-card][tabindex="0"]`);
    next?.focus();
  }, [clampedFocusIndex, visibleCardCount]);

  const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.matches("[data-decision-card]")) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "j") {
      event.preventDefault();
      moveFocus(1);
    } else if (event.key === "ArrowUp" || event.key === "k") {
      event.preventDefault();
      moveFocus(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      setFocusIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setFocusIndex(maxFocusIndex);
    }
  };

  return (
    <RouteInsetSurface>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <RouteSurfaceHeader divider={false} className="shrink-0" rowClassName="sm:gap-2">
          <WorkspaceSurfaceComputerPicker path="/decisions" />
        </RouteSurfaceHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[900px] flex-col gap-4 p-5 @2xl:p-8">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                <h1 className="text-2xl font-medium tracking-tight text-foreground @2xl:text-3xl">
                  {t("workspace:decisions")}
                </h1>
                <p className="text-ui text-muted-foreground @2xl:text-ui-lg">
                  {t("workspace:decisionsSubtitle")}
                </p>
              </div>
              {groups.done.some((card) => card.canDismiss) ? (
                <Button variant="outline" size="sm" className="rounded-full" onClick={markAllDone}>
                  {t("workspace:decisionsMarkAllRead")}
                </Button>
              ) : null}
            </div>

            {needsYouCount > 0 ? (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center gap-2.5 rounded-2xl border border-warning/40 bg-warning/8 px-4 py-3"
              >
                <BellIcon className="size-4 shrink-0 text-warning" aria-hidden />
                <span className="text-ui font-medium text-foreground">
                  {needsYouCount === 1
                    ? t("workspace:decisionsOneNeedsYou")
                    : t("workspace:decisionsManyNeedYou", { value0: needsYouCount })}
                </span>
                <span className="text-ui-sm text-muted-foreground">
                  {t("workspace:decisionsAnswerToContinue")}
                </span>
              </div>
            ) : null}

            {!threadsHydrated ? (
              <p className="px-1 py-10 text-ui text-muted-foreground">
                {t("workspace:decisionsLoading")}
              </p>
            ) : visibleCardCount === 0 ? (
              <div className="flex flex-col items-start gap-2 rounded-2xl bg-muted/40 px-5 py-8">
                <span className="text-ui-lg font-medium text-foreground">
                  {t("workspace:decisionsEmptyTitle")}
                </span>
                <span className="text-ui text-muted-foreground">
                  {t("workspace:decisionsEmptyBody")}
                </span>
              </div>
            ) : (
              <div
                ref={listRef}
                role="group"
                aria-label={t("workspace:decisions")}
                onKeyDown={handleListKeyDown}
                className="flex flex-col gap-5"
              >
                <GroupSection
                  id="needs-you"
                  label={t("workspace:needsYou")}
                  cards={groups.needsYou}
                >
                  <ul className="flex flex-col gap-1.5">
                    {groups.needsYou.map((card, index) => (
                      <DecisionRow
                        key={card.thread.id}
                        card={card}
                        focused={clampedFocusIndex === index}
                        expanded={expandedThreadId === card.thread.id}
                        onFocus={() => setFocusIndex(index)}
                        onPrimary={() => runPrimary(card)}
                        onOpen={() => openThread(card.thread.id, false)}
                        onDismiss={() => dismiss(card)}
                        onReply={() => openThread(card.thread.id, true)}
                      />
                    ))}
                  </ul>
                </GroupSection>

                <GroupSection
                  id="running"
                  label={t("workspace:decisionsRunning")}
                  cards={groups.running}
                >
                  <ul className="flex flex-col gap-1.5">
                    {groups.running.map((card, index) => {
                      const offset = groups.needsYou.length + index;
                      return (
                        <DecisionRow
                          key={card.thread.id}
                          card={card}
                          focused={clampedFocusIndex === offset}
                          expanded={false}
                          onFocus={() => setFocusIndex(offset)}
                          onPrimary={() => runPrimary(card)}
                          onOpen={() => openThread(card.thread.id, false)}
                          onDismiss={() => dismiss(card)}
                          onReply={() => openThread(card.thread.id, true)}
                        />
                      );
                    })}
                  </ul>
                </GroupSection>

                <GroupSection id="done" label={t("workspace:decisionsDone")} cards={groups.done}>
                  <ul className="flex flex-col gap-1.5">
                    {groups.done.map((card, index) => {
                      const offset = groups.needsYou.length + groups.running.length + index;
                      return (
                        <DecisionRow
                          key={card.thread.id}
                          card={card}
                          focused={clampedFocusIndex === offset}
                          expanded={false}
                          onFocus={() => setFocusIndex(offset)}
                          onPrimary={() => runPrimary(card)}
                          onOpen={() => openThread(card.thread.id, false)}
                          onDismiss={() => dismiss(card)}
                          onReply={() => openThread(card.thread.id, true)}
                        />
                      );
                    })}
                  </ul>
                </GroupSection>

                <GroupSection id="idle" label={t("workspace:decisionsIdle")} cards={idleCards}>
                  <ul className="flex flex-col gap-1.5">
                    {idleCards.map((card, index) => {
                      const offset =
                        groups.needsYou.length + groups.running.length + groups.done.length + index;
                      return (
                        <DecisionRow
                          key={card.thread.id}
                          card={card}
                          focused={clampedFocusIndex === offset}
                          expanded={false}
                          onFocus={() => setFocusIndex(offset)}
                          onPrimary={() => runPrimary(card)}
                          onOpen={() => openThread(card.thread.id, false)}
                          onDismiss={() => dismiss(card)}
                          onReply={() => openThread(card.thread.id, true)}
                        />
                      );
                    })}
                  </ul>
                  {groups.idle.length > IDLE_PREVIEW_LIMIT ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="self-start"
                      onClick={() => setShowAllIdle((current) => !current)}
                    >
                      {showAllIdle
                        ? t("common:showFewer")
                        : t("workspace:decisionsShowAllIdle", { value0: groups.idle.length })}
                    </Button>
                  ) : null}
                </GroupSection>
              </div>
            )}

            <p className="px-1 text-ui-sm text-muted-foreground">
              {t("workspace:decisionsKeyboardHint")}
            </p>
          </div>
        </div>
      </div>
    </RouteInsetSurface>
  );
}
