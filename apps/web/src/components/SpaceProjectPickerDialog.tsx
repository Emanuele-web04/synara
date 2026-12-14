// FILE: SpaceProjectPickerDialog.tsx
// Purpose: Searchable bulk assignment flow for populating an empty Space.

import type { ProjectId } from "@synara/contracts";
import { useMemo, useState } from "react";

import type { Project, Space } from "~/types";
import { CheckIcon } from "~/lib/icons";
import { groupItemsBySpace, spaceDisplayName } from "~/lib/spaceGrouping";
import { isOrdinarySpaceProject } from "~/lib/spaces";
import { cn } from "~/lib/utils";
import { useSpacesUiStore } from "~/spacesUiStore";
import { useVoidSpace } from "~/voidSpaceStore";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { ProjectSidebarIcon } from "./ProjectSidebarIcon";
import { SpaceIcon } from "./SpaceIcon";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { SearchInput } from "./ui/search-input";
import { useTranslation } from "~/i18n";

/**
 * Runs `reset` when the dialog opens or its key changes while open. Adjusted during
 * render (not in an effect) so no frame shows the previous session's state.
 */
function useResetOnOpen(open: boolean, key: string | null, reset: () => void): void {
  const [seen, setSeen] = useState({ open, key });
  if (seen.open !== open || seen.key !== key) {
    setSeen({ open, key });
    if (open) reset();
  }
}

export function SpaceProjectPickerDialog(props: {
  open: boolean;
  targetSpace: Space | null;
  projects: ReadonlyArray<Project>;
  spaces: ReadonlyArray<Space>;
  onOpenChange: (open: boolean) => void;
  onSubmit: (
    projectIds: ReadonlyArray<ProjectId>,
  ) => Promise<ReadonlyArray<ProjectId> | void> | ReadonlyArray<ProjectId> | void;
}) {
  const { t } = useTranslation();

  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<ProjectId>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeSpaceId = useSpacesUiStore((state) => state.activeSpaceId);
  const allProjects = useSpacesUiStore((state) => state.allProjects);
  const voidSpace = useVoidSpace();
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((state) => state.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((state) => state.groupsWorkspaceRoot);

  const targetSpaceId = props.targetSpace?.id ?? null;
  // Opening the picker, or retargeting it while open, starts from a clean slate.
  useResetOnOpen(props.open, targetSpaceId, () => {
    setQuery("");
    setSelectedIds(new Set());
    setSubmitting(false);
    setError(null);
  });

  /**
   * Everything that could move — i.e. every ordinary project not already in the target.
   * Membership goes through `isOrdinarySpaceProject` (the one rule for what a Space can
   * hold) rather than a local kind check, so containers stay out regardless of caller.
   */
  const movableProjects = useMemo(
    () =>
      props.projects.filter(
        (project) =>
          isOrdinarySpaceProject(project, {
            homeDir,
            chatWorkspaceRoot,
            studioWorkspaceRoot,
            groupsWorkspaceRoot,
          }) && (project.spaceId ?? null) !== targetSpaceId,
      ),
    [
      chatWorkspaceRoot,
      groupsWorkspaceRoot,
      homeDir,
      props.projects,
      studioWorkspaceRoot,
      targetSpaceId,
    ],
  );
  const candidates = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return movableProjects
      .filter(
        (project) =>
          normalizedQuery.length === 0 ||
          project.name.toLocaleLowerCase().includes(normalizedQuery) ||
          project.cwd.toLocaleLowerCase().includes(normalizedQuery) ||
          spaceDisplayName(project.spaceId, props.spaces, voidSpace, t)
            .toLocaleLowerCase()
            .includes(normalizedQuery),
      )
      .toSorted((left, right) => left.name.localeCompare(right.name));
  }, [movableProjects, props.spaces, query, voidSpace, t]);
  const candidateGroups = useMemo(
    () =>
      groupItemsBySpace(
        {
          items: candidates,
          spaces: props.spaces,
          activeSpaceId,
          allProjects,
          spaceIdOf: (project) => project.spaceId ?? null,
          voidSpace,
        },
        t,
      ),
    [activeSpaceId, allProjects, candidates, props.spaces, voidSpace, t],
  );

  // Keep selections hidden by the search, but never submit deleted or already moved projects.
  const selectedProjectIds = useMemo(() => {
    const movableIds = new Set(movableProjects.map((project) => project.id));
    return [...selectedIds].filter((id) => movableIds.has(id));
  }, [movableProjects, selectedIds]);
  const submit = async () => {
    if (selectedProjectIds.length === 0 || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const failedProjectIds = (await props.onSubmit(selectedProjectIds)) ?? [];
      if (failedProjectIds.length > 0) {
        setSelectedIds(new Set(failedProjectIds));
        setError(
          `${failedProjectIds.length} could not be moved. Projects processed before the failure remain in ${props.targetSpace?.name ?? "the target space"}. Try again.`,
        );
        setSubmitting(false);
        return;
      }
      props.onOpenChange(false);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : t("workspace:unableToMoveTheSelectedProjects"),
      );
      setSubmitting(false);
    }
  };

  // Three different nothings: no projects at all, none left to move, none matching the search.
  const emptyMessage =
    props.projects.length === 0
      ? t("workspace:noProjectsYet")
      : movableProjects.length === 0
        ? t("workspace:everyProjectIsAlreadyIn", {
            value0: props.targetSpace?.name ?? t("workspace:thisSpace"),
          })
        : t("workspace:noMatchingProjects2");

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!submitting) props.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("workspace:moveProjectsTo")} {props.targetSpace?.name ?? t("common:space2")}
          </DialogTitle>
          <DialogDescription>
            {t("workspace:chooseExistingProjectsTheirChatsAndPinnedStateMove")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3">
          <SearchInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("workspace:projectPicker_searchProjects")}
            aria-label={t("workspace:projectPicker_searchProjects")}
          />
          <div className="max-h-72 space-y-3 overflow-y-auto">
            {candidates.length === 0 ? (
              <p className="px-2 py-8 text-center text-ui text-[var(--color-text-foreground-tertiary)]">
                {emptyMessage}
              </p>
            ) : (
              candidateGroups.map((group) => (
                <section key={group.key}>
                  <p className="mb-1 flex items-center gap-1.5 px-2 text-ui-xs font-medium text-[var(--color-text-foreground-tertiary)]">
                    <SpaceIcon icon={group.icon} className="size-3" />
                    <span className="min-w-0 truncate">{group.label}</span>
                  </p>
                  <div className="space-y-1">
                    {group.items.map((project) => {
                      const selected = selectedIds.has(project.id);
                      return (
                        <button
                          key={project.id}
                          type="button"
                          role="checkbox"
                          disabled={submitting}
                          aria-checked={selected}
                          onClick={() =>
                            setSelectedIds((current) => {
                              const next = new Set(current);
                              if (next.has(project.id)) next.delete(project.id);
                              else next.add(project.id);
                              return next;
                            })
                          }
                          className={cn(
                            "flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left outline-hidden transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/45",
                            selected && "bg-foreground/7",
                          )}
                        >
                          <span className="relative flex size-4 shrink-0 items-center justify-center">
                            <ProjectSidebarIcon
                              cwd={project.cwd}
                              expanded={project.expanded}
                              appearance={project.appearance}
                            />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-ui text-foreground">
                            {project.name}
                          </span>
                          {/* Presentational: the row itself is the checkbox, so this must not
                              be another focusable control. Mirrors ui/checkbox's chrome. */}
                          <span
                            aria-hidden="true"
                            className={cn(
                              "flex size-4 shrink-0 items-center justify-center rounded-[.25rem] border transition-colors",
                              selected
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-[color:var(--color-border-light)] bg-background",
                            )}
                          >
                            {selected ? <CheckIcon className="size-3" /> : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>
          {error ? (
            <p role="alert" className="text-ui-xs text-destructive">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={() => props.onOpenChange(false)} disabled={submitting}>
            {t("common:form_cancel")}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={selectedProjectIds.length === 0 || submitting}
          >
            {submitting
              ? t("workspace:moving")
              : selectedProjectIds.length === 0
                ? t("workspace:moveProjects")
                : t("workspace:moveSelectedProjects", { count: selectedProjectIds.length })}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
