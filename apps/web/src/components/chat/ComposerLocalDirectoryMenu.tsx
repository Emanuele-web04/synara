// FILE: ComposerLocalDirectoryMenu.tsx
// Purpose: Render the inline composer popup used for browsing local files and folders after `@local`.
// Layer: Chat composer UI
// Depends on: the same Command primitives used by ComposerCommandMenu so both pickers share chrome.

import type { ProjectFileSystemEntry, ProjectLocalSearchEntry } from "@synara/contracts";
import type { Ref } from "react";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { ArrowUpIcon, FileIcon, FolderIcon } from "~/lib/icons";
import { expandLocalFolderPath } from "~/lib/localFolderMentions";
import { projectSearchLocalEntriesQueryOptions } from "~/lib/projectReactQuery";
import { readNativeApi } from "~/nativeApi";
import { cn } from "~/lib/utils";
import {
  ELEVATED_HOVER_SURFACE_CLASS_NAME,
  ELEVATED_HOVER_SURFACE_RAISED_TEXT_CLASS_NAME,
} from "~/surfaceStyles";
import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "../ui/command";
import {
  COMPOSER_COMMAND_MENU_SURFACE_CLASS_NAME,
  COMPOSER_PICKER_MENU_POPUP_BODY_CLASS_NAME,
} from "./composerPickerStyles";
import { useTranslation, t } from "~/i18n";

type EntriesByPath = Record<string, readonly ProjectFileSystemEntry[] | undefined>;

// Delay search requests until the user stops typing — keeps chat input smooth
// because every keystroke reshapes mentionQuery in the parent.
const LOCAL_SEARCH_DEBOUNCE_MS = 220;
const LOCAL_SEARCH_MIN_QUERY_LENGTH = 2;

/** Row skin shared by every menu entry (use-this-folder, search hit, directory child), so
 *  keyboard highlight and pointer hover land on the same surface. */
function directoryMenuRowClassName(isHighlighted: boolean): string {
  return cn(
    "cursor-pointer select-none gap-2 rounded-lg px-2 py-1",
    ELEVATED_HOVER_SURFACE_CLASS_NAME,
    isHighlighted &&
      "bg-[var(--color-background-elevated-secondary)] text-[var(--color-text-foreground)]",
  );
}

/** Compact icon/text affordance in the menu header (go up, use this folder). */
const DIRECTORY_MENU_HEADER_ACTION_CLASS_NAME = cn(
  "shrink-0 rounded-md text-[var(--color-text-foreground-tertiary)]",
  ELEVATED_HOVER_SURFACE_RAISED_TEXT_CLASS_NAME,
);

export interface ComposerLocalDirectoryMenuHandle {
  moveHighlight: (direction: "up" | "down") => void;
  activateHighlighted: () => boolean;
}

type VisibleRow =
  | { kind: "use-current"; separator: "/" | "\\" }
  | { kind: "entry"; entry: ProjectFileSystemEntry }
  | { kind: "search"; entry: ProjectLocalSearchEntry };

function detectPathSeparator(value: string): "/" | "\\" {
  return value.includes("\\") ? "\\" : "/";
}

function joinDirectoryPath(directoryPath: string, childName: string): string {
  if (!childName) return directoryPath;
  const separator = detectPathSeparator(directoryPath);
  const needsSeparator = !directoryPath.endsWith(separator);
  return `${directoryPath}${needsSeparator ? separator : ""}${childName}`;
}

function isTildeRoot(directoryPath: string): boolean {
  return directoryPath === "~/" || directoryPath === "~\\";
}

function parentDirectory(directoryPath: string): string | null {
  if (!directoryPath) return null;
  if (directoryPath === "/") return null;
  if (/^[A-Za-z]:[\\/]$/.test(directoryPath)) return null;
  if (isTildeRoot(directoryPath)) return null;

  const separator = detectPathSeparator(directoryPath);
  const trimmed = directoryPath.endsWith(separator) ? directoryPath.slice(0, -1) : directoryPath;
  const lastIndex = trimmed.lastIndexOf(separator);
  if (lastIndex === -1) return null;
  if (lastIndex === 0) return "/";

  const parentSlice = trimmed.slice(0, lastIndex);
  if (/^[A-Za-z]:$/.test(parentSlice) || parentSlice === "~") {
    return `${parentSlice}${separator}`;
  }
  return parentSlice;
}

function deriveDirectoryAndFilter(mentionQuery: string): { directory: string; filter: string } {
  const slashIndex = Math.max(mentionQuery.lastIndexOf("/"), mentionQuery.lastIndexOf("\\"));
  if (slashIndex === -1) {
    return { directory: "/", filter: mentionQuery };
  }
  const before = mentionQuery.slice(0, slashIndex);
  const after = mentionQuery.slice(slashIndex + 1);
  // `/foo` (root) and `C:/foo` (drive) and `~/foo` (home) share a rule:
  // the separator itself is the directory, everything before stays part of the root label.
  if (before === "" || /^[A-Za-z]:$/.test(before) || before === "~") {
    return { directory: mentionQuery.slice(0, slashIndex + 1), filter: after };
  }
  return { directory: before, filter: after };
}

function basename(value: string): string {
  const parts = value.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? value;
}

function isRootDirectory(directoryPath: string): boolean {
  if (directoryPath === "/") return true;
  if (/^[A-Za-z]:[\\/]$/.test(directoryPath)) return true;
  if (isTildeRoot(directoryPath)) return true;
  return false;
}

// Effect/fs errors come through with deep stack traces and absolute internal paths.
// Surface a short, user-friendly reason so the popover stays tidy on missing/denied paths.
function summarizeDirectoryLoadError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  if (/ENOENT|no such file or directory/i.test(raw)) {
    return "Folder not found.";
  }
  if (/EACCES|permission denied/i.test(raw)) {
    return "Permission denied.";
  }
  if (/ENOTDIR|not a directory/i.test(raw)) {
    return "Not a folder.";
  }
  return "Unable to load folders.";
}

export function ComposerLocalDirectoryMenu(props: {
  mentionQuery: string;
  rootLabel: string;
  homeDir: string | null;
  onSelectEntry: (absolutePath: string, entry: ProjectFileSystemEntry) => Promise<void> | void;
  onNavigateFolder: (absolutePath: string) => void;
  handleRef?: Ref<ComposerLocalDirectoryMenuHandle>;
}) {
  const { t } = useTranslation();

  const { mentionQuery, rootLabel, homeDir, onSelectEntry, onNavigateFolder, handleRef } = props;
  const [entriesByPath, setEntriesByPath] = useState<EntriesByPath>({});
  const [loadingPaths, setLoadingPaths] = useState<ReadonlySet<string>>(() => new Set());
  // Error keyed to the directory it was produced for: navigating away derives
  // straight back to null with no state-resetting effect.
  const [errorState, setErrorState] = useState<{ dir: string; message: string } | null>(null);
  const [highlightState, setHighlightState] = useState<{
    dir: string;
    filter: string;
    index: number;
  } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const { directory, filter } = deriveDirectoryAndFilter(mentionQuery);

  const expandedDirectory = expandLocalFolderPath(directory, homeDir);

  // `~/...` paths can't be listed before homeDir is available from the server config.
  const isAwaitingHomeDir =
    (directory === "~" || directory.startsWith("~/") || directory.startsWith("~\\")) &&
    (!homeDir || homeDir.trim().length === 0);

  const errorMessage =
    errorState !== null && errorState.dir === expandedDirectory ? errorState.message : null;

  // Cache by the expanded absolute path so `~/Documents` and `/Users/me/Documents`
  // share one entry instead of double-listing.
  useEffect(() => {
    if (!expandedDirectory) return;
    if (isAwaitingHomeDir) return;
    if (entriesByPath[expandedDirectory] !== undefined) return;
    if (loadingPaths.has(expandedDirectory)) return;
    // Timeout-0 keeps every state write asynchronous (no wasted pre-paint
    // render), which also keeps this component eligible for React Compiler.
    let cancelled = false;
    const timeoutId = window.setTimeout(() => {
      if (cancelled) return;
      const api = readNativeApi();
      if (!api) {
        setErrorState({ dir: expandedDirectory, message: t("chat:projectPicker_connecting") });
        return;
      }

      setLoadingPaths((current) => new Set(current).add(expandedDirectory));
      void api.projects
        .listDirectories({
          cwd: expandedDirectory,
          includeFiles: true,
        })
        .then((result) => {
          setEntriesByPath((current) => ({ ...current, [expandedDirectory]: result.entries }));
        })
        .catch((error) => {
          setEntriesByPath((current) => ({ ...current, [expandedDirectory]: [] }));
          setErrorState({ dir: expandedDirectory, message: summarizeDirectoryLoadError(error) });
        })
        .finally(() => {
          setLoadingPaths((current) => {
            const next = new Set(current);
            next.delete(expandedDirectory);
            return next;
          });
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [entriesByPath, expandedDirectory, isAwaitingHomeDir, loadingPaths, t]);

  const rawEntries = entriesByPath[expandedDirectory];
  const isLoading = loadingPaths.has(expandedDirectory);

  const normalizedFilter = filter.trim();
  const lowerFilter = normalizedFilter.toLowerCase();
  // Dotfiles are hidden by default, but unhide them as soon as the user opts
  // in by typing a leading `.` - devs want `.config`/`.ssh` to be reachable.
  const includeDotfiles = normalizedFilter.startsWith(".");
  const folders: ProjectFileSystemEntry[] = [];
  const files: ProjectFileSystemEntry[] = [];
  for (const entry of rawEntries ?? []) {
    if (!includeDotfiles && entry.name.startsWith(".")) continue;
    if (lowerFilter.length > 0 && !entry.name.toLowerCase().includes(lowerFilter)) {
      continue;
    }
    if (entry.kind === "directory") folders.push(entry);
    else files.push(entry);
  }

  // Only offer "Use this folder" as a keyboard-accessible row when the user has
  // navigated past the root - the root itself never makes sense as a mention.
  const currentFolderRow: VisibleRow | null =
    !isRootDirectory(directory) && filter.trim().length === 0
      ? { kind: "use-current", separator: detectPathSeparator(directory) }
      : null;

  // Debounce the raw filter so keystrokes don't fan out into fuzzy-search RPCs.
  // The local listing still reacts immediately because it reads from `filter`.
  const [debouncedFilter] = useDebouncedValue(filter, {
    wait: LOCAL_SEARCH_DEBOUNCE_MS,
  });
  const trimmedDebouncedFilter = debouncedFilter.trim();
  const shouldRunFuzzySearch =
    !isAwaitingHomeDir &&
    expandedDirectory.length > 0 &&
    trimmedDebouncedFilter.length >= LOCAL_SEARCH_MIN_QUERY_LENGTH;

  const searchQuery = useQuery(
    projectSearchLocalEntriesQueryOptions({
      rootPath: shouldRunFuzzySearch ? expandedDirectory : null,
      query: trimmedDebouncedFilter,
      includeFiles: true,
      enabled: shouldRunFuzzySearch,
    }),
  );

  const searchRows: ProjectLocalSearchEntry[] = [];
  const searchResult = shouldRunFuzzySearch ? searchQuery.data : undefined;
  if (searchResult) {
    const localPaths = new Set<string>();
    for (const entry of folders) {
      localPaths.add(joinDirectoryPath(expandedDirectory, entry.name));
    }
    for (const entry of files) {
      localPaths.add(joinDirectoryPath(expandedDirectory, entry.name));
    }
    for (const entry of searchResult.entries) {
      if (localPaths.has(entry.path)) continue;
      searchRows.push(entry);
    }
  }

  const visibleRows: VisibleRow[] = [];
  if (currentFolderRow) visibleRows.push(currentFolderRow);
  for (const entry of folders) visibleRows.push({ kind: "entry", entry });
  for (const entry of files) visibleRows.push({ kind: "entry", entry });
  for (const entry of searchRows) visibleRows.push({ kind: "search", entry });

  // Highlight keyed to the (directory, filter) it was set under, clamped to
  // the row count — navigation or filtering derives back to 0 in the same
  // render, with no state-syncing effects.
  const rawHighlightedIndex =
    highlightState !== null && highlightState.dir === directory && highlightState.filter === filter
      ? highlightState.index
      : 0;
  const highlightedIndex = rawHighlightedIndex >= visibleRows.length ? 0 : rawHighlightedIndex;
  const setHighlightedIndex = (next: number | ((current: number) => number)) =>
    setHighlightState((current) => {
      const base =
        current !== null && current.dir === directory && current.filter === filter
          ? current.index
          : 0;
      return { dir: directory, filter, index: typeof next === "function" ? next(base) : next };
    });

  const handleSelectCurrentDirectory = () => {
    const absoluteDirectory = expandedDirectory;
    void onSelectEntry(absoluteDirectory, {
      kind: "directory",
      path: ".",
      name: basename(absoluteDirectory) || absoluteDirectory,
      hasChildren: folders.length > 0 || files.length > 0,
    });
  };

  const handleActivateEntry = (entry: ProjectFileSystemEntry) => {
    if (entry.kind === "directory") {
      // Preserve the `~` prefix while the user keeps drilling in - the typed
      // composer text stays short until they commit a final selection.
      const displayPath = joinDirectoryPath(directory, entry.name);
      onNavigateFolder(displayPath);
    } else {
      // Commit with the fully expanded absolute path so the server receives
      // a stable reference even if the user originally typed `~/`.
      const absolute = joinDirectoryPath(expandedDirectory, entry.name);
      void onSelectEntry(absolute, entry);
    }
  };

  const handleActivateSearchEntry = (entry: ProjectLocalSearchEntry) => {
    if (entry.kind === "directory") {
      onNavigateFolder(entry.path);
      return;
    }
    void onSelectEntry(entry.path, {
      kind: "file",
      path: entry.path,
      name: entry.name,
    });
  };

  const handleActivateRow = (row: VisibleRow) => {
    if (row.kind === "use-current") {
      handleSelectCurrentDirectory();
      return;
    }
    if (row.kind === "search") {
      handleActivateSearchEntry(row.entry);
      return;
    }
    handleActivateEntry(row.entry);
  };

  const parent = parentDirectory(directory);
  const handleGoUp = () => {
    if (parent) onNavigateFolder(parent);
  };

  useImperativeHandle(handleRef, () => ({
    moveHighlight: (direction) => {
      if (visibleRows.length === 0) return;
      setHighlightedIndex((current) => {
        if (direction === "up") {
          return current <= 0 ? visibleRows.length - 1 : current - 1;
        }
        return current >= visibleRows.length - 1 ? 0 : current + 1;
      });
    },
    activateHighlighted: () => {
      const row = visibleRows[highlightedIndex];
      if (!row) return false;
      handleActivateRow(row);
      return true;
    },
  }));

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-highlight-index="${highlightedIndex}"]`,
    );
    node?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex]);

  const headerLabel = directory || rootLabel;
  const visibleCount = visibleRows.length;

  const entryRowStartIndex = currentFolderRow ? 1 : 0;
  const searchRowStartIndex = entryRowStartIndex + folders.length + files.length;
  const isSearchPending = shouldRunFuzzySearch && searchQuery.isFetching && searchRows.length === 0;

  return (
    <Command autoHighlight={false} mode="none">
      <div className={COMPOSER_COMMAND_MENU_SURFACE_CLASS_NAME}>
        <div className="flex items-center gap-2 border-b border-border px-2 py-1.5">
          {parent ? (
            <button
              type="button"
              aria-label={t("chat:localDirectory_goUpDirectory")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={handleGoUp}
              className={cn(
                DIRECTORY_MENU_HEADER_ACTION_CLASS_NAME,
                "inline-flex size-5 items-center justify-center",
              )}
            >
              <ArrowUpIcon className="size-3.5" />
            </button>
          ) : (
            <FolderIcon className="size-3.5 shrink-0 text-[var(--color-text-foreground-tertiary)]" />
          )}
          <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-muted-foreground">
            {headerLabel}
          </span>
          {!isRootDirectory(directory) ? (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={handleSelectCurrentDirectory}
              className={cn(DIRECTORY_MENU_HEADER_ACTION_CLASS_NAME, "px-1.5 py-0.5 text-ui-xs")}
            >
              {t("chat:localDirectory_useThisFolder")}
            </button>
          ) : null}
        </div>
        <div
          ref={listRef}
          className={cn(COMPOSER_PICKER_MENU_POPUP_BODY_CLASS_NAME, "max-h-72")}
          data-slot="menu-popup-body"
        >
          <CommandList className="py-0.5">
            {currentFolderRow ? (
              <CommandGroup>
                <UseCurrentFolderRow
                  directoryLabel={headerLabel}
                  index={0}
                  isHighlighted={highlightedIndex === 0}
                  onHighlight={setHighlightedIndex}
                  onActivate={handleSelectCurrentDirectory}
                />
              </CommandGroup>
            ) : null}
            {currentFolderRow && (folders.length > 0 || files.length > 0) ? (
              <CommandSeparator className="my-0.5" />
            ) : null}
            {folders.length > 0 ? (
              <CommandGroup>
                {folders.map((entry, folderIndex) => {
                  const absoluteIndex = entryRowStartIndex + folderIndex;
                  return (
                    <LocalEntryRow
                      key={`dir:${entry.path}`}
                      entry={entry}
                      index={absoluteIndex}
                      isHighlighted={highlightedIndex === absoluteIndex}
                      onActivate={handleActivateEntry}
                      onHighlight={setHighlightedIndex}
                    />
                  );
                })}
              </CommandGroup>
            ) : null}
            {folders.length > 0 && files.length > 0 ? (
              <CommandSeparator className="my-0.5" />
            ) : null}
            {files.length > 0 ? (
              <CommandGroup>
                {files.map((entry, fileIndex) => {
                  const absoluteIndex = entryRowStartIndex + folders.length + fileIndex;
                  return (
                    <LocalEntryRow
                      key={`file:${entry.path}`}
                      entry={entry}
                      index={absoluteIndex}
                      isHighlighted={highlightedIndex === absoluteIndex}
                      onActivate={handleActivateEntry}
                      onHighlight={setHighlightedIndex}
                    />
                  );
                })}
              </CommandGroup>
            ) : null}
            {searchRows.length > 0 ? (
              <>
                {folders.length > 0 || files.length > 0 ? (
                  <CommandSeparator className="my-0.5" />
                ) : null}
                <CommandGroup>
                  <CommandGroupLabel className="px-2 pt-1.5 pb-1 text-ui-xs font-semibold text-[var(--color-text-foreground-tertiary)]">
                    {t("chat:localDirectory_matchesDeeper")}
                  </CommandGroupLabel>
                  {searchRows.map((entry, searchIndex) => {
                    const absoluteIndex = searchRowStartIndex + searchIndex;
                    return (
                      <LocalSearchRow
                        key={`search:${entry.kind}:${entry.path}`}
                        entry={entry}
                        rootPath={expandedDirectory}
                        index={absoluteIndex}
                        isHighlighted={highlightedIndex === absoluteIndex}
                        onActivate={handleActivateSearchEntry}
                        onHighlight={setHighlightedIndex}
                      />
                    );
                  })}
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </div>
        {isAwaitingHomeDir ? (
          <p className="px-2 py-1.5 text-[var(--color-text-foreground-tertiary)] text-ui-sm">
            {t("chat:waitingForHomeDirectoryFromServer")}
          </p>
        ) : isLoading && visibleCount === 0 ? (
          <p className="px-2 py-1.5 text-[var(--color-text-foreground-tertiary)] text-ui-sm">
            {t("chat:loadingLocalFiles")}
          </p>
        ) : errorMessage ? (
          <p className="px-2 py-1.5 text-destructive/80 text-ui-sm">{errorMessage}</p>
        ) : isSearchPending ? (
          <p className="px-2 py-1.5 text-[var(--color-text-foreground-tertiary)] text-ui-sm">
            {t("chat:searchingNestedFiles")}
          </p>
        ) : visibleCount === 0 ? (
          <p className="px-2 py-1.5 text-[var(--color-text-foreground-tertiary)] text-ui-sm">
            {filter.trim().length > 0
              ? t("chat:localDirectory_noMatches")
              : t("chat:localDirectory_noFilesOrFolders")}
          </p>
        ) : searchQuery.data?.truncated ? (
          <p className="px-2 py-1 text-[var(--color-text-foreground-tertiary)] text-ui-xs">
            {t("chat:localDirectory_showingTopMatches")}
          </p>
        ) : null}
      </div>
    </Command>
  );
}

function UseCurrentFolderRow(props: {
  directoryLabel: string;
  index: number;
  isHighlighted: boolean;
  onHighlight: (index: number) => void;
  onActivate: () => void;
}) {
  const { t } = useTranslation();

  const { directoryLabel, index, isHighlighted, onHighlight, onActivate } = props;
  return (
    <CommandItem
      data-highlight-index={index}
      value="use-current-folder"
      className={directoryMenuRowClassName(isHighlighted)}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onMouseMove={() => {
        if (!isHighlighted) onHighlight(index);
      }}
      onClick={onActivate}
    >
      <FolderIcon className="size-3.5 text-[var(--color-text-foreground-tertiary)]" />
      <div className="min-w-0 flex flex-1 items-center gap-1.5 overflow-hidden">
        <span className="shrink-0 text-ui-sm font-medium text-muted-foreground">
          {t("chat:localDirectory_useThisFolder")}
        </span>
        <span className="truncate text-ui-sm text-[var(--color-text-foreground-tertiary)]">
          {directoryLabel}
        </span>
      </div>
    </CommandItem>
  );
}

function buildSearchRowSubtitle(entry: ProjectLocalSearchEntry, rootPath: string): string {
  const parent = entry.parentPath ?? "";
  if (!parent) return "";
  if (rootPath.length > 0 && parent.startsWith(rootPath)) {
    // Strip the root prefix so long absolute paths don't eat the row; leave a leading
    // separator so the relative hop stays readable (e.g. `/src/components`).
    const relative = parent.slice(rootPath.length);
    if (relative.length === 0) return "";
    if (relative.startsWith("/") || relative.startsWith("\\")) return relative;
    return t("chat:symbol", { value0: relative });
  }
  return parent;
}

function LocalSearchRow(props: {
  entry: ProjectLocalSearchEntry;
  rootPath: string;
  index: number;
  isHighlighted: boolean;
  onActivate: (entry: ProjectLocalSearchEntry) => void;
  onHighlight: (index: number) => void;
}) {
  const { entry, rootPath, index, isHighlighted, onActivate, onHighlight } = props;
  const isDirectory = entry.kind === "directory";
  const subtitle = buildSearchRowSubtitle(entry, rootPath);

  return (
    <CommandItem
      data-highlight-index={index}
      value={`search:${entry.kind}:${entry.path}`}
      className={directoryMenuRowClassName(isHighlighted)}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onMouseMove={() => {
        if (!isHighlighted) onHighlight(index);
      }}
      onClick={() => onActivate(entry)}
    >
      {isDirectory ? (
        <FolderIcon className="size-3.5 text-[var(--color-text-foreground-tertiary)]" />
      ) : (
        <FileIcon className="size-3.5 text-[var(--color-text-foreground-tertiary)]" />
      )}
      <div className="min-w-0 flex flex-1 items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-muted-foreground">
          {entry.name}
        </span>
        {subtitle ? (
          <span className="shrink-0 max-w-[60%] truncate pl-2 text-right text-ui-xs text-[var(--color-text-foreground-tertiary)]">
            {subtitle}
          </span>
        ) : null}
      </div>
    </CommandItem>
  );
}

function LocalEntryRow(props: {
  entry: ProjectFileSystemEntry;
  index: number;
  isHighlighted: boolean;
  onActivate: (entry: ProjectFileSystemEntry) => void;
  onHighlight: (index: number) => void;
}) {
  const { entry, index, isHighlighted, onActivate, onHighlight } = props;
  const isDirectory = entry.kind === "directory";

  return (
    <CommandItem
      data-highlight-index={index}
      value={`${entry.kind}:${entry.path}`}
      className={directoryMenuRowClassName(isHighlighted)}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onMouseMove={() => {
        if (!isHighlighted) onHighlight(index);
      }}
      onClick={() => onActivate(entry)}
    >
      {isDirectory ? (
        <FolderIcon className="size-3.5 text-[var(--color-text-foreground-tertiary)]" />
      ) : (
        <FileIcon className="size-3.5 text-[var(--color-text-foreground-tertiary)]" />
      )}
      <div className="min-w-0 flex flex-1 items-center gap-1.5 overflow-hidden">
        <span className="truncate text-ui-sm font-medium text-muted-foreground">{entry.name}</span>
      </div>
    </CommandItem>
  );
}
