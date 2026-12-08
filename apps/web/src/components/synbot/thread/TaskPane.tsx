// FILE: TaskPane.tsx
// Purpose: A task's own thread in the right pane (HoloBot's right-pane ThreadPane with
//          TaskBar): the face of the bot that works on it and its title, Close; under it the
//          state, when it started and its pull request; the merge proof when that setting is on
//          and the task has a pull request; then the worker's thread itself in Synara's chat view
//          (tool work and follow-ups as in any Synara thread; a diff or a browser link opens in
//          the thread's own view, a thread link in this pane), its pending approval as SynBot's
//          approval card over the composer.
// Layer: SynBot thread UI
// Exports: TaskPane

import type { Bot, HubWorkItem, ThreadId } from "@synara/contracts";
import { useEffect, useState } from "react";

import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";
import { toastManager } from "../../ui/toast";
import { useStore } from "~/store";
import { messageOf } from "~/synbot/synbotStore";
import { retainThreadDetailSubscription } from "~/threadDetailSubscriptionRetention";

import {
  DeferredChatView,
  EMBEDDED_CHAT_PANEL_STATE,
  noopChatSurfaceAction,
} from "../../chat/ChatThreadSurfacePrimitives";
import { BotFace, taskMood } from "../BotFace";
import { CapsuleButton, Chip, IconButton, Pane, Strip } from "../kit/controls";
import { useOpenTask } from "../synbotNav";
import { ApprovalCard } from "./ApprovalCard";
import { useTimeAgo } from "./CardParts";
import { useEmbeddedChatPanels, useOpenThreadLink } from "./chatLinks";
import { ProofCard } from "./ProofCard";
import { taskStateKey, taskTone } from "./stateWords";
import "./thread.css";

export function TaskPane({
  threadId,
  task,
  bot,
  showProof,
}: {
  readonly threadId: ThreadId;
  readonly task: HubWorkItem | null;
  readonly bot: Bot | null;
  readonly showProof: boolean;
}) {
  const { t } = useTranslation();
  const openTask = useOpenTask();
  useEffect(() => retainThreadDetailSubscription(threadId), [threadId]);
  const title = useStore(
    (state) => task?.title ?? state.threadShellById?.[threadId]?.title ?? t("synbot:task"),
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
            <BotFace bot={bot} size="pill" mood={task ? taskMood(task.state) : "idle"} />
            <p className="min-w-0 truncate text-ui font-medium leading-snug text-foreground">
              {title}
            </p>
          </>
        }
        trailing={
          <IconButton
            icon="close"
            kind="ghost"
            label={t("synbot:closeTask")}
            onClick={() => openTask(null)}
          />
        }
      />
      {task ? (
        <div className="task-bar__info">
          <Chip tone={taskTone(task.state)}>{t(taskStateKey(task.state))}</Chip>
          <span className="task-bar__meta">{when}</span>
          {pr ? (
            <a className="task-bar__pr" href={pr} target="_blank" rel="noreferrer">
              {t("synbot:pullRequest")}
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
          paneScopeId={`synbot-task:${threadId}`}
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
              asker={bot?.name ?? null}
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
    return <Chip tone="good">{t("synbot:apply_localMerged")}</Chip>;
  }
  const apply = () => {
    const api = readNativeApi();
    if (!api || busy) return;
    setBusy(true);
    void api.bots
      .applyLocal({ threadId })
      .then((result) => {
        if (result.outcome === "refused") {
          toastManager.add({
            type: "error",
            title: t("synbot:apply_localFailed"),
            description: result.message ?? "",
          });
          return;
        }
        if (result.outcome === "uptodate") {
          toastManager.add({ type: "info", title: t("synbot:apply_localUpToDate") });
          return;
        }
        setDone(true);
        toastManager.add({ type: "success", title: t("synbot:apply_localMerged") });
      })
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: t("synbot:apply_localFailed"),
          description: messageOf(error),
        }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <CapsuleButton kind="primary" compact disabled={busy} onClick={apply}>
      {busy ? t("synbot:apply_localApplying") : t("synbot:apply_local")}
    </CapsuleButton>
  );
}
