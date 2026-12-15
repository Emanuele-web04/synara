// FILE: TaskListToolbar.tsx
// Purpose: The Tasks list view's (Beta) line above the list: a removable chip per active
//          filter, the Filter menu that adds one (project, priority, due day), and Group by.
// Layer: Tasks UI component
// Exports: TaskListToolbar

import type { ProjectId, TodoPriority } from "@synara/contracts";

import {
  ComposerPickerMenuPopup,
  ComposerPickerMenuSubPopup,
} from "~/components/chat/ComposerPickerMenuPopup";
import { IconButton } from "~/components/ui/icon-button";
import {
  Menu,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSub,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { useTranslation } from "~/i18n";
import { FilterIcon, LayersIcon, XIcon } from "~/lib/icons";
import { TaskPillButton } from "./TaskCardPrimitives";
import { TaskPriorityGlyph } from "./TaskGlyphs";
import { TODO_PRIORITY_OPTIONS, todoPriorityLabel } from "./tasks.logic";
import {
  TASK_DUE_BUCKET_OPTIONS,
  TASK_GROUP_BY_OPTIONS,
  type TaskDueBucket,
  type TaskGroupBy,
  type TaskListFilters,
  type TaskProjectFilter,
} from "./taskListView.logic";

const PILL_ICON_CLASS = "size-3.5 shrink-0 opacity-70";

export function TaskListToolbar({
  filters,
  onFiltersChange,
  groupBy,
  onGroupByChange,
  projectNameById,
  projectOptions,
}: {
  filters: TaskListFilters;
  onFiltersChange: (filters: TaskListFilters) => void;
  groupBy: TaskGroupBy;
  onGroupByChange: (groupBy: TaskGroupBy) => void;
  projectNameById: ReadonlyMap<string, string>;
  /** The projects worth offering: those some to-do belongs to. */
  projectOptions: ReadonlyArray<{ id: ProjectId; name: string }>;
}) {
  const { t } = useTranslation();
  const dueLabel = (due: TaskDueBucket) =>
    t(TASK_DUE_BUCKET_OPTIONS.find((option) => option.value === due)?.labelKey ?? "");
  const chips = [
    filters.project === null
      ? null
      : {
          key: "project",
          name: t("chat:detail_project"),
          value:
            filters.project === "none"
              ? t("workspace:kanban_noProject")
              : (projectNameById.get(filters.project) ?? ""),
          clear: { ...filters, project: null },
        },
    filters.priority === null
      ? null
      : {
          key: "priority",
          name: t("workspace:priority"),
          value: todoPriorityLabel(filters.priority, t),
          clear: { ...filters, priority: null },
        },
    filters.due === null
      ? null
      : {
          key: "due",
          name: t("common:dueDay"),
          value: dueLabel(filters.due),
          clear: { ...filters, due: null },
        },
  ].filter((chip) => chip !== null);
  const groupByLabel = t(
    TASK_GROUP_BY_OPTIONS.find((option) => option.value === groupBy)?.labelKey ?? "",
  );

  return (
    <div
      role="group"
      aria-label={t("common:task_listFilters")}
      className="flex flex-wrap items-center gap-1.5 px-3"
    >
      {chips.map((chip) => (
        <span
          key={chip.key}
          className="inline-flex h-7 items-center gap-0.5 rounded-full bg-[var(--color-background-button-secondary)] ps-2.5 pe-0.5 text-ui-sm text-foreground sm:h-6"
        >
          {t("common:task_filterChip", { name: chip.name, value: chip.value })}
          <IconButton
            label={t("common:task_removeFilter", { name: chip.name })}
            shape="capsule"
            onClick={() => onFiltersChange(chip.clear)}
          >
            <XIcon className="size-3" />
          </IconButton>
        </span>
      ))}

      <Menu>
        <MenuTrigger render={<TaskPillButton />}>
          <FilterIcon aria-hidden className={PILL_ICON_CLASS} />
          {t("git:filter")}
        </MenuTrigger>
        <ComposerPickerMenuPopup align="start" className="min-w-40">
          <MenuSub>
            <MenuSubTrigger>{t("chat:detail_project")}</MenuSubTrigger>
            <ComposerPickerMenuSubPopup className="max-h-80 min-w-44 overflow-y-auto">
              <MenuRadioGroup
                value={filters.project}
                onValueChange={(value) =>
                  onFiltersChange({ ...filters, project: value as TaskProjectFilter })
                }
              >
                {projectOptions.map((option) => (
                  <MenuRadioItem key={option.id} value={option.id} closeOnClick>
                    <span className="min-w-0 truncate">{option.name}</span>
                  </MenuRadioItem>
                ))}
                <MenuRadioItem value="none" closeOnClick>
                  {t("workspace:kanban_noProject")}
                </MenuRadioItem>
              </MenuRadioGroup>
            </ComposerPickerMenuSubPopup>
          </MenuSub>
          <MenuSub>
            <MenuSubTrigger>{t("workspace:priority")}</MenuSubTrigger>
            <ComposerPickerMenuSubPopup className="min-w-40">
              <MenuRadioGroup
                value={filters.priority}
                onValueChange={(value) =>
                  onFiltersChange({ ...filters, priority: value as TodoPriority })
                }
              >
                {TODO_PRIORITY_OPTIONS.map((option) => (
                  <MenuRadioItem key={option.value} value={option.value} closeOnClick>
                    <span className="flex items-center gap-2">
                      <TaskPriorityGlyph priority={option.value} />
                      {t(option.labelKey)}
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </ComposerPickerMenuSubPopup>
          </MenuSub>
          <MenuSub>
            <MenuSubTrigger>{t("common:dueDay")}</MenuSubTrigger>
            <ComposerPickerMenuSubPopup className="min-w-40">
              <MenuRadioGroup
                value={filters.due}
                onValueChange={(value) =>
                  onFiltersChange({ ...filters, due: value as TaskDueBucket })
                }
              >
                {TASK_DUE_BUCKET_OPTIONS.map((option) => (
                  <MenuRadioItem key={option.value} value={option.value} closeOnClick>
                    {t(option.labelKey)}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </ComposerPickerMenuSubPopup>
          </MenuSub>
        </ComposerPickerMenuPopup>
      </Menu>

      <Menu>
        <MenuTrigger render={<TaskPillButton className="ms-auto" />}>
          <LayersIcon aria-hidden className={PILL_ICON_CLASS} />
          {t("common:task_groupByValue", { value: groupByLabel })}
        </MenuTrigger>
        <ComposerPickerMenuPopup align="end" className="min-w-40">
          <MenuRadioGroup
            value={groupBy}
            onValueChange={(value) => onGroupByChange(value as TaskGroupBy)}
          >
            {TASK_GROUP_BY_OPTIONS.map((option) => (
              <MenuRadioItem key={option.value} value={option.value} closeOnClick>
                {t(option.labelKey)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </ComposerPickerMenuPopup>
      </Menu>
    </div>
  );
}
