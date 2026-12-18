import { useCallback, useRef } from "react";
import type { useWindowedList } from "~/hooks/useWindowedList";
import type { ProjectId } from "@synara/contracts";
import { Button } from "~/components/ui/button";
import { ChevronRightIcon, PlusIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import type { KanbanViewMode } from "../../kanbanUiStore";
import { KanbanCardView, type KanbanCardPrLookup } from "./KanbanCardView";
import { NeedsReviewFilter } from "./NeedsReviewFilter";
import {
  overviewVisibleKanbanCards,
  type KanbanCard,
  type KanbanProjectBoard,
} from "./kanban.logic";
import { useTranslation } from "~/i18n";

const OverviewProjectColumn = function OverviewProjectColumn({
  projectBoard,
  scrollPositions,
  onOpenProject,
  onOpenCard,
  onCardContextMenu,
  onNewTask,
  prByThreadId,
  nowMs,
  viewMode,
}: {
  projectBoard: KanbanProjectBoard;
  scrollPositions: React.RefObject<Map<ProjectId, number>>;
  onOpenProject: (projectId: ProjectId) => void;
  onOpenCard: (card: KanbanCard) => void;
  onCardContextMenu?: ((card: KanbanCard, event: React.MouseEvent) => void) | undefined;
  onNewTask: (projectId: ProjectId) => void;
  prByThreadId: KanbanCardPrLookup;
  nowMs?: number;
  viewMode: KanbanViewMode;
}) {
  const { t } = useTranslation();

  const restoreScroll = useCallback(
    (list: HTMLUListElement | null) => {
      if (!list) return;
      const positions = scrollPositions.current;
      const id = projectBoard.projectId;
      const top = positions.get(id);
      if (top !== undefined) list.scrollTop = top;
      return () => {
        if (list.scrollTop) positions.set(id, list.scrollTop);
        else positions.delete(id);
      };
    },
    [projectBoard.projectId, scrollPositions],
  );
  const { visibleCards, hiddenCount } = overviewVisibleKanbanCards(projectBoard, viewMode === "v2");

  return (
    <>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={() => onOpenProject(projectBoard.projectId)}
          className={cn(
            "group/kanban-project flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
            "hover:bg-[var(--color-background-elevated-secondary)] focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
          )}
        >
          <h2 className="min-w-0 truncate text-ui-lg font-semibold text-foreground">
            {projectBoard.projectName}
          </h2>
          <span className="text-ui leading-snug text-muted-foreground">
            {projectBoard.totalCount}
          </span>
          <ChevronRightIcon className="ml-auto size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/kanban-project:opacity-100 group-focus-visible/kanban-project:opacity-100" />
        </button>
        <Button
          size="icon-xs"
          variant="ghost"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          aria-label={t("common:newTaskIn", { value0: projectBoard.projectName })}
          title={t("common:newTaskIn", { value0: projectBoard.projectName })}
          onClick={() => onNewTask(projectBoard.projectId)}
        >
          <PlusIcon className="size-3.5" />
        </Button>
      </div>
      <ul ref={restoreScroll} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-1">
        {visibleCards.map((card) => (
          <li key={card.cardId} className="list-none">
            <KanbanCardView
              card={card}
              onOpen={onOpenCard}
              prByThreadId={prByThreadId}
              {...(onCardContextMenu ? { onContextMenu: onCardContextMenu } : {})}
              {...(nowMs !== undefined ? { nowMs } : {})}
            />
          </li>
        ))}
        {hiddenCount > 0 ? (
          <li className="list-none">
            <button
              type="button"
              onClick={() => onOpenProject(projectBoard.projectId)}
              className="w-full rounded-lg px-3 py-1.5 text-center text-ui leading-snug text-muted-foreground transition-colors hover:bg-[var(--color-background-elevated-secondary)] hover:text-foreground"
            >
              {t("chat:show")} {hiddenCount} {t("common:more2")}
            </button>
          </li>
        ) : null}
      </ul>
    </>
  );
};

export function KanbanOverview({
  visibleProjects,
  columns,
  onOpenProject,
  onOpenCard,
  onCardContextMenu,
  onNewTask,
  prByThreadId,
  nowMs,
  viewMode,
}: {
  visibleProjects: readonly KanbanProjectBoard[];
  columns: ReturnType<typeof useWindowedList>;
  onOpenProject: (projectId: ProjectId) => void;
  onOpenCard: (card: KanbanCard) => void;
  onCardContextMenu?: ((card: KanbanCard, event: React.MouseEvent) => void) | undefined;
  onNewTask: (projectId: ProjectId) => void;
  prByThreadId: KanbanCardPrLookup;
  nowMs?: number;
  viewMode: KanbanViewMode;
}) {
  const { t } = useTranslation();

  const scrollPositions = useRef(new Map<ProjectId, number>());

  if (visibleProjects.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <div className="max-w-sm text-center">
          <div className="text-ui-lg font-medium text-foreground">
            {t("common:nothingOnTheBoardYet")}
          </div>
          <div className="mt-1 text-ui leading-snug text-muted-foreground">
            {t("common:draftedPromptsRunningTurnsAndCompletedChatsWillShow")}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {viewMode === "v2" ? (
        <div className="flex shrink-0 items-center gap-2 px-4 pb-2">
          <NeedsReviewFilter />
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 gap-4 overflow-x-auto px-4 pb-4" {...columns.handlers}>
        {visibleProjects.map((projectBoard) => {
          const show = !columns.mounted || columns.mounted.has(projectBoard.projectId);
          return (
            <section
              key={projectBoard.projectId}
              ref={columns.slotRef}
              data-window-key={projectBoard.projectId}
              aria-hidden={show ? undefined : true}
              className="flex w-72 shrink-0 flex-col"
            >
              {show ? (
                <OverviewProjectColumn
                  scrollPositions={scrollPositions}
                  projectBoard={projectBoard}
                  onOpenProject={onOpenProject}
                  onOpenCard={onOpenCard}
                  onCardContextMenu={onCardContextMenu}
                  onNewTask={onNewTask}
                  prByThreadId={prByThreadId}
                  {...(nowMs !== undefined ? { nowMs } : {})}
                  viewMode={viewMode}
                />
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
