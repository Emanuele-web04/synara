// FILE: TaskListItem.tsx
// Purpose: One row of the floating Tasks list: the status circle (tap to finish), the title,
//          one quiet word for its due day or what its agent is doing, and the agent's mark.
//          Clicking the row opens the task card; right-click has the rest (rename, open or
//          unlink the chat, delegate, delete). In the list view (Beta) the circle is the
//          to-do's own status and opens its picker, and the row also carries a select box (or
//          ⌘/Ctrl/Shift-click), the keyboard cursor, the agent's state as a pill and the card's
//          property pills (labels, due day, project, priority), each its picker.
// Layer: Tasks UI component
// Exports: TaskListItem, TaskListRowState

import type { ProjectId, TodoUpdateInput } from "@synara/contracts";
import { todoStatus } from "@synara/shared/todo";
import { formatModelDisplayName } from "@synara/shared/model";
import type { MouseEvent } from "react";

import { ProviderIcon } from "~/components/ProviderIcon";
import { Checkbox } from "~/components/ui/checkbox";
import { cn } from "~/lib/utils";
import { readNativeApi } from "../../nativeApi";
import { SIDEBAR_ROW_ACTIVE_CLASS_NAME } from "../../sidebarRowStyles";
import { ELEVATED_HOVER_SURFACE_CLASS_NAME } from "../../surfaceStyles";
import { TASK_META_TONE_CLASS } from "./TaskCardPrimitives";
import { TaskCardProperties } from "./TaskCardProperties";
import { TaskPriorityGlyph, TaskStatusChip, TaskStatusGlyph, TodoStatusGlyph } from "./TaskGlyphs";
import { TaskStatusMenu } from "./TaskPropertyMenus";
import { TaskRowTitle, useTaskRename } from "./TaskRowTitle";
import { buildTaskRowContextMenu } from "./taskRowContextMenu";
import {
  describeTaskMeta,
  taskStatusPresentation,
  formatDueLabel,
  type TaskRowModel,
  todoStatusLabel,
  unlinkChatInput,
} from "./tasks.logic";
import { useTaskCanUnlink } from "./taskDelegationState";
import { useOpenChat } from "./useOpenChat";
import { useTranslation } from "~/i18n";

/** A row's part in the list view (Beta): multi-select, the j/k cursor and its property pills. */
export interface TaskListRowState {
  /** This row's place in the list: a to-do with two labels is in both label groups. */
  readonly rowKey: string;
  readonly checked: boolean;
  readonly onToggleChecked: () => void;
  /** Shows the select box even off hover, once any row is selected. */
  readonly selecting: boolean;
  /** The keyboard cursor is on this row. */
  readonly active: boolean;
  readonly projectNameById: ReadonlyMap<string, string>;
  readonly projectOptions: ReadonlyArray<{ id: ProjectId; name: string }>;
}

const STATUS_BUTTON_CLASS =
  "flex shrink-0 rounded-full outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** Keeps a click on a row's pill, or in the menu it opens, from also opening the card. */
const stopRowEvent = (event: MouseEvent) => event.stopPropagation();

export function TaskListItem({
  row,
  selected,
  onSelect,
  now,
  onUpdate,
  onDelete,
  list,
}: {
  row: TaskRowModel;
  selected: boolean;
  /** Opens the card, which also holds the hand-off form. */
  onSelect: () => void;
  now: Date;
  onUpdate: (input: TodoUpdateInput) => void;
  onDelete: () => void;
  list?: TaskListRowState | undefined;
}) {
  const { t, formatLocale } = useTranslation();

  const { todo, status, thread } = row;
  const openChat = useOpenChat(todo.threadId);
  const rename = useTaskRename(todo, onUpdate);
  const isDone = status.kind === "done";
  const canUnlink = useTaskCanUnlink(todo, status.kind, now);
  // Linked to a chat that still exists, even before its summary loads ("Starting").
  const isDelegated = todo.threadId !== null && !status.chatMissing;
  const meta = describeTaskMeta(
    status,
    todo.dueDate ? formatDueLabel(todo.dueDate, now, t, formatLocale) : null,
    t,
  );
  const agent = thread && !isDone ? thread.modelSelection : null;
  // Only the priorities worth a mark; the card, and the list view's pill, show every level.
  const flagsPriority =
    !list && !isDone && (todo.priority === "urgent" || todo.priority === "high");
  // The list view shows what the agent does as a pill, and its due pill says the due day.
  const metaAs: "word" | "chip" | null = !list
    ? "word"
    : status.kind !== "todo"
      ? "chip"
      : status.chatMissing
        ? "word"
        : null;

  const toggleDone = (event: MouseEvent) => {
    event.stopPropagation();
    onUpdate({ id: todo.id, completed: !isDone });
  };

  const handleContextMenu = (event: MouseEvent) => {
    const api = readNativeApi();
    if (!api) return;
    event.preventDefault();
    onSelect();
    void (async () => {
      const clicked = await api.contextMenu.show(
        buildTaskRowContextMenu(
          {
            isDelegated,
            isDone,
            hasLink: todo.threadId !== null,
            canUnlink,
          },
          t,
        ),
        { x: event.clientX, y: event.clientY },
      );
      if (clicked === "rename") rename.startEditing();
      else if (clicked === "open-chat") openChat();
      else if (clicked === "unlink-chat") onUpdate(unlinkChatInput(todo));
      else if (clicked === "delegate") onSelect();
      else if (clicked === "toggle-done") onUpdate({ id: todo.id, completed: !isDone });
      else if (clicked === "delete") onDelete();
    })();
  };

  return (
    // Mouse convenience: the whole row opens the card. Keyboard users reach the same through
    // the title button, which is the row's accessible control.
    <div
      role="listitem"
      aria-current={selected ? "true" : undefined}
      data-todo-id={todo.id}
      data-row-key={list?.rowKey}
      onClick={(event) => {
        if (list && (event.metaKey || event.ctrlKey || event.shiftKey)) list.onToggleChecked();
        else onSelect();
      }}
      onContextMenu={handleContextMenu}
      className={cn(
        "group/task-row flex min-h-10.5 cursor-default items-center gap-3 rounded-xl px-3 transition-colors",
        selected ? SIDEBAR_ROW_ACTIVE_CLASS_NAME : ELEVATED_HOVER_SURFACE_CLASS_NAME,
        list?.checked && !selected && "bg-[var(--color-background-elevated-secondary)]",
        list?.active && "ring-1 ring-[color:var(--color-border-focus)] ring-inset",
      )}
    >
      {list ? (
        <Checkbox
          checked={list.checked}
          onCheckedChange={list.onToggleChecked}
          // Its own click: the row's click opens the card.
          onClick={(event) => event.stopPropagation()}
          aria-label={t("common:task_selectTask", { title: todo.title })}
          className={cn(
            "transition-opacity",
            !list.checked &&
              !list.selecting &&
              "opacity-0 group-hover/task-row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
          )}
        />
      ) : null}
      {list ? (
        // Its own clicks, like the pills below.
        <span onClick={stopRowEvent} onContextMenu={stopRowEvent} className="flex shrink-0">
          <TaskStatusMenu
            status={todoStatus(todo)}
            onChange={(next) => onUpdate({ id: todo.id, status: next })}
            trigger={
              <button
                type="button"
                aria-label={t("common:task_statusOf", {
                  title: todo.title,
                  status: todoStatusLabel(todoStatus(todo), t),
                })}
                className={STATUS_BUTTON_CLASS}
              />
            }
          >
            <TodoStatusGlyph status={todoStatus(todo)} className="size-4.5" />
          </TaskStatusMenu>
        </span>
      ) : (
        <button
          type="button"
          onClick={toggleDone}
          aria-label={t("common:symbol11", {
            value0: isDone ? t("common:markAsNotDone") : t("common:markAsDone"),
            value1: todo.title,
            value2: taskStatusPresentation(status, t).label,
          })}
          className={STATUS_BUTTON_CLASS}
        >
          <TaskStatusGlyph kind={status.kind} className="size-4.5" />
        </button>
      )}

      {/* In a narrow list the pills take their own line, so they never squeeze the title. */}
      <div className="flex min-w-0 flex-1 items-center gap-3 @max-xl/tasks:flex-col @max-xl/tasks:items-stretch @max-xl/tasks:gap-0">
        <div className="flex min-w-0 flex-1 items-baseline gap-2.5 py-2.5">
          <TaskRowTitle title={todo.title} isDone={isDone} rename={rename} />
          {meta && metaAs === "chip" ? (
            <span className="shrink-0 self-center">
              <TaskStatusChip kind={status.kind} label={meta.text} />
            </span>
          ) : null}
          {meta && metaAs === "word" ? (
            <span
              className={cn(
                "max-w-56 shrink-0 truncate text-ui-sm",
                TASK_META_TONE_CLASS[meta.tone],
                meta.live && "shimmer",
              )}
            >
              {meta.text}
            </span>
          ) : null}
        </div>

        {list ? (
          // Its own clicks: the row's click opens the card, and the pill's menu is a portal
          // whose clicks still bubble here through React.
          <div
            onClick={stopRowEvent}
            onContextMenu={stopRowEvent}
            className="flex min-w-0 shrink-0"
          >
            <TaskCardProperties
              variant="row"
              statusAndLabels
              todo={todo}
              projectNameById={list.projectNameById}
              projectOptions={list.projectOptions}
              now={now}
              onUpdate={onUpdate}
            />
          </div>
        ) : null}
      </div>
      {flagsPriority ? <TaskPriorityGlyph priority={todo.priority} /> : null}
      {agent ? (
        <span title={formatModelDisplayName(agent.model) ?? agent.model} className="flex shrink-0">
          <ProviderIcon provider={agent.provider} className="size-3.5 opacity-80" />
        </span>
      ) : null}
    </div>
  );
}
