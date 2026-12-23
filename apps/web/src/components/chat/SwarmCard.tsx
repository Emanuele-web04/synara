import { type ModelSelection, PROVIDER_DISPLAY_NAMES, type Swarm } from "@synara/contracts";
import { modelSelectionDisplayName } from "@synara/shared/model";
import type { ReactNode } from "react";

import { ProviderIcon } from "~/components/ProviderIcon";
import { ProposalActions } from "~/components/ui/proposal-actions";
import { useTranslation } from "~/i18n";
import type { DelegatedThreadStatus } from "~/lib/delegatedThreads";
import { PanelRightCloseIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { selectRightDockState, useRightDockStore } from "~/rightDockStore";
import { ELEVATED_HOVER_SURFACE_CLASS_NAME } from "~/surfaceStyles";

import { MCP_CONNECTOR_CARD_CLASS_NAME } from "../settings/McpConnectorCard";
import { DelegatedThreadStatusMark } from "./DelegatedThreads";
import { swarmAgentLabel, swarmTeams } from "./swarmCard.logic";
import { SwarmNotes } from "./SwarmNotes";
import { useSwarm } from "./useSwarm";

export function SwarmCard({ swarmId }: { swarmId: string }) {
  const { t } = useTranslation();
  const { query, action } = useSwarm(swarmId);
  const swarm = query.data;
  if (!swarm) {
    if (query.isPending) return null;
    return (
      <p className="text-ui-sm text-muted-foreground">
        {query.error instanceof Error ? query.error.message : t("chat:swarm_unavailable")}
      </p>
    );
  }
  return (
    <section
      className={cn(MCP_CONNECTOR_CARD_CLASS_NAME, "w-full overflow-hidden p-0")}
      aria-label={swarm.title}
    >
      <SwarmSummary swarm={swarm} />
      <SwarmNotes swarm={swarm} className="px-4 pb-3" />
      {swarm.status === "proposed" ? (
        <div className="flex items-end justify-between gap-4 px-4 pb-4">
          <SwarmLimits swarm={swarm} />
          <ProposalActions
            pending={action.isPending}
            acceptLabel={t("chat:swarm_approve")}
            onResolve={(resolution) =>
              action.mutate(resolution === "accepted" ? "approve" : "dismiss")
            }
          />
        </div>
      ) : null}
      {action.error ? (
        <p role="alert" className="px-4 pb-3 text-ui-sm text-destructive">
          {action.error.message}
        </p>
      ) : null}
    </section>
  );
}

function SwarmSummary({ swarm }: { swarm: Swarm }) {
  const { t } = useTranslation();
  const dock = useRightDockStore(selectRightDockState(swarm.threadId));
  const openPane = useRightDockStore((store) => store.openPane);
  const setDockOpen = useRightDockStore((store) => store.setDockOpen);
  const isPanelOpen =
    dock.open &&
    dock.panes.some((pane) => pane.id === dock.activePaneId && pane.swarmId === swarm.id);
  const isPlan = swarm.status === "proposed" || swarm.status === "dismissed";
  const teams = swarmTeams(swarm.tasks);
  const done = teams.reduce((sum, team) => sum + team.done, 0);
  const total = swarm.tasks.length;
  return (
    <button
      type="button"
      aria-expanded={isPanelOpen}
      title={t("chat:swarm_openPanel")}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-3 px-4 py-3.5 text-left outline-none focus-visible:bg-[var(--color-background-elevated-secondary)]",
        ELEVATED_HOVER_SURFACE_CLASS_NAME,
      )}
      onClick={() =>
        isPanelOpen
          ? setDockOpen(swarm.threadId, false)
          : openPane(swarm.threadId, { kind: "swarm", swarmId: swarm.id })
      }
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        <span className="min-w-0 truncate font-medium">{swarm.title}</span>
        <span className="shrink-0 text-ui-sm text-muted-foreground tabular-nums">
          {isPlan
            ? t("chat:swarm_agents", { count: total })
            : t("chat:swarm_progress", { done, total })}
        </span>
        <PanelRightCloseIcon
          aria-hidden
          className="ml-auto size-4 shrink-0 text-muted-foreground"
        />
      </span>
      {teams.map((team) => (
        <SwarmTeamRow
          key={team.key}
          target={team.target}
          name={team.name}
          model={isPlan ? team.model : null}
        >
          {team.failed > 0 ? (
            <SwarmTeamStatus status="failed">
              {t("chat:swarm_failed", { count: team.failed })}
            </SwarmTeamStatus>
          ) : null}
          {team.waiting > 0 ? (
            <SwarmTeamStatus status="needsYou">
              {t("chat:swarm_waiting", { count: team.waiting })}
            </SwarmTeamStatus>
          ) : null}
          <span className="text-muted-foreground">
            {isPlan
              ? t("chat:swarm_agents", { count: team.total })
              : t("chat:swarm_progress", { done: team.done, total: team.total })}
          </span>
        </SwarmTeamRow>
      ))}
      {isPlan && swarm.verifierTargets[0] ? (
        <SwarmTeamRow
          target={swarm.verifierTargets[0]}
          name={t("chat:swarm_checkResults")}
          model={[...new Set(swarm.verifierTargets.map(modelSelectionDisplayName))].join(", ")}
        />
      ) : null}
    </button>
  );
}

function SwarmTeamStatus({
  status,
  children,
}: {
  status: DelegatedThreadStatus;
  children: ReactNode;
}) {
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden className="flex">
        <DelegatedThreadStatusMark status={status} size="sm" />
      </span>
      {children}
    </span>
  );
}

export function SwarmAgentIcon({ target }: { target: ModelSelection }) {
  return (
    <ProviderIcon
      provider={target.provider}
      role="img"
      aria-label={PROVIDER_DISPLAY_NAMES[target.provider]}
      className="size-4 shrink-0"
    />
  );
}

function SwarmTeamRow({
  target,
  name,
  model,
  children,
}: {
  target: ModelSelection;
  name: string;
  model: string | null;
  children?: ReactNode;
}) {
  return (
    <span className="flex w-full min-w-0 items-center gap-2.5" title={swarmAgentLabel(target)}>
      <SwarmAgentIcon target={target} />
      <span className="min-w-0 truncate">{name}</span>
      {model ? (
        <span className="min-w-0 truncate text-ui-sm text-muted-foreground">{model}</span>
      ) : null}
      <span className="ml-auto flex shrink-0 items-center gap-4 text-ui-sm tabular-nums">
        {children}
      </span>
    </span>
  );
}

function SwarmLimits({ swarm }: { swarm: Swarm }) {
  const { t } = useTranslation();
  const probeCount = swarm.tasks.filter((task) => task.probe).length;
  const unmetered = swarm.unmeteredProviders.map((provider) => PROVIDER_DISPLAY_NAMES[provider]);
  const parts = [
    t("chat:swarm_limits", {
      count: Math.min(swarm.limits.maxConcurrentWorkers, swarm.tasks.length),
      percent: swarm.limits.usageStopPercent,
    }),
    unmetered.length > 0
      ? t("chat:swarm_limitsUnmetered", { providers: unmetered.join(", ") })
      : null,
    probeCount > 0 ? t("chat:swarm_limitsProbe", { count: probeCount }) : null,
  ];
  return (
    <p className="min-w-0 text-ui-sm text-muted-foreground">{parts.filter(Boolean).join(" ")}</p>
  );
}
