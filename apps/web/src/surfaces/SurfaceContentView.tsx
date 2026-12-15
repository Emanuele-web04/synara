// FILE: SurfaceContentView.tsx
// Purpose: What a surface shows, from the pages that take their ids as props (the route belongs to
//          the main window): a chat, Mates on one mate, Inbox, Tasks or a project's board.
// Layer: Web app shell (desktop only)
// Exports: SurfaceContentView

import { ThreadId } from "@synara/contracts";
import { useEffect } from "react";

import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { useStore } from "~/store";
import { startMatesLiveSync, useMatesStore } from "~/mates/matesStore";
import { mateById, orderedMates } from "~/mates/matesState.logic";

import {
  DeferredChatView,
  EMBEDDED_CHAT_PANEL_STATE,
  noopChatSurfaceAction,
} from "~/components/chat/ChatThreadSurfacePrimitives";
import { PanelStateMessage } from "~/components/chat/PanelStateMessage";
import InboxView from "~/components/inbox/InboxView";
import KanbanView from "~/components/kanban/KanbanView";
import { MateFace, mateMood } from "~/components/mates/MateFace";
import { ThreadPane } from "~/components/mates/thread/ThreadPane";
import TasksView from "~/components/tasks/TasksView";
import "~/components/mates/kit/holobot.css";
import "~/components/mates/shell/shell.css";

import type { SurfaceContent } from "./surfaces.logic";

export function SurfaceContentView({
  surfaceId,
  content,
  onContentChange,
}: {
  readonly surfaceId: string;
  readonly content: SurfaceContent;
  readonly onContentChange: (content: SurfaceContent) => void;
}) {
  switch (content.kind) {
    case "thread":
      return <SurfaceThread surfaceId={surfaceId} threadId={content.threadId} />;
    case "mates":
      return (
        <SurfaceMates
          mateId={content.mateId}
          onSelect={(mateId) => onContentChange({ kind: "mates", mateId })}
        />
      );
    case "inbox":
      return <InboxView />;
    case "tasks":
      return <TasksView />;
    case "project":
      return <SurfaceProject projectId={content.projectId} />;
  }
}

/** The board navigates the main window away from a project it doesn't know, so check first. */
function SurfaceProject({ projectId }: { readonly projectId: string }) {
  const { t } = useTranslation();
  const exists = useStore((store) => store.projects.some((project) => project.id === projectId));
  const hydrated = useStore((store) => store.threadsHydrated);
  if (!exists) {
    return (
      <PanelStateMessage>
        {hydrated ? t("common:surface_projectMissing") : t("common:surface_loading")}
      </PanelStateMessage>
    );
  }
  return <KanbanView projectId={projectId} />;
}

function SurfaceThread({
  surfaceId,
  threadId,
}: {
  readonly surfaceId: string;
  readonly threadId: string;
}) {
  const { t } = useTranslation();
  const exists = useStore((store) => threadId in store.sidebarThreadSummaryById);
  const hydrated = useStore((store) => store.threadsHydrated);
  if (!exists) {
    return (
      <PanelStateMessage>
        {hydrated ? t("common:surface_chatMissing") : t("common:surface_loading")}
      </PanelStateMessage>
    );
  }
  return (
    <DeferredChatView
      threadId={ThreadId.makeUnsafe(threadId)}
      hideHeader
      // Its own pane scope (terminal context). The composer draft is the chat's, shared with
      // the same chat open in the main window.
      paneScopeId={`surface:${surfaceId}`}
      deferMount={false}
      surfaceMode="split"
      isFocusedPane={false}
      panelState={EMBEDDED_CHAT_PANEL_STATE}
      onToggleDiff={noopChatSurfaceAction}
      onToggleBrowser={noopChatSurfaceAction}
      onOpenBrowserUrl={noopChatSurfaceAction}
      onOpenTurnDiff={noopChatSurfaceAction}
    />
  );
}

/** Mates in a small window: the mates as faces along the top, the chosen one's thread below. */
function SurfaceMates({
  mateId,
  onSelect,
}: {
  readonly mateId: string | null;
  readonly onSelect: (mateId: string | null) => void;
}) {
  const { t } = useTranslation();
  const status = useMatesStore((store) => store.status);
  const data = useMatesStore((store) => store.data);
  useEffect(() => {
    // Shared and idempotent: the Mates page and the desktop bridge start the same sync.
    startMatesLiveSync();
  }, []);
  const { main, pinned, others } = orderedMates(data.mates);
  const mates = [...(main ? [main] : []), ...pinned, ...others];
  const mate = mateId === null ? main : (mateById(data, mateId) ?? main);
  if (!mate) {
    return (
      <PanelStateMessage>
        {status === "ready" ? t("common:surface_noMates") : t("common:surface_loading")}
      </PanelStateMessage>
    );
  }
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-2 py-1">
        {mates.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={cn(
              "shrink-0 rounded-full p-0.5",
              entry.id === mate.id ? "bg-accent" : "opacity-70 hover:opacity-100",
            )}
            aria-label={entry.name}
            aria-pressed={entry.id === mate.id}
            title={entry.name}
            onClick={() => onSelect(entry.kind === "main" ? null : entry.id)}
          >
            <MateFace mate={entry} size="pill" mood={mateMood(entry.status)} />
          </button>
        ))}
      </div>
      <div className="hb mates-shell min-h-0 flex-1">
        <ThreadPane key={mate.id} mate={mate} openWorkerThreadId={null} />
      </div>
    </div>
  );
}
