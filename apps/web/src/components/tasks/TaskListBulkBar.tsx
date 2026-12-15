// FILE: TaskListBulkBar.tsx
// Purpose: The Tasks list view's (Beta) floating bar for the selected to-dos: how many, then
//          Done, Status, Priority, Labels, Project and Due (the card's own pickers) and Clear.
//          A picker shows the value only when every selected to-do shares it. Below `sm` the
//          actions are icons only (their names stay as accessible labels).
// Layer: Tasks UI component
// Exports: TaskListBulkBar, TaskBulkMenu

import type { ProjectId, TodoDueDate, TodoPriority, TodoStatus } from "@synara/contracts";

import { IconButton } from "~/components/ui/icon-button";
import { Kbd } from "~/components/ui/kbd";
import { useTranslation } from "~/i18n";
import { CalendarIcon, CheckIcon, FolderIcon, TagIcon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { GLASS_RAISED_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import { RAISED_SURFACE_CHROME_CLASS_NAME } from "../chat/composerPickerStyles";
import { TaskPillButton } from "./TaskCardPrimitives";
import { TaskPriorityGlyph, TodoStatusGlyph } from "./TaskGlyphs";
import {
  TaskDueMenu,
  TaskLabelMenu,
  TaskPriorityMenu,
  TaskProjectMenu,
  TaskStatusMenu,
} from "./TaskPropertyMenus";

/** The bar's pickers the keyboard can open (S, P, L, D). */
export type TaskBulkMenu = "status" | "priority" | "labels" | "due";

const PILL_ICON_CLASS = "size-3.5 shrink-0 opacity-70";
const KEY_HINT_CLASS = "hidden h-4 min-w-4 px-1 text-ui-xs sm:inline-flex";
/** An action's name: shown from `sm` up, and its accessible label at every width. */
const ACTION_LABEL_CLASS = "hidden sm:inline";

export function TaskListBulkBar({
  count,
  completes,
  status,
  priority,
  labels,
  projectId,
  dueDate,
  projectOptions,
  now,
  openMenu,
  onOpenMenuChange,
  onToggleDone,
  onStatusChange,
  onPriorityChange,
  onLabelToggle,
  onProjectChange,
  onDueChange,
  onClear,
}: {
  count: number;
  /** Done marks them done; false when all are done already and it reopens them. */
  completes: boolean;
  /** Shared values, or null when the selection is mixed. */
  status: TodoStatus | null;
  priority: TodoPriority | null;
  /** The labels every selected to-do has. */
  labels: readonly string[];
  projectId: ProjectId | null;
  dueDate: TodoDueDate | null;
  projectOptions: ReadonlyArray<{ id: ProjectId; name: string }>;
  now: Date;
  openMenu: TaskBulkMenu | null;
  onOpenMenuChange: (menu: TaskBulkMenu | null) => void;
  onToggleDone: () => void;
  onStatusChange: (status: TodoStatus) => void;
  onPriorityChange: (priority: TodoPriority) => void;
  onLabelToggle: (label: string, on: boolean) => void;
  onProjectChange: (projectId: ProjectId | null) => void;
  onDueChange: (dueDate: TodoDueDate | null) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="toolbar"
      aria-label={t("common:task_bulkActions")}
      className={cn(
        `${GLASS_RAISED_SURFACE_CLASS_NAME} flex items-center gap-1 rounded-full bg-popover py-1.5 ps-3.5 pe-1.5`,
        RAISED_SURFACE_CHROME_CLASS_NAME,
      )}
    >
      <span className="me-1 text-ui-sm text-foreground tabular-nums">
        {t("common:task_selectedCount", { count })}
      </span>
      <TaskPillButton
        onClick={onToggleDone}
        aria-label={completes ? t("common:markAsDone") : t("common:markAsNotDone")}
      >
        <CheckIcon aria-hidden className={PILL_ICON_CLASS} />
        <span className={ACTION_LABEL_CLASS}>
          {completes ? t("common:markAsDone") : t("common:markAsNotDone")}
        </span>
        <Kbd className={KEY_HINT_CLASS}>E</Kbd>
      </TaskPillButton>
      <TaskStatusMenu
        status={status}
        onChange={onStatusChange}
        open={openMenu === "status"}
        onOpenChange={(open) => onOpenMenuChange(open ? "status" : null)}
        trigger={<TaskPillButton aria-label={t("chat:detail_status")} />}
      >
        <TodoStatusGlyph status={status ?? "todo"} className="size-3.5" />
        <span className={ACTION_LABEL_CLASS}>{t("chat:detail_status")}</span>
        <Kbd className={KEY_HINT_CLASS}>S</Kbd>
      </TaskStatusMenu>
      <TaskPriorityMenu
        priority={priority}
        onChange={onPriorityChange}
        open={openMenu === "priority"}
        onOpenChange={(open) => onOpenMenuChange(open ? "priority" : null)}
        trigger={<TaskPillButton aria-label={t("workspace:priority")} />}
      >
        <TaskPriorityGlyph priority={priority ?? "none"} />
        <span className={ACTION_LABEL_CLASS}>{t("workspace:priority")}</span>
        <Kbd className={KEY_HINT_CLASS}>P</Kbd>
      </TaskPriorityMenu>
      <TaskLabelMenu
        labels={labels}
        onToggle={onLabelToggle}
        open={openMenu === "labels"}
        onOpenChange={(open) => onOpenMenuChange(open ? "labels" : null)}
        trigger={<TaskPillButton aria-label={t("git:labels")} />}
      >
        <TagIcon aria-hidden className={PILL_ICON_CLASS} />
        <span className={ACTION_LABEL_CLASS}>{t("git:labels")}</span>
        <Kbd className={KEY_HINT_CLASS}>L</Kbd>
      </TaskLabelMenu>
      <TaskProjectMenu
        projectId={projectId}
        projectOptions={projectOptions}
        onChange={onProjectChange}
        trigger={<TaskPillButton aria-label={t("chat:detail_project")} />}
      >
        <FolderIcon aria-hidden className={PILL_ICON_CLASS} />
        <span className={ACTION_LABEL_CLASS}>{t("chat:detail_project")}</span>
      </TaskProjectMenu>
      <TaskDueMenu
        dueDate={dueDate}
        now={now}
        onChange={onDueChange}
        open={openMenu === "due"}
        onOpenChange={(open) => onOpenMenuChange(open ? "due" : null)}
        trigger={<TaskPillButton aria-label={t("common:dueDay")} />}
      >
        <CalendarIcon aria-hidden className={PILL_ICON_CLASS} />
        <span className={ACTION_LABEL_CLASS}>{t("common:dueDay")}</span>
        <Kbd className={KEY_HINT_CLASS}>D</Kbd>
      </TaskDueMenu>
      <IconButton label={t("common:task_clearSelection")} shape="capsule" onClick={onClear}>
        <XIcon className="size-3.5" />
      </IconButton>
    </div>
  );
}
