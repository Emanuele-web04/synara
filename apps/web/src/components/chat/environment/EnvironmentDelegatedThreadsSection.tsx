// FILE: EnvironmentDelegatedThreadsSection.tsx
// Purpose: Environment panel list of the threads this chat created with
//          synara_create_threads: provider logo, title, live status mark and elapsed time,
//          the ones still at work first. A row opens its thread.
// Layer: Environment panel UI

import type { ThreadId } from "@synara/contracts";
import { useMemo } from "react";

import { useTranslation } from "~/i18n";
import { useNowMs } from "~/hooks/useNowMs";
import {
  createDelegatedThreadsSelector,
  delegatedThreadElapsedMs,
  DELEGATED_THREAD_STATUS_ORDER,
  isDelegatedThreadActive,
  resolveDelegatedThreadStatus,
} from "~/lib/delegatedThreads";
import { formatClockDuration } from "~/session-logic";
import { useStore } from "~/store";

import { ProviderIcon } from "../../ProviderIcon";
import { DelegatedThreadStatusMark } from "../DelegatedThreads";
import {
  ENVIRONMENT_ROW_ICON_CLASS_NAME,
  EnvironmentRow,
  EnvironmentSectionDivider,
  EnvironmentSectionLabel,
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
    // Stable sort: within a status, the oldest thread first.
    .toSorted((a, b) => statusRank(a.status) - statusRank(b.status));
  const nowMs = useNowMs(threads.some((thread) => isDelegatedThreadActive(thread.status)));

  // No created threads: hide the whole section instead of an empty header row.
  if (threads.length === 0) {
    return null;
  }
  return (
    <>
      <EnvironmentSectionDivider />
      <div className="flex flex-col gap-0.5" data-testid="environment-delegated-threads-section">
        <EnvironmentSectionLabel>{t("chat:delegatedThreads_title")}</EnvironmentSectionLabel>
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
                    <span className="text-[var(--color-text-foreground-secondary)]">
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
    </>
  );
}
