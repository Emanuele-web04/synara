/**
 * SidebarSearchPalette - Command-style palette for sidebar actions, threads, and projects.
 *
 * Keeps the sidebar search UX aligned with the shared command primitives so
 * keyboard navigation and shortcut labels behave like the rest of the app.
 */
import {
  BugReportIcon,
  CheckIcon,
  ChevronRightIcon,
  DeviceLaptopIcon,
  DownloadIcon,
  FolderAddIcon,
  ImportThreadIcon,
  LayersIcon,
  MoonIcon,
  NewThreadIcon,
  SettingsIcon,
  SidechatIcon,
  SunIcon,
  UsageGaugeIcon,
  FolderIcon,
} from "~/lib/icons";
import {
  type FilesystemBrowseResult,
  ORCHESTRATION_SEARCH_THREADS_MAX_LIMIT,
  ORCHESTRATION_SEARCH_THREADS_MIN_QUERY_LENGTH,
  ProjectImportProvider,
  PROVIDER_DISPLAY_NAMES,
  type ProviderInstanceId,
  type ThreadId,
} from "@synara/contracts";
import { isGenericChatThreadTitle } from "@synara/shared/chatThreads";
import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import { LuArrowLeft, LuCornerLeftUp } from "react-icons/lu";
import { type ComponentType, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { ProjectSidebarIcon } from "./ProjectSidebarIcon";
import { ProviderIcon as SharedProviderIcon } from "./ProviderIcon";
import { readNativeApi } from "~/nativeApi";
import { cn, getNavigatorPlatform, isMacPlatform } from "~/lib/utils";
import { ShortcutKbd } from "./ui/kbd";
import {
  appendBrowsePathSegment,
  canNavigateUp,
  getBrowseDirectoryPath,
  getBrowseLeafPathSegment,
  getBrowseParentPath,
  hasTrailingPathSeparator,
  isExplicitRelativeProjectPath,
  isFilesystemBrowseQuery,
  isUnsupportedWindowsProjectPath,
  normalizeProjectPathForDispatch,
} from "~/lib/projectPaths";

import {
  type SidebarSearchAction,
  type SidebarSearchHost,
  type SidebarSearchProject,
  type SidebarSearchTheme,
  type SidebarSearchThread,
  buildSidebarSearchServerThreadMatches,
  matchSidebarSearchActions,
  matchSidebarSearchProjects,
  matchSidebarSearchThemes,
  matchSidebarSearchThreads,
} from "./SidebarSearchPalette.logic";
import { useKeepAwakeState } from "../hooks/useKeepAwakeState";
import { useTheme } from "../hooks/useTheme";
import { getAvailableCodeThemes, getCodeThemeSeed } from "../theme/theme.logic";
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
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import type { ThreadImportTarget } from "~/lib/threadImport";
import { IMPORT_PROVIDER_LABELS } from "~/projectImport/logic";
import { ImportChatPanel } from "~/projectImport/ImportChatPanel";
import type { SettingsSectionId } from "~/settingsNavigation";
import {
  rankSettingsSearchEntries,
  settingsSearchEntryDescription,
  settingsSearchEntryTarget,
  settingsSearchEntryTitle,
  settingsSectionLabel,
} from "~/settingsSearchIndex";
import { t, useTranslation } from "~/i18n";
import {
  PALETTE_GROUP_LABEL_CLASS,
  PALETTE_ICON_CLASS,
  PALETTE_INPUT_CLASS,
  PALETTE_ITEM_CLASS,
  PALETTE_KBD_CLASS,
  PALETTE_META_CLASS,
  PALETTE_STATUS_CLASS,
  PALETTE_TEXT_CLASS,
} from "./sidebarSearchPaletteStyles";

// Actions that live under the "Settings" heading when the palette is idle.
const SETTINGS_ACTION_IDS: ReadonlySet<string> = new Set([
  "settings",
  "usage-settings",
  "feedback",
]);

export type SidebarSearchPaletteMode = "search" | "import" | "import-projects";

interface SidebarSearchPaletteProps {
  open: boolean;
  mode: SidebarSearchPaletteMode;
  onModeChange: (mode: SidebarSearchPaletteMode) => void;
  onOpenChange: (open: boolean) => void;
  actions: readonly SidebarSearchAction[];
  projects: readonly SidebarSearchProject[];
  threads: readonly SidebarSearchThread[];
  onCreateChat: () => void;
  onCreateThread: () => void;
  onAddProjectPath: (path: string, options?: { createIfMissing?: boolean }) => Promise<void>;
  homeDir: string | null;
  onOpenSettings: (section?: SettingsSectionId, options?: { target?: string }) => void;
  onOpenFeedback: () => void;
  onOpenUsageSettings: () => void;
  onOpenProject: (projectId: string, host?: SidebarSearchHost) => void;
  onOpenThread: (threadId: string, host?: SidebarSearchHost) => void;
  importTargets: readonly ThreadImportTarget[];
  onImportThread: (target: ThreadImportTarget, externalId: string) => Promise<void>;
  onImportProjects: (providers: readonly ProjectImportProvider[]) => void;
  /** Opens a conversation that a single-chat import created or found already imported. */
  onOpenImportedThread: (threadId: ThreadId) => void;
}

// Second page of the "Import projects" command: pick which local tool to import from.
function actionHandler(
  actionId: string,
  props: Pick<
    SidebarSearchPaletteProps,
    "onCreateChat" | "onCreateThread" | "onOpenFeedback" | "onOpenSettings" | "onOpenUsageSettings"
  >,
): (() => void) | null {
  switch (actionId) {
    case "new-chat":
      return props.onCreateChat;
    case "new-thread":
      return props.onCreateThread;
    case "settings":
      return props.onOpenSettings;
    case "feedback":
      return props.onOpenFeedback;
    case "usage-settings":
      return props.onOpenUsageSettings;
    default:
      return null;
  }
}

type IconComponent = ComponentType<{ className?: string }>;

const ACTION_ICONS: Record<string, IconComponent> = {
  "new-chat": SidechatIcon,
  "new-thread": NewThreadIcon,
  "add-project": FolderAddIcon,
  "import-thread": ImportThreadIcon,
  "import-projects": DownloadIcon,
  feedback: BugReportIcon,
  settings: SettingsIcon,
  "usage-settings": UsageGaugeIcon,
};

const BROWSE_STALE_TIME_MS = 10_000;
const THREAD_SEARCH_DEBOUNCE_MS = 150;
const THREAD_SEARCH_STALE_TIME_MS = 10_000;

const EMPTY_BROWSE_ENTRIES: FilesystemBrowseResult["entries"] = [];

function expandHomeInPath(value: string, homeDir: string | null): string {
  if (!homeDir) return value;
  if (value === "~") return homeDir;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return `${homeDir}${value.slice(1)}`;
  }
  return value;
}

type ThemeCommandItem = {
  description: string;
  id: string;
  isActive: boolean;
  label: string;
  mode: "system" | "light" | "dark";
};

function queryTokens(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function hasTokenEqual(query: string, token: string): boolean {
  return queryTokens(query).includes(token);
}

function createThemeCommandItem(
  mode: ThemeCommandItem["mode"],
  activeMode: ThemeCommandItem["mode"],
): ThemeCommandItem {
  if (mode === "system") {
    return {
      id: "theme-command:system",
      label: t("workspace:searchPalette_themeSwitchToSystem"),
      description: t("workspace:matchYourOSAppearanceSetting"),
      mode,
      isActive: activeMode === mode,
    };
  }

  return {
    id: `theme-command:${mode}`,
    label: t("workspace:switchToTheme", { value0: mode }),
    description:
      mode === "light"
        ? t("workspace:themeOptions_lightDescription")
        : t("workspace:themeOptions_darkDescription"),
    mode,
    isActive: activeMode === mode,
  };
}

// Treat any token of length >= 2 that is a prefix of `keyword` as a match,
// so typing `th` / `the` already starts surfacing theme actions.
function hasTokenPrefixOf(query: string, keyword: string): boolean {
  return queryTokens(query).some((token) => token.length >= 2 && keyword.startsWith(token));
}

// Keep the palette quiet by default, then expose focused appearance actions
// once the user is clearly asking about theme modes.
function buildThemeCommandItems(input: {
  query: string;
  resolvedTheme: "light" | "dark";
  theme: "system" | "light" | "dark";
}): ThemeCommandItem[] {
  const normalizedQuery = input.query.trim().toLowerCase();
  if (!normalizedQuery) {
    return [];
  }

  if (
    hasTokenEqual(normalizedQuery, "system") ||
    hasTokenEqual(normalizedQuery, "auto") ||
    hasTokenEqual(normalizedQuery, "automatic") ||
    hasTokenEqual(normalizedQuery, "os")
  ) {
    return [createThemeCommandItem("system", input.theme)];
  }

  if (hasTokenEqual(normalizedQuery, "light")) {
    return [
      createThemeCommandItem("light", input.theme),
      createThemeCommandItem("system", input.theme),
    ];
  }

  if (hasTokenEqual(normalizedQuery, "dark")) {
    return [
      createThemeCommandItem("dark", input.theme),
      createThemeCommandItem("system", input.theme),
    ];
  }

  if (
    hasTokenPrefixOf(normalizedQuery, "theme") ||
    hasTokenPrefixOf(normalizedQuery, "appearance")
  ) {
    const nextMode = input.resolvedTheme === "dark" ? "light" : "dark";
    return [
      createThemeCommandItem(nextMode, input.theme),
      createThemeCommandItem("system", input.theme),
    ];
  }

  return [];
}

function CodeThemeBadge(props: { accent: string; background: string; foreground: string }) {
  const { t } = useTranslation();

  return (
    <span
      aria-hidden="true"
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border font-medium text-ui-xs leading-none tracking-[-0.01em]"
      style={{
        backgroundColor: props.background,
        borderColor: `${props.foreground}26`,
        color: props.accent,
      }}
    >
      {t("workspace:aa")}
    </span>
  );
}

const THEME_MODE_ICONS: Record<"system" | "light" | "dark", IconComponent> = {
  system: DeviceLaptopIcon,
  light: SunIcon,
  dark: MoonIcon,
};

function threadMatchLabel(input: {
  matchKind: "message" | "project" | "title" | "host";
  messageMatchCount: number;
}): string | null {
  if (input.matchKind === "message") {
    return input.messageMatchCount > 1
      ? t("workspace:chatHits", { value0: input.messageMatchCount })
      : t("workspace:chatMatch");
  }
  if (input.matchKind === "project") {
    return t("workspace:projectMatch");
  }
  if (input.matchKind === "host") {
    return "Computer match";
  }
  return null;
}

function tokenizeHighlightQuery(query: string): string[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .filter((token, index, allTokens) => allTokens.indexOf(token) === index);
  return tokens.toSorted((left, right) => right.length - left.length);
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function HighlightedText(props: { text: string; query: string; className?: string }) {
  const tokens = tokenizeHighlightQuery(props.query);
  let segments: Array<{ key: string; text: string; highlighted: boolean }>;
  if (tokens.length === 0) {
    segments = [{ key: "full", text: props.text, highlighted: false }];
  } else {
    const pattern = new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "gi");
    const parts = props.text.split(pattern).filter((part) => part.length > 0);
    let offset = 0;
    segments = parts.map((part) => {
      const segment = {
        key: `${offset}-${part.length}`,
        text: part,
        highlighted: tokens.some((token) => token === part.toLowerCase()),
      };
      offset += part.length;
      return segment;
    });
  }

  return (
    <span className={props.className}>
      {segments.map((segment) =>
        segment.highlighted ? (
          <mark
            key={segment.key}
            className="rounded-[3px] bg-amber-200/80 px-[1px] text-current dark:bg-amber-300/25"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={segment.key}>{segment.text}</span>
        ),
      )}
    </span>
  );
}

export function SidebarSearchPalette(props: SidebarSearchPaletteProps) {
  const { t } = useTranslation();
  const keepAwakeAvailable = useKeepAwakeState()?.available === true;

  const { activeTheme, resolvedTheme, setCodeThemeId, setTheme, theme } = useTheme();
  const [query, setQuery] = useState("");
  const [highlightedItemValue, setHighlightedItemValue] = useState<string | null>(null);
  // Codex and Claude Code chats are found by the project-import lookup; the account +
  // ID form stays for the other agents, behind one row.
  const legacyImportTargets = useMemo(
    () =>
      props.importTargets.filter(
        (target) => target.provider !== "codex" && target.provider !== "claudeAgent",
      ),
    [props.importTargets],
  );
  const [importOtherAgents, setImportOtherAgents] = useState(false);
  const [importTargetId, setImportTargetId] = useState<ProviderInstanceId | null>(
    legacyImportTargets[0]?.instanceId ?? null,
  );
  const [importId, setImportId] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  // Derived fallback (no syncing effect): an unavailable provider renders as
  // the first available one, and the user's pick resurfaces if it comes back.
  const importTarget =
    legacyImportTargets.find((target) => target.instanceId === importTargetId) ??
    legacyImportTargets[0] ??
    null;
  const importProvider = importTarget?.provider ?? "cursor";
  // Error keyed to the query it was produced for: editing the query derives
  // straight back to null with no state-clearing effect.
  const [addProjectErrorState, setAddProjectErrorState] = useState<{
    query: string;
    message: string;
  } | null>(null);
  const [isAddingProject, setIsAddingProject] = useState(false);
  const addProjectError =
    addProjectErrorState !== null && addProjectErrorState.query === query
      ? addProjectErrorState.message
      : null;
  const setAddProjectError = (message: string | null) =>
    setAddProjectErrorState(message === null ? null : { query, message });

  useEffect(() => {
    if (props.open) {
      return;
    }
    // Timeout-0 keeps the reset writes asynchronous (the palette is already
    // hidden), which keeps this component eligible for React Compiler.
    const timeoutId = window.setTimeout(() => {
      setQuery("");
      setHighlightedItemValue(null);
      setImportTargetId(legacyImportTargets[0]?.instanceId ?? null);
      setImportOtherAgents(false);
      setImportId("");
      setImportError(null);
      setIsImporting(false);
      setAddProjectErrorState(null);
      setIsAddingProject(false);
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [legacyImportTargets, props.open]);

  const platform = getNavigatorPlatform();
  // Read before the query helpers below: the compiler treats `platform` as
  // possibly mutated by each call, which would otherwise widen `trimmedQuery`'s
  // mutable range past the thread-search memos.
  const isMac = isMacPlatform(platform);
  const trimmedQuery = query.trim();
  const unsupportedWindowsPath = isUnsupportedWindowsProjectPath(trimmedQuery, platform);
  const isBrowsing = trimmedQuery.length > 0 && isFilesystemBrowseQuery(trimmedQuery, platform);
  const canBrowse = isBrowsing && !unsupportedWindowsPath;
  const browseDirectoryPath = canBrowse ? getBrowseDirectoryPath(query) : "";
  const leafSegment =
    canBrowse && !hasTrailingPathSeparator(query) ? getBrowseLeafPathSegment(query) : "";
  const expandedBrowsePath = canBrowse ? expandHomeInPath(browseDirectoryPath, props.homeDir) : "";

  const { data: browseResult, isFetching: isBrowseFetching } =
    useQuery<FilesystemBrowseResult | null>({
      queryKey: ["sidebar-palette-browse", expandedBrowsePath],
      queryFn: async () => {
        if (!canBrowse || expandedBrowsePath.length === 0) return null;
        const api = readNativeApi();
        if (!api) return null;
        return await api.filesystem.browse({ partialPath: expandedBrowsePath });
      },
      enabled: canBrowse && expandedBrowsePath.length > 0,
      staleTime: BROWSE_STALE_TIME_MS,
    });

  const browseEntries = browseResult?.entries ?? EMPTY_BROWSE_ENTRIES;
  const lowerFilter = leafSegment.toLowerCase();
  const showHidden = leafSegment.startsWith(".");
  const filteredBrowseEntries = browseEntries.filter(
    (entry) =>
      entry.name.toLowerCase().startsWith(lowerFilter) &&
      (showHidden || !entry.name.startsWith(".")),
  );

  const exactBrowseEntry =
    leafSegment.length === 0
      ? null
      : (filteredBrowseEntries.find((entry) => entry.name === leafSegment) ?? null);

  const browseParentPath = canBrowse ? getBrowseParentPath(query) : null;
  const canBrowseUp = canBrowse && canNavigateUp(query);

  const matchedActions = isBrowsing ? [] : matchSidebarSearchActions(props.actions, query);
  // Idle: "Quick actions" then "Settings", like the ⌘P menu. Searching: one flat
  // "Actions" group so a query never has to guess which heading a hit sits under.
  const quickActions = query
    ? matchedActions
    : matchedActions.filter((action) => !SETTINGS_ACTION_IDS.has(action.id));
  const settingsActions = query
    ? []
    : matchedActions.filter((action) => SETTINGS_ACTION_IDS.has(action.id));
  const themeCommandItems = buildThemeCommandItems({
    query,
    resolvedTheme,
    theme,
  });
  const currentCodeThemeItems: SidebarSearchTheme[] = getAvailableCodeThemes(resolvedTheme).map(
    (option) => ({
      id: `theme-code:${resolvedTheme}:${option.id}`,
      type: "code-theme",
      label: option.label,
      description: t("workspace:applyToTheCurrentThemeSlot", { value0: resolvedTheme }),
      keywords: ["appearance", "theme", resolvedTheme, option.id],
      codeThemeId: option.id,
      variant: resolvedTheme,
      isActive: activeTheme.codeThemeId === option.id,
    }),
  );
  const matchedCurrentThemes =
    isBrowsing || query.trim().length === 0
      ? []
      : matchSidebarSearchThemes(currentCodeThemeItems, query);
  const showThemeSection =
    !isBrowsing &&
    query.trim().length > 0 &&
    (themeCommandItems.length > 0 || matchedCurrentThemes.length > 0);
  const matchedProjects = isBrowsing ? [] : matchSidebarSearchProjects(props.projects, query);
  // Message bodies are only loaded for recently opened threads, so message
  // matches for the rest come from the server's persisted history.
  const [debouncedThreadQuery] = useDebouncedValue(trimmedQuery, {
    wait: THREAD_SEARCH_DEBOUNCE_MS,
  });
  const { data: serverThreadSearch } = useQuery({
    queryKey: ["sidebar-palette-thread-search", debouncedThreadQuery],
    queryFn: async () => {
      const api = readNativeApi();
      if (!api) return null;
      const result = await api.orchestration.searchThreads({
        query: debouncedThreadQuery,
        limit: ORCHESTRATION_SEARCH_THREADS_MAX_LIMIT,
      });
      return { query: debouncedThreadQuery, matches: result.matches };
    },
    enabled:
      props.open &&
      !isBrowsing &&
      debouncedThreadQuery.length >= ORCHESTRATION_SEARCH_THREADS_MIN_QUERY_LENGTH,
    staleTime: THREAD_SEARCH_STALE_TIME_MS,
    placeholderData: (previous) => previous,
  });
  const serverThreadMatches = useMemo(
    () =>
      trimmedQuery.length >= ORCHESTRATION_SEARCH_THREADS_MIN_QUERY_LENGTH
        ? buildSidebarSearchServerThreadMatches(serverThreadSearch, trimmedQuery)
        : undefined,
    [serverThreadSearch, trimmedQuery],
  );
  const matchedSettings = isBrowsing
    ? []
    : rankSettingsSearchEntries(query, 12, { keepAwakeAvailable });
  // Scoring normalizes and scans every message of every thread; keep it keyed
  // on the thread set and query so highlight/keyboard/state re-renders and
  // unrelated store flushes do not rescore the whole workspace.
  const matchedThreads = useMemo(
    () =>
      isBrowsing
        ? []
        : matchSidebarSearchThreads(props.threads, query, undefined, serverThreadMatches),
    [isBrowsing, props.threads, query, serverThreadMatches],
  );
  const hasSearchResults =
    matchedActions.length > 0 ||
    themeCommandItems.length > 0 ||
    matchedCurrentThemes.length > 0 ||
    matchedSettings.length > 0 ||
    matchedProjects.length > 0 ||
    matchedThreads.length > 0;
  const importFieldLabel = t("workspace:searchPalette_sessionId");
  const importPlaceholder =
    importProvider === "cursor"
      ? t("workspace:pasteACursorSessionId")
      : importProvider === "droid"
        ? t("workspace:pasteADroidSessionId")
        : importProvider === "opencode"
          ? t("workspace:pasteAnOpenCodeSessionId")
          : t("workspace:pasteACodexThreadId");

  const hasHighlightedFolderItem =
    highlightedItemValue !== null && highlightedItemValue.startsWith("folder:");
  const hasHighlightedBrowseItem =
    hasHighlightedFolderItem || highlightedItemValue === "__browse_up__";

  const highlightedFolderPath = hasHighlightedFolderItem
    ? (highlightedItemValue?.slice("folder:".length) ?? null)
    : null;

  const willCreateMissingFolder =
    canBrowse &&
    !hasHighlightedFolderItem &&
    trimmedQuery.length > 0 &&
    !hasTrailingPathSeparator(query) &&
    exactBrowseEntry === null &&
    !isBrowseFetching;

  const browseSubmitLabel = willCreateMissingFolder
    ? t("workspace:createAdd")
    : t("workspace:models_add");

  const resolveBrowseSubmitPath = (): string => {
    if (highlightedFolderPath) {
      return normalizeProjectPathForDispatch(highlightedFolderPath);
    }
    const raw = hasTrailingPathSeparator(query)
      ? (browseResult?.parentPath ?? expandHomeInPath(trimmedQuery, props.homeDir))
      : (exactBrowseEntry?.fullPath ?? expandHomeInPath(trimmedQuery, props.homeDir));
    return normalizeProjectPathForDispatch(raw);
  };

  const submitBrowsePath = async () => {
    if (isAddingProject) return;
    if (trimmedQuery.length === 0 && !highlightedFolderPath) {
      setAddProjectError(t("workspace:searchPalette_enterFolderPath"));
      return;
    }
    if (unsupportedWindowsPath) {
      setAddProjectError(t("workspace:windowsPathsAreNotSupportedOnThisPlatform"));
      return;
    }
    if (!highlightedFolderPath && isExplicitRelativeProjectPath(trimmedQuery)) {
      setAddProjectError(t("workspace:relativePathsAreNotSupportedUseAnAbsolutePath"));
      return;
    }
    setIsAddingProject(true);
    setAddProjectError(null);
    // Promise chain instead of async/try-finally: React Compiler does not yet
    // support try/finally, and it would skip optimizing this whole component.
    void Promise.resolve(
      props.onAddProjectPath(resolveBrowseSubmitPath(), {
        createIfMissing: willCreateMissingFolder,
      }),
    )
      .then(() => {
        props.onOpenChange(false);
      })
      .catch((cause: unknown) => {
        setAddProjectError(
          cause instanceof Error ? cause.message : t("workspace:searchPalette_failedToAddProject"),
        );
      })
      .finally(() => {
        setIsAddingProject(false);
      });
  };

  const submitModifierLabel = isMac ? "⌘" : "Ctrl";

  const handleBrowseInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!isBrowsing) return;
    const isModifierPressed = isMac ? event.metaKey : event.ctrlKey;
    if (
      event.key === "Enter" &&
      (!hasHighlightedBrowseItem || (isModifierPressed && hasHighlightedFolderItem))
    ) {
      event.preventDefault();
      void submitBrowsePath();
      return;
    }
    if (
      event.key === "Backspace" &&
      hasTrailingPathSeparator(query) &&
      browseParentPath &&
      event.currentTarget.selectionStart === query.length &&
      event.currentTarget.selectionEnd === query.length
    ) {
      event.preventDefault();
      setQuery(browseParentPath);
    }
  };

  const submitImport = () => {
    const normalizedImportId = importId.trim();
    if (!normalizedImportId || !importTarget || isImporting) {
      return;
    }
    setImportError(null);
    setIsImporting(true);
    void Promise.resolve(props.onImportThread(importTarget, normalizedImportId))
      .then(() => {
        props.onOpenChange(false);
      })
      .catch((error: unknown) => {
        setImportError(
          error instanceof Error
            ? error.message
            : t("workspace:searchPalette_failedToImportThread"),
        );
      })
      .finally(() => {
        setIsImporting(false);
      });
  };

  const renderActionItem = (action: SidebarSearchAction) => {
    const onSelect = action.run ?? actionHandler(action.id, props);
    const Icon = action.icon ?? ACTION_ICONS[action.id];
    return (
      <CommandItem
        key={action.id}
        value={`action:${action.id}`}
        className={PALETTE_ITEM_CLASS}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={() => {
          if (action.id === "import-thread") {
            setImportError(null);
            setImportId("");
            setImportTargetId(legacyImportTargets[0]?.instanceId ?? null);
            setImportOtherAgents(false);
            props.onModeChange("import");
            return;
          }
          if (action.id === "import-projects") {
            setQuery("");
            props.onModeChange("import-projects");
            return;
          }
          if (!onSelect) return;
          props.onOpenChange(false);
          onSelect();
        }}
      >
        {Icon ? (
          <Icon className={PALETTE_ICON_CLASS} />
        ) : (
          <span className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <span className={PALETTE_TEXT_CLASS}>{action.label}</span>
        {action.metaLabel ? <span className={PALETTE_META_CLASS}>{action.metaLabel}</span> : null}
        {action.shortcutLabel ? (
          <ShortcutKbd shortcutLabel={action.shortcutLabel} className={PALETTE_KBD_CLASS} />
        ) : null}
        {action.id === "import-projects" ? (
          <ChevronRightIcon className={PALETTE_ICON_CLASS} />
        ) : null}
      </CommandItem>
    );
  };

  const normalizedSourceQuery = query.trim().toLowerCase();
  const importProjectsSources = [
    { id: "all", label: t("workspace:fromAllTools"), providers: ProjectImportProvider.literals },
    ...ProjectImportProvider.literals.map((provider) => ({
      id: provider,
      label: t("workspace:projectImport_fromProvider", {
        provider: IMPORT_PROVIDER_LABELS[provider],
      }),
      providers: [provider],
    })),
  ].filter((source) => source.label.toLowerCase().includes(normalizedSourceQuery));

  return (
    <CommandDialog open={props.open} onOpenChange={props.onOpenChange}>
      <CommandDialogPopup className="max-w-lg rounded-3xl border-transparent before:rounded-[calc(var(--radius-3xl)-1px)] before:shadow-none dark:before:shadow-none">
        {props.mode === "import" && !importOtherAgents ? (
          <ImportChatPanel
            onBack={() => props.onModeChange("search")}
            onClose={() => props.onOpenChange(false)}
            onOpenThread={props.onOpenImportedThread}
            onImportProjects={() => props.onImportProjects(ProjectImportProvider.literals)}
            otherAgents={
              legacyImportTargets.length > 0
                ? {
                    names: [
                      ...new Set(
                        legacyImportTargets.map(
                          (target) => PROVIDER_DISPLAY_NAMES[target.provider],
                        ),
                      ),
                    ].join(", "),
                    open: () => {
                      setImportError(null);
                      setImportId("");
                      setImportOtherAgents(true);
                    },
                  }
                : null
            }
          />
        ) : props.mode === "import" ? (
          <div className="flex flex-col overflow-hidden">
            <div className="border-b border-border px-4 py-3">
              <div className="flex items-start gap-3">
                <Button
                  size="icon"
                  variant="ghost"
                  className="-ml-1 mt-[-2px] size-8 shrink-0"
                  aria-label={t("common:app_back")}
                  onClick={() => {
                    setImportError(null);
                    setImportOtherAgents(false);
                  }}
                >
                  <LuArrowLeft className="size-4" />
                </Button>
                <div>
                  <p className="text-ui-lg leading-snug font-medium text-foreground">
                    {t("workspace:searchPalette_importTitle")}
                  </p>
                  <p className="mt-1 text-ui leading-snug text-muted-foreground">
                    {t("workspace:searchPalette_importDescription")}
                  </p>
                </div>
              </div>
            </div>
            <div className="space-y-4 px-4 py-4">
              <div className="space-y-2">
                <p className="text-ui leading-snug font-medium text-muted-foreground">
                  {t("workspace:models_customModelProvider")}
                </p>
                <div
                  role="radiogroup"
                  aria-label={t("workspace:providerAccount")}
                  className="grid max-h-44 grid-cols-1 gap-2 overflow-y-auto overscroll-contain pe-1 sm:grid-cols-2"
                  data-testid="import-target-options"
                >
                  {legacyImportTargets.map((target) => (
                    <Button
                      key={target.instanceId}
                      role="radio"
                      aria-checked={importTarget?.instanceId === target.instanceId}
                      aria-label={t("workspace:symbol2", {
                        value0: target.label,
                        value1: PROVIDER_DISPLAY_NAMES[target.provider],
                      })}
                      className="h-auto min-h-11 w-full min-w-0 justify-start gap-2 rounded-lg px-3 py-2 text-left aria-checked:bg-muted aria-checked:hover:bg-muted/80 sm:h-auto sm:w-full"
                      variant="outline"
                      onClick={() => setImportTargetId(target.instanceId)}
                    >
                      <SharedProviderIcon provider={target.provider} className="size-[15px]" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui font-medium">{target.label}</span>
                        <span className="block truncate text-ui-xs text-muted-foreground">
                          {PROVIDER_DISPLAY_NAMES[target.provider]}
                        </span>
                      </span>
                    </Button>
                  ))}
                </div>
                {legacyImportTargets.length === 0 ? (
                  <p className="text-ui leading-snug text-muted-foreground">
                    {t("workspace:noConnectedProvidersExposeChatImportInThisBuild")}
                  </p>
                ) : null}
              </div>
              <div className="space-y-2">
                <p className="text-ui leading-snug font-medium text-muted-foreground">
                  {importFieldLabel}
                </p>
                <Input
                  autoFocus
                  nativeInput
                  placeholder={importPlaceholder}
                  value={importId}
                  disabled={legacyImportTargets.length === 0}
                  onChange={(event) => setImportId(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void submitImport();
                    }
                  }}
                />
                <p className="text-ui leading-snug text-muted-foreground">
                  {importProvider === "cursor"
                    ? t("workspace:cursorResumesAPersistedSessionBySessionId")
                    : importProvider === "droid"
                      ? t("workspace:droidResumesAPersistedSessionBySessionId")
                      : importProvider === "opencode"
                        ? t("workspace:openCodeResumesAPersistedSessionBySessionId")
                        : t("workspace:ohMyPiResumesAPersistedSessionBySession")}
                </p>
              </div>
              {importError ? (
                <p className="rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2 text-ui leading-snug text-destructive">
                  {importError}
                </p>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setImportError(null);
                    props.onOpenChange(false);
                  }}
                >
                  {t("common:form_cancel")}
                </Button>
                <Button
                  disabled={
                    legacyImportTargets.length === 0 || importId.trim().length === 0 || isImporting
                  }
                  onClick={submitImport}
                >
                  {isImporting
                    ? t("workspace:searchPalette_importing")
                    : t("workspace:theme_import")}
                </Button>
              </div>
            </div>
          </div>
        ) : props.mode === "import-projects" ? (
          <Command autoHighlight="always" mode="none">
            <div className="flex items-center ps-2">
              <Button
                size="icon"
                variant="ghost"
                aria-label={t("workspace:backToCommands")}
                className="size-7 shrink-0"
                onClick={() => {
                  setQuery("");
                  props.onModeChange("search");
                }}
              >
                <LuArrowLeft className="size-3.5" />
              </Button>
              <AutocompletePrimitive.Input
                autoFocus
                className={cn(PALETTE_INPUT_CLASS, "ps-2")}
                placeholder={t("workspace:importProjectsFrom")}
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Backspace" && query.length === 0) {
                    event.preventDefault();
                    props.onModeChange("search");
                  }
                }}
              />
            </div>
            <CommandList className="max-h-[min(30rem,60vh)] not-empty:px-1.5 not-empty:pt-0 not-empty:pb-2">
              {importProjectsSources.length > 0 ? (
                <CommandGroup>
                  <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                    <span>{t("workspace:importProjects")}</span>
                  </CommandGroupLabel>
                  {importProjectsSources.map((source) => (
                    <CommandItem
                      key={source.id}
                      value={`import-projects:${source.id}`}
                      className={PALETTE_ITEM_CLASS}
                      onMouseDown={(event) => {
                        event.preventDefault();
                      }}
                      onClick={() => {
                        props.onOpenChange(false);
                        props.onImportProjects(source.providers);
                      }}
                    >
                      <span className="flex shrink-0 items-center gap-1">
                        {source.id === "all" ? (
                          <LayersIcon className={PALETTE_ICON_CLASS} />
                        ) : (
                          source.providers.map((provider) => (
                            <SharedProviderIcon
                              key={provider}
                              provider={provider}
                              className={PALETTE_ICON_CLASS}
                            />
                          ))
                        )}
                      </span>
                      <span className={PALETTE_TEXT_CLASS}>{source.label}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
            </CommandList>
            <CommandStatus className="p-0">
              {importProjectsSources.length === 0 ? (
                <div className={PALETTE_STATUS_CLASS}>{t("workspace:noMatchingImportSource")}</div>
              ) : null}
            </CommandStatus>
          </Command>
        ) : (
          <>
            <Command
              autoHighlight={isBrowsing ? false : "always"}
              mode="none"
              onItemHighlighted={(value) => {
                setHighlightedItemValue(typeof value === "string" ? value : null);
              }}
            >
              {/* Bare input, no hairline: the header row IS the input, like ⌘P. */}
              <div className="relative">
                <AutocompletePrimitive.Input
                  autoFocus
                  className={cn(
                    PALETTE_INPUT_CLASS,
                    isBrowsing ? (willCreateMissingFolder ? "pe-36" : "pe-24") : undefined,
                  )}
                  placeholder={
                    isBrowsing
                      ? t("workspace:enterProjectPathEGProjectsMyApp")
                      : t("workspace:searchChatsOrRunACommand")
                  }
                  value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={handleBrowseInputKeyDown}
                />
                {isBrowsing ? (
                  <Button
                    variant="outline"
                    size="xs"
                    tabIndex={-1}
                    className="-translate-y-1/2 absolute end-3 top-1/2 gap-1.5 pe-1 ps-2"
                    disabled={
                      isAddingProject ||
                      unsupportedWindowsPath ||
                      (trimmedQuery.length === 0 && !highlightedFolderPath) ||
                      (!highlightedFolderPath && isExplicitRelativeProjectPath(trimmedQuery))
                    }
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => void submitBrowsePath()}
                    title={
                      hasHighlightedFolderItem
                        ? t("workspace:highlightedFolderEnter", {
                            value0: browseSubmitLabel,
                            value1: submitModifierLabel,
                          })
                        : t("workspace:enter", { value0: browseSubmitLabel })
                    }
                  >
                    <span>{browseSubmitLabel}</span>
                    <ShortcutKbd
                      shortcutLabel={
                        hasHighlightedFolderItem ? `${submitModifierLabel} Enter` : "Enter"
                      }
                      groupClassName="-me-0.5"
                    />
                  </Button>
                ) : null}
              </div>
              <CommandList className="max-h-[min(30rem,60vh)] not-empty:px-1.5 not-empty:pt-0 not-empty:pb-2">
                {canBrowse && (canBrowseUp || filteredBrowseEntries.length > 0) ? (
                  <CommandGroup>
                    {canBrowseUp ? (
                      <CommandItem
                        key="browse-up"
                        value="__browse_up__"
                        className={PALETTE_ITEM_CLASS}
                        onMouseDown={(event) => {
                          event.preventDefault();
                        }}
                        onClick={() => {
                          if (browseParentPath) setQuery(browseParentPath);
                        }}
                      >
                        <LuCornerLeftUp className={PALETTE_ICON_CLASS} />
                        <span className={PALETTE_TEXT_CLASS}>..</span>
                      </CommandItem>
                    ) : null}
                    {filteredBrowseEntries.map((entry) => (
                      <CommandItem
                        key={entry.fullPath}
                        value={`folder:${entry.fullPath}`}
                        className={PALETTE_ITEM_CLASS}
                        onMouseDown={(event) => {
                          event.preventDefault();
                        }}
                        onClick={() => setQuery(appendBrowsePathSegment(query, entry.name))}
                      >
                        <FolderIcon className={PALETTE_ICON_CLASS} />
                        <span className={PALETTE_TEXT_CLASS}>{entry.name}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : null}

                {/* Recent threads lead when idle (mirrors the Ctrl+Tab switcher order);
                    with a query the group turns into the thread matches. */}
                {!isBrowsing && matchedThreads.length > 0 ? (
                  <CommandGroup>
                    <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                      <span>{query ? t("chat:views_threads") : t("workspace:recentChats")}</span>
                    </CommandGroupLabel>
                    {matchedThreads.map(({ id, matchKind, messageMatchCount, snippet, thread }) => {
                      const matchLabel = threadMatchLabel({ matchKind, messageMatchCount });
                      const normalizedQuery = trimmedQuery.replaceAll(/\s+/g, " ").toLowerCase();
                      const matchContext =
                        snippet ??
                        (matchKind === "host"
                          ? thread.host?.name
                          : matchKind === "project"
                            ? [
                                ...new Set([
                                  thread.projectName,
                                  thread.projectRemoteName,
                                  thread.spaceName,
                                ]),
                              ]
                                .filter((name) =>
                                  name
                                    .trim()
                                    .replaceAll(/\s+/g, " ")
                                    .toLowerCase()
                                    .includes(normalizedQuery),
                                )
                                .join(" · ")
                            : null);
                      return (
                        <CommandItem
                          key={id}
                          value={id}
                          disabled={thread.host?.unavailable}
                          className={cn(PALETTE_ITEM_CLASS, matchContext ? "py-1" : undefined)}
                          onMouseDown={(event) => {
                            event.preventDefault();
                          }}
                          onClick={() => {
                            if (thread.host?.unavailable) return;
                            props.onOpenChange(false);
                            if (thread.host) props.onOpenThread(thread.id, thread.host);
                            else props.onOpenThread(thread.id);
                          }}
                        >
                          <span className="flex size-3.5 shrink-0 items-center justify-center">
                            {isGenericChatThreadTitle(thread.title) ? null : (
                              <SharedProviderIcon
                                provider={thread.provider}
                                className={PALETTE_ICON_CLASS}
                              />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline gap-3">
                              <div className={PALETTE_TEXT_CLASS}>
                                <HighlightedText
                                  text={thread.title || "Untitled thread"}
                                  query={query}
                                />
                              </div>
                              {/* Keep the idle row compact; metadata search context appears below. */}
                              <span className={cn(PALETTE_META_CLASS, "flex min-w-0 gap-2")}>
                                <span className="min-w-0 truncate">{thread.projectName}</span>
                                {thread.host ? (
                                  <span className="min-w-0 truncate" title={thread.host.name}>
                                    <HighlightedText text={thread.host.name} query={query} />
                                    {thread.host.unavailable ? " · Unavailable" : null}
                                  </span>
                                ) : null}
                              </span>
                            </div>
                            {matchContext ? (
                              <div className="flex items-start gap-3">
                                <div className="min-w-0 flex-1 line-clamp-1 text-ui-meta leading-4 text-[var(--color-text-foreground-tertiary)]">
                                  <HighlightedText text={matchContext} query={query} />
                                </div>
                                {matchLabel ? (
                                  <span className="shrink-0 text-ui-meta leading-4 text-[var(--color-text-foreground-tertiary)]">
                                    {matchLabel}
                                  </span>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                ) : null}

                {!isBrowsing && quickActions.length > 0 ? (
                  <CommandGroup>
                    <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                      <span>{query ? t("workspace:actions") : t("workspace:quickActions")}</span>
                    </CommandGroupLabel>
                    {quickActions.map(renderActionItem)}
                  </CommandGroup>
                ) : null}

                {!isBrowsing && settingsActions.length > 0 ? (
                  <CommandGroup>
                    <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                      <span>{t("workspace:toast_settings")}</span>
                    </CommandGroupLabel>
                    {settingsActions.map(renderActionItem)}
                  </CommandGroup>
                ) : null}

                {matchedSettings.length > 0 ? (
                  <CommandGroup>
                    <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                      <span>{t("workspace:toast_settings")}</span>
                    </CommandGroupLabel>
                    {matchedSettings.map((entry) =>
                      renderActionItem({
                        id: `setting:${entry.id}`,
                        label: settingsSearchEntryTitle(entry),
                        description: settingsSearchEntryDescription(entry),
                        metaLabel: settingsSectionLabel(entry.section),
                        icon: SettingsIcon,
                        run: () => {
                          const target = settingsSearchEntryTarget(entry);
                          props.onOpenSettings(entry.section, target ? { target } : undefined);
                        },
                      }),
                    )}
                  </CommandGroup>
                ) : null}

                {!isBrowsing && matchedProjects.length > 0 ? (
                  <CommandGroup>
                    <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                      <span>{t("workspace:sections_projects")}</span>
                    </CommandGroupLabel>
                    {matchedProjects.map(({ id, project }) => (
                      <CommandItem
                        key={id}
                        value={id}
                        disabled={project.host?.unavailable}
                        className={PALETTE_ITEM_CLASS}
                        onMouseDown={(event) => {
                          event.preventDefault();
                        }}
                        onClick={() => {
                          if (project.host?.unavailable) return;
                          props.onOpenChange(false);
                          if (project.host) props.onOpenProject(project.id, project.host);
                          else props.onOpenProject(project.id);
                        }}
                      >
                        <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
                          <ProjectSidebarIcon
                            cwd={project.cwd}
                            expanded
                            appearance={project.appearance}
                            glyphClassName="size-3.5"
                          />
                        </span>
                        <span className={PALETTE_TEXT_CLASS}>
                          {project.name || t("workspace:searchPalette_untitledProject")}
                        </span>
                        {/* Opening a project from here can switch Space, so the destination
                            is worth naming; the path is what identifies the project. */}
                        <span className={cn(PALETTE_META_CLASS, "flex min-w-0 gap-2")}>
                          {project.host ? (
                            <span className="min-w-0 truncate" title={project.host.name}>
                              <HighlightedText text={project.host.name} query={query} />
                              {project.host.unavailable ? " · Unavailable" : null}
                            </span>
                          ) : null}
                          <span className="min-w-0 truncate">
                            {project.spaceName
                              ? t("common:symbol9", {
                                  value0: project.spaceName,
                                  value1: project.cwd,
                                })
                              : project.cwd}
                          </span>
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : null}

                {showThemeSection ? (
                  <>
                    {themeCommandItems.length > 0 ? (
                      <CommandGroup>
                        <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                          <span>{t("workspace:searchPalette_sectionConfigure")}</span>
                        </CommandGroupLabel>
                        {themeCommandItems.map((themeCommandItem) => {
                          const ThemeIcon = THEME_MODE_ICONS[themeCommandItem.mode];
                          return (
                            <CommandItem
                              key={themeCommandItem.id}
                              value={themeCommandItem.id}
                              className={PALETTE_ITEM_CLASS}
                              onMouseDown={(event) => {
                                event.preventDefault();
                              }}
                              onClick={() => {
                                if (themeCommandItem.isActive) return;
                                props.onOpenChange(false);
                                setTheme(themeCommandItem.mode);
                              }}
                            >
                              <ThemeIcon className={PALETTE_ICON_CLASS} />
                              <span className={PALETTE_TEXT_CLASS}>{themeCommandItem.label}</span>
                              <span
                                className="flex size-3.5 shrink-0 items-center justify-center"
                                aria-hidden={!themeCommandItem.isActive}
                              >
                                {themeCommandItem.isActive ? (
                                  <CheckIcon className={PALETTE_ICON_CLASS} />
                                ) : null}
                              </span>
                            </CommandItem>
                          );
                        })}
                      </CommandGroup>
                    ) : null}
                    {matchedCurrentThemes.length > 0 ? (
                      <CommandGroup>
                        <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                          <span>
                            {resolvedTheme === "dark"
                              ? t("workspace:searchPalette_darkThemes")
                              : t("workspace:searchPalette_lightThemes")}
                          </span>
                        </CommandGroupLabel>
                        {matchedCurrentThemes.map((themeItem) => {
                          const seed =
                            themeItem.codeThemeId && themeItem.variant
                              ? getCodeThemeSeed(themeItem.codeThemeId, themeItem.variant)
                              : null;
                          return (
                            <CommandItem
                              key={themeItem.id}
                              value={themeItem.id}
                              className={PALETTE_ITEM_CLASS}
                              onMouseDown={(event) => {
                                event.preventDefault();
                              }}
                              onClick={() => {
                                if (!themeItem.codeThemeId || !themeItem.variant) return;
                                props.onOpenChange(false);
                                setCodeThemeId(themeItem.variant, themeItem.codeThemeId);
                              }}
                            >
                              {seed ? (
                                <CodeThemeBadge
                                  accent={seed.accent}
                                  background={seed.surface}
                                  foreground={seed.ink}
                                />
                              ) : null}
                              <span className={PALETTE_TEXT_CLASS}>{themeItem.label}</span>
                              <span className={PALETTE_META_CLASS}>
                                {resolvedTheme === "dark"
                                  ? t("workspace:searchPalette_darkColorTheme")
                                  : t("workspace:searchPalette_lightColorTheme")}
                              </span>
                              <span
                                className="flex size-3.5 shrink-0 items-center justify-center"
                                aria-hidden={!themeItem.isActive}
                              >
                                {themeItem.isActive ? (
                                  <CheckIcon className={PALETTE_ICON_CLASS} />
                                ) : null}
                              </span>
                            </CommandItem>
                          );
                        })}
                      </CommandGroup>
                    ) : null}
                  </>
                ) : null}
              </CommandList>
              {/* Status copy and banners live outside the listbox: assistive
                  tech treats listbox children as options, so anything that is
                  not selectable goes in this polite live region instead. */}
              <CommandStatus className="p-0">
                {isBrowsing ? (
                  unsupportedWindowsPath ? (
                    <div className={PALETTE_STATUS_CLASS}>
                      {t("workspace:windowsPathsAreNotSupportedOnThisPlatform")}
                    </div>
                  ) : (
                    <>
                      {!canBrowseUp && filteredBrowseEntries.length === 0 && !isBrowseFetching ? (
                        <div className={PALETTE_STATUS_CLASS}>
                          {t("workspace:searchPalette_noMatchingFolders")}
                        </div>
                      ) : null}
                      {willCreateMissingFolder ? (
                        <div className="palette-row squircle mx-3 mb-2 rounded-lg border border-dashed border-[color:var(--color-border)] px-3 py-2 text-ui text-muted-foreground">
                          {t("workspace:pressEnterToCreate")}{" "}
                          <span className="text-foreground">{trimmedQuery}</span>{" "}
                          {t("workspace:andAddItAsAProject")}
                        </div>
                      ) : null}
                      {addProjectError ? (
                        <div className="palette-row squircle mx-3 mb-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-ui text-destructive">
                          {addProjectError}
                        </div>
                      ) : null}
                      <div className={cn(PALETTE_STATUS_CLASS, "flex justify-between gap-3")}>
                        <span>
                          {isAddingProject
                            ? t("workspace:projectPicker_addingProject")
                            : t("workspace:typeAPathToNavigateFolders")}
                        </span>
                        <span>
                          {hasHighlightedFolderItem
                            ? t("workspace:enterToOpenEnterToAdd", {
                                value0: submitModifierLabel,
                              })
                            : hasHighlightedBrowseItem
                              ? t("workspace:searchPalette_enterToGoUp")
                              : t("workspace:searchPalette_enterToAddProject")}
                        </span>
                      </div>
                    </>
                  )
                ) : !hasSearchResults ? (
                  <div className={PALETTE_STATUS_CLASS}>{t("workspace:noResults")}</div>
                ) : null}
              </CommandStatus>
            </Command>
          </>
        )}
      </CommandDialogPopup>
    </CommandDialog>
  );
}
