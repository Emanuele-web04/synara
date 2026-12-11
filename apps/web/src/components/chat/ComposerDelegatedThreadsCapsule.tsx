// FILE: ComposerDelegatedThreadsCapsule.tsx
// Purpose: Capsule above the composer while threads this chat created are still at work:
//          their provider logos side by side, each with its status dot, and "2 threads".
//          A click opens every created thread as a row above it; a row opens its thread.
// Layer: Chat composer UI
// Exports: ComposerDelegatedThreadsCapsule

import type { ThreadId } from "@synara/contracts";
import { formatModelDisplayName, storedModelDisplaySlug } from "@synara/shared/model";
import { useMemo } from "react";

import { useTranslation } from "~/i18n";
import { useNowMs } from "~/hooks/useNowMs";
import {
  createDelegatedThreadsSelector,
  delegatedThreadElapsedMs,
  type DelegatedThreadStatus,
  isDelegatedThreadActive,
  resolveDelegatedThreadStatus,
} from "~/lib/delegatedThreads";
import { formatClockDuration } from "~/session-logic";
import { useStore } from "~/store";
import type { SidebarThreadSummary } from "~/types";

import { ComposerCapsulePopover } from "./ComposerCapsule";
import {
  DelegatedThreadLogoStack,
  DelegatedThreadRow,
  useDelegatedThreadCountsLabel,
} from "./DelegatedThreads";

type DelegatedThreadEntry = {
  readonly summary: SidebarThreadSummary;
  readonly threadId: ThreadId;
  readonly status: DelegatedThreadStatus | null;
};

/** The popover's rows. Mounted only while it is open, so its clock ticks only then. */
function DelegatedThreadsPopoverRows({
  threads,
  onOpenThread,
}: {
  readonly threads: ReadonlyArray<DelegatedThreadEntry>;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const nowMs = useNowMs(threads.some((thread) => isDelegatedThreadActive(thread.status)));
  return (
    <div className="flex max-h-80 flex-col overflow-y-auto">
      {threads.map((thread) => {
        const elapsedMs = delegatedThreadElapsedMs(thread, nowMs);
        const { modelSelection } = thread.summary;
        return (
          <DelegatedThreadRow
            key={thread.threadId}
            title={thread.summary.title}
            detail={thread.summary.latestReplyPreview ?? null}
            provider={modelSelection.provider}
            status={thread.status}
            model={
              formatModelDisplayName(
                storedModelDisplaySlug(modelSelection.model, modelSelection.provider),
              ) ?? modelSelection.model
            }
            elapsed={elapsedMs === null ? null : formatClockDuration(elapsedMs)}
            onOpen={() => onOpenThread(thread.threadId)}
          />
        );
      })}
    </div>
  );
}

export function ComposerDelegatedThreadsCapsule({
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
  const threads = summaries.map((summary) => ({
    summary,
    threadId: summary.id,
    provider: summary.modelSelection.provider,
    status: resolveDelegatedThreadStatus(summary),
  }));
  const activeThreads = threads.filter((thread) => isDelegatedThreadActive(thread.status));
  const countsLabel = useDelegatedThreadCountsLabel(activeThreads.map((thread) => thread.status));

  // Shown only while a created thread runs or waits on the reader.
  if (activeThreads.length === 0) {
    return null;
  }
  return (
    <ComposerCapsulePopover
      icon={<DelegatedThreadLogoStack threads={activeThreads} size="mini" max={3} />}
      // The dots on the logos show what each one is doing; the counts are spoken only.
      label={
        <>
          {t("chat:delegatedThreads_count", { count: activeThreads.length })}
          <span className="sr-only">, {countsLabel}</span>
        </>
      }
      testId="delegated-threads-capsule"
      popupTestId="delegated-threads-popup"
    >
      {(close) => (
        <DelegatedThreadsPopoverRows
          // The live ones first, then the rest of the wave in creation order.
          threads={[
            ...activeThreads,
            ...threads.filter((thread) => !isDelegatedThreadActive(thread.status)),
          ]}
          onOpenThread={(threadId) => {
            close();
            onOpenThread(threadId);
          }}
        />
      )}
    </ComposerCapsulePopover>
  );
}
