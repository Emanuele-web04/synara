// FILE: MatesPage.tsx
// Purpose: The Mates page (HoloBot's shell/Shell.tsx inside Synara's frame): the selected mate's
//          thread (`?mate=`; SynMate without it, or when it names a mate that is gone) and, when a
//          task is open (`?task=`), its own thread in the right pane. When the window is too
//          narrow for both, the task pane lies over the thread behind a scrim that closes it;
//          narrower than a phone's width it takes the whole page. The mate sheet opens over it
//          (`?new=mate`: New mate at its Mate step, then the parameter is dropped). Loading, a
//          failed load (with Retry) and a host without SynMate each have their own state.
//          Synara's app rail and sidebar panel (MatesSidebar) stay around it.
// Layer: SynMate UI (route component for /mates)
// Exports: default MatesPage, PageState (the Inbox chat shares it)

import { ThreadId } from "@synara/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import {
  altoGrantRetry,
  mateById,
  selectedMate,
  taskEntryForThread,
} from "~/mates/matesState.logic";
import {
  ensureMatesMain,
  restartMatesLiveSync,
  retryMatesLoad,
  startMatesLiveSync,
  useMatesStore,
} from "~/mates/matesStore";

import { CHAT_CONTENT_CARD_CLASS_NAME } from "../../chat/composerPickerStyles";
import { useSynaraPlan } from "../../settings/BillingSettingsPanel";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../../ui/empty";
import { Spinner } from "../../ui/spinner";
import { MateSheetHost } from "../editor/MateSheet";
import { useMateEditor } from "../editor/mateEditorStore";
import { RetryButton } from "../kit/controls";
import { useOpenTask } from "../matesNav";
import { TaskPane } from "../thread/TaskPane";
import { ThreadPane } from "../thread/ThreadPane";
import { MatesAltoGate } from "./MatesAltoGate";
import { MatesIntro } from "./MatesIntro";
import "../kit/holobot.css";
import "./shell.css";

/** Under this width the task pane covers the whole page instead of most of it. */
const FULL_TASK_PANE_WIDTH = 480;

/**
 * How the task pane sits: beside the thread (null), over its right edge ("over"), or over the
 * whole page ("full"), from the page's width and the panes' least widths.
 */
function useTaskPaneFit(root: React.RefObject<HTMLElement | null>): "over" | "full" | null {
  const [fit, setFit] = useState<"over" | "full" | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const least =
      (parseFloat(style.getPropertyValue("--hb-sessions")) || 380) +
      (parseFloat(style.getPropertyValue("--hb-thread-min")) || 440);
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const width = entry.contentRect.width;
      setFit(width < FULL_TASK_PANE_WIDTH ? "full" : width < least ? "over" : null);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [root]);
  return fit;
}

/** Loading, a failed load and a host without the feature: the app's empty state in the page. */
export function PageState({
  title,
  description,
  busy,
  onRetry,
}: {
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly busy?: boolean;
  readonly onRetry?: () => void;
}) {
  return (
    <Empty aria-busy={busy || undefined}>
      <EmptyHeader>
        {busy ? <Spinner className="mb-3 size-5 text-muted-foreground" /> : null}
        <EmptyTitle className="text-ui-lg font-medium">{title}</EmptyTitle>
        {description ? <EmptyDescription>{description}</EmptyDescription> : null}
      </EmptyHeader>
      {onRetry ? (
        <EmptyContent>
          <RetryButton onClick={onRetry} />
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

export default function MatesPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: "/_chat/mates" });
  const status = useMatesStore((store) => store.status);
  const error = useMatesStore((store) => store.error);
  const data = useMatesStore((store) => store.data);
  const plan = useSynaraPlan();
  const root = useRef<HTMLDivElement>(null);
  const fit = useTaskPaneFit(root);
  const openTask = useOpenTask();

  useEffect(() => {
    if (["subscription_required", "sign_in_required"].includes(useMatesStore.getState().status)) {
      restartMatesLiveSync();
    } else {
      startMatesLiveSync();
    }
  }, []);
  // Only seed after this host accepted the read, including after a verification retry.
  useEffect(() => {
    if (status === "ready") void ensureMatesMain();
  }, [status]);
  // When a previously locked user subscribes to Alto, re-open the stream immediately, once:
  // a server that still refuses must not be retried in a loop.
  const retriedForGrant = useRef(false);
  useEffect(() => {
    const next = altoGrantRetry({
      granted: plan?.granted === true,
      subscriptionRequired: status === "subscription_required" || status === "sign_in_required",
      retried: retriedForGrant.current,
    });
    retriedForGrant.current = next.retried;
    if (!next.retry) return;
    retryMatesLoad();
  }, [plan?.granted, status]);
  // Step one chose this computer on another computer's page: go on from the Mate step.
  const navigate = useNavigate();
  useEffect(() => {
    if (search.new !== "mate") return;
    if (status !== "ready") return;
    useMateEditor.getState().openCreate({ startAt: "mate" });
    void navigate({
      to: "/mates",
      search: search.mate ? { mate: search.mate } : {},
      replace: true,
    });
  }, [navigate, search.mate, search.new, status]);

  // The sidebar highlights the same mate (selectedMate), stale links included.
  const mate = selectedMate(data, search.mate);
  const taskThreadId = search.task ? ThreadId.makeUnsafe(search.task) : null;
  const task = taskThreadId ? (taskEntryForThread(data, taskThreadId) ?? null) : null;
  const taskOver = taskThreadId !== null && fit !== null;

  let content;
  if (status === "subscription_required" || status === "sign_in_required") {
    content = (
      <div className="mates-shell__state">
        <MatesAltoGate needsSignIn={status === "sign_in_required"} />
      </div>
    );
  } else if (status === "unavailable") {
    content = <PageState title={t("mates:unavailable")} />;
  } else if (status === "error" && !mate) {
    content = (
      <PageState title={t("mates:loadFailed")} description={error} onRetry={retryMatesLoad} />
    );
  } else if (!mate) {
    content = <PageState title={t("mates:loading")} busy />;
  } else {
    content = (
      <>
        <ThreadPane key={mate.id} mate={mate} openWorkerThreadId={taskThreadId} />
        {taskThreadId ? (
          <>
            {taskOver ? (
              <button
                type="button"
                className="mates-shell__scrim"
                aria-label={t("mates:closeTask")}
                tabIndex={-1}
                onClick={() => openTask(null)}
              />
            ) : null}
            <TaskPane
              key={taskThreadId}
              threadId={taskThreadId}
              task={task?.task ?? null}
              mate={mateById(data, task?.mateId) ?? mate}
              showProof={data.settings.mergeProofEnabled}
            />
          </>
        ) : null}
      </>
    );
  }

  return (
    <div
      ref={root}
      // Synara's route card: in the rail layout the page sits in the inset block under the
      // shell band, like every other route, its top strip on the band.
      className={cn("hb mates-shell", CHAT_CONTENT_CARD_CLASS_NAME)}
      data-narrow={taskOver ? fit : undefined}
    >
      {content}
      <MateSheetHost />
      <MatesIntro />
    </div>
  );
}
