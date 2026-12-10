// FILE: TaskPane.tsx
// Purpose: A task's own thread in the right pane (HoloBot's right-pane ThreadPane with
//          TaskBar): the face of the mate that works on it and its title, Close; under it the
//          state, when it started and its pull request; the merge proof when that setting is on
//          and the task has a pull request; then the worker's thread itself in Synara's chat view
//          (tool work and follow-ups as in any Synara thread; a diff or a browser link opens in
//          the thread's own view, a thread link in this pane), its pending approval as SynMate's
//          approval card over the composer.
// Layer: SynMate thread UI
// Exports: TaskPane

import type { Mate, HubWorkItem, ThreadId } from "@synara/contracts";
import { useEffect, useState } from "react";

import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";
import { toastManager } from "../../ui/toast";
import { useStore } from "~/store";
import { messageOf } from "~/mates/matesStore";
import { retainThreadDetailSubscription } from "~/threadDetailSubscriptionRetention";

import {
  DeferredChatView,
  EMBEDDED_CHAT_PANEL_STATE,
  noopChatSurfaceAction,
} from "../../chat/ChatThreadSurfacePrimitives";
import { MateFace, taskMood } from "../MateFace";
import { CapsuleButton, IconButton, Pane, StatusChip, Strip } from "../kit/controls";
import { useOpenTask } from "../matesNav";
import { ApprovalCard } from "./ApprovalCard";
import { useTimeAgo } from "./CardParts";
import { useEmbeddedChatPanels, useOpenThreadLink } from "./chatLinks";
import { ProofCard } from "./ProofCard";
import { taskStateKey, taskTone } from "./stateWords";
import "./thread.css";

export function TaskPane({
  threadId,
  task,
  mate,
  showProof,
}: {
  readonly threadId: ThreadId;
  readonly task: HubWorkItem | null;
  readonly mate: Mate | null;
  readonly showProof: boolean;
}) {
  const { t } = useTranslation();
  const openTask = useOpenTask();
  useEffect(() => retainThreadDetailSubscription(threadId), [threadId]);
  const title = useStore(
    (state) => task?.title ?? state.threadShellById?.[threadId]?.title ?? t("mates:task"),
  );
  const pr = useStore((state) => state.threadShellById?.[threadId]?.lastKnownPr?.url ?? null);
  const branch = useStore((state) => state.threadShellById?.[threadId]?.branch ?? null);
  const when = useTimeAgo(task?.createdAt ?? null);
  const { openTurnDiff, openBrowserUrl } = useEmbeddedChatPanels(threadId);
  const openThreadLink = useOpenThreadLink();
  return (
    <Pane width="sessions" edge="left" className="task-pane">
      <Strip
        className="task-bar"
        leading={
          <>
            <MateFace mate={mate} size="pill" mood={task ? taskMood(task.state) : "idle"} />
            <p className="min-w-0 truncate text-ui font-medium leading-snug text-foreground">
              {title}
            </p>
          </>
        }
        trailing={
          <IconButton
            icon="close"
            kind="ghost"
            label={t("mates:closeTask")}
            onClick={() => openTask(null)}
          />
        }
      />
      {task ? (
        <div className="task-bar__info">
          <StatusChip tone={taskTone(task.state)} label={t(taskStateKey(task.state))} />
          <span className="task-bar__meta">{when}</span>
          {pr ? (
            <a className="task-bar__pr" href={pr} target="_blank" rel="noreferrer">
              {t("mates:pullRequest")}
            </a>
          ) : null}
        </div>
      ) : null}
      {showProof && pr ? (
        <div className="task-pane__proof">
          <ProofCard threadId={threadId} prUrl={pr} taskState={task?.state ?? null} />
        </div>
      ) : null}
      {!pr && branch ? (
        <div className="task-pane__proof">
          <ApplyLocalRow threadId={threadId} />
        </div>
      ) : null}
      <div className="task-pane__chat">
        <DeferredChatView
          key={threadId}
          threadId={threadId}
          hideHeader
          paneScopeId={`mates-task:${threadId}`}
          deferMount={false}
          surfaceMode="split"
          isFocusedPane={false}
          panelState={EMBEDDED_CHAT_PANEL_STATE}
          onToggleDiff={noopChatSurfaceAction}
          onToggleBrowser={noopChatSurfaceAction}
          onOpenBrowserUrl={openBrowserUrl}
          onOpenTurnDiff={openTurnDiff}
          onOpenLinkedThread={openThreadLink}
          renderPendingApproval={(input) => (
            <ApprovalCard
              key={input.approval.requestId}
              approval={input.approval}
              place="panel"
              asker={mate?.name ?? null}
              pendingCount={input.pendingCount}
              responding={input.isResponding}
              onRespond={input.onRespond}
              threadId={threadId}
            />
          )}
        />
      </div>
    </Pane>
  );
}

/**
 * The local counterpart of the merge proof: a finished task whose project has no pull
 * request merges its branch straight into the project checkout. The server refuses a dirty
 * tree, a running turn and conflicts; every outcome surfaces as a toast here.
 */
function ApplyLocalRow({ threadId }: { readonly threadId: ThreadId }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  if (done) {
    return <StatusChip tone="good" label={t("mates:apply_localMerged")} />;
  }
  const apply = () => {
    const api = readNativeApi();
    if (!api || busy) return;
    setBusy(true);
    void api.mates
      .applyLocal({ threadId })
      .then((result) => {
        if (result.outcome === "refused") {
          toastManager.add({
            type: "error",
            title: t("mates:apply_localFailed"),
            description: result.message ?? "",
          });
          return;
        }
        if (result.outcome === "uptodate") {
          toastManager.add({ type: "info", title: t("mates:apply_localUpToDate") });
          return;
        }
        setDone(true);
        toastManager.add({ type: "success", title: t("mates:apply_localMerged") });
      })
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: t("mates:apply_localFailed"),
          description: messageOf(error),
        }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <CapsuleButton kind="primary" compact disabled={busy} onClick={apply}>
      {busy ? t("mates:apply_localApplying") : t("mates:apply_local")}
    </CapsuleButton>
  );
}
