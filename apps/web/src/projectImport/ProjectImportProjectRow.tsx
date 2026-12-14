// FILE: ProjectImportProjectRow.tsx
// Purpose: One project in the import list, in fixed lanes (checkbox, name and folder,
//          status, count, chevron), expanding to its conversations 20 at a time. A moved
//          folder offers to locate the new one, prefilled with the server's suggestion.
// Layer: Web UI (project import)

import type { ProjectImportProject, ProjectImportCatalogThread } from "@synara/contracts";
import { useState } from "react";

import { ProviderIcon } from "~/components/ProviderIcon";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { DisclosureChevron } from "~/components/ui/DisclosureChevron";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { Input } from "~/components/ui/input";
import { isElectron } from "~/env";
import { useTranslation } from "~/i18n";
import { LoaderCircleIcon } from "~/lib/icons";
import { formatRelativeTimeAgo } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import {
  isPendingProjectImportThread,
  isProjectImportLinkOnly,
  isProjectImportThreadPicked,
  projectImportAccountName,
  projectImportItemKey,
  type ProjectImportPick,
  type ProjectImportScope,
} from "./logic";

export interface ProjectImportThreadPage {
  /** Conversations loaded beyond the inline ones, newest first. */
  readonly threads: readonly ProjectImportCatalogThread[];
  readonly loading: boolean;
  readonly error: string | null;
}

export function ProjectImportProjectRow(props: {
  readonly project: ProjectImportProject;
  /** Inline conversations plus loaded pages, for the current archived filter. */
  readonly threads: readonly ProjectImportCatalogThread[];
  readonly page: ProjectImportThreadPage | undefined;
  /** Catalog conversations in the current archived filter still to load. */
  readonly remainingThreads: number;
  readonly pick: ProjectImportPick | undefined;
  readonly pending: number;
  readonly selected: number;
  readonly scope: ProjectImportScope;
  readonly completed: ReadonlySet<string>;
  /** Name of the Synara project this one adds to, when it exists. */
  readonly existingProjectName: string | null;
  readonly relinkedRoot: string | undefined;
  readonly disabled: boolean;
  readonly onPickedChange: (checked: boolean) => void;
  readonly onThreadPickedChange: (threadKey: string, checked: boolean) => void;
  readonly onRelinkedRootChange: (path: string) => void;
  readonly onShowMore: () => void;
  readonly onPickerBusyChange: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const { project } = props;
  const [expanded, setExpanded] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const relinking = props.relinkedRoot !== undefined;
  const linkOnly = isProjectImportLinkOnly(project);
  const listed = props.threads.filter((thread) =>
    props.scope.sources.has(thread.providerInstanceId),
  );
  const remaining = props.remainingThreads;

  const browse = async () => {
    props.onPickerBusyChange(true);
    setPickerError(null);
    try {
      const path = await ensureNativeApi().dialogs.pickFolder();
      if (path) props.onRelinkedRootChange(path);
    } catch (error) {
      setPickerError(
        error instanceof Error ? error.message : t("onboarding:couldNotOpenTheFolderPicker"),
      );
    } finally {
      props.onPickerBusyChange(false);
    }
  };

  const status =
    !project.directoryExists && !project.emptyWorkspace ? (
      relinking ? (
        <span className="text-warning">{t("workspace:projectImport_folderMoved")}</span>
      ) : (
        <Button
          variant="outline"
          size="xs"
          className="rounded-lg px-2.5 font-normal"
          disabled={props.disabled}
          onClick={() => props.onRelinkedRootChange(project.suggestedWorkspaceRoot ?? "")}
        >
          {t("workspace:projectImport_locateFolder")}
        </Button>
      )
    ) : props.pending === 0 ? (
      t("workspace:projectImport_alreadyImported")
    ) : project.existingProjectId ? (
      t("workspace:projectImport_addsTo", {
        value0: props.existingProjectName ?? t("workspace:projectImport_existingProject"),
      })
    ) : (
      t("workspace:projectPicker_newProject")
    );

  const count = linkOnly
    ? t("workspace:projectImport_folderOnly")
    : props.selected > 0 && props.selected < props.pending
      ? t("workspace:projectImport_selectedOfChats", {
          selected: props.selected,
          count: project.threadCount,
        })
      : t("workspace:projectImport_chatCount", { count: project.threadCount });

  return (
    <Collapsible open={expanded} onOpenChange={setExpanded} className="rounded-xl">
      <div
        className={cn(
          "flex items-center gap-3 rounded-xl px-3 py-2.5",
          expanded ? "bg-foreground/[0.035]" : "hover:bg-foreground/[0.025]",
        )}
      >
        <Checkbox
          aria-label={t("settings:select", { value0: project.title })}
          checked={props.pending > 0 && props.selected === props.pending}
          indeterminate={props.selected > 0 && props.selected < props.pending}
          disabled={props.disabled || props.pending === 0}
          onCheckedChange={props.onPickedChange}
        />
        <CollapsibleTrigger
          className="min-w-0 flex-1 text-left"
          aria-label={t("workspace:conversationsIn", { value0: project.title })}
        >
          <span className="block truncate text-ui font-medium text-foreground">
            {project.title}
          </span>
          <span
            className={cn(
              "block truncate text-ui-sm",
              project.directoryExists || project.emptyWorkspace
                ? "text-muted-foreground"
                : "text-warning",
            )}
            title={project.workspaceRoot}
          >
            {project.emptyWorkspace
              ? t("workspace:projectImport_emptyWorkspace")
              : [
                  project.workspaceRoot,
                  project.directoryExists ? null : t("workspace:projectImport_folderMoved"),
                  project.worktreeCount > 0
                    ? t("workspace:projectImport_worktreeCount", { count: project.worktreeCount })
                    : null,
                ]
                  .filter((part) => part !== null)
                  .join(" · ")}
          </span>
        </CollapsibleTrigger>
        <span className="hidden items-center gap-1.5 md:flex" aria-hidden>
          {project.providers.slice(0, 4).map((provider) => (
            <ProviderIcon key={provider} provider={provider} className="size-3.5" />
          ))}
        </span>
        <span className="flex w-36 shrink-0 justify-end truncate text-right text-ui-sm text-muted-foreground max-sm:hidden">
          {status}
        </span>
        {/* Pointer shortcut for the same toggle; the name above is the accessible trigger. */}
        <CollapsibleTrigger
          aria-hidden
          tabIndex={-1}
          className="flex w-28 shrink-0 items-center justify-end gap-2 text-ui-sm text-foreground tabular-nums"
        >
          <span className="truncate">{count}</span>
          <DisclosureChevron open={expanded} />
        </CollapsibleTrigger>
      </div>
      {!project.directoryExists && !project.emptyWorkspace ? (
        <DisclosureRegion open={relinking}>
          <div className="space-y-2 px-3 pt-1 pb-3 ps-10">
            <p className="text-ui-sm text-muted-foreground">
              {project.suggestedWorkspaceRoot &&
              props.relinkedRoot === project.suggestedWorkspaceRoot
                ? t("workspace:projectImport_suggestedFolder")
                : t("workspace:theFolderMovedOrIsMissingLinkItsNew")}
            </p>
            <div className="flex gap-2">
              <Input
                aria-label={t("workspace:newFolderFor", { value0: project.title })}
                placeholder={t("workspace:optionalExistingFolderPath")}
                value={props.relinkedRoot ?? ""}
                onChange={(event) => props.onRelinkedRootChange(event.target.value)}
                disabled={props.disabled}
                className="h-8 rounded-lg text-ui sm:text-ui"
              />
              {isElectron ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-lg font-normal"
                  disabled={props.disabled}
                  onClick={() => void browse()}
                >
                  {t("git:addProject_browse")}
                </Button>
              ) : null}
            </div>
            {pickerError ? (
              <p role="alert" className="text-ui-sm text-destructive">
                {pickerError}
              </p>
            ) : null}
          </div>
        </DisclosureRegion>
      ) : null}
      <CollapsiblePanel>
        <div className="space-y-0.5 px-3 pt-1 pb-2 ps-10">
          {listed.length === 0 && remaining === 0 ? (
            <p className="py-1.5 text-ui-sm text-muted-foreground">
              {linkOnly
                ? t("workspace:linksTheExistingFolderWithoutAddingConversations")
                : t("workspace:projectImport_noConversationsInView")}
            </p>
          ) : null}
          {listed.map((thread) => {
            const imported =
              thread.alreadyImported ||
              props.completed.has(projectImportItemKey(project.key, thread.key));
            const pending = !imported && isPendingProjectImportThread(thread, props.scope);
            const title = thread.title || t("workspace:untitledConversation");
            return (
              <label key={thread.key} className="flex cursor-pointer items-center gap-3 py-1.5">
                <Checkbox
                  checked={
                    imported || (pending && isProjectImportThreadPicked(props.pick, thread.key))
                  }
                  disabled={props.disabled || !pending}
                  onCheckedChange={(checked) => props.onThreadPickedChange(thread.key, checked)}
                  aria-label={t("workspace:import", { value0: title })}
                />
                <span className="min-w-0 flex-1 truncate text-ui" title={title}>
                  {title}
                </span>
                <span className="flex w-44 shrink-0 items-center gap-1.5 text-ui-sm text-muted-foreground max-sm:hidden">
                  <ProviderIcon provider={thread.provider} className="size-3 shrink-0" />
                  <span className="truncate">{projectImportAccountName(thread)}</span>
                </span>
                <span className="w-24 shrink-0 truncate text-right text-ui-sm text-muted-foreground">
                  {imported
                    ? t("workspace:alreadyPresent")
                    : thread.archived
                      ? t("workspace:archived_archivedRelative")
                      : formatRelativeTimeAgo(thread.updatedAt)}
                </span>
              </label>
            );
          })}
          {remaining > 0 ? (
            <Button
              variant="link"
              size="xs"
              className="h-auto gap-1.5 px-0 py-1.5 text-ui-sm text-muted-foreground hover:text-foreground sm:h-auto sm:text-ui-sm"
              disabled={props.page?.loading}
              onClick={props.onShowMore}
            >
              {props.page?.loading ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden />
              ) : null}
              {t("workspace:projectImport_showMore", { count: remaining })}
            </Button>
          ) : null}
          {props.page?.error ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {props.page.error}
            </p>
          ) : null}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
