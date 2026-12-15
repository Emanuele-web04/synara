// FILE: TaskPropertyMenus.tsx
// Purpose: The to-do property pickers (status, labels, priority, project, due date) shared by
//          the task card and the list view's rows and bulk bar — each surface supplies its own
//          trigger chrome. All but project can be opened from outside (the list's keys).
// Layer: Tasks UI component
// Exports: TaskStatusMenu, TaskLabelMenu, TaskPriorityMenu, TaskProjectMenu, TaskDueMenu

import {
  type ProjectId,
  TODO_LABEL_MAX_LENGTH,
  TODO_LABELS_MAX_COUNT,
  type TodoDueDate,
  type TodoPriority,
  type TodoStatus,
} from "@synara/contracts";
import { type KeyboardEvent, type ReactElement, type ReactNode, useState } from "react";

import { ProjectMenuPicker } from "~/components/ProjectMenuPicker";
import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { PickerPanelShell } from "~/components/chat/PickerPanelShell";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "~/components/ui/menu";
import { TaskLabelDot, TaskPriorityGlyph, TodoStatusGlyph } from "./TaskGlyphs";
import { taskLabelNames } from "./taskListView.logic";
import {
  DUE_PRESET_OPTIONS,
  resolveDuePreset,
  TODO_PRIORITY_OPTIONS,
  TODO_STATUS_OPTIONS,
} from "./tasks.logic";
import { useTodoList } from "./useTodos";
import { useTranslation } from "~/i18n";

/** What every property picker takes besides its own value: the trigger it opens from. */
interface TaskPropertyMenuProps {
  trigger: ReactElement;
  /** What the trigger shows — the property's current value. */
  children: ReactNode;
  align?: "start" | "end" | undefined;
  /** Set to open the menu from outside its trigger, e.g. a keyboard shortcut. */
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}

function TaskPropertyMenu({
  trigger,
  triggerContent,
  align,
  open,
  onOpenChange,
  popupClassName,
  children,
}: {
  trigger: ReactElement;
  triggerContent: ReactNode;
  align: "start" | "end" | undefined;
  open: boolean | undefined;
  onOpenChange: ((open: boolean) => void) | undefined;
  popupClassName: string;
  children: ReactNode;
}) {
  return (
    <Menu
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange ? { onOpenChange: (next: boolean) => onOpenChange(next) } : {})}
    >
      <MenuTrigger render={trigger}>{triggerContent}</MenuTrigger>
      <ComposerPickerMenuPopup align={align ?? "start"} className={popupClassName}>
        {children}
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

export function TaskStatusMenu({
  status,
  onChange,
  trigger,
  children,
  align,
  open,
  onOpenChange,
}: TaskPropertyMenuProps & {
  /** Null when several to-dos with different statuses are edited together. */
  status: TodoStatus | null;
  onChange: (status: TodoStatus) => void;
}) {
  const { t } = useTranslation();
  return (
    <TaskPropertyMenu
      trigger={trigger}
      triggerContent={children}
      align={align}
      open={open}
      onOpenChange={onOpenChange}
      popupClassName="min-w-40"
    >
      <MenuRadioGroup value={status} onValueChange={(value) => onChange(value as TodoStatus)}>
        {TODO_STATUS_OPTIONS.map((option) => (
          <MenuRadioItem key={option.value} value={option.value} closeOnClick>
            <span className="flex items-center gap-2">
              <TodoStatusGlyph status={option.value} className="size-3.5" />
              {t(option.labelKey)}
            </span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </TaskPropertyMenu>
  );
}

/** Stays open while labels are ticked; typing finds a label or offers to create it. */
export function TaskLabelMenu({
  labels,
  onToggle,
  trigger,
  children,
  align,
  open,
  onOpenChange,
}: TaskPropertyMenuProps & {
  /** The ticked ones: on several to-dos, those every one of them has. */
  labels: readonly string[];
  onToggle: (label: string, on: boolean) => void;
}) {
  return (
    <TaskPropertyMenu
      trigger={trigger}
      triggerContent={children}
      align={align}
      open={open}
      onOpenChange={onOpenChange}
      popupClassName="min-w-56"
    >
      {/* Its own component: it mounts with the popup, so closing drops the search. */}
      <TaskLabelMenuList labels={labels} onToggle={onToggle} />
    </TaskPropertyMenu>
  );
}

function TaskLabelMenuList({
  labels,
  onToggle,
}: {
  labels: readonly string[];
  onToggle: (label: string, on: boolean) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  // The cached list only; the page that opened this menu keeps it live.
  const { todos } = useTodoList(false);
  const name = query.trim().slice(0, TODO_LABEL_MAX_LENGTH).trim();
  const key = name.toLowerCase();
  const inUse = taskLabelNames([...todos, { labels }]);
  const matches = inUse.filter((label) => label.toLowerCase().includes(key));
  const exact = inUse.find((label) => label.toLowerCase() === key);
  const canCreate = name.length > 0 && exact === undefined;
  const isFull = labels.length >= TODO_LABELS_MAX_COUNT;
  const toggle = (label: string, on: boolean) => {
    onToggle(label, on);
    setQuery("");
  };
  // Enter in the search field picks without arrowing down first: the label with that name,
  // else the first match, else a new one.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || name.length === 0) return;
    if (event.currentTarget.querySelector("[data-highlighted]")) return;
    event.preventDefault();
    event.stopPropagation();
    const label = exact ?? matches[0] ?? name;
    const on = !labels.includes(label);
    if (!on || !isFull) toggle(label, on);
  };
  return (
    <div onKeyDownCapture={handleKeyDown}>
      <PickerPanelShell
        searchPlaceholder={t("common:task_findOrCreateLabel")}
        query={query}
        onQueryChange={setQuery}
        stopSearchKeyPropagation
        autoFocusSearch
        widthClassName="w-full"
        bleedParentPadding
        listMaxHeightClassName="max-h-64"
      >
        {matches.map((label) => {
          const checked = labels.includes(label);
          return (
            <MenuCheckboxItem
              key={label}
              checked={checked}
              disabled={isFull && !checked}
              onCheckedChange={(on) => toggle(label, on)}
            >
              <span className="flex min-w-0 items-center gap-2">
                <TaskLabelDot name={label} />
                <span className="min-w-0 truncate">{label}</span>
              </span>
            </MenuCheckboxItem>
          );
        })}
        {canCreate ? (
          <MenuItem closeOnClick={false} disabled={isFull} onClick={() => toggle(name, true)}>
            <span className="min-w-0 truncate">{t("common:task_createLabel", { name })}</span>
          </MenuItem>
        ) : null}
        {inUse.length === 0 && !canCreate ? (
          <p className="px-3 py-4 text-center text-ui-sm text-muted-foreground">
            {t("common:task_noLabelsYet")}
          </p>
        ) : null}
      </PickerPanelShell>
    </div>
  );
}

export function TaskPriorityMenu({
  priority,
  onChange,
  trigger,
  children,
  align,
  open,
  onOpenChange,
}: TaskPropertyMenuProps & {
  /** Null when several to-dos with different priorities are edited together. */
  priority: TodoPriority | null;
  onChange: (priority: TodoPriority) => void;
}) {
  const { t } = useTranslation();
  return (
    <TaskPropertyMenu
      trigger={trigger}
      triggerContent={children}
      align={align}
      open={open}
      onOpenChange={onOpenChange}
      popupClassName="min-w-40"
    >
      <MenuRadioGroup value={priority} onValueChange={(value) => onChange(value as TodoPriority)}>
        {TODO_PRIORITY_OPTIONS.map((option) => (
          <MenuRadioItem key={option.value} value={option.value} closeOnClick>
            <span className="flex items-center gap-2">
              <TaskPriorityGlyph priority={option.value} />
              {t(option.labelKey)}
            </span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </TaskPropertyMenu>
  );
}

export function TaskProjectMenu({
  projectId,
  projectOptions,
  onChange,
  trigger,
  children,
  align,
}: TaskPropertyMenuProps & {
  projectId: ProjectId | null;
  projectOptions: ReadonlyArray<{ id: ProjectId; name: string }>;
  onChange: (projectId: ProjectId | null) => void;
}) {
  const { t } = useTranslation();

  return (
    <ProjectMenuPicker
      projectOptions={projectOptions}
      selectedProjectId={projectId}
      onProjectIdChange={onChange}
      noneOption={{ label: t("workspace:kanban_noProject"), onSelect: () => onChange(null) }}
      closeOnSelect
      align={align ?? "start"}
      trigger={trigger}
    >
      {children}
    </ProjectMenuPicker>
  );
}

export function TaskDueMenu({
  dueDate,
  now,
  onChange,
  trigger,
  children,
  align,
  open,
  onOpenChange,
}: TaskPropertyMenuProps & {
  dueDate: TodoDueDate | null;
  now: Date;
  onChange: (dueDate: TodoDueDate | null) => void;
}) {
  const { t } = useTranslation();

  return (
    <TaskPropertyMenu
      trigger={trigger}
      triggerContent={children}
      align={align}
      open={open}
      onOpenChange={onOpenChange}
      popupClassName="min-w-36"
    >
      {DUE_PRESET_OPTIONS.map((option) => (
        <MenuItem key={option.value} onClick={() => onChange(resolveDuePreset(option.value, now))}>
          {t(option.labelKey)}
        </MenuItem>
      ))}
      {dueDate ? <MenuItem onClick={() => onChange(null)}>{t("common:noDueDate")}</MenuItem> : null}
    </TaskPropertyMenu>
  );
}
