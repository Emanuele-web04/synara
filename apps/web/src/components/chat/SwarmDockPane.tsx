import type { ModelSelection, Swarm, SwarmTask, ThreadId } from "@synara/contracts";
import { PROVIDER_DISPLAY_NAMES } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";

import { APPROVAL_ASK_KEYS } from "~/components/tasks/tasks.logic";
import { useTaskAgentThread } from "~/components/tasks/useTaskAgent";
import { Button } from "~/components/ui/button";
import { DisclosureChevron } from "~/components/ui/DisclosureChevron";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { stripDiffSearchParams } from "~/diffRouteSearch";
import { useNowMs } from "~/hooks/useNowMs";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";

import { formatClockDuration } from "../../session-logic";
import { DelegatedThreadReviewButton } from "./DelegatedThreads";
import { DOCK_LIST_CLASS_NAME, DockListHeading } from "./DockList";
import {
  EnvironmentCollapsibleSection,
  EnvironmentRow,
  EnvironmentRowBody,
} from "./environment/EnvironmentRow";
import { PanelStateMessage } from "./PanelStateMessage";
import { firstLinePreview } from "./SubagentRunCard.logic";
import { SwarmAgentIcon } from "./SwarmCard";
import { swarmActiveThreadId, swarmAgentLabel, swarmSections, swarmStep } from "./swarmCard.logic";
import { SwarmNotes } from "./SwarmNotes";
import { useSwarm } from "./useSwarm";

type OpenThread = (threadId: ThreadId) => void;

export default function SwarmDockPane({
  swarmId,
  onOpenThread,
}: {
  swarmId: string;
  onOpenThread?: OpenThread;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { query, action } = useSwarm(swarmId);
  const swarm = query.data;
  if (!swarm) {
    if (query.isPending) return null;
    return (
      <PanelStateMessage>
        {query.error instanceof Error ? query.error.message : t("chat:swarm_unavailable")}
      </PanelStateMessage>
    );
  }
  return (
    <SwarmAgents
      swarm={swarm}
      isStopping={action.isPending}
      error={action.error?.message ?? null}
      onStop={() => action.mutate("stop")}
      onOpenThread={
        onOpenThread ??
        ((threadId) =>
          void navigate({
            to: "/$threadId",
            params: { threadId },
            search: (previous) => stripDiffSearchParams(previous),
          }))
      }
    />
  );
}

export function SwarmAgents({
  swarm,
  isStopping,
  error,
  onStop,
  onOpenThread,
}: {
  swarm: Swarm;
  isStopping: boolean;
  error: string | null;
  onStop: () => void;
  onOpenThread: OpenThread;
}) {
  const { t } = useTranslation();
  const { waiting, working, queued, done, unfinished } = swarmSections(swarm.tasks);
  const nowMs = useNowMs(working.length > 0);
  const isPlan = swarm.status === "proposed" || swarm.status === "dismissed";
  const canStop = swarm.status === "running" || swarm.status === "paused";
  return (
    <div className={DOCK_LIST_CLASS_NAME} data-testid="swarm-dock-pane">
      <div className="flex min-h-8 min-w-0 items-center gap-2 px-2 pb-1">
        <p className="min-w-0 truncate text-ui font-medium">{swarm.title}</p>
        <p className="shrink-0 text-ui-sm text-muted-foreground tabular-nums">
          {isPlan
            ? t("chat:swarm_agents", { count: swarm.tasks.length })
            : t("chat:swarm_progressDone", { done: done.length, total: swarm.tasks.length })}
        </p>
        {canStop ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-mr-2 ml-auto"
            disabled={isStopping}
            onClick={onStop}
          >
            {t("chat:stop")}
          </Button>
        ) : null}
      </div>
      <SwarmNotes swarm={swarm} className="px-2 pb-2" />
      {error ? (
        <p role="alert" className="px-2 pb-2 text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      {waiting.map((task) => (
        <WaitingAgentRow key={task.id} task={task} onOpenThread={onOpenThread} />
      ))}
      {working.length > 0 ? (
        <>
          <DockListHeading label={t("chat:swarm_sectionWorking")} count={working.length} />
          {working.map((task) => (
            <WorkingAgentRow key={task.id} task={task} nowMs={nowMs} onOpenThread={onOpenThread} />
          ))}
        </>
      ) : null}
      <SettledSection
        label={t("chat:swarm_sectionUnfinished")}
        tasks={unfinished}
        onOpenThread={onOpenThread}
      />
      {queued.length > 0 ? (
        <EnvironmentCollapsibleSection
          key={isPlan ? "plan" : "queue"}
          defaultOpen={isPlan}
          label={`${t("chat:swarm_sectionQueued")} · ${queued.length}`}
        >
          {queued.map((task) => (
            <div key={task.id} className="flex items-center gap-2 px-2 py-1 text-ui">
              <EnvironmentRowBody
                icon={<SwarmAgentIcon target={task.target} />}
                label={task.title}
                trailing={
                  isPlan && task.team ? (
                    <span className="text-ui-sm text-muted-foreground">{task.team}</span>
                  ) : null
                }
              />
            </div>
          ))}
        </EnvironmentCollapsibleSection>
      ) : null}
      <SettledSection
        label={t("chat:swarm_sectionDone")}
        tasks={done}
        onOpenThread={onOpenThread}
      />
    </div>
  );
}

function AgentLabel({ title, detail }: { title: string; detail: string | null }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-medium">{title}</span>
      {detail ? <span className="truncate text-ui-sm text-muted-foreground">{detail}</span> : null}
    </span>
  );
}

function AgentDisclosureRow({
  target,
  title,
  detail,
  meta,
  threadId,
  onOpenThread,
  children,
}: {
  target: ModelSelection;
  title: string;
  detail: string | null;
  meta: string | null;
  threadId: ThreadId | null;
  onOpenThread: OpenThread;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div
      className={cn("rounded-lg", open && "bg-[var(--color-background-elevated-secondary)]")}
      data-testid="swarm-agent-row"
    >
      <EnvironmentRow
        compact
        className="gap-3"
        icon={<SwarmAgentIcon target={target} />}
        label={<AgentLabel title={title} detail={open ? swarmAgentLabel(target) : detail} />}
        trailing={
          <>
            {meta ? <span className="text-ui-sm text-muted-foreground">{meta}</span> : null}
            <DisclosureChevron open={open} className="size-3 text-muted-foreground" />
          </>
        }
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      />
      <DisclosureRegion open={open}>
        <div className="flex flex-col items-start gap-1 pr-2 pb-2 pl-9 text-ui-sm">
          {children}
          {threadId ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2"
              onClick={() => onOpenThread(threadId)}
            >
              {t("common:openChat")}
            </Button>
          ) : null}
        </div>
      </DisclosureRegion>
    </div>
  );
}

function WaitingAgentRow({ task, onOpenThread }: { task: SwarmTask; onOpenThread: OpenThread }) {
  const threadId = swarmActiveThreadId(task);
  return threadId ? (
    <ReviewAgentRow task={task} threadId={threadId} onOpenThread={onOpenThread} />
  ) : null;
}

function ReviewAgentRow({
  task,
  threadId,
  onOpenThread,
}: {
  task: SwarmTask;
  threadId: ThreadId;
  onOpenThread: OpenThread;
}) {
  const { t } = useTranslation();
  const { thread, pendingApprovals } = useTaskAgentThread(threadId, "needs");
  const target = thread?.modelSelection ?? task.target;
  const agent = PROVIDER_DISPLAY_NAMES[target.provider];
  const approval = pendingApprovals[0];
  return (
    <div className="flex items-center gap-3 px-2 py-1 text-ui">
      <EnvironmentRowBody
        compact
        icon={<SwarmAgentIcon target={target} />}
        label={
          <AgentLabel
            title={task.title}
            detail={
              approval
                ? t(APPROVAL_ASK_KEYS[approval.requestKind], { agent })
                : t("common:task_agentAskedQuestion", { agent })
            }
          />
        }
        trailing={
          <DelegatedThreadReviewButton title={task.title} onClick={() => onOpenThread(threadId)} />
        }
      />
    </div>
  );
}

function WorkingAgentRow({
  task,
  nowMs,
  onOpenThread,
}: {
  task: SwarmTask;
  nowMs: number;
  onOpenThread: OpenThread;
}) {
  const { t } = useTranslation();
  const threadId = swarmActiveThreadId(task);
  return threadId ? (
    <LiveAgentRow
      key={threadId}
      task={task}
      threadId={threadId}
      nowMs={nowMs}
      onOpenThread={onOpenThread}
    />
  ) : (
    <div className="flex items-center gap-3 px-2 py-1 text-ui">
      <EnvironmentRowBody
        compact
        icon={<SwarmAgentIcon target={task.target} />}
        label={<AgentLabel title={task.title} detail={t("common:card_starting")} />}
      />
    </div>
  );
}

function LiveAgentRow({
  task,
  threadId,
  nowMs,
  onOpenThread,
}: {
  task: SwarmTask;
  threadId: ThreadId;
  nowMs: number;
  onOpenThread: OpenThread;
}) {
  const { t } = useTranslation();
  const { thread, recentActivity } = useTaskAgentThread(threadId, "running");
  const startedAt = thread?.latestTurn?.startedAt;
  const steps = recentActivity.map((entry) => ({
    id: entry.id,
    ...swarmStep(entry, entry === recentActivity.at(-1), t),
  }));
  const current = steps.at(-1);
  const idleDetail =
    task.state === "verifying"
      ? t("chat:swarm_checking")
      : thread?.latestTurn
        ? t("chat:swarm_thinking")
        : t("common:card_starting");
  const detail = current ? [current.title, current.preview].filter(Boolean).join(" ") : idleDetail;
  return (
    <AgentDisclosureRow
      target={thread?.modelSelection ?? task.target}
      title={task.title}
      detail={detail}
      meta={startedAt ? formatClockDuration(nowMs - Date.parse(startedAt)) : null}
      threadId={threadId}
      onOpenThread={onOpenThread}
    >
      {steps.length === 0 ? <p className="text-muted-foreground">{idleDetail}</p> : null}
      {steps.length > 0 ? (
        <span className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-muted-foreground">
          {steps.map((step) =>
            step.id === current?.id ? (
              <span key={step.id} className="contents text-foreground">
                <span>{t("chat:swarm_now")}</span>
                <span className="truncate">{detail}</span>
              </span>
            ) : (
              <span key={step.id} className="contents">
                <span className="max-w-32 truncate">{step.title}</span>
                <span className="truncate">{step.preview}</span>
              </span>
            ),
          )}
        </span>
      ) : null}
    </AgentDisclosureRow>
  );
}

function SettledSection({
  label,
  tasks,
  onOpenThread,
}: {
  label: string;
  tasks: readonly SwarmTask[];
  onOpenThread: OpenThread;
}) {
  const { t } = useTranslation();
  if (tasks.length === 0) return null;
  return (
    <EnvironmentCollapsibleSection defaultOpen={false} label={`${label} · ${tasks.length}`}>
      {tasks.map((task) => (
        <AgentDisclosureRow
          key={task.id}
          target={task.target}
          title={task.title}
          detail={firstLinePreview(task.resultSummary)}
          meta={task.state === "failed" ? t("chat:swarm_outcomeFailed") : null}
          threadId={swarmActiveThreadId(task)}
          onOpenThread={onOpenThread}
        >
          {task.resultSummary ? (
            <p className="max-h-48 w-full overflow-y-auto whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
              {task.resultSummary}
            </p>
          ) : null}
        </AgentDisclosureRow>
      ))}
    </EnvironmentCollapsibleSection>
  );
}
