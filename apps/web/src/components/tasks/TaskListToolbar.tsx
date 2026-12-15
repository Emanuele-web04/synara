// FILE: TaskListToolbar.tsx
// Purpose: The Tasks list view's (Beta) line above the list: a chip per active filter (press it
//          to change its values or turn it into "is not", × to drop it), the Filter menu with
//          every field, and Group by with an optional second level. All of it is drawn from the
//          field definitions in taskListView.logic.
// Layer: Tasks UI component
// Exports: TaskListToolbar, TaskFieldGlyph

import {
  ComposerPickerMenuPopup,
  ComposerPickerMenuSubPopup,
} from "~/components/chat/ComposerPickerMenuPopup";
import { IconButton } from "~/components/ui/icon-button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { useTranslation } from "~/i18n";
import { FilterIcon, LayersIcon, XIcon } from "~/lib/icons";
import { TaskPillButton } from "./TaskCardPrimitives";
import { TaskLabelDot, TaskPriorityGlyph, TaskStatusGlyph, TodoStatusGlyph } from "./TaskGlyphs";
import {
  hasTaskFilters,
  NO_TASK_FILTERS,
  TASK_FIELDS,
  type TaskField,
  type TaskFieldIcon,
  type TaskFieldOption,
  type TaskGrouping,
  type TaskListFilters,
  toggleTaskFilter,
  withoutTaskFilter,
} from "./taskListView.logic";

const PILL_ICON_CLASS = "size-3.5 shrink-0 opacity-70";

/** A field value's mark, on a group header or in a filter menu. */
export function TaskFieldGlyph({ icon }: { icon: TaskFieldIcon }) {
  switch (icon?.type) {
    case "status":
      return <TodoStatusGlyph status={icon.status} className="size-3.5" />;
    case "agent":
      return <TaskStatusGlyph kind={icon.kind} animated={false} className="size-3.5" />;
    case "priority":
      return <TaskPriorityGlyph priority={icon.priority} />;
    case "label":
      return <TaskLabelDot name={icon.name} />;
    default:
      return null;
  }
}

/** A field's values as ticks, then the switch that hides them instead of keeping them. */
function FilterValueItems({
  field,
  options,
  filters,
  onFiltersChange,
}: {
  field: TaskField;
  options: readonly TaskFieldOption[];
  filters: TaskListFilters;
  onFiltersChange: (filters: TaskListFilters) => void;
}) {
  const { t } = useTranslation();
  const filter = filters[field];
  return (
    <>
      {options.map((option) => (
        <MenuCheckboxItem
          key={option.key}
          checked={filter?.values.includes(option.key) ?? false}
          onCheckedChange={() => onFiltersChange(toggleTaskFilter(filters, field, option.key))}
        >
          <span className="flex min-w-0 items-center gap-2">
            <TaskFieldGlyph icon={option.icon} />
            <span className="min-w-0 truncate">{option.label}</span>
          </span>
        </MenuCheckboxItem>
      ))}
      {filter ? (
        <>
          <MenuSeparator />
          <MenuCheckboxItem
            variant="switch"
            checked={filter.exclude}
            onCheckedChange={(exclude) =>
              onFiltersChange({ ...filters, [field]: { ...filter, exclude } })
            }
          >
            {t("common:task_excludeValues")}
          </MenuCheckboxItem>
        </>
      ) : null}
    </>
  );
}

export function TaskListToolbar({
  filters,
  onFiltersChange,
  grouping,
  onGroupingChange,
  optionsOf,
}: {
  filters: TaskListFilters;
  onFiltersChange: (filters: TaskListFilters) => void;
  grouping: TaskGrouping;
  onGroupingChange: (grouping: TaskGrouping) => void;
  /** The values worth offering in a field: every status, but only projects and labels in use. */
  optionsOf: (field: TaskField) => readonly TaskFieldOption[];
}) {
  const { t } = useTranslation();
  const fieldName = (field: TaskGrouping["groupBy"]) =>
    field === "none"
      ? t("chat:none")
      : t(TASK_FIELDS.find((candidate) => candidate.value === field)?.labelKey ?? "");
  const thenBy = grouping.thenBy === grouping.groupBy ? "none" : grouping.thenBy;
  const groupingName =
    grouping.groupBy === "none" || thenBy === "none"
      ? fieldName(grouping.groupBy)
      : t("common:task_groupThenBy", {
          first: fieldName(grouping.groupBy),
          second: fieldName(thenBy),
        });

  return (
    <div
      role="group"
      aria-label={t("common:task_listFilters")}
      className="flex flex-wrap items-center gap-1.5 px-3"
    >
      {TASK_FIELDS.map(({ value: field }) => {
        const filter = filters[field];
        if (!filter) return null;
        const options = optionsOf(field);
        const name = fieldName(field);
        const value = filter.values
          // A label whose last to-do lost it is no option any more; its key is its name.
          .map((key) => options.find((option) => option.key === key)?.label ?? key)
          .join(", ");
        return (
          <span
            key={field}
            className="inline-flex h-7 max-w-full min-w-0 items-center rounded-full bg-[var(--color-background-button-secondary)] pe-0.5 text-ui-sm text-foreground sm:h-6"
          >
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    title={value}
                    className="h-full max-w-72 min-w-0 truncate rounded-full ps-2.5 pe-0.5 outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  />
                }
              >
                {filter.exclude
                  ? t("common:task_filterChipExcluded", { name, value })
                  : t("common:task_filterChip", { name, value })}
              </MenuTrigger>
              <ComposerPickerMenuPopup align="start" className="max-h-80 min-w-44 overflow-y-auto">
                <FilterValueItems
                  field={field}
                  options={options}
                  filters={filters}
                  onFiltersChange={onFiltersChange}
                />
              </ComposerPickerMenuPopup>
            </Menu>
            <IconButton
              label={t("common:task_removeFilter", { name })}
              shape="capsule"
              onClick={() => onFiltersChange(withoutTaskFilter(filters, field))}
            >
              <XIcon className="size-3" />
            </IconButton>
          </span>
        );
      })}

      <Menu>
        <MenuTrigger render={<TaskPillButton />}>
          <FilterIcon aria-hidden className={PILL_ICON_CLASS} />
          {t("git:filter")}
        </MenuTrigger>
        <ComposerPickerMenuPopup align="start" className="min-w-40">
          {TASK_FIELDS.map(({ value: field }) => (
            <MenuSub key={field}>
              <MenuSubTrigger>
                {fieldName(field)}
                {filters[field] ? (
                  <span className="ms-auto text-muted-foreground tabular-nums">
                    {filters[field].values.length}
                  </span>
                ) : null}
              </MenuSubTrigger>
              <ComposerPickerMenuSubPopup className="max-h-80 min-w-44 overflow-y-auto">
                <FilterValueItems
                  field={field}
                  options={optionsOf(field)}
                  filters={filters}
                  onFiltersChange={onFiltersChange}
                />
              </ComposerPickerMenuSubPopup>
            </MenuSub>
          ))}
        </ComposerPickerMenuPopup>
      </Menu>
      {hasTaskFilters(filters) ? (
        <TaskPillButton variant="ghost" onClick={() => onFiltersChange(NO_TASK_FILTERS)}>
          {t("chat:clear")}
        </TaskPillButton>
      ) : null}

      <Menu>
        <MenuTrigger render={<TaskPillButton className="ms-auto" />}>
          <LayersIcon aria-hidden className={PILL_ICON_CLASS} />
          {t("common:task_groupByValue", { value: groupingName })}
        </MenuTrigger>
        <ComposerPickerMenuPopup align="end" className="min-w-40">
          <MenuGroup>
            <MenuGroupLabel>{t("common:task_groupBy")}</MenuGroupLabel>
            <MenuRadioGroup
              value={grouping.groupBy}
              onValueChange={(value) =>
                onGroupingChange({ ...grouping, groupBy: value as TaskGrouping["groupBy"] })
              }
            >
              {[...TASK_FIELDS.map((field) => field.value), "none" as const].map((field) => (
                <MenuRadioItem key={field} value={field} closeOnClick>
                  {fieldName(field)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
          {grouping.groupBy === "none" ? null : (
            <>
              <MenuSeparator />
              <MenuSub>
                <MenuSubTrigger>
                  {t("common:task_thenBy")}
                  <span className="ms-auto text-muted-foreground">{fieldName(thenBy)}</span>
                </MenuSubTrigger>
                <ComposerPickerMenuSubPopup className="min-w-40">
                  <MenuRadioGroup
                    value={thenBy}
                    onValueChange={(value) =>
                      onGroupingChange({ ...grouping, thenBy: value as TaskGrouping["thenBy"] })
                    }
                  >
                    {[
                      "none" as const,
                      ...TASK_FIELDS.map((field) => field.value).filter(
                        (field) => field !== grouping.groupBy,
                      ),
                    ].map((field) => (
                      <MenuRadioItem key={field} value={field} closeOnClick>
                        {fieldName(field)}
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                </ComposerPickerMenuSubPopup>
              </MenuSub>
            </>
          )}
        </ComposerPickerMenuPopup>
      </Menu>
    </div>
  );
}
