import { requestCreateProjectDialog } from "../../lib/hosts/workspaceFrame";
import { readExecutionContext } from "../../lib/hosts/executionContext";
// FILE: ProjectPicker.tsx
// Purpose: Folder selector beneath the new-chat composer for registered projects, home folders,
//          and the current draft's selected workspace. Other tasks' worktrees stay with those tasks.
// Layer: Chat / empty-state entrypoint

import {
  Fragment,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import { type ProjectDirectoryEntry, type ProjectId, type SpaceId } from "@synara/contracts";
import { readNativeApi } from "../../nativeApi";
import { useStore } from "../../store";
import { PlusIcon, XIcon, FolderIcon } from "~/lib/icons";
import { getLocalFoldersGroupLabel } from "~/lib/localFoldersGroupLabel";
import type { ProjectAppearance } from "~/lib/projectAppearance";
import { groupItemsBySpace, spaceDisplayName } from "~/lib/spaceGrouping";
import { useSpacesEnabled } from "~/hooks/useSpacesEnabled";
import { useVoidSpace } from "~/voidSpaceStore";
import { cn } from "~/lib/utils";
import { ProjectSidebarIcon } from "../ProjectSidebarIcon";
import { SpaceIcon } from "../SpaceIcon";
import { PickerPanelShell } from "./PickerPanelShell";
import { PickerTriggerButton } from "./PickerTriggerButton";
import {
  PICKER_PANEL_ACTION_ROW_CLASS_NAME,
  PICKER_PANEL_GROUP_LABEL_CLASS_NAME,
  PICKER_PANEL_PLAIN_SEARCH_INPUT_CLASS_NAME,
  PICKER_PANEL_ROW_GEOMETRY_CLASS_NAME,
  PICKER_PANEL_ROW_ICON_CLASS_NAME,
  PICKER_PANEL_ROW_SELECTED_CLASS_NAME,
} from "./pickerPanelStyles";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSeparator,
  ComboboxTrigger,
} from "../ui/combobox";
import { useWorkspacePathsStore } from "../../workspacePathsStore";
import { useSpacesUiStore } from "../../spacesUiStore";
import { useCreateProjectDialogStore } from "../../createProjectDialogStore";
import { useTranslation } from "~/i18n";

interface ProjectPickerProps {
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  selectionMode?: "workspace-root" | "project";
  showResetToHome?: boolean;
  selectedProjectId?: ProjectId | null;
  selectedWorkspaceRoot?: string | null;
  onSelectProject?: ((projectId: ProjectId) => void | Promise<void>) | undefined;
  onSelectWorkspaceRoot?: ((workspaceRoot: string) => void) | undefined;
  onCreateProjectFromPath?: ((workspaceRoot: string) => void | Promise<void>) | undefined;
  onResetToHome?: (() => void | Promise<void>) | undefined;
  /** Class override for the trigger button (e.g. tighter height in the composer tray). */
  triggerClassName?: string;
  /** Visual variant override for the trigger button. */
  triggerVariant?: ComponentProps<typeof PickerTriggerButton>["variant"];
  /**
   * Replaces the default PickerTriggerButton with a custom trigger element (e.g. the inline
   * project name in the new-chat heading). The element receives the combobox trigger props.
   */
  renderTrigger?: ReactElement<Record<string, unknown>>;
  /** Copy overrides for folder-tagging contexts (e.g. Groups) where picking never creates a project. */
  emptyTriggerLabel?: string;
  addActionLabel?: string;
  resetActionLabel?: string;
  searchPlaceholder?: string;
}

interface ActiveFolderOption {
  projectId: ProjectId | null;
  /** The project's look; null for worktree and raw-path rows, which keep the plain folder. */
  appearance: ProjectAppearance | null;
  spaceId: SpaceId | null;
  spaceName: string;
  cwd: string;
  primaryLabel: string;
  secondaryLabel: string | null;
}

/**
 * Existing projects switch the draft into that project; raw paths stay workspace roots.
 *
 * Module scope on purpose: the caller runs this inside a `try`, and React Compiler cannot lower a
 * conditional expression there — inlining it makes the whole picker skip compilation.
 */
function startActiveFolderSelection(
  folder: ActiveFolderOption,
  handlers: {
    isProjectSelectionMode: boolean;
    onSelectProject?: ((projectId: ProjectId) => void | Promise<void>) | undefined;
    onSelectWorkspaceRoot?: ((workspaceRoot: string) => void) | undefined;
  },
): void | Promise<void> {
  if (folder.projectId && handlers.onSelectProject) {
    return handlers.onSelectProject(folder.projectId);
  }
  if (handlers.isProjectSelectionMode) {
    return undefined;
  }
  return handlers.onSelectWorkspaceRoot?.(folder.cwd);
}

function basenameOfPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.replace(/[\\/]+$/, "");
  const separatorIndex = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  const basename = separatorIndex === -1 ? normalized : normalized.slice(separatorIndex + 1);
  return basename.length > 0 ? basename : null;
}

function directorySearchHaystack(entry: ProjectDirectoryEntry): string {
  return [entry.name, entry.path].join(" ").toLowerCase();
}

function joinDirectoryPath(rootPath: string, relativePath: string): string {
  if (!relativePath) return rootPath;
  const separator = rootPath.includes("\\") ? "\\" : "/";
  const normalizedRoot = rootPath.endsWith(separator) ? rootPath.slice(0, -1) : rootPath;
  const normalizedRelative = relativePath.split(/[\\/]+/).join(separator);
  return `${normalizedRoot}${separator}${normalizedRelative}`;
}

function hasNativeFolderPicker(): boolean {
  return typeof window !== "undefined" && Boolean(window.desktopBridge?.pickFolder);
}

function getNavigatorPlatform(): string {
  const navigatorLike = globalThis.navigator as
    | (Navigator & { userAgentData?: { platform?: string } })
    | undefined;
  return [navigatorLike?.platform, navigatorLike?.userAgentData?.platform]
    .filter(Boolean)
    .join(" ");
}

export const ProjectPicker = memo(function ProjectPicker({
  align: alignProp,
  side: sideProp,
  selectionMode: selectionModeProp,
  showResetToHome: showResetToHomeProp,
  selectedProjectId: selectedProjectIdProp,
  selectedWorkspaceRoot: selectedWorkspaceRootProp,
  onSelectProject,
  onSelectWorkspaceRoot,
  onCreateProjectFromPath,
  onResetToHome,
  triggerClassName,
  triggerVariant,
  renderTrigger,
  emptyTriggerLabel: emptyTriggerLabelProp,
  addActionLabel,
  resetActionLabel: resetActionLabelProp,
  searchPlaceholder: searchPlaceholderProp,
}: ProjectPickerProps) {
  const { t } = useTranslation();

  const align = alignProp ?? "start";
  const side = sideProp ?? "bottom";
  const selectionMode = selectionModeProp ?? "workspace-root";
  const showResetToHome = showResetToHomeProp ?? false;
  const selectedProjectId = selectedProjectIdProp ?? null;
  const selectedWorkspaceRoot = selectedWorkspaceRootProp ?? null;
  const emptyTriggerLabel = emptyTriggerLabelProp ?? t("workspace:projectPicker_workInProject");
  const resetActionLabel = resetActionLabelProp ?? t("workspace:projectPicker_dontWorkInProject");
  const searchPlaceholder = searchPlaceholderProp ?? t("workspace:projectPicker_searchProjects");
  const projects = useStore((state) => state.projects);
  const spaces = useStore((state) => state.spaces);
  const activeSpaceId = useSpacesUiStore((state) => state.activeSpaceId);
  const voidSpace = useVoidSpace();
  const spacesEnabled = useSpacesEnabled();
  const allProjects = useSpacesUiStore((state) => state.allProjects);
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [isPicking, setIsPicking] = useState(false);
  const [isLoadingDirectories, setIsLoadingDirectories] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [directoryEntries, setDirectoryEntries] = useState<readonly ProjectDirectoryEntry[]>([]);
  const [resetTriggerFocused, setResetTriggerFocused] = useState(false);
  const resetInFlightRef = useRef(false);
  const openCreateProjectDialog = useCreateProjectDialogStore((state) => state.setOpen);
  const isProjectSelectionMode = selectionMode === "project";

  const activeFolderOptions = useMemo(() => {
    const seen = new Set<string>();
    const nextOptions: ActiveFolderOption[] = [];
    const getSpaceName = (spaceId: SpaceId | null) =>
      spacesEnabled ? spaceDisplayName(spaceId, spaces, voidSpace, t) : "";

    for (const project of projects.filter((project) => project.kind === "project")) {
      const folderName = basenameOfPath(project.cwd) ?? project.folderName ?? project.name;
      if (!folderName || seen.has(project.cwd)) {
        continue;
      }
      seen.add(project.cwd);
      const primaryLabel = project.localName?.trim() || folderName;
      const secondaryLabel =
        project.localName?.trim() && project.localName.trim() !== folderName ? folderName : null;
      const spaceId = project.spaceId ?? null;
      nextOptions.push({
        projectId: project.id,
        appearance: project.appearance ?? null,
        spaceId,
        spaceName: getSpaceName(spaceId),
        cwd: project.cwd,
        primaryLabel,
        secondaryLabel,
      });
    }

    const selectedFolderName = basenameOfPath(selectedWorkspaceRoot);
    if (
      !isProjectSelectionMode &&
      selectedWorkspaceRoot &&
      selectedFolderName &&
      !seen.has(selectedWorkspaceRoot)
    ) {
      nextOptions.unshift({
        projectId: null,
        appearance: null,
        spaceId: allProjects ? null : activeSpaceId,
        spaceName: getSpaceName(allProjects ? null : activeSpaceId),
        cwd: selectedWorkspaceRoot,
        primaryLabel: selectedFolderName,
        secondaryLabel: selectedWorkspaceRoot,
      });
    }

    return nextOptions;
  }, [
    activeSpaceId,
    allProjects,
    spacesEnabled,
    isProjectSelectionMode,
    projects,
    selectedWorkspaceRoot,
    spaces,
    voidSpace,
    t,
  ]);
  const activeFolderPathSet = useMemo(
    () => new Set(activeFolderOptions.map((entry) => entry.cwd)),
    [activeFolderOptions],
  );
  const localFolderOptions = useMemo(() => {
    if (isProjectSelectionMode) return [];
    return directoryEntries
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => ({
        absolutePath: homeDir ? joinDirectoryPath(homeDir, entry.path) : entry.path,
        entry,
      }))
      .filter((entry) => !activeFolderPathSet.has(entry.absolutePath));
  }, [activeFolderPathSet, directoryEntries, homeDir, isProjectSelectionMode]);
  const localFoldersGroupLabel = useMemo(
    () => getLocalFoldersGroupLabel(homeDir, getNavigatorPlatform(), t),
    [homeDir, t],
  );

  const normalizedQuery = deferredQuery.trim().toLowerCase();
  const matchingActiveFolderOptions = useMemo(() => {
    if (normalizedQuery.length === 0) return activeFolderOptions;
    return activeFolderOptions.filter((entry) =>
      [entry.primaryLabel, entry.secondaryLabel, entry.spaceName, entry.cwd]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery),
    );
  }, [activeFolderOptions, normalizedQuery]);
  const filteredActiveFolderGroups = useMemo(
    () =>
      groupItemsBySpace(
        {
          items: matchingActiveFolderOptions,
          spaces,
          activeSpaceId,
          spacesEnabled,
          allProjects,
          spaceIdOf: (option) => option.spaceId,
          voidSpace,
        },
        t,
      ),
    [activeSpaceId, allProjects, matchingActiveFolderOptions, spaces, spacesEnabled, voidSpace, t],
  );
  const filteredActiveFolderOptions = useMemo(
    () => filteredActiveFolderGroups.flatMap((group) => group.items),
    [filteredActiveFolderGroups],
  );
  const filteredLocalFolderOptions = useMemo(() => {
    if (normalizedQuery.length === 0) return localFolderOptions;
    return localFolderOptions.filter(({ entry }) =>
      directorySearchHaystack(entry).includes(normalizedQuery),
    );
  }, [localFolderOptions, normalizedQuery]);

  const selectableDirectoryPaths = useMemo(
    () => [
      ...activeFolderOptions.map((entry) => entry.cwd),
      ...localFolderOptions.map((entry) => entry.absolutePath),
    ],
    [activeFolderOptions, localFolderOptions],
  );
  const filteredDirectoryPaths = useMemo(
    () => [
      ...filteredActiveFolderOptions.map((entry) => entry.cwd),
      ...filteredLocalFolderOptions.map((entry) => entry.absolutePath),
    ],
    [filteredActiveFolderOptions, filteredLocalFolderOptions],
  );
  const selectedFolderOption = useMemo(() => {
    if (isProjectSelectionMode) {
      if (!selectedProjectId) return null;
      return activeFolderOptions.find((entry) => entry.projectId === selectedProjectId) ?? null;
    }
    if (!selectedWorkspaceRoot) return null;
    return (
      activeFolderOptions.find((entry) => entry.cwd === selectedWorkspaceRoot) ??
      localFolderOptions
        .filter(({ absolutePath }) => absolutePath === selectedWorkspaceRoot)
        .map(({ entry, absolutePath }) => ({
          cwd: absolutePath,
          primaryLabel: entry.name,
          secondaryLabel: null,
        }))[0] ??
      null
    );
  }, [
    activeFolderOptions,
    isProjectSelectionMode,
    localFolderOptions,
    selectedProjectId,
    selectedWorkspaceRoot,
  ]);
  const triggerLabel = selectedFolderOption ? (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span className="min-w-0 truncate text-[var(--color-text-foreground)]">
        {selectedFolderOption.primaryLabel}
      </span>
      {selectedFolderOption.secondaryLabel ? (
        <span className="min-w-0 truncate text-[var(--color-text-foreground-tertiary)] text-ui leading-snug">
          {selectedFolderOption.secondaryLabel}
        </span>
      ) : null}
    </span>
  ) : (
    emptyTriggerLabel
  );

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery("");
      setErrorMessage(null);
    }
  }, []);

  useEffect(() => {
    if (
      isProjectSelectionMode ||
      !open ||
      !homeDir ||
      directoryEntries.length > 0 ||
      isLoadingDirectories
    ) {
      return;
    }
    // Timeout-0 keeps every state write asynchronous (no wasted pre-paint
    // render), which also keeps this component eligible for React Compiler.
    let cancelled = false;
    const timeoutId = window.setTimeout(() => {
      if (cancelled) return;
      const api = readNativeApi();
      if (!api) {
        setErrorMessage(t("chat:projectPicker_connecting"));
        return;
      }

      setIsLoadingDirectories(true);
      setErrorMessage(null);
      void api.projects
        .listDirectories({ cwd: homeDir })
        .then((result) => {
          setDirectoryEntries(
            result.entries.flatMap((entry) =>
              entry.kind === "directory"
                ? [
                    {
                      path: entry.path,
                      name: entry.name,
                      hasChildren: entry.hasChildren ?? false,
                      ...(entry.parentPath ? { parentPath: entry.parentPath } : {}),
                    } satisfies ProjectDirectoryEntry,
                  ]
                : [],
            ),
          );
        })
        .catch((error) => {
          setErrorMessage(
            error instanceof Error ? error.message : t("chat:projectPicker_unableToLoadFolders"),
          );
        })
        .finally(() => {
          setIsLoadingDirectories(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [directoryEntries.length, homeDir, isLoadingDirectories, isProjectSelectionMode, open, t]);

  const handleSelectActiveFolder = useCallback(
    (folder: ActiveFolderOption) => {
      try {
        const selection = startActiveFolderSelection(folder, {
          isProjectSelectionMode,
          onSelectProject,
          onSelectWorkspaceRoot,
        });
        void Promise.resolve(selection)
          .then(() => {
            setOpen(false);
          })
          .catch((error) => {
            setErrorMessage(
              error instanceof Error
                ? error.message
                : t("workspace:projectPicker_unableToSelectProject"),
            );
          });
      } catch (error) {
        setErrorMessage(
          error instanceof Error
            ? error.message
            : t("workspace:projectPicker_unableToSelectProject"),
        );
      }
    },
    [isProjectSelectionMode, onSelectProject, onSelectWorkspaceRoot, t],
  );

  const handleAddNewProject = useCallback(async () => {
    if (isPicking) return;
    // Without the desktop folder dialog the pick resolves to nothing. Hand off to the
    // sidebar's Create project dialog (typed path, or clone) instead of doing nothing.
    const handOffWithoutFolderDialog = () => {
      if (onCreateProjectFromPath) {
        setOpen(false);
        openCreateProjectDialog(true);
        return;
      }
      setErrorMessage(t("workspace:choosingAFolderNeedsTheDesktopApp"));
    };
    if (
      onCreateProjectFromPath &&
      readExecutionContext()?.controller.capabilities.remoteConnections === true
    ) {
      setOpen(false);
      requestCreateProjectDialog();
      return;
    }
    const api = readNativeApi();
    if (!api) {
      setErrorMessage(t("chat:projectPicker_connecting"));
      return;
    }

    setIsPicking(true);
    setErrorMessage(null);
    try {
      const pickedPath = await api.dialogs.pickFolder();
      if (!pickedPath) {
        setIsPicking(false);
        if (!hasNativeFolderPicker()) {
          handOffWithoutFolderDialog();
        }
        return;
      }
      if (onCreateProjectFromPath) {
        await onCreateProjectFromPath(pickedPath);
      } else if (onSelectWorkspaceRoot) {
        // Spelled out instead of `onSelectWorkspaceRoot?.(…)`: an optional call is a value block,
        // which React Compiler cannot lower inside a `try`.
        onSelectWorkspaceRoot(pickedPath);
      }
      setIsPicking(false);
      setOpen(false);
    } catch (error) {
      setIsPicking(false);
      setErrorMessage(
        error instanceof Error
          ? error.message
          : t("workspace:projectPicker_unableToOpenFolderPicker"),
      );
    }
  }, [isPicking, onCreateProjectFromPath, onSelectWorkspaceRoot, openCreateProjectDialog, t]);

  const handleResetToHome = useCallback(() => {
    if (resetInFlightRef.current) {
      return;
    }
    resetInFlightRef.current = true;
    setErrorMessage(null);
    try {
      // Statement form, not `onResetToHome?.()` or a ternary, for the same reason as
      // `handleAddNewProject`: any value block inside a `try` is one the compiler rejects.
      let reset: void | Promise<void> | undefined;
      if (onResetToHome) {
        reset = onResetToHome();
      }
      void Promise.resolve(reset)
        .then(() => {
          resetInFlightRef.current = false;
          setOpen(false);
        })
        .catch((error) => {
          resetInFlightRef.current = false;
          setErrorMessage(
            error instanceof Error
              ? error.message
              : t("workspace:projectPicker_unableToUpdateProject"),
          );
          setOpen(true);
        });
    } catch (error) {
      resetInFlightRef.current = false;
      setErrorMessage(
        error instanceof Error ? error.message : t("workspace:projectPicker_unableToUpdateProject"),
      );
      setOpen(true);
    }
  }, [onResetToHome, t]);

  const shouldShowResetToHome = showResetToHome || isProjectSelectionMode;
  const canResetFromTrigger =
    renderTrigger === undefined && selectedFolderOption !== null && onResetToHome !== undefined;
  const addProjectLabel =
    addActionLabel ??
    (isProjectSelectionMode
      ? t("workspace:projectPicker_newProject")
      : t("workspace:projectPicker_addNewProject"));
  const loadingAddProjectLabel = isProjectSelectionMode
    ? t("workspace:projectPicker_addingProject")
    : t("workspace:projectPicker_openingFolderPicker");

  const renderActiveFolderOption = (folder: ActiveFolderOption, index: number) => {
    const selected = isProjectSelectionMode
      ? folder.projectId === selectedProjectId
      : folder.cwd === selectedWorkspaceRoot;
    return (
      <ComboboxItem
        hideIndicator={!selected}
        key={folder.cwd}
        index={index}
        value={folder.cwd}
        className={cn(
          PICKER_PANEL_ROW_GEOMETRY_CLASS_NAME,
          selected && PICKER_PANEL_ROW_SELECTED_CLASS_NAME,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          {folder.projectId ? (
            <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center text-[var(--color-text-foreground-tertiary)]">
              <ProjectSidebarIcon
                cwd={folder.cwd}
                expanded={false}
                appearance={folder.appearance}
                glyphClassName="size-3.5"
              />
            </span>
          ) : (
            <FolderIcon className={PICKER_PANEL_ROW_ICON_CLASS_NAME} />
          )}
          <span className="min-w-0 truncate">{folder.primaryLabel}</span>
          {folder.secondaryLabel ? (
            <span className="min-w-0 truncate text-[var(--color-text-foreground-tertiary)] text-ui leading-snug">
              {folder.secondaryLabel}
            </span>
          ) : null}
        </div>
      </ComboboxItem>
    );
  };

  const handleValueChange = useCallback(
    (selectedValue: string | null) => {
      if (!selectedValue) return;
      const activeFolder = activeFolderOptions.find((entry) => entry.cwd === selectedValue);
      if (activeFolder) {
        handleSelectActiveFolder(activeFolder);
        return;
      }
      const localFolder = localFolderOptions.find((entry) => entry.absolutePath === selectedValue);
      if (localFolder) {
        if (onSelectWorkspaceRoot) {
          onSelectWorkspaceRoot(localFolder.absolutePath);
        }
        setOpen(false);
      }
    },
    [activeFolderOptions, handleSelectActiveFolder, localFolderOptions, onSelectWorkspaceRoot],
  );

  return (
    <Combobox
      items={selectableDirectoryPaths}
      filteredItems={filteredDirectoryPaths}
      autoHighlight
      onOpenChange={handleOpenChange}
      open={open}
      onValueChange={handleValueChange}
    >
      {renderTrigger ? (
        <ComboboxTrigger render={renderTrigger} />
      ) : (
        <div className="group/project-picker-trigger relative inline-flex min-w-0 max-w-full">
          <ComboboxTrigger
            render={
              <PickerTriggerButton
                data-testid={
                  isProjectSelectionMode ? "project-picker-trigger" : "workspace-picker-trigger"
                }
                icon={
                  <FolderIcon
                    className={cn(
                      "size-3.5 transition-opacity duration-150 ease-out motion-reduce:transition-none",
                      canResetFromTrigger && "group-hover/project-picker-trigger:opacity-0",
                      resetTriggerFocused && "opacity-0",
                    )}
                  />
                }
                label={triggerLabel}
                hideChevron
                {...(triggerVariant ? { variant: triggerVariant } : {})}
                {...(triggerClassName ? { className: triggerClassName } : {})}
              />
            }
          />
          {canResetFromTrigger ? (
            <button
              type="button"
              data-testid="project-picker-reset-trigger"
              aria-label={resetActionLabel}
              title={resetActionLabel}
              className={cn(
                "group/reset-project pointer-events-none absolute top-1/2 left-1.5 z-10 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center sm:left-2",
                "opacity-0 transition-opacity duration-150 ease-out",
                "focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
                "group-hover/project-picker-trigger:pointer-events-auto group-hover/project-picker-trigger:opacity-100",
                "motion-reduce:transition-none",
              )}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onFocus={() => setResetTriggerFocused(true)}
              onBlur={() => setResetTriggerFocused(false)}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                handleResetToHome();
              }}
            >
              <span className="inline-flex size-3.5 items-center justify-center rounded-full bg-muted-foreground/58 text-background transition-colors duration-150 group-hover/reset-project:bg-muted-foreground/75 motion-reduce:transition-none">
                <XIcon className="size-2" aria-hidden />
              </span>
            </button>
          ) : null}
        </div>
      )}
      {/* Width lives on the popup so the shell always fills it: the surface grows to a wide
          trigger (`--anchor-width`) and never leaves an empty strip beside the rows. */}
      <ComboboxPopup align={align} side={side} className="min-w-60 p-0">
        <PickerPanelShell
          variant="plain"
          widthClassName="w-full"
          searchInput={
            <ComboboxInput
              inputClassName={PICKER_PANEL_PLAIN_SEARCH_INPUT_CLASS_NAME}
              placeholder={searchPlaceholder}
              showTrigger={false}
              size="sm"
              unstyled
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          }
          footer={
            <>
              <button
                type="button"
                className={cn(
                  PICKER_PANEL_ACTION_ROW_CLASS_NAME,
                  "disabled:cursor-not-allowed disabled:opacity-60",
                )}
                onClick={() => void handleAddNewProject()}
                disabled={isPicking}
              >
                <PlusIcon className={PICKER_PANEL_ROW_ICON_CLASS_NAME} />
                <span className="truncate">
                  {isPicking ? loadingAddProjectLabel : addProjectLabel}
                </span>
              </button>
              {shouldShowResetToHome ? (
                <button
                  type="button"
                  className={PICKER_PANEL_ACTION_ROW_CLASS_NAME}
                  onClick={handleResetToHome}
                >
                  <XIcon className={PICKER_PANEL_ROW_ICON_CLASS_NAME} />
                  <span className="truncate">{resetActionLabel}</span>
                </button>
              ) : null}
              {errorMessage ? (
                <div className="px-2 pb-1 text-destructive text-ui leading-snug">
                  {errorMessage}
                </div>
              ) : null}
            </>
          }
        >
          <ComboboxEmpty>
            {isLoadingDirectories
              ? t("workspace:projectPicker_loadingFolders")
              : activeFolderOptions.length === 0 && localFolderOptions.length === 0
                ? t("workspace:projectPicker_noFolders")
                : t("workspace:providerModelPicker_noMatches")}
          </ComboboxEmpty>
          <ComboboxList className="max-h-64">
            {filteredActiveFolderGroups.map((group, groupIndex) => {
              const precedingOptionCount = filteredActiveFolderGroups
                .slice(0, groupIndex)
                .reduce((count, candidate) => count + candidate.items.length, 0);
              return (
                <Fragment key={group.key}>
                  {groupIndex > 0 ? <ComboboxSeparator /> : null}
                  <ComboboxGroup>
                    {spacesEnabled ? (
                      <ComboboxGroupLabel
                        className={cn(
                          PICKER_PANEL_GROUP_LABEL_CLASS_NAME,
                          "flex items-center gap-1.5",
                        )}
                      >
                        <SpaceIcon icon={group.icon} className="size-3 shrink-0" />
                        <span className="min-w-0 truncate">{group.label}</span>
                      </ComboboxGroupLabel>
                    ) : null}
                    {group.items.map((folder, index) =>
                      renderActiveFolderOption(folder, precedingOptionCount + index),
                    )}
                  </ComboboxGroup>
                </Fragment>
              );
            })}
            {filteredActiveFolderOptions.length > 0 && filteredLocalFolderOptions.length > 0 ? (
              <ComboboxSeparator />
            ) : null}
            {filteredLocalFolderOptions.length > 0 ? (
              <ComboboxGroup>
                <ComboboxGroupLabel className={PICKER_PANEL_GROUP_LABEL_CLASS_NAME}>
                  {localFoldersGroupLabel}
                </ComboboxGroupLabel>
                {filteredLocalFolderOptions.map(({ absolutePath, entry }, index) => (
                  <ComboboxItem
                    hideIndicator={absolutePath !== selectedWorkspaceRoot}
                    key={absolutePath}
                    index={filteredActiveFolderOptions.length + index}
                    value={absolutePath}
                    className={cn(
                      PICKER_PANEL_ROW_GEOMETRY_CLASS_NAME,
                      absolutePath === selectedWorkspaceRoot &&
                        PICKER_PANEL_ROW_SELECTED_CLASS_NAME,
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <FolderIcon className={PICKER_PANEL_ROW_ICON_CLASS_NAME} />
                      <span className="truncate">{entry.name}</span>
                    </div>
                  </ComboboxItem>
                ))}
              </ComboboxGroup>
            ) : null}
          </ComboboxList>
        </PickerPanelShell>
      </ComboboxPopup>
    </Combobox>
  );
});
