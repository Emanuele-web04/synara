import type { ThreadId } from "@synara/contracts";
import { useMemo } from "react";

import { useTranslation } from "~/i18n";
import { useNowMs } from "~/hooks/useNowMs";
import {
  countDelegatedThreadStatuses,
  createDelegatedThreadsSelector,
  delegatedThreadElapsedMs,
  DELEGATED_THREAD_STATUS_ORDER,
  isDelegatedThreadActive,
  resolveDelegatedThreadStatus,
} from "~/lib/delegatedThreads";
import { formatClockDuration } from "~/session-logic";
import { useStore } from "~/store";

import { ProviderIcon } from "../../ProviderIcon";
import {
  DELEGATED_THREAD_STATUS_FILL_CLASS_NAME,
  DelegatedThreadStatusMark,
} from "../DelegatedThreads";
import {
  ENVIRONMENT_ROW_ICON_CLASS_NAME,
  EnvironmentCollapsibleSection,
  EnvironmentCount,
  EnvironmentRow,
  EnvironmentSectionDivider,
} from "./EnvironmentRow";

const statusRank = (status: ReturnType<typeof resolveDelegatedThreadStatus>) =>
  status === null
    ? DELEGATED_THREAD_STATUS_ORDER.length
    : DELEGATED_THREAD_STATUS_ORDER.indexOf(status);

export function EnvironmentDelegatedThreadsSection({
  creatorThreadId,
  onOpenThread,
}: {
  readonly creatorThreadId: ThreadId;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const { t } = useTranslation();
  const summaries = useStore(
    useMemo(() => createDelegatedThreadsSelector(creatorThreadId), [creatorThreadId]),
  );
  const threads = summaries
    .map((summary) => ({ summary, status: resolveDelegatedThreadStatus(summary) }))
    .toSorted((a, b) => statusRank(a.status) - statusRank(b.status));
  const nowMs = useNowMs(threads.some((thread) => isDelegatedThreadActive(thread.status)));

  if (threads.length === 0) {
    return null;
  }
  return (
    <>
      <EnvironmentSectionDivider />
      <div data-testid="environment-delegated-threads-section">
        <EnvironmentCollapsibleSection
          label={t("chat:delegatedThreads_title")}
          trailing={
            <EnvironmentCount
              count={threads.length}
              dots={countDelegatedThreadStatuses(threads.map((thread) => thread.status)).map(
                ({ status }) => ({
                  className: DELEGATED_THREAD_STATUS_FILL_CLASS_NAME[status],
                  label: t(`chat:delegatedThreadStatus_${status}`),
                  pulse: status === "running",
                }),
              )}
            />
          }
        >
          <div className="flex flex-col gap-0.5">
            {threads.map((thread) => {
              const elapsedMs = delegatedThreadElapsedMs(thread, nowMs);
              return (
                <EnvironmentRow
                  key={thread.summary.id}
                  icon={
                    <ProviderIcon
                      provider={thread.summary.modelSelection.provider}
                      className={ENVIRONMENT_ROW_ICON_CLASS_NAME}
                    />
                  }
                  label={<span className="truncate">{thread.summary.title}</span>}
                  trailing={
                    <>
                      {elapsedMs !== null ? (
                        <span className="text-muted-foreground">
                          {formatClockDuration(elapsedMs)}
                        </span>
                      ) : null}
                      <DelegatedThreadStatusMark status={thread.status} size="sm" />
                    </>
                  }
                  onClick={() => onOpenThread(thread.summary.id)}
                />
              );
            })}
          </div>
        </EnvironmentCollapsibleSection>
      </div>
    </>
  );
}
