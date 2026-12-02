import type { ProjectImportProject } from "@synara/contracts";
import { useState } from "react";

import { ProviderIcon } from "~/components/ProviderIcon";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import { isElectron } from "~/env";
import { disclosureChevronClassName } from "~/lib/disclosureMotion";
import { ChevronRightIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { IMPORT_PROVIDER_LABELS, projectImportItemKey, selectableProjectImportKeys } from "./logic";
import { useTranslation } from "~/i18n";

export function ProjectImportProjectCard(props: {
  readonly project: ProjectImportProject;
  readonly selected: ReadonlySet<string>;
  readonly includeArchived: boolean;
  readonly disabled: boolean;
  readonly completedKeys: ReadonlySet<string>;
  readonly workspaceRoot: string;
  readonly onWorkspaceRootChange: (path: string) => void;
  readonly onSelectionChange: (keys: readonly string[], checked: boolean) => void;
  readonly onPickerBusyChange: (busy: boolean) => void;
}) {
  const { t, formatLocale } = useTranslation();

  const { project } = props;
  const [expanded, setExpanded] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const availableKeys = selectableProjectImportKeys(project, props.includeArchived).filter(
    (key) => !props.completedKeys.has(key),
  );
  const selectedCount = availableKeys.filter((key) => props.selected.has(key)).length;
  const visibleThreads = project.threads.filter(
    (thread) => props.includeArchived || !thread.archived,
  );
  const browse = async () => {
    props.onPickerBusyChange(true);
    setPickerError(null);
    // `.finally` instead of try/finally: React Compiler skips hooks and components that use it.
    await (async () => {
      try {
        const path = await ensureNativeApi().dialogs.pickFolder();
        if (path) props.onWorkspaceRootChange(path);
      } catch (error) {
        setPickerError(
          error instanceof Error ? error.message : t("onboarding:couldNotOpenTheFolderPicker"),
        );
      }
    })().finally(() => {
      props.onPickerBusyChange(false);
    });
  };

  const conversationLabel = t("workspace:symbol", {
    count: project.threads.length,
    noun: t(project.threads.length === 1 ? "settings:conversation2" : "workspace:conversations"),
  });

  return (
    <Collapsible open={expanded} onOpenChange={setExpanded} className="text-ui sm:text-ui">
      <div className="flex items-center gap-2.5 px-3 py-2">
        <Checkbox
          aria-label={t("settings:select", { value0: project.title })}
          checked={availableKeys.length > 0 && selectedCount === availableKeys.length}
          indeterminate={selectedCount > 0 && selectedCount < availableKeys.length}
          disabled={props.disabled || availableKeys.length === 0}
          onCheckedChange={(checked) => props.onSelectionChange(availableKeys, checked)}
        />
        <CollapsibleTrigger
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
          aria-label={t("workspace:conversationsIn", { value0: project.title })}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{project.title}</span>
            <span
              className={cn("block truncate text-muted-foreground", "text-ui-sm")}
              title={project.workspaceRoot}
            >
              {project.workspaceRoot}
            </span>
          </span>
          <span className={cn("shrink-0 text-right text-muted-foreground", "text-ui-sm")}>
            <span className="block">{conversationLabel}</span>
            {!project.directoryExists ? (
              <span className="block text-warning">{t("workspace:folderUnavailable")}</span>
            ) : (
              <span className="block text-muted-foreground/70">
                {project.existingProjectId
                  ? t("workspace:addsToExisting")
                  : t("workspace:projectPicker_newProject")}
              </span>
            )}
          </span>
          <span className="flex shrink-0 gap-1">
            {project.providers.map((provider) => (
              <span key={provider} title={IMPORT_PROVIDER_LABELS[provider]}>
                <ProviderIcon provider={provider} className="size-3.5" />
              </span>
            ))}
          </span>
          <ChevronRightIcon className={disclosureChevronClassName(expanded)} aria-hidden />
        </CollapsibleTrigger>
      </div>
      {!project.directoryExists ? (
        <div className="space-y-2 px-3 pb-2.5 ps-[2.375rem]">
          <p className={cn("text-muted-foreground", "text-ui-sm")}>
            {t("workspace:theFolderMovedOrIsMissingLinkItsNew")}
          </p>
          <div className="flex gap-2">
            <Input
              aria-label={t("workspace:newFolderFor", { value0: project.title })}
              placeholder={t("workspace:optionalExistingFolderPath")}
              value={props.workspaceRoot}
              onChange={(event) => props.onWorkspaceRootChange(event.target.value)}
              disabled={props.disabled}
              className="h-8 rounded-lg text-ui sm:text-ui"
            />
            {isElectron ? (
              <Button
                variant="outline"
                size="sm"
                className="h-8 rounded-lg font-normal text-ui sm:text-ui"
                disabled={props.disabled}
                onClick={() => void browse()}
              >
                {t("git:addProject_browse")}
              </Button>
            ) : null}
          </div>
          {pickerError ? (
            <p role="alert" className={cn("text-destructive", "text-ui-sm")}>
              {pickerError}
            </p>
          ) : null}
        </div>
      ) : null}
      <CollapsiblePanel>
        <div className="bg-foreground/[0.025] px-3 py-1 ps-[2.375rem]">
          {visibleThreads.length === 0 ? (
            <p className={cn("py-1.5 text-muted-foreground", "text-ui-sm")}>
              {project.threads.length
                ? t("workspace:allConversationsAreArchivedEnableArchivedConversationsToSelect")
                : t("workspace:linksTheExistingFolderWithoutAddingConversations")}
            </p>
          ) : null}
          {visibleThreads.map((thread) => {
            const key = projectImportItemKey(project.key, thread.key);
            const imported = thread.alreadyImported || props.completedKeys.has(key);
            return (
              <label key={thread.key} className="flex cursor-pointer items-center gap-2.5 py-1.5">
                <Checkbox
                  checked={imported || props.selected.has(key)}
                  disabled={props.disabled || imported}
                  onCheckedChange={(checked) => props.onSelectionChange([key], checked)}
                  aria-label={t("workspace:import", {
                    value0: thread.title || t("workspace:untitledConversation"),
                  })}
                />
                <ProviderIcon provider={thread.provider} className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate" title={thread.title}>
                  {thread.title || t("workspace:untitledConversation")}
                </span>
                {thread.accountLabel ? (
                  <Badge variant="secondary" className="max-w-32 truncate px-1.5 py-0 text-ui-xs">
                    {thread.accountLabel}
                  </Badge>
                ) : null}
                <span className={cn("shrink-0 text-muted-foreground", "text-ui-sm")}>
                  {imported
                    ? t("workspace:alreadyPresent")
                    : thread.archived
                      ? t("workspace:archived_archivedRelative")
                      : new Date(thread.updatedAt).toLocaleDateString(formatLocale)}
                </span>
              </label>
            );
          })}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
