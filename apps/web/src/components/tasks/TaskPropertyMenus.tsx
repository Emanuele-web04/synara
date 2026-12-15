// FILE: TaskPropertyMenus.tsx
// Purpose: The to-do property pickers (priority, project, due date) shared by the task
//          card and the list view's bulk bar — each surface supplies its own trigger chrome.
//          Priority and due can be opened from outside (the list's P and D keys).
// Layer: Tasks UI component
// Exports: TaskPriorityMenu, TaskProjectMenu, TaskDueMenu

import type { ProjectId, TodoDueDate, TodoPriority } from "@synara/contracts";
import type { ReactElement, ReactNode } from "react";

import { ProjectMenuPicker } from "~/components/ProjectMenuPicker";
import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { Menu, MenuItem, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "~/components/ui/menu";
import { TaskPriorityGlyph } from "./TaskGlyphs";
import { DUE_PRESET_OPTIONS, resolveDuePreset, TODO_PRIORITY_OPTIONS } from "./tasks.logic";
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
