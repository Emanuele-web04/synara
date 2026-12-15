// FILE: ProjectChipPicker.tsx
// Purpose: A compact project chip that opens the shared ProjectMenuPicker: the target project
//          of a surface that starts a chat outside one (the kanban new-task dialog, the quick
//          chat window). Trigger chrome only.
// Layer: Shared UI component
// Exports: ProjectChipPicker

import type { ProjectId } from "@synara/contracts";

import { ProjectMenuPicker, type ProjectMenuPickerOption } from "~/components/ProjectMenuPicker";
import { Button } from "~/components/ui/button";
import { ChevronDownIcon } from "~/lib/icons";
import { useTranslation } from "~/i18n";

interface ProjectChipPickerProps {
  readonly projectOptions: ReadonlyArray<ProjectMenuPickerOption>;
  readonly selectedProjectId: ProjectId | null;
  readonly onProjectIdChange: (projectId: ProjectId) => void;
  /** Names what the project is chosen for. */
  readonly ariaLabel: string;
  readonly align?: "start" | "center" | "end";
}

export function ProjectChipPicker({
  projectOptions,
  selectedProjectId,
  onProjectIdChange,
  ariaLabel,
  align,
}: ProjectChipPickerProps) {
  const { t } = useTranslation();

  const selectedProjectOption =
    projectOptions.find((option) => option.id === selectedProjectId) ?? null;

  return (
    <ProjectMenuPicker
      projectOptions={projectOptions}
      selectedProjectId={selectedProjectId}
      onProjectIdChange={onProjectIdChange}
      {...(align ? { align } : {})}
      trigger={
        <Button
          size="xs"
          variant="chrome-outline"
          disabled={projectOptions.length === 0}
          aria-label={ariaLabel}
          // Override the xs size variant's sm:10px so the project name matches
          // the 12px "New task" title instead of reading smaller.
          className="max-w-56 gap-1.5 font-medium text-ui text-[var(--color-text-foreground)] sm:text-ui"
        />
      }
    >
      <span className="min-w-0 truncate">
        {selectedProjectOption?.name ?? t("workspace:kanban_noProject")}
      </span>
      <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-60" />
    </ProjectMenuPicker>
  );
}
