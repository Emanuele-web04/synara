// FILE: TaskCardProperties.tsx
// Purpose: The task card's row of property pills — due day, project, priority, and with the
//          list view (Beta) on also status and labels — each one
//          opening the same picker the rest of Tasks uses. A property that is set shows its
//          value; an unset one is just its icon, so an empty to-do stays quiet. The list
//          view (Beta) puts the same pills at the end of each row: there an unset one shows
//          only on hover or focus, and priority is its glyph alone.
// Layer: Tasks UI component
// Exports: TaskCardProperties

import type { ProjectId, Todo, TodoUpdateInput } from "@synara/contracts";
import { todoStatus } from "@synara/shared/todo";

import { CalendarIcon, FolderIcon, TagIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { TaskPillButton } from "./TaskCardPrimitives";
import { TaskLabelDot, TaskPriorityGlyph, TodoStatusGlyph } from "./TaskGlyphs";
import {
  TaskDueMenu,
  TaskLabelMenu,
  TaskPriorityMenu,
  TaskProjectMenu,
  TaskStatusMenu,
} from "./TaskPropertyMenus";
import { withTaskLabel } from "./taskListView.logic";
import { formatDueLabel, todoPriorityLabel, todoStatusLabel } from "./tasks.logic";
import { useTranslation } from "~/i18n";

const PILL_ICON_CLASS = "size-3.5 shrink-0 opacity-70";
/** An unset property: a round icon-only pill. */
const EMPTY_PILL_CLASS = "w-7 px-0 sm:w-6";
/** In a list row an unset pill waits for hover or focus; in a narrow list only the card has it. */
const ROW_EMPTY_PILL_CLASS =
  "@max-xl/tasks:hidden opacity-0 group-hover/task-row:opacity-100 group-focus-within/task-row:opacity-100 data-[popup-open]:opacity-100 pointer-coarse:opacity-100";

/** Labels a row names before the rest become "+2". */
const ROW_LABEL_LIMIT = 2;

/** The to-do's labels on one pill: each with its dot, or just the tag icon without any. */
function LabelPill({
  todo,
  inRow,
  emptyPillClass,
  onUpdate,
}: {
  todo: Todo;
  inRow: boolean;
  emptyPillClass: string;
  onUpdate: (input: TodoUpdateInput) => void;
}) {
  const { t } = useTranslation();
  const { labels } = todo;
  const shown = inRow ? labels.slice(0, ROW_LABEL_LIMIT) : labels;
  const names = labels.join(", ");
  return (
    <TaskLabelMenu
      labels={labels}
      onToggle={(label, on) => {
        const next = withTaskLabel(labels, label, on);
        if (next) onUpdate({ id: todo.id, labels: next });
      }}
      trigger={
        <TaskPillButton
          aria-label={
            names ? t("common:task_labelsValue", { labels: names }) : t("common:task_setLabels")
          }
          title={names || t("git:labels")}
          className={cn(
            labels.length === 0 && emptyPillClass,
            "min-w-0 gap-2",
            // The card lists every label, on as many lines as that takes.
            !inRow &&
              labels.length > 0 &&
              "h-auto min-h-7 max-w-full flex-wrap sm:h-auto sm:min-h-6",
          )}
        />
      }
    >
      {labels.length === 0 ? <TagIcon aria-hidden className={PILL_ICON_CLASS} /> : null}
      {shown.map((label) => (
        <span key={label} className="flex min-w-0 items-center gap-1.5">
          <TaskLabelDot name={label} />
          <span className={cn("truncate", inRow ? "max-w-24" : "max-w-40")}>{label}</span>
        </span>
      ))}
      {labels.length > shown.length ? (
        <span className="tabular-nums">+{labels.length - shown.length}</span>
      ) : null}
    </TaskLabelMenu>
  );
}

export function TaskCardProperties({
  todo,
  projectNameById,
  projectOptions,
  now,
  onUpdate,
  variant = "card",
  statusAndLabels = false,
}: {
  todo: Todo;
  projectNameById: ReadonlyMap<string, string>;
  projectOptions: ReadonlyArray<{ id: ProjectId; name: string }>;
  now: Date;
  onUpdate: (input: TodoUpdateInput) => void;
  variant?: "card" | "row";
  /** The list view (Beta) is on. A row's status is its circle, so there it adds labels only. */
  statusAndLabels?: boolean;
}) {
  const { t, formatLocale } = useTranslation();

  const due = todo.dueDate ? formatDueLabel(todo.dueDate, now, t, formatLocale) : null;
  const projectName = todo.projectId ? (projectNameById.get(todo.projectId) ?? null) : null;
  const inRow = variant === "row";
  const emptyPillClass = cn(EMPTY_PILL_CLASS, inRow && ROW_EMPTY_PILL_CLASS);
  const hasValue =
    due !== null || projectName !== null || todo.priority !== "none" || todo.labels.length > 0;
  const status = todoStatus(todo);
  // A finished to-do in the list is not late any more.
  const isLate = due?.overdue && !(inRow && todo.completedAt !== null);

  return (
    <div
      className={
        inRow
          ? cn(
              "flex min-w-0 items-center gap-1",
              // On a phone, pills that don't fit one line take another.
              "@max-xl/tasks:flex-wrap",
              hasValue && "@max-xl/tasks:-ms-1.5 @max-xl/tasks:pb-2",
            )
          : "flex flex-wrap gap-1.5"
      }
    >
      {statusAndLabels && !inRow ? (
        <TaskStatusMenu
          status={status}
          onChange={(next) => onUpdate({ id: todo.id, status: next })}
          trigger={
            <TaskPillButton
              aria-label={t("common:task_statusValue", { status: todoStatusLabel(status, t) })}
            />
          }
        >
          <TodoStatusGlyph status={status} className="size-3.5" />
          {todoStatusLabel(status, t)}
        </TaskStatusMenu>
      ) : null}
      {statusAndLabels && inRow ? (
        <LabelPill todo={todo} inRow emptyPillClass={emptyPillClass} onUpdate={onUpdate} />
      ) : null}
      <TaskDueMenu
        dueDate={todo.dueDate}
        now={now}
        onChange={(dueDate) => onUpdate({ id: todo.id, dueDate })}
        trigger={
          <TaskPillButton
            aria-label={due ? t("common:due", { value0: due.label }) : t("common:setADueDay")}
            title={due ? undefined : t("common:dueDay")}
            className={cn(
              !due && emptyPillClass,
              isLate && "text-status-failure hover:text-status-failure",
            )}
          />
        }
      >
        <CalendarIcon aria-hidden className={PILL_ICON_CLASS} />
        {due?.label}
      </TaskDueMenu>
      <TaskProjectMenu
        projectId={todo.projectId}
        projectOptions={projectOptions}
        onChange={(projectId) => onUpdate({ id: todo.id, projectId })}
        trigger={
          <TaskPillButton
            aria-label={
              projectName ? t("git:project", { value0: projectName }) : t("common:setAProject")
            }
            title={projectName ? undefined : t("chat:detail_project")}
            className={cn(!projectName && emptyPillClass)}
          />
        }
      >
        <FolderIcon aria-hidden className={PILL_ICON_CLASS} />
        {projectName ? (
          <span className={cn("truncate", inRow ? "max-w-28" : "max-w-40")}>{projectName}</span>
        ) : null}
      </TaskProjectMenu>
      <TaskPriorityMenu
        priority={todo.priority}
        onChange={(priority) => onUpdate({ id: todo.id, priority })}
        trigger={
          <TaskPillButton
            aria-label={t("common:priority", { value0: todoPriorityLabel(todo.priority, t) })}
            title={
              todo.priority === "none"
                ? t("workspace:priority")
                : inRow
                  ? todoPriorityLabel(todo.priority, t)
                  : undefined
            }
            // A row shows a set priority as its glyph alone, in the same round pill.
            className={cn(todo.priority === "none" ? emptyPillClass : inRow && EMPTY_PILL_CLASS)}
          />
        }
      >
        <TaskPriorityGlyph priority={todo.priority} />
        {todo.priority === "none" || inRow ? null : todoPriorityLabel(todo.priority, t)}
      </TaskPriorityMenu>
      {statusAndLabels && !inRow ? (
        <LabelPill todo={todo} inRow={false} emptyPillClass={emptyPillClass} onUpdate={onUpdate} />
      ) : null}
    </div>
  );
}
