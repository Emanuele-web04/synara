import type { ThreadId } from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { RestoreIcon } from "~/lib/icons";
import { ensureNativeApi } from "~/nativeApi";
import { hasLiveLatestTurn } from "~/session-logic";
import { useStore } from "~/store";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { CanvasFrameStrip } from "./CanvasFrameStrip";
import { CanvasAgentIndicator } from "./editor/CanvasAgentActivity";
import { useCanvasPreviewContext } from "./canvasAssets";
import { openCanvasPane, useCanvasWork } from "./canvasPane";
import { canvasQueryKey, canvasTurnActivityQueryKey, runCanvasWrite } from "./canvasWorkCache";

/** Restore names the frames it puts back while the list stays readable. */
const MAX_NAMED_FRAMES = 3;

/** One conjunction list formatter per locale, built on first use and reused across renders. */
const conjunctionListFormats = new Map<string, Intl.ListFormat>();
function conjunctionListFormat(locale: string): Intl.ListFormat {
  let format = conjunctionListFormats.get(locale);
  if (!format) {
    format = new Intl.ListFormat(locale, { type: "conjunction" });
    conjunctionListFormats.set(locale, format);
  }
  return format;
}

/**
 * One card per agent turn and canvas: the frames it touched on the canvas backdrop, Open
 * (beside this chat) and Restore (put the frames back as they were before this turn). While the
 * turn still runs, the agent indicator follows the title, as on the work's card in the library.
 */
export function CanvasTurnCard({
  threadId,
  turnId,
  workId,
  workTitle,
  pageId,
}: {
  threadId: ThreadId;
  turnId: string | null;
  workId: string;
  workTitle: string;
  pageId: string;
}) {
  const { t, formatLocale } = useTranslation();
  const client = useQueryClient();
  const { connection, query } = useCanvasWork(workId);
  // The work's fonts and images, so the thumbnails draw text and fills as the canvas does.
  const previewContext = useCanvasPreviewContext(workId, query.data?.assets);
  const activityQuery = useQuery({
    queryKey: canvasTurnActivityQueryKey(threadId),
    queryFn: () => ensureNativeApi().canvas.turnActivity({ threadId }),
    enabled: connection.supported,
  });
  const running = useStore((state) => {
    const thread = state.sidebarThreadSummaryById[threadId];
    return (
      turnId !== null &&
      thread?.latestTurn?.turnId === turnId &&
      hasLiveLatestTurn(thread.latestTurn, thread.session)
    );
  });
  const [restoring, setRestoring] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const activity = activityQuery.data?.activities.find(
    (item) => item.workId === workId && item.turnId === turnId,
  );
  const page = query.data?.pages.find((item) => item.id === (activity?.pageId ?? pageId));
  const changedIds = new Set([
    ...(activity?.createdFrameIds ?? []),
    ...(activity?.updatedFrameIds ?? []),
  ]);
  const changedFrames = page?.frames.filter((item) => changedIds.has(item.id)) ?? [];
  const fallbackFrame =
    page?.frames.find((item) => item.id === activity?.firstFrameId) ?? page?.frames[0];
  const frames = changedFrames.length > 0 ? changedFrames : fallbackFrame ? [fallbackFrame] : [];
  const created = activity?.createdFrameIds.length ?? 0;
  const updated = activity?.updatedFrameIds.length ?? 0;
  const change =
    created && updated
      ? t("workspace:canvasTurnCreatedUpdated", { created, updated })
      : created
        ? t("workspace:canvasTurnCreated", { count: created })
        : updated
          ? t("workspace:canvasTurnUpdated", { count: updated })
          : null;
  // Without Synara Pro nothing of the work is read: the card keeps its title, says why, and
  // Open shows the locked view beside the chat.
  const summary = connection.locked
    ? t("workspace:canvasProRequired")
    : activity?.restoredAt
      ? t("workspace:canvasTurnRestored")
      : [change, page?.title].filter(Boolean).join(" · ");
  const restoreDetail =
    changedFrames.length > 0 && changedFrames.length <= MAX_NAMED_FRAMES
      ? t("workspace:canvasRestoreTurnDetail", {
          count: changedFrames.length,
          frames: conjunctionListFormat(formatLocale).format(
            changedFrames.map((item) => item.title),
          ),
        })
      : t("workspace:canvasRestoreTurnConfirm");
  const open = () => openCanvasPane(threadId, workId, activity?.pageId ?? pageId);
  const restore = async () => {
    setConfirmOpen(false);
    if (!turnId || restoring) return;
    setRestoring(true);
    try {
      await runCanvasWrite(client, workId, () =>
        ensureNativeApi().canvas.restoreTurn({ workId, threadId, turnId }),
      );
      await client.invalidateQueries({
        queryKey: canvasQueryKey,
        predicate: (query) => query.queryKey[1] !== "work",
      });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: t("workspace:canvasOperationFailed"),
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
    // Reached on success and failure alike (no `finally`: React Compiler cannot lower one).
    setRestoring(false);
  };
  return (
    <div
      className="group/turn-card flex w-full max-w-[300px] flex-col overflow-clip rounded-lg border border-border bg-card"
      data-canvas-turn-card={workId}
    >
      <CanvasFrameStrip
        frames={frames}
        context={previewContext}
        onOpenFrame={open}
        frameLabel={(frame) => t("workspace:canvasOpenWork", { title: frame.title })}
      />
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-t border-border ps-3 pe-1.5 transition-colors group-hover/turn-card:bg-[var(--color-background-button-secondary-hover)]">
        <div className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-ui-sm leading-tight font-medium text-foreground">
              {activity?.workTitle ?? workTitle}
            </span>
            <CanvasAgentIndicator active={running} scope="work" />
          </span>
          <span className="truncate text-ui-xs leading-tight text-muted-foreground">{summary}</span>
        </div>
        {activity?.restorable && !activity.restoredAt && turnId && (
          <Popover open={confirmOpen} onOpenChange={setConfirmOpen}>
            {/* Named on hover; the app's spinner while the restore runs, as Export does. */}
            <PopoverTrigger
              disabled={restoring}
              render={
                <IconButton
                  size="icon-xs"
                  label={t("workspace:canvasRestoreTurn")}
                  tooltip={t("workspace:canvasRestoreTurn")}
                >
                  {restoring ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <RestoreIcon className="size-3.5" />
                  )}
                </IconButton>
              }
            />
            <PopoverPopup side="top" align="end" className="w-60">
              <div className="flex flex-col gap-2">
                <div className="flex flex-col gap-0.5">
                  <PopoverTitle className="text-ui-sm leading-tight font-semibold">
                    {t("workspace:canvasRestoreTurnTitle")}
                  </PopoverTitle>
                  <PopoverDescription className="text-ui-xs leading-snug">
                    {restoreDetail}
                  </PopoverDescription>
                </div>
                <div className="flex justify-end gap-1">
                  <Button size="xs" variant="subtle" onClick={() => setConfirmOpen(false)}>
                    {t("workspace:canvasCancel")}
                  </Button>
                  <Button size="xs" disabled={restoring} onClick={() => void restore()}>
                    {t("workspace:canvasRestore")}
                  </Button>
                </div>
              </div>
            </PopoverPopup>
          </Popover>
        )}
        <Button size="xs" onClick={open}>
          {t("workspace:canvasOpen")}
        </Button>
      </div>
    </div>
  );
}
