// FILE: threadMove.ts
// Purpose: Move saved sidebar threads between projects through a shared menu and drop action.
// Layer: Web UI helpers
// Exports: threadMoveMenu, threadDropProps

import type { ProjectId, ThreadId } from "@synara/contracts";
import { isSidechatThread } from "@synara/shared/sidechatThread";
import type { DragEvent } from "react";
import { toastManager } from "../components/ui/toast";
import { t } from "../i18n";
import { readNativeApi } from "../nativeApi";
import { useStore } from "../store";
import { useThreadSelectionStore } from "../threadSelectionStore";
import type { Project } from "../types";
import { contextMenuGroup } from "./contextMenuGroup";
import { THREAD_CONTEXT_MENU_ICONS } from "./contextMenuIcons";
import { getActiveThreadDragId, isThreadDragTransfer, readThreadDragPayload } from "./threadDrag";
import { newCommandId } from "./utils";

type Source = { threadId: ThreadId; sourceProjectId: ProjectId };

function sources(ids: readonly ThreadId[]): Source[] {
  const { threadShellById, projects } = useStore.getState();
  const result: Source[] = [];
  for (const threadId of ids) {
    const thread = threadShellById?.[threadId];
    if (!thread || isSidechatThread(thread)) return [];
    const project = projects.find((p) => p.id === thread.projectId);
    if (!project || project.kind === "group" || project.kind === "studio") return [];
    // Subagents are moved by the server with their parent.
    if (thread.parentThreadId) {
      if (!ids.includes(thread.parentThreadId)) return [];
      continue;
    }
    result.push({ threadId, sourceProjectId: thread.projectId });
  }
  return result;
}

async function moveThreads(rows: readonly Source[], target: Project) {
  const api = readNativeApi();
  if (!api) return;
  const pending = rows.filter((row) => row.sourceProjectId !== target.id);
  if (!pending.length) return;
  const moved: ThreadId[] = [];
  let failure: unknown;
  for (const row of pending) {
    try {
      await api.orchestration.dispatchCommand({
        type: "thread.move",
        commandId: newCommandId(),
        ...row,
        targetProjectId: target.id,
      });
      moved.push(row.threadId);
    } catch (error) {
      failure ??= error;
    }
  }
  if (moved.length) {
    useThreadSelectionStore.getState().removeFromSelection(moved);
    useStore.getState().setProjectExpanded(target.id, true);
  }
  if (moved.length !== pending.length) {
    toastManager.add({
      type: "error",
      title: t("workspace:moveThreadsFailed", {
        count: pending.length - moved.length,
        total: pending.length,
        name: target.name,
      }),
      description: failure instanceof Error ? failure.message : undefined,
    });
  } else {
    toastManager.add({
      type: "success",
      title: t("workspace:movedToProject", { name: target.name }),
      description: t("workspace:moveKeepsFolders"),
    });
  }
}

export function threadMoveMenu(ids: readonly ThreadId[], projects: readonly Project[]) {
  const rows = sources(ids);
  const targets = projects.filter((p) => rows.some((row) => row.sourceProjectId !== p.id));
  const prefix = "move-to-project:";
  return {
    items: contextMenuGroup(
      {
        id: "move-to-project",
        label: t("workspace:moveToProject"),
        icon: THREAD_CONTEXT_MENU_ICONS.group,
      },
      targets.map((p) => ({
        id: prefix + p.id,
        label: p.name,
        standaloneLabel: t("workspace:moveToProjectNamed", { name: p.name }),
        icon: THREAD_CONTEXT_MENU_ICONS.group,
      })),
    ),
    async handle(clicked: string | null) {
      const target = targets.find((p) => prefix + p.id === clicked);
      if (!target) return false;
      await moveThreads(rows, target);
      return true;
    },
  };
}

export function threadDropProps(project: Project) {
  function draggedRows(event: DragEvent<HTMLElement>) {
    const id = getActiveThreadDragId();
    if (!id || !isThreadDragTransfer(event.dataTransfer)) return [];
    const { selectedThreadIds } = useThreadSelectionStore.getState();
    return sources(selectedThreadIds.has(id) ? [...selectedThreadIds] : [id]);
  }
  return {
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!draggedRows(event).some((row) => row.sourceProjectId !== project.id)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      event.currentTarget.dataset.threadDrop = "";
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
        return;
      delete event.currentTarget.dataset.threadDrop;
    },
    onDrop(event: DragEvent<HTMLElement>) {
      delete event.currentTarget.dataset.threadDrop;
      const payload = readThreadDragPayload(event.dataTransfer);
      if (!payload || payload.threadId !== getActiveThreadDragId()) return;
      event.preventDefault();
      event.stopPropagation();
      void moveThreads(draggedRows(event), project);
    },
  };
}
