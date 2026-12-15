// FILE: TasksView.tsx
// Purpose: The Tasks route — one calm list of everything to do, any of which can be handed to
//          an agent. Open to-dos come first (what needs the user, then what's working, then
//          the rest), a line at the end adds a new one, and finished ones fade out below.
//          Selecting a to-do opens its card, floating beside the list. With the Beta list view
//          on (Settings › Layout › Tasks) the body is TaskGroupedList instead.
// Layer: Tasks route surface
// Exports: TasksView (default)

import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { useAppSettings } from "~/appSettings";
import { TASKS_LIST_VIEW_ON } from "~/betaFeatures";
import { Button } from "~/components/ui/button";
import { useNowMs } from "~/hooks/useNowMs";
import { cn } from "~/lib/utils";
import { isNewTaskShortcut } from "~/lib/newTaskShortcut";
import { useTasksSurfaceEnabled } from "../../tasksSurface";
import { RouteInsetSurface } from "../RouteInsetSurface";
import { RouteSurface, RouteSurfaceHeader } from "../RouteSurface";
import { WorkspaceSurfaceComputerPicker } from "../hosts/ComputerPicker";
import { TaskCardSurface, useTaskSelection } from "./TaskCardSurface";
import { TaskGroupedList } from "./TaskGroupedList";
import { TaskListItem } from "./TaskListItem";
import { TaskQuickAdd } from "./TaskQuickAdd";
import { TasksViewSwitch } from "./TasksViewSwitch";
import { buildTaskSections, summarizeTaskList, type TaskRowModel } from "./tasks.logic";
import { useTaskRows, useTodoList, useTodoMutations } from "./useTodos";
import { useTranslation } from "~/i18n";

/** Finished to-dos shown before "Show all". */
const DONE_PREVIEW_COUNT = 2;

export default function TasksView() {
  const { t } = useTranslation();

  const navigate = useNavigate();
  // Stable ignores a stored `true`: the view ships only in pre-release builds.
  const { settings } = useAppSettings();
  const listViewOn = TASKS_LIST_VIEW_ON && settings.tasksListView;
  // The connected server may not offer Tasks (an older server): back to Kanban.
  const tasksSurfaceEnabled = useTasksSurfaceEnabled();
  useEffect(() => {
    if (!tasksSurfaceEnabled) void navigate({ to: "/kanban", replace: true });
  }, [navigate, tasksSurfaceEnabled]);
  const { todos, isLoading, isError, refetch } = useTodoList();
  const mutations = useTodoMutations();
  // Ticks relative times, and lets a just-linked chat settle from Starting to missing.
  const nowMs = useNowMs(true, 15_000);
  const now = useMemo(() => new Date(nowMs), [nowMs]);
  const rows = useTaskRows(todos, now);
  // One list, no headings: the sections' order (needs you, working, to do) is kept.
  const { openRows, completed } = useMemo(() => {
    const { sections, completed } = buildTaskSections(rows, t);
    return { openRows: sections.flatMap((section) => section.rows), completed };
  }, [rows, t]);
  const selection = useTaskSelection(rows, mutations);
  const [showsAllDone, setShowsAllDone] = useState(false);
  const quickAddRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (!isNewTaskShortcut(event)) return;
      event.preventDefault();
      quickAddRef.current?.focus();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const renderRow = (row: TaskRowModel) => (
    <TaskListItem
      key={row.todo.id}
      row={row}
      selected={row.todo.id === selection.selectedTodoId}
      onSelect={() => selection.select(row.todo.id)}
      now={now}
      onUpdate={(input) => mutations.updateTodo(input)}
      onDelete={() => selection.removeTask(row.todo.id)}
    />
  );
  const shownDone = showsAllDone ? completed : completed.slice(0, DONE_PREVIEW_COUNT);

  return (
    <RouteInsetSurface>
      <RouteSurface>
        <RouteSurfaceHeader>
          <WorkspaceSurfaceComputerPicker path="/tasks" />
          <div className="ml-auto">
            <TasksViewSwitch current="list" />
          </div>
        </RouteSurfaceHeader>

        <TaskCardSurface
          selection={selection}
          now={now}
          mutations={mutations}
          statusAndLabels={listViewOn}
        >
          <div
            className={cn(
              "mx-auto flex w-full flex-col gap-7 px-6 pt-10 pb-20",
              listViewOn ? "max-w-[56rem]" : "max-w-[36rem]",
            )}
          >
            <header className="flex flex-col gap-1 px-3">
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                {t("chat:tasks")}
              </h1>
              <p className="text-ui text-muted-foreground">
                {isLoading ? t("git:loading") : summarizeTaskList(rows, t)}
              </p>
            </header>

            {isError && rows.length === 0 ? (
              <div className="flex items-center gap-3 px-3">
                <p className="text-ui text-foreground">{t("common:couldnTLoadYourTasks")}</p>
                <Button size="sm" shape="capsule" variant="subtle" onClick={() => void refetch()}>
                  {t("chat:profile_tryAgain")}
                </Button>
              </div>
            ) : null}

            {listViewOn ? (
              <TaskGroupedList
                rows={rows}
                now={now}
                selection={selection}
                mutations={mutations}
                quickAddRef={quickAddRef}
              />
            ) : (
              <>
                <div className="flex flex-col gap-0.5">
                  <div role="list" aria-label={t("common:toDo")} className="flex flex-col gap-0.5">
                    {openRows.map(renderRow)}
                  </div>
                  <TaskQuickAdd inputRef={quickAddRef} onCreate={selection.addTask} />
                </div>

                {completed.length > 0 ? (
                  <div className="flex flex-col gap-0.5 opacity-80">
                    <div
                      role="list"
                      aria-label={t("git:detail_done")}
                      className="flex flex-col gap-0.5"
                    >
                      {shownDone.map(renderRow)}
                    </div>
                    {completed.length > DONE_PREVIEW_COUNT ? (
                      <button
                        type="button"
                        aria-expanded={showsAllDone}
                        onClick={() => setShowsAllDone((current) => !current)}
                        className="self-start px-3 py-1.5 text-ui-sm text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
                      >
                        {showsAllDone
                          ? t("workspace:timeline_showLess")
                          : t("common:showAllDone", { value0: completed.length })}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </TaskCardSurface>
      </RouteSurface>
    </RouteInsetSurface>
  );
}
