// FILE: TaskGroupedList.tsx
// Purpose: The Tasks list view (Beta, Settings › Layout › Tasks): the filter line, the to-dos
//          in groups with counts and finished ones last, multi-select with a floating bulk bar,
//          and the keyboard: J/K (or arrows) move, X selects, C adds, E done, P priority,
//          D due, Enter opens the card, Escape clears the selection. Rows carry the card's
//          property pills; the quick-add line can hand the new task straight to an agent
//          (⌘↵). Built on the plain list's row, quick-add line, card and hand-off.
// Layer: Tasks UI component
// Exports: TaskGroupedList

import type { TodoId, TodoUpdateInput } from "@synara/contracts";
import { Schema } from "effect";
import { type RefObject, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { CountBadge } from "~/components/ui/count-badge";
import { getSubmitShortcutLabel } from "~/components/ui/kbd";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { hasOpenDismissibleOverlay, isEditableEventTarget } from "~/lib/editableEventTarget";
import type { TaskSelection } from "./TaskCardSurface";
import { TaskPriorityGlyph, TaskStatusGlyph } from "./TaskGlyphs";
import { TaskQuickAddHandOff } from "./TaskHandOff";
import { TaskListBulkBar, type TaskBulkMenu } from "./TaskListBulkBar";
import { TaskListItem } from "./TaskListItem";
import { TaskListToolbar } from "./TaskListToolbar";
import { TaskQuickAdd } from "./TaskQuickAdd";
import type { TaskRowModel } from "./tasks.logic";
import {
  bulkCompletion,
  filterTaskRows,
  groupTaskRows,
  hasTaskFilters,
  moveTaskCursor,
  newTaskDefaultsForFilters,
  NO_TASK_FILTERS,
  type TaskGroup,
  type TaskGroupBy,
  type TaskListFilters,
} from "./taskListView.logic";
import type { useTodoMutations } from "./useTodos";
import { useTaskProjects } from "./useTaskProjects";

/** Finished to-dos shown before "Show all", as in the plain list. */
const DONE_PREVIEW_COUNT = 2;
const GROUP_BY_STORAGE_KEY = "synara:tasks-list-view:group-by:v1";
const TaskGroupBySchema = Schema.Literals(["state", "project", "priority", "due"]);
const DEFAULT_GROUP_BY: TaskGroupBy = "state";

function GroupIcon({ icon }: { icon: TaskGroup["icon"] }) {
  if (icon?.type === "status") return <TaskStatusGlyph kind={icon.kind} animated={false} />;
  if (icon?.type === "priority") return <TaskPriorityGlyph priority={icon.priority} />;
  return null;
}

function GroupHeader({
  label,
  count,
  icon,
}: Pick<TaskGroup, "label" | "icon"> & { count: number }) {
  return (
    <h2 className="flex items-center gap-2 px-3 pt-4 pb-1 text-ui-sm font-medium text-muted-foreground">
      <GroupIcon icon={icon} />
      {label}
      <CountBadge count={count} />
    </h2>
  );
}

/** The one value every row shares, or null when they differ (or there are none). */
function sharedValue<T>(rows: readonly TaskRowModel[], pick: (row: TaskRowModel) => T): T | null {
  const first = rows[0];
  if (!first) return null;
  const value = pick(first);
  return rows.every((row) => pick(row) === value) ? value : null;
}

export function TaskGroupedList({
  rows,
  now,
  selection,
  mutations,
  quickAddRef,
}: {
  rows: readonly TaskRowModel[];
  now: Date;
  selection: TaskSelection;
  mutations: Pick<
    ReturnType<typeof useTodoMutations>,
    "createTodo" | "updateTodo" | "updateTodoAsync"
  >;
  quickAddRef: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation();
  const { projectNameById, projectOptions } = useTaskProjects();
  const [groupBy, setGroupBy] = useLocalStorage(
    GROUP_BY_STORAGE_KEY,
    DEFAULT_GROUP_BY,
    TaskGroupBySchema,
  );
  const [filters, setFilters] = useState<TaskListFilters>(NO_TASK_FILTERS);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<TodoId>>(() => new Set());
  const [activeId, setActiveId] = useState<TodoId | null>(null);
  // The cursor ring shows only while the keyboard drives it; a click moves it quietly.
  const [cursorFromKeyboard, setCursorFromKeyboard] = useState(false);
  const [openMenu, setOpenMenu] = useState<TaskBulkMenu | null>(null);
  const [showsAllDone, setShowsAllDone] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const handOffRef = useRef<(() => void) | null>(null);

  const { groups, completed } = useMemo(
    () =>
      groupTaskRows(filterTaskRows(rows, filters, { now, projectNameById }), groupBy, {
        now,
        projectNameById,
        translate: t,
      }),
    [filters, groupBy, now, projectNameById, rows, t],
  );
  const shownDone = showsAllDone ? completed : completed.slice(0, DONE_PREVIEW_COUNT);
  const visibleRows = [...groups.flatMap((group) => group.rows), ...shownDone];
  // Only rows in view count: a filter hides a selected row from bulk edits too.
  const checkedRows = visibleRows.filter((row) => checkedIds.has(row.todo.id));
  const activeRow = visibleRows.find((row) => row.todo.id === activeId) ?? null;
  // What the bar, E, P and D act on: the selection, else the row under the cursor.
  const targets = checkedRows.length > 0 ? checkedRows : activeRow ? [activeRow] : [];
  const completes = bulkCompletion(targets);
  // Filter by the projects some to-do is in, not every project on this computer.
  const taskProjectOptions = useMemo(
    () => projectOptions.filter((option) => rows.some((row) => row.todo.projectId === option.id)),
    [projectOptions, rows],
  );

  const updateTargets = (patchFor: (row: TaskRowModel) => Omit<TodoUpdateInput, "id"> | null) => {
    for (const row of targets) {
      const patch = patchFor(row);
      if (patch) mutations.updateTodo({ id: row.todo.id, ...patch });
    }
  };
  const toggleDone = () =>
    updateTargets((row) =>
      (row.todo.completedAt === null) === completes ? { completed: completes } : null,
    );
  const toggleChecked = (id: TodoId) =>
    setCheckedIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const handleKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableEventTarget(event) || hasOpenDismissibleOverlay()) return;
    if (event.key === "Escape") {
      // The first press clears the selection, the next closes the card: the card's own
      // Escape only hears presses from inside it, and J/K leave focus on the page.
      if (checkedRows.length > 0) setCheckedIds(new Set());
      else if (selection.selectedTodoId !== null) selection.select(null);
      else return;
      event.preventDefault();
      return;
    }
    if (event.shiftKey) return;
    const move = (step: 1 | -1) => {
      const next = moveTaskCursor(
        visibleRows.map((row) => row.todo.id),
        activeId,
        step,
      );
      setActiveId(next);
      setCursorFromKeyboard(true);
      // An open card follows the cursor, so J/K pages through the to-dos.
      if (next && selection.selectedTodoId !== null) selection.select(next);
    };
    switch (event.key) {
      case "j":
      case "ArrowDown":
        move(1);
        break;
      case "k":
      case "ArrowUp":
        move(-1);
        break;
      case "x":
        if (!activeRow) return;
        setCursorFromKeyboard(true);
        toggleChecked(activeRow.todo.id);
        break;
      case "c":
        quickAddRef.current?.focus();
        break;
      case "e":
        if (targets.length === 0) return;
        toggleDone();
        break;
      case "p":
        if (targets.length === 0) return;
        setOpenMenu("priority");
        break;
      case "d":
        if (targets.length === 0) return;
        setOpenMenu("due");
        break;
      case "Enter":
        // A focused control handles its own Enter.
        if (!activeRow || event.target !== document.body) return;
        selection.select(activeRow.todo.id);
        break;
      default:
        return;
    }
    // Also keeps C from typing into the line it just focused.
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => handleKeyDown(event);
    // Capture, so Escape clears the selection before the card's handler closes the card.
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);

  useEffect(() => {
    if (!activeId || !cursorFromKeyboard) return;
    listRef.current
      ?.querySelector(`[data-todo-id="${CSS.escape(activeId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeId, cursorFromKeyboard]);

  const selecting = checkedRows.length > 0;
  const renderRow = (row: TaskRowModel) => (
    <TaskListItem
      key={row.todo.id}
      row={row}
      selected={row.todo.id === selection.selectedTodoId}
      onSelect={() => {
        setActiveId(row.todo.id);
        setCursorFromKeyboard(false);
        selection.select(row.todo.id);
      }}
      now={now}
      onUpdate={(input) => mutations.updateTodo(input)}
      onDelete={() => selection.removeTask(row.todo.id)}
      list={{
        checked: checkedIds.has(row.todo.id),
        onToggleChecked: () => {
          setActiveId(row.todo.id);
          toggleChecked(row.todo.id);
        },
        selecting,
        active: cursorFromKeyboard && row.todo.id === activeId,
        projectNameById,
        projectOptions,
      }}
    />
  );

  const newTaskDefaults = newTaskDefaultsForFilters(filters, now);
  const filtersHideEverything = rows.length > 0 && visibleRows.length === 0;
  return (
    <div ref={listRef} className="@container/tasks flex flex-col gap-1">
      <TaskListToolbar
        filters={filters}
        onFiltersChange={setFilters}
        groupBy={groupBy}
        onGroupByChange={setGroupBy}
        projectNameById={projectNameById}
        projectOptions={taskProjectOptions}
      />
      <TaskQuickAdd
        inputRef={quickAddRef}
        placeholder={t("common:task_quickAddHandOffPlaceholder", {
          shortcut: getSubmitShortcutLabel(),
        })}
        onCreate={(title, options) => selection.addTask(title, options, newTaskDefaults)}
        handOffRef={handOffRef}
        trailing={(draftTitle) => (
          <TaskQuickAddHandOff
            draftTitle={draftTitle}
            defaults={newTaskDefaults}
            onCreate={mutations.createTodo}
            onLinkChat={mutations.updateTodoAsync}
            startRef={handOffRef}
          />
        )}
      />

      {filtersHideEverything && hasTaskFilters(filters) ? (
        <div className="flex items-center gap-3 px-3 py-2">
          <p className="text-ui text-muted-foreground">{t("common:task_noMatches")}</p>
          <Button
            size="sm"
            shape="capsule"
            variant="subtle"
            onClick={() => setFilters(NO_TASK_FILTERS)}
          >
            {t("git:clearFilters")}
          </Button>
        </div>
      ) : null}

      {groups.map((group) => (
        <section key={group.key} aria-label={group.label} className="flex flex-col gap-0.5">
          <GroupHeader label={group.label} icon={group.icon} count={group.rows.length} />
          <div role="list" aria-label={group.label} className="flex flex-col gap-0.5">
            {group.rows.map(renderRow)}
          </div>
        </section>
      ))}

      {completed.length > 0 ? (
        <section aria-label={t("git:detail_done")} className="flex flex-col gap-0.5 opacity-80">
          <GroupHeader
            label={t("git:detail_done")}
            icon={{ type: "status", kind: "done" }}
            count={completed.length}
          />
          <div role="list" aria-label={t("git:detail_done")} className="flex flex-col gap-0.5">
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
        </section>
      ) : null}

      {selecting || (openMenu !== null && targets.length > 0) ? (
        <div className="pointer-events-none sticky bottom-4 z-10 mt-4 flex justify-center">
          <div className="pointer-events-auto">
            <TaskListBulkBar
              count={targets.length}
              completes={completes}
              priority={sharedValue(targets, (row) => row.todo.priority)}
              projectId={sharedValue(targets, (row) => row.todo.projectId)}
              dueDate={sharedValue(targets, (row) => row.todo.dueDate)}
              projectOptions={projectOptions}
              now={now}
              openMenu={openMenu}
              onOpenMenuChange={setOpenMenu}
              onToggleDone={toggleDone}
              onPriorityChange={(priority) =>
                updateTargets((row) => (row.todo.priority === priority ? null : { priority }))
              }
              onProjectChange={(projectId) =>
                updateTargets((row) => (row.todo.projectId === projectId ? null : { projectId }))
              }
              onDueChange={(dueDate) =>
                updateTargets((row) => (row.todo.dueDate === dueDate ? null : { dueDate }))
              }
              onClear={() => setCheckedIds(new Set())}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
