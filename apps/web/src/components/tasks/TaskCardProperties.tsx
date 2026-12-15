// FILE: TaskCardProperties.tsx
// Purpose: The task card's row of property pills — due day, project, priority — each one
//          opening the same picker the rest of Tasks uses. A property that is set shows its
//          value; an unset one is just its icon, so an empty to-do stays quiet. The list
//          view (Beta) puts the same pills at the end of each row: there an unset one shows
//          only on hover or focus, and priority is its glyph alone.
// Layer: Tasks UI component
// Exports: TaskCardProperties

import type { ProjectId, Todo, TodoUpdateInput } from "@synara/contracts";

import { CalendarIcon, FolderIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { TaskPillButton } from "./TaskCardPrimitives";
import { TaskPriorityGlyph } from "./TaskGlyphs";
import { TaskDueMenu, TaskPriorityMenu, TaskProjectMenu } from "./TaskPropertyMenus";
import { formatDueLabel, todoPriorityLabel } from "./tasks.logic";
import { useTranslation } from "~/i18n";

const PILL_ICON_CLASS = "size-3.5 shrink-0 opacity-70";
/** An unset property: a round icon-only pill. */
const EMPTY_PILL_CLASS = "w-7 px-0 sm:w-6";
/** In a list row an unset pill waits for hover or focus; in a narrow list only the card has it. */
const ROW_EMPTY_PILL_CLASS =
  "@max-xl/tasks:hidden opacity-0 group-hover/task-row:opacity-100 group-focus-within/task-row:opacity-100 data-[popup-open]:opacity-100 pointer-coarse:opacity-100";

export function TaskCardProperties({
  todo,
  projectNameById,
  projectOptions,
  now,
  onUpdate,
  variant = "card",
}: {
  todo: Todo;
  projectNameById: ReadonlyMap<string, string>;
  projectOptions: ReadonlyArray<{ id: ProjectId; name: string }>;
  now: Date;
  onUpdate: (input: TodoUpdateInput) => void;
  variant?: "card" | "row";
}) {
  const { t, formatLocale } = useTranslation();

  const due = todo.dueDate ? formatDueLabel(todo.dueDate, now, t, formatLocale) : null;
  const projectName = todo.projectId ? (projectNameById.get(todo.projectId) ?? null) : null;
  const inRow = variant === "row";
  const emptyPillClass = cn(EMPTY_PILL_CLASS, inRow && ROW_EMPTY_PILL_CLASS);
  const hasValue = due !== null || projectName !== null || todo.priority !== "none";
  // A finished to-do in the list is not late any more.
  const isLate = due?.overdue && !(inRow && todo.completedAt !== null);

  return (
    <div
      className={
        inRow
          ? cn(
              "flex min-w-0 items-center gap-1",
              hasValue && "@max-xl/tasks:-ms-1.5 @max-xl/tasks:pb-2",
            )
          : "flex flex-wrap gap-1.5"
      }
    >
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
    </div>
  );
}
