// FILE: SynaraThreadCreationCard.tsx
// Purpose: Live card for threads created through the Synara MCP harness. A wave starts
//          as one compact line (stacked provider logos with their status, counts, elapsed
//          time) and opens into a row per thread; a single thread is just its row.
// Layer: Chat transcript UI

import { formatModelDisplayName } from "@synara/shared/model";
import { memo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { useNowMs } from "../../hooks/useNowMs";
import {
  delegatedThreadElapsedMs,
  delegatedWaveElapsedMs,
  isDelegatedThreadActive,
  resolveDelegatedThreadStatus,
} from "../../lib/delegatedThreads";
import {
  readAvailableWorkspaceNavigation,
  useWorkspaceSessions,
  type WorkspaceSession,
} from "../../lib/hosts/workspaceSessions";
import { formatClockDuration, type WorkLogSynaraThreadCreation } from "../../session-logic";
import { useStore } from "../../store";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import { Button } from "../ui/button";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { ELEVATED_HOVER_SURFACE_CLASS_NAME } from "~/surfaceStyles";

import {
  DelegatedThreadLogoStack,
  DelegatedThreadRow,
  useDelegatedThreadCountsLabel,
} from "./DelegatedThreads";

/** Threads on another computer open in its connected workspace, never as local ids. */
function useCreatedThreadOpener(
  creation: WorkLogSynaraThreadCreation,
  onOpenThread: ((threadId: string) => void) | undefined,
): ((threadId: string) => void) | undefined {
  const sessions = useWorkspaceSessions();
  if (!onOpenThread || creation.environmentId === undefined) return onOpenThread;
  const session = sessions.find(
    (entry) =>
      entry.host.executionScope.environmentId === creation.environmentId &&
      readAvailableWorkspaceNavigation(entry),
  );
  if (!session) return undefined;
  return (threadId) => openCreatedThreadInWorkspace(session, threadId);
}

function openCreatedThreadInWorkspace(session: WorkspaceSession, threadId: string): void {
  // Loaded on click: the transcript must not create the app history at import.
  void import("../../lib/hosts/workspaceCommands").then(({ openWorkspacePath }) =>
    openWorkspacePath(session, `/${threadId}`),
  );
}

/** Live summaries of the created threads; another computer's threads have none here. */
function useCreatedThreadSummaries(creation: WorkLogSynaraThreadCreation) {
  const remote = creation.environmentId !== undefined;
  return useStore(
    useShallow((state) =>
      creation.threads.map((thread) =>
        remote ? undefined : state.sidebarThreadSummaryById[thread.threadId],
      ),
    ),
  );
}

export const SynaraThreadCreationCard = memo(function SynaraThreadCreationCard({
  creation,
  onOpenThread: onOpenLocalThread,
}: {
  readonly creation: WorkLogSynaraThreadCreation;
  readonly onOpenThread?: (threadId: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const onOpenThread = useCreatedThreadOpener(creation, onOpenLocalThread);
  const summaries = useCreatedThreadSummaries(creation);

  const threads = creation.threads.map((thread, index) => {
    const summary = summaries[index];
    return {
      ...thread,
      summary,
      status: resolveDelegatedThreadStatus(summary),
      title: summary?.title ?? thread.title,
    };
  });
  const statuses = threads.map((thread) => thread.status);
  const nowMs = useNowMs(statuses.some(isDelegatedThreadActive));
  const countsLabel = useDelegatedThreadCountsLabel(statuses);
  const hostLabel = creation.hostName
    ? t("chat:delegatedThreads_onHost", { host: creation.hostName })
    : null;

  const rows = threads.map((thread) => {
    const elapsedMs = delegatedThreadElapsedMs(thread, nowMs);
    return (
      <DelegatedThreadRow
        key={thread.threadId}
        title={thread.title}
        detail={thread.summary?.latestReplyPreview ?? hostLabel}
        provider={thread.provider}
        status={thread.status}
        model={formatModelDisplayName(thread.model) ?? thread.model}
        elapsed={elapsedMs === null ? null : formatClockDuration(elapsedMs)}
        onOpen={onOpenThread ? () => onOpenThread(thread.threadId) : undefined}
      />
    );
  });

  const cardClassName =
    "rounded-xl border border-[color:var(--color-border-light)] bg-[var(--color-background-elevated-primary)] p-1 dark:border-[color:color-mix(in_srgb,var(--color-border-light)_55%,transparent)]";
  if (threads.length === 1) {
    return (
      <div className={cardClassName} data-synara-thread-creation-card="true">
        {rows}
      </div>
    );
  }

  const waveElapsedMs = delegatedWaveElapsedMs(threads, nowMs);
  const waitingThread = threads.find((thread) => thread.status === "needsYou");
  const countLabel =
    creation.createdCount < creation.requestedCount
      ? t("chat:requestedThreadsCreated", {
          value0: creation.createdCount,
          value1: creation.requestedCount,
        })
      : t("chat:delegatedThreads_count", { count: creation.createdCount });
  return (
    <div className={cardClassName} data-synara-thread-creation-card="true">
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2.5 py-1.5 text-left outline-none focus-visible:bg-[var(--color-background-elevated-secondary)]",
            ELEVATED_HOVER_SURFACE_CLASS_NAME,
          )}
          onClick={() => setOpen((value) => !value)}
        >
          <DelegatedThreadLogoStack threads={threads} />
          <span className="min-w-0 flex-1 truncate font-system-ui text-ui">
            <span className="font-medium text-foreground">{countLabel}</span>
            {/* The status dots on the logos show where the wave stands; the counts are
                spoken only. */}
            {countsLabel ? <span className="sr-only">, {countsLabel}</span> : null}
            {hostLabel ? <span className="ml-2 text-muted-foreground">{hostLabel}</span> : null}
          </span>
          {waveElapsedMs !== null ? (
            <span className="shrink-0 text-ui-sm tabular-nums text-[var(--color-text-foreground-tertiary)]">
              {formatClockDuration(waveElapsedMs)}
            </span>
          ) : null}
          <DisclosureChevron open={open} className="text-[var(--color-text-foreground-tertiary)]" />
        </button>
        {!open && waitingThread && onOpenThread ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="mr-2 shrink-0"
            aria-label={t("chat:delegatedThreads_reviewThread", { title: waitingThread.title })}
            onClick={() => onOpenThread(waitingThread.threadId)}
          >
            {t("chat:delegatedThreads_review")}
          </Button>
        ) : null}
      </div>
      <DisclosureRegion open={open}>
        <div className="flex flex-col pt-0.5">{rows}</div>
      </DisclosureRegion>
    </div>
  );
});
