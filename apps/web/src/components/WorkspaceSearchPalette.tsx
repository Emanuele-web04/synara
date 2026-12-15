import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import type { ProjectContentMatch, ProjectEntry } from "@synara/contracts";
import { PROJECT_SEARCH_CONTENT_MIN_QUERY_LENGTH } from "@synara/contracts";
import { normalizeWorkspaceEntrySearchQuery } from "@synara/shared/searchQuery";

import {
  prewarmProjectSearchIndex,
  projectSearchContentQueryOptions,
  projectSearchEntriesQueryOptions,
} from "~/lib/projectReactQuery";
import { buildMatchSegments } from "~/lib/matchHighlight";
import { cn } from "~/lib/utils";
import {
  Command,
  CommandDialog,
  CommandDialogPopup,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
  CommandStatus,
} from "./ui/command";
import { FileEntryIcon } from "./chat/FileEntryIcon";
import {
  isWorkspaceSearchFilesystemPathQuery,
  resolveWorkspaceSearchFilesystemTarget,
} from "./WorkspaceSearchPalette.logic";
import { useTranslation } from "~/i18n";

export type WorkspaceSearchPaletteMode = "files" | "snippets";

const SEARCH_DEBOUNCE_MS = 100;
// About 17 rows are visible at max height; 30 keeps keyboard depth without mounting rows nobody scrolls to.
const SEARCH_LIMIT = 30;
const SEARCH_STALE_TIME_MS = 10_000;

const POPUP_CLASS = "max-w-lg border-transparent before:shadow-none dark:before:shadow-none";

// font-system-ui counters the global input mono font-family rule.
const INPUT_CLASS =
  "font-system-ui h-11 w-full min-w-0 bg-transparent px-3.5 text-ui-lg text-foreground outline-none placeholder:text-muted-foreground";

const LIST_CLASS = "max-h-[min(30rem,60vh)]";

const GROUP_LABEL_CLASS = "px-2.5 pt-1.5 pb-1 font-normal text-ui-sm text-muted-foreground";

// The item base carries a sm:text-sm that would win over an item-level override, so sizes live on inner spans.
const ITEM_CLASS =
  "cursor-pointer gap-2 rounded-lg px-2.5 py-1 text-foreground data-highlighted:bg-[var(--color-background-elevated-secondary)] data-highlighted:text-foreground";

const ICON_CLASS = "size-3.5 text-muted-foreground";

const MUTED_TEXT_CLASS = "text-muted-foreground";

const EMPTY_FILE_ENTRIES: readonly ProjectEntry[] = [];
const EMPTY_SNIPPET_MATCHES: readonly ProjectContentMatch[] = [];

const MODE_COPY: Record<
  WorkspaceSearchPaletteMode,
  {
    groupLabelKey: string;
    placeholderKey: string;
    promptKey: string;
    noResultsKey: string;
    errorKey: string;
  }
> = {
  files: {
    groupLabelKey: "workspace:toolCallDetails_filesSection",
    placeholderKey: "workspace:editor_searchFiles",
    promptKey: "workspace:typeToSearchForFiles",
    noResultsKey: "workspace:matchingFilesEmpty",
    errorKey: "workspace:fileSearchFailed",
  },
  snippets: {
    groupLabelKey: "workspace:searchMatches",
    placeholderKey: "workspace:searchCode",
    promptKey: "workspace:typeAtLeastCharactersToSearchCode",
    noResultsKey: "workspace:providerModelPicker_noMatches",
    errorKey: "workspace:codeSearchFailed",
  },
};

interface WorkspaceSearchPaletteProps {
  open: boolean;
  mode: WorkspaceSearchPaletteMode;
  onOpenChange: (open: boolean) => void;
  cwd: string | null;
  homeDir: string | null;
  onOpenFile: (relativePath: string) => void;
  onOpenDirectory: (relativePath: string) => void;
}

function splitPath(path: string): { base: string; dir: string } {
  const separatorIndex = path.lastIndexOf("/");
  if (separatorIndex === -1) return { base: path, dir: "" };
  return { base: path.slice(separatorIndex + 1), dir: path.slice(0, separatorIndex) };
}

function FileNameText(props: { text: string; query: string }) {
  const segments = buildMatchSegments(props.text, props.query);
  if (!segments) {
    return <span className="text-foreground">{props.text}</span>;
  }
  return (
    <span className={MUTED_TEXT_CLASS}>
      {segments.map((segment) =>
        segment.matched ? (
          <span className="font-medium text-foreground" key={segment.start}>
            {segment.text}
          </span>
        ) : (
          segment.text
        ),
      )}
    </span>
  );
}

function SnippetLineText(props: { text: string; query: string }) {
  const segments = buildMatchSegments(props.text, props.query);
  if (!segments) return <>{props.text}</>;
  return (
    <>
      {segments.map((segment) =>
        segment.matched ? (
          <span className="font-medium text-foreground" key={segment.start}>
            {segment.text}
          </span>
        ) : (
          segment.text
        ),
      )}
    </>
  );
}

// Clip the directory at the head since the deepest folder disambiguates; RTL moves the ellipsis, bdi keeps the path left to right.
function DirectoryText(props: { dir: string; className?: string }) {
  return (
    <span
      className={cn("truncate text-start text-ui", MUTED_TEXT_CLASS, props.className)}
      dir="rtl"
      title={props.dir}
    >
      <bdi dir="ltr">{props.dir}</bdi>
    </span>
  );
}

const FileResultRow = memo(function FileResultRow(props: {
  entry: ProjectEntry;
  index: number;
  highlightQuery: string;
  onOpenFile: (relativePath: string) => void;
  onOpenDirectory: (relativePath: string) => void;
}) {
  const { base, dir } = splitPath(props.entry.path.replace(/\\/g, "/"));
  return (
    <CommandItem
      index={props.index}
      value={`${props.entry.kind}:${props.entry.path}`}
      className={`items-center ${ITEM_CLASS}`}
      onClick={() =>
        props.entry.kind === "directory"
          ? props.onOpenDirectory(props.entry.path)
          : props.onOpenFile(props.entry.path)
      }
    >
      <FileEntryIcon
        pathValue={props.entry.path}
        kind={props.entry.kind}
        colorMode="inherit"
        className={ICON_CLASS}
      />
      <span className="min-w-0 flex-1 truncate text-ui-lg">
        <FileNameText text={base || "Workspace root"} query={props.highlightQuery} />
      </span>
      {dir ? <DirectoryText className="max-w-[45%] shrink-0" dir={dir} /> : null}
    </CommandItem>
  );
});

const SnippetResultRow = memo(function SnippetResultRow(props: {
  match: ProjectContentMatch;
  index: number;
  highlightQuery: string;
  onOpenFile: (relativePath: string) => void;
}) {
  const { base, dir } = splitPath(props.match.path);
  return (
    <CommandItem
      index={props.index}
      value={`snippet:${props.match.path}:${props.match.lineNumber}`}
      className={`items-start py-1.5 ${ITEM_CLASS}`}
      onClick={() => props.onOpenFile(props.match.path)}
    >
      <FileEntryIcon
        pathValue={props.match.path}
        kind="file"
        colorMode="inherit"
        className={`mt-0.5 ${ICON_CLASS}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-ui-lg">
            <FileNameText text={base} query={props.highlightQuery} />
          </span>
          <DirectoryText
            className="max-w-[45%] shrink-0"
            dir={dir ? `${dir}:${props.match.lineNumber}` : `:${props.match.lineNumber}`}
          />
        </div>
        <div className={`truncate font-mono text-ui-sm leading-4 ${MUTED_TEXT_CLASS}`}>
          <SnippetLineText text={props.match.lineText} query={props.highlightQuery} />
        </div>
      </div>
    </CommandItem>
  );
});

export function WorkspaceSearchPalette(props: WorkspaceSearchPaletteProps) {
  return (
    <CommandDialog open={props.open} onOpenChange={props.onOpenChange}>
      <CommandDialogPopup className={POPUP_CLASS}>
        <WorkspaceSearchPaletteContent
          open={props.open}
          mode={props.mode}
          onOpenChange={props.onOpenChange}
          cwd={props.cwd}
          homeDir={props.homeDir}
          onOpenFile={props.onOpenFile}
          onOpenDirectory={props.onOpenDirectory}
        />
      </CommandDialogPopup>
    </CommandDialog>
  );
}

function WorkspaceSearchPaletteContent(props: WorkspaceSearchPaletteProps) {
  const { t } = useTranslation();

  const sourceCopy = MODE_COPY[props.mode];
  const copy = {
    groupLabel: t(sourceCopy.groupLabelKey),
    placeholder: t(sourceCopy.placeholderKey),
    prompt:
      props.mode === "snippets"
        ? t("workspace:typeAtLeastCharactersToSearchCode", {
            value0: PROJECT_SEARCH_CONTENT_MIN_QUERY_LENGTH,
          })
        : t(sourceCopy.promptKey),
    noResults: t(sourceCopy.noResultsKey),
    error: t(sourceCopy.errorKey),
  };

  const [query, setQuery] = useState("");
  const trimmedQuery = query.trim();
  const [debouncedQuery] = useDebouncedValue(trimmedQuery, { wait: SEARCH_DEBOUNCE_MS });

  // The content mounts once per open, so this fires before the first keystroke and the index build overlaps typing.
  useEffect(() => {
    prewarmProjectSearchIndex(props.cwd);
  }, [props.cwd]);

  // Resolve absolute and ~/ queries before enabling the index query so a pasted path never triggers a fuzzy search request.
  const openPathTarget = useMemo(() => {
    if (props.mode !== "files" || trimmedQuery.length === 0) {
      return null;
    }
    return resolveWorkspaceSearchFilesystemTarget(trimmedQuery, props.cwd, props.homeDir);
  }, [props.mode, props.cwd, props.homeDir, trimmedQuery]);
  const isFilesystemPathQuery =
    props.mode === "files" && isWorkspaceSearchFilesystemPathQuery(trimmedQuery);
  const isDebouncedFilesystemPathQuery =
    props.mode === "files" && isWorkspaceSearchFilesystemPathQuery(debouncedQuery);

  const hasUsableQuery =
    props.mode === "files"
      ? trimmedQuery.length > 0
      : trimmedQuery.length >= PROJECT_SEARCH_CONTENT_MIN_QUERY_LENGTH;

  const fileSearchQuery = useQuery(
    projectSearchEntriesQueryOptions({
      cwd: props.cwd,
      query: debouncedQuery,
      limit: SEARCH_LIMIT,
      enabled:
        props.open &&
        props.mode === "files" &&
        debouncedQuery.length > 0 &&
        !isDebouncedFilesystemPathQuery,
      staleTime: SEARCH_STALE_TIME_MS,
    }),
  );

  const snippetSearchQuery = useQuery(
    projectSearchContentQueryOptions({
      cwd: props.cwd,
      query: debouncedQuery,
      limit: SEARCH_LIMIT,
      enabled:
        props.open &&
        props.mode === "snippets" &&
        debouncedQuery.length >= PROJECT_SEARCH_CONTENT_MIN_QUERY_LENGTH,
      staleTime: SEARCH_STALE_TIME_MS,
    }),
  );

  const fileEntries =
    props.mode === "files" && hasUsableQuery && !isFilesystemPathQuery
      ? (fileSearchQuery.data?.entries ?? EMPTY_FILE_ENTRIES)
      : EMPTY_FILE_ENTRIES;
  const snippetMatches =
    props.mode === "snippets" && hasUsableQuery
      ? (snippetSearchQuery.data?.matches ?? EMPTY_SNIPPET_MATCHES)
      : EMPTY_SNIPPET_MATCHES;
  const openPathIndexOffset = openPathTarget ? 1 : 0;

  // Exact item registry so the list clamps its highlight when the result count shrinks instead of pointing at a missing row.
  const itemValues = useMemo(
    () =>
      props.mode === "files"
        ? [
            ...(openPathTarget ? [`${openPathTarget.kind}:${openPathTarget.path}`] : []),
            ...fileEntries.map((entry) => `${entry.kind}:${entry.path}`),
          ]
        : snippetMatches.map((match) => `snippet:${match.path}:${match.lineNumber}`),
    [props.mode, openPathTarget, fileEntries, snippetMatches],
  );

  const activeQuery = props.mode === "files" ? fileSearchQuery : snippetSearchQuery;
  // Previous rows keep rendering while pending; only a settled response may claim no results, or every keystroke would flash it.
  const isSettled = trimmedQuery === debouncedQuery && !activeQuery.isFetching;
  const hasRows = openPathTarget !== null || fileEntries.length > 0 || snippetMatches.length > 0;

  // The server matches a normalized query (leading @ ./ stripped), so highlighting must normalize the same way; content search does not strip.
  const highlightQuery =
    props.mode === "files" ? normalizeWorkspaceEntrySearchQuery(debouncedQuery) : debouncedQuery;

  const { onOpenChange, onOpenFile, onOpenDirectory } = props;
  const handleOpenFile = useCallback(
    (relativePath: string) => {
      onOpenChange(false);
      onOpenFile(relativePath);
    },
    [onOpenChange, onOpenFile],
  );
  const handleOpenDirectory = useCallback(
    (relativePath: string) => {
      onOpenChange(false);
      onOpenDirectory(relativePath);
    },
    [onOpenChange, onOpenDirectory],
  );

  const statusMessage = !hasRows
    ? activeQuery.isError
      ? copy.error
      : hasUsableQuery && isSettled
        ? copy.noResults
        : copy.prompt
    : null;

  return (
    <Command items={itemValues} mode="none">
      <div
        className={cn(
          "border-b",
          hasRows ? "border-[color:var(--color-border)]" : "border-transparent",
        )}
      >
        <AutocompletePrimitive.Input
          autoFocus
          className={INPUT_CLASS}
          placeholder={copy.placeholder}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </div>

      {/* Always-mounted polite live region, sibling of the listbox, so copy is announced and never sits inside role="listbox". */}
      <CommandStatus>
        {statusMessage ? (
          <div className="text-start">
            <div className={GROUP_LABEL_CLASS}>{copy.groupLabel}</div>
            <div className="px-2.5 pt-0.5 pb-2 text-ui-lg text-foreground">{statusMessage}</div>
          </div>
        ) : null}
      </CommandStatus>

      <CommandList className={LIST_CLASS}>
        {props.mode === "files" && openPathTarget ? (
          <CommandGroup>
            <CommandGroupLabel className={GROUP_LABEL_CLASS}>
              {t("workspace:openPath")}
            </CommandGroupLabel>
            <FileResultRow
              entry={openPathTarget}
              index={0}
              highlightQuery=""
              onOpenFile={handleOpenFile}
              onOpenDirectory={handleOpenDirectory}
            />
          </CommandGroup>
        ) : null}
        {props.mode === "files" && fileEntries.length > 0 ? (
          <CommandGroup>
            <CommandGroupLabel className={GROUP_LABEL_CLASS}>{copy.groupLabel}</CommandGroupLabel>
            {fileEntries.map((entry, index) => (
              <FileResultRow
                key={entry.path}
                entry={entry}
                index={openPathIndexOffset + index}
                highlightQuery={highlightQuery}
                onOpenFile={handleOpenFile}
                onOpenDirectory={handleOpenDirectory}
              />
            ))}
          </CommandGroup>
        ) : null}
        {props.mode === "snippets" && snippetMatches.length > 0 ? (
          <CommandGroup>
            <CommandGroupLabel className={GROUP_LABEL_CLASS}>{copy.groupLabel}</CommandGroupLabel>
            {snippetMatches.map((match, index) => (
              <SnippetResultRow
                key={`${match.path}:${match.lineNumber}`}
                match={match}
                index={index}
                highlightQuery={highlightQuery}
                onOpenFile={handleOpenFile}
              />
            ))}
          </CommandGroup>
        ) : null}
      </CommandList>
    </Command>
  );
}
