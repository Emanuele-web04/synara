import type { ThreadId } from "@synara/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { requestComposerFocus } from "~/composerFocusRequestStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useTranslation } from "~/i18n";
import { showUndoToast } from "~/lib/threadUndoToast";
import { cn, randomUUID } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { useRightDockStore } from "~/rightDockStore";
import type { RightDockPane } from "~/rightDockStore.logic";
import { routeSingleDockPaneOpenRequest } from "../chat/dockPaneOpenRequest";
import { resolveRightDockPaneIcon } from "../chat/rightDockPaneMeta";
import { RenameDialog } from "../RenameDialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CanvasAgentIconSlot } from "./editor/CanvasAgentActivity";
import {
  useActiveAgentPages,
  useCanvasPaneRequestStore,
  type CanvasPaneOpenRequest,
} from "./canvasStores";
import {
  canvasQueryKey,
  canvasWorkQueryOptions,
  canvasWritesInFlight,
  subscribeCanvasWrites,
} from "./canvasWorkCache";
import { useCanvasLibrary } from "./useCanvasLibrary";

export function openCanvasPane(threadId: ThreadId, workId: string, pageId?: string | null) {
  useRightDockStore
    .getState()
    .openPane(threadId, { kind: "canvas", canvasWorkId: workId, canvasPageId: pageId ?? null });
}

export async function openChatCanvasPane(threadId: ThreadId): Promise<boolean> {
  const api = ensureNativeApi().canvas;
  const work = (await api.list({ threadId, limit: 1 })).works[0];
  if (!work) return false;
  const document = await api.get({ workId: work.id });
  openCanvasPane(
    threadId,
    work.id,
    document.chats.find((chat) => chat.threadId === threadId)?.pageId,
  );
  return true;
}

export function openCanvasPaneForAgent(input: {
  currentThreadId: ThreadId;
  request: CanvasPaneOpenRequest;
  requestImmediateHydration: () => void;
}) {
  const { request } = input;
  routeSingleDockPaneOpenRequest({
    currentThreadId: input.currentThreadId,
    requestedThreadId: request.threadId,
    requestImmediateHydration: input.requestImmediateHydration,
    openPane: (threadId) => openCanvasPane(threadId, request.workId, request.pageId),
  });
}

export function useCanvasPaneOpenRequests(input: {
  readonly onOpenPaneRequested: ((request: CanvasPaneOpenRequest) => void) | null;
}): void {
  const pending = useCanvasPaneRequestStore((store) => store.pending);
  const openEnabled = input.onOpenPaneRequested !== null;
  const deliverPendingRequests = useEffectEvent(() => {
    const onOpen = input.onOpenPaneRequested;
    if (!onOpen) return;
    for (const request of useCanvasPaneRequestStore.getState().take()) onOpen(request);
  });
  useEffect(() => {
    if (openEnabled && pending.length > 0) deliverPendingRequests();
  }, [openEnabled, pending]);
}

function CanvasDockTabIcon({ workId, icon }: { workId: string; icon: ReactNode }) {
  const working = useActiveAgentPages(workId).size > 0;
  return <CanvasAgentIconSlot active={working} scope="work" icon={icon} />;
}

export function canvasDockPaneIcons(
  panes: readonly RightDockPane[],
): Record<string, ReactNode> | undefined {
  const pane = panes.find((item) => item.kind === "canvas" && item.canvasWorkId);
  if (!pane?.canvasWorkId) return undefined;
  return {
    [pane.id]: (
      <CanvasDockTabIcon workId={pane.canvasWorkId} icon={resolveRightDockPaneIcon(pane)} />
    ),
  };
}

export function askInChat(threadId: ThreadId, prompt: string) {
  const store = useComposerDraftStore.getState();
  const current = store.draftsByThreadId?.[threadId]?.prompt?.trim();
  store.setPrompt(threadId, current ? `${current}\n\n${prompt}` : prompt);
  requestComposerFocus(threadId);
}

export function useCanvasWork(workId: string) {
  const connection = useCanvasLibrary();
  const query = useQuery({ ...canvasWorkQueryOptions(workId), enabled: connection.supported });
  return { connection, query };
}

export function showCanvasArchiveUndo(
  client: QueryClient,
  input: { id: string; message: string; failedTitle: string },
) {
  showUndoToast(`canvas-archive-undo:${input.id}:${randomUUID()}`, {
    message: input.message,
    onUndo: async () => {
      try {
        await ensureNativeApi().canvas.update({ id: input.id, archived: false });
        await client.invalidateQueries({
          queryKey: canvasQueryKey,
          predicate: (query) => query.queryKey[1] !== "work" || query.queryKey[2] === input.id,
        });
        return true;
      } catch (cause) {
        toastManager.add({
          type: "error",
          title: input.failedTitle,
          description: cause instanceof Error ? cause.message : undefined,
        });
        return false;
      }
    },
  });
}

export const CANVAS_SAVING_DELAY_MS = 400;

export function useCanvasSaveState(
  workId: string,
  disconnected: boolean,
): "saving" | "unsaved" | null {
  const client = useQueryClient();
  const pending = useSyncExternalStore(
    subscribeCanvasWrites,
    () => canvasWritesInFlight(client, workId) > 0,
  );
  const [saving] = useDebouncedValue(pending, { wait: CANVAS_SAVING_DELAY_MS });
  if (pending && disconnected) return "unsaved";
  return saving ? "saving" : null;
}

export function CanvasHeaderStatus({
  workId,
  readOnly,
  connection,
  onRestore,
}: {
  workId: string;
  readOnly: boolean;
  connection: ReturnType<typeof useCanvasLibrary>;
  onRestore?: (() => Promise<void>) | undefined;
}) {
  const { t } = useTranslation();
  const saveState = useCanvasSaveState(workId, connection.disconnected);
  const [restoring, setRestoring] = useState(false);
  return (
    <>
      {connection.disconnected && (
        <span
          role="status"
          data-canvas-header-status="disconnected"
          title={t("workspace:designSyncFailed")}
          className="min-w-0 truncate ps-1 text-ui-xs text-muted-foreground"
        >
          {t("workspace:designSyncFailed")}
        </span>
      )}
      {saveState && (
        <span
          role="status"
          data-canvas-header-status={saveState}
          className="shrink-0 ps-1 text-ui-xs text-muted-foreground"
        >
          {saveState === "unsaved" ? t("workspace:unsavedChanges") : t("common:saving2")}
        </span>
      )}
      {readOnly && (
        <span
          data-canvas-header-status="archived"
          className="shrink-0 ps-1 text-ui-xs text-muted-foreground"
        >
          {t("workspace:canvasArchived")}
        </span>
      )}
      {readOnly && onRestore && (
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0"
          data-canvas-header-restore=""
          disabled={restoring}
          onClick={() => {
            setRestoring(true);
            void onRestore().finally(() => setRestoring(false));
          }}
        >
          {t("workspace:canvasRestore")}
        </Button>
      )}
    </>
  );
}

export function CanvasStatus({
  connection,
  error,
  onRetry,
}: {
  connection: ReturnType<typeof useCanvasLibrary>;
  error: boolean;
  onRetry?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  if (error && onRetry)
    return (
      <div
        className="m-auto flex flex-col items-center gap-3 p-6 text-center text-ui-sm text-destructive"
        role="alert"
        data-canvas-load-error=""
      >
        <p>{t("workspace:designLoadFailed")}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          {t("workspace:designRetry")}
        </Button>
      </div>
    );
  return (
    <p className="m-auto p-6 text-center text-ui text-muted-foreground" role="status">
      {error
        ? t("workspace:designLoadFailed")
        : !connection.negotiating && !connection.supported
          ? t("workspace:canvasHostUnavailable")
          : t("workspace:designLoading")}
    </p>
  );
}

export function useCanvasWorkArchiving(workId: string, reload: () => Promise<unknown>) {
  const { t } = useTranslation();
  const client = useQueryClient();
  return async (archiving: boolean) => {
    try {
      await ensureNativeApi().canvas.update({ id: workId, archived: archiving });
      await reload();
      if (archiving)
        showCanvasArchiveUndo(client, {
          id: workId,
          message: t("workspace:canvasArchivedToast"),
          failedTitle: t("workspace:canvasOperationFailed"),
        });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: t("workspace:canvasOperationFailed"),
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
  };
}

export function CanvasWorkTitle({
  workId,
  title,
  editable,
  heading = false,
  className,
  reload,
}: {
  workId: string;
  title: string;
  editable: boolean;
  heading?: boolean;
  className?: string;
  reload: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const element = useRef<HTMLElement | null>(null);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const props = {
    ref: (node: HTMLElement | null) => {
      element.current = node;
    },
    "data-canvas-work-title": "",
    className: cn("min-w-0 truncate", className),
    onDoubleClick: editable ? () => setRenaming(true) : undefined,
  };
  return (
    <>
      <Tooltip
        open={tooltipOpen}
        onOpenChange={(open) => {
          const node = element.current;
          setTooltipOpen(open && node !== null && node.scrollWidth > node.clientWidth);
        }}
      >
        <TooltipTrigger
          render={heading ? <h1 {...props}>{title}</h1> : <span {...props}>{title}</span>}
        />
        <TooltipPopup side="bottom" className="max-w-96 break-words">
          {title}
        </TooltipPopup>
      </Tooltip>
      <RenameDialog
        open={renaming}
        title={t("workspace:canvasRenameWork")}
        initialValue={title}
        maxLength={120}
        onOpenChange={setRenaming}
        onSave={async (next) => {
          if (next === title) return;
          try {
            await ensureNativeApi().canvas.update({ id: workId, title: next });
            await reload();
          } catch (cause) {
            toastManager.add({
              type: "error",
              title: t("workspace:canvasOperationFailed"),
              description: cause instanceof Error ? cause.message : undefined,
            });
            throw cause;
          }
        }}
      />
    </>
  );
}
