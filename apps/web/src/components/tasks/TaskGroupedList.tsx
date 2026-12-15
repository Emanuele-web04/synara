// FILE: TaskGroupedList.tsx
// Purpose: The Tasks list view (Beta, Settings › Layout › Tasks): the filter line, the to-dos
//          in groups (and groups within them) with counts and closed ones last, multi-select
//          with a floating bulk bar, and the keyboard: J/K (or arrows) move, X selects, C adds,
//          E done, S status, P priority, L labels, D due, Enter opens the card, Escape clears
//          the selection. Rows carry the card's
//          property pills; the quick-add line can hand the new task straight to an agent
//          (⌘↵). Built on the plain list's row, quick-add line, card and hand-off.
// Layer: Tasks UI component
// Exports: TaskGroupedList

import type { TodoId, TodoUpdateInput } from "@synara/contracts";
import { todoStatus } from "@synara/shared/todo";
import { Schema } from "effect";
import { type RefObject, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { CountBadge } from "~/components/ui/count-badge";
import { getSubmitShortcutLabel } from "~/components/ui/kbd";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { hasOpenDismissibleOverlay, isEditableEventTarget } from "~/lib/editableEventTarget";
import { cn } from "~/lib/utils";
import type { TaskSelection } from "./TaskCardSurface";
import { TaskQuickAddHandOff } from "./TaskHandOff";
import { TaskListBulkBar, type TaskBulkMenu } from "./TaskListBulkBar";
import { TaskListItem } from "./TaskListItem";
import { TaskFieldGlyph, TaskListToolbar } from "./TaskListToolbar";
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
  TASK_FIELDS,
  taskFieldOptions,
  type TaskGroup,
  taskGroupEntries,
  type TaskGrouping,
  type TaskListFilters,
  taskRowKey,
  withTaskLabel,
} from "./taskListView.logic";
import type { useTodoMutations } from "./useTodos";
import { useTaskProjects } from "./useTaskProjects";

/** Closed to-dos of a kind shown before "Show all", as in the plain list. */
const CLOSED_PREVIEW_COUNT = 2;
const GROUPING_STORAGE_KEY = "synara:tasks-list-view:grouping:v1";
const GroupingFieldSchema = Schema.Literals([...TASK_FIELDS.map((field) => field.value), "none"]);
const TaskGroupingSchema = Schema.Struct({
  groupBy: GroupingFieldSchema,
  thenBy: GroupingFieldSchema,
});
const DEFAULT_GROUPING: TaskGrouping = { groupBy: "status", thenBy: "none" };

function GroupHeader({ group, level = 1 }: { group: TaskGroup; level?: 1 | 2 }) {
  const Heading = level === 1 ? "h2" : "h3";
  return (
    <Heading
      className={cn(
        "flex items-center gap-2 px-3 text-ui-sm",
        level === 1 ? "pt-4 pb-1 font-medium" : "pt-2 pb-0.5",
        group.subgroups ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <TaskFieldGlyph icon={group.icon} />
      <span className="min-w-0 truncate">{group.label}</span>
      <CountBadge count={group.rows.length} />
    </Heading>
  );
}

const MENU_BY_KEY = { s: "status", p: "priority", l: "labels", d: "due" } as const satisfies Record<
  string,
  TaskBulkMenu
>;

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
  const [grouping, setGrouping] = useLocalStorage(
    GROUPING_STORAGE_KEY,
    DEFAULT_GROUPING,
    TaskGroupingSchema,
  );
  const [filters, setFilters] = useState<TaskListFilters>(NO_TASK_FILTERS);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<TodoId>>(() => new Set());
  const [active, setActive] = useState<{ id: TodoId; key: string } | null>(null);
  // The cursor ring shows only while the keyboard drives it; a click moves it quietly.
  const [cursorFromKeyboard, setCursorFromKeyboard] = useState(false);
  const [openMenu, setOpenMenu] = useState<TaskBulkMenu | null>(null);
  const [expandedClosed, setExpandedClosed] = useState<ReadonlySet<string>>(() => new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const handOffRef = useRef<(() => void) | null>(null);

  const fieldContext = useMemo(
    () => ({ now, projectNameById, translate: t }),
    [now, projectNameById, t],
  );
  const { open, closed } = useMemo(
    () => groupTaskRows(filterTaskRows(rows, filters, fieldContext), grouping, fieldContext),
    [fieldContext, filters, grouping, rows],
  );
  // Filtering by a closed status asks to see those, so they come unabridged.
  const showsAllClosed = filters.status !== undefined && !filters.status.exclude;
  const shownClosed = closed.map((group) => ({
    ...group,
    shownRows:
      showsAllClosed || expandedClosed.has(group.key)
        ? group.rows
        : group.rows.slice(0, CLOSED_PREVIEW_COUNT),
  }));
  const entries = taskGroupEntries([
    ...open,
    ...shownClosed.map((group) => ({ ...group, rows: group.shownRows })),
  ]);
  // Each to-do once, however many label groups it is in.
  const visibleRows = [...new Map(entries.map(({ row }) => [row.todo.id, row])).values()];
  // Only rows in view count: a filter hides a selected row from bulk edits too.
  const checkedRows = visibleRows.filter((row) => checkedIds.has(row.todo.id));
  // An edit can move the active row to another group: the cursor stays on that to-do.
  const activeEntry =
    entries.find((entry) => entry.key === active?.key) ??
    entries.find((entry) => entry.row.todo.id === active?.id) ??
    null;
  const activeRow = activeEntry?.row ?? null;
  const activeKey = activeEntry?.key ?? null;
  // What the bar and its keys act on: the selection, else the row under the cursor.
  const targets = checkedRows.length > 0 ? checkedRows : activeRow ? [activeRow] : [];
  const completes = bulkCompletion(targets);
  const sharedLabels = (targets[0]?.todo.labels ?? []).filter((label) =>
    targets.every((row) => row.todo.labels.includes(label)),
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
      const nextKey = moveTaskCursor(
        entries.map((entry) => entry.key),
        activeKey,
        step,
      );
      const next = entries.find((entry) => entry.key === nextKey);
      if (!next) return;
      setActive({ id: next.row.todo.id, key: next.key });
      setCursorFromKeyboard(true);
      // An open card follows the cursor, so J/K pages through the to-dos.
      if (selection.selectedTodoId !== null) selection.select(next.row.todo.id);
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
      case "s":
      case "p":
      case "l":
      case "d":
        if (targets.length === 0) return;
        setOpenMenu(MENU_BY_KEY[event.key]);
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
    if (!activeKey || !cursorFromKeyboard) return;
    listRef.current
      ?.querySelector(`[data-row-key="${CSS.escape(activeKey)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeKey, cursorFromKeyboard]);

  const selecting = checkedRows.length > 0;
  const renderRow = (group: TaskGroup, row: TaskRowModel) => {
    const key = taskRowKey(group, row);
    const { id } = row.todo;
    return (
      <TaskListItem
        key={key}
        row={row}
        selected={id === selection.selectedTodoId}
        onSelect={() => {
          setActive({ id, key });
          setCursorFromKeyboard(false);
          selection.select(id);
        }}
        now={now}
        onUpdate={(input) => mutations.updateTodo(input)}
        onDelete={() => selection.removeTask(id)}
        list={{
          rowKey: key,
          checked: checkedIds.has(id),
          onToggleChecked: () => {
            setActive({ id, key });
            toggleChecked(id);
          },
          selecting,
          active: cursorFromKeyboard && key === activeKey,
          projectNameById,
          projectOptions,
        }}
      />
    );
  };
  const renderRows = (group: TaskGroup, groupRows = group.rows) => (
    <div role="list" aria-label={group.label || t("chat:tasks")} className="flex flex-col gap-0.5">
      {groupRows.map((row) => renderRow(group, row))}
    </div>
  );

  const newTaskDefaults = newTaskDefaultsForFilters(filters, now);
  const filtersHideEverything = rows.length > 0 && visibleRows.length === 0;
  return (
    <div ref={listRef} className="@container/tasks flex flex-col gap-1">
      <TaskListToolbar
        filters={filters}
        onFiltersChange={setFilters}
        grouping={grouping}
        onGroupingChange={setGrouping}
        optionsOf={(field) => taskFieldOptions(rows, field, fieldContext)}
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

      {open.map((group) => (
        <section
          key={group.key}
          aria-label={group.label || t("chat:tasks")}
          className="flex flex-col gap-0.5"
        >
          {grouping.groupBy === "none" ? null : <GroupHeader group={group} />}
          {group.subgroups
            ? group.subgroups.map((subgroup) => (
                <div key={subgroup.key} className="flex flex-col gap-0.5">
                  <GroupHeader group={subgroup} level={2} />
                  {renderRows(subgroup)}
                </div>
              ))
            : renderRows(group)}
        </section>
      ))}

      {shownClosed.map((group) => (
        <section
          key={group.key}
          aria-label={group.label}
          className="flex flex-col gap-0.5 opacity-80"
        >
          <GroupHeader group={group} />
          {renderRows(group, group.shownRows)}
          {group.rows.length > CLOSED_PREVIEW_COUNT && !showsAllClosed ? (
            <button
              type="button"
              aria-expanded={expandedClosed.has(group.key)}
              onClick={() =>
                setExpandedClosed((current) => {
                  const next = new Set(current);
                  if (!next.delete(group.key)) next.add(group.key);
                  return next;
                })
              }
              className="self-start px-3 py-1.5 text-ui-sm text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
            >
              {expandedClosed.has(group.key)
                ? t("workspace:timeline_showLess")
                : t("common:task_showAllClosed", {
                    status: group.label,
                    count: group.rows.length,
                  })}
            </button>
          ) : null}
        </section>
      ))}

      {selecting || (openMenu !== null && targets.length > 0) ? (
        <div className="pointer-events-none sticky bottom-4 z-10 mt-4 flex justify-center">
          <div className="pointer-events-auto">
            <TaskListBulkBar
              count={targets.length}
              completes={completes}
              status={sharedValue(targets, (row) => todoStatus(row.todo))}
              priority={sharedValue(targets, (row) => row.todo.priority)}
              labels={sharedLabels}
              projectId={sharedValue(targets, (row) => row.todo.projectId)}
              dueDate={sharedValue(targets, (row) => row.todo.dueDate)}
              projectOptions={projectOptions}
              now={now}
              openMenu={openMenu}
              onOpenMenuChange={setOpenMenu}
              onToggleDone={toggleDone}
              onStatusChange={(status) =>
                updateTargets((row) => (todoStatus(row.todo) === status ? null : { status }))
              }
              onLabelToggle={(label, on) =>
                updateTargets((row) => {
                  const labels = withTaskLabel(row.todo.labels, label, on);
                  return labels ? { labels } : null;
                })
              }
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
