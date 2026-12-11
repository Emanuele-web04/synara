// FILE: GitHistoryToolbar.tsx
// Purpose: The history pane's one header row: the branch scope (which refs the graph
//          walks), the worktree selector, and commit search, fetch and refresh.
// Layer: Git history UI

import { useCallback, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";

import type { TimestampFormat } from "~/appSettings";

import {
  ChevronDownIcon,
  DownloadIcon,
  GitBranchIcon,
  RefreshCwIcon,
  SearchIcon,
  WorktreeIcon,
} from "~/lib/icons";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";
import { Button } from "../../ui/button";
import { IconButton } from "../../ui/icon-button";
import { Spinner } from "../../ui/spinner";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../../ui/menu";
import { SearchInput } from "../../ui/search-input";
import { Switch } from "../../ui/switch";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { ComposerPickerMenuPopup } from "../ComposerPickerMenuPopup";
import {
  formatBranchDate,
  formatBranchDateFull,
  sortBranchEntriesForHistory,
} from "./branchFilterList";
import type { GitHistoryBranchEntry } from "./gitHistoryBranchEntries";
import { entryIsDefault, entryMatchesFilter } from "./gitHistoryBranchEntries";

export interface GitWorktreeOption {
  path: string;
  /** Short label: the folder name, or the primary checkout's project title. */
  label: string;
  /** Branch checked out in that worktree, when git reports one. */
  branch: string | null;
  /** The thread's own worktree: the checkout this task is actually running in. */
  active: boolean;
  /** Owned only by archived threads, or by no thread at all. */
  archived: boolean;
}

/** The first of a row's refs the graph drew, so the row wears its lane's colour. */
function branchEntryColor(
  entry: GitHistoryBranchEntry,
  colors: ReadonlyMap<string, string>,
): string | undefined {
  for (const ref of entry.refs) {
    const color = colors.get(ref);
    if (color) return color;
  }
  return undefined;
}

/**
 * The branch on/off control, one implementation for the trigger and the filter list.
 *
 * An outer frame, a hole and an inner square, all `inset` box-shadows on the same element: no
 * part is centred by the layout, so nothing drifts at fractional zoom. Each pair is
 * `[frame][hole]`, where the hole erases back to the surface colour, and the selected state
 * then paints the element's whole middle, so the inner square fills up to the frame.
 */
function BranchCheckbox(props: { selected: boolean; color: string | undefined }) {
  const color = props.color ?? "currentColor";
  const FRAME = 1.5;
  const HOLE = 3;
  return (
    <span
      aria-hidden="true"
      data-branch-ring={props.selected ? "on" : "off"}
      data-branch-ring-color={props.selected ? color : undefined}
      className="size-3.5 shrink-0 rounded-[.15rem]"
      style={{
        boxShadow: props.selected
          ? // Outermost first: frame, then the hole that erases between frame and fill, then
            // the fill itself.
            `inset 0 0 0 ${FRAME}px ${color}, inset 0 0 0 ${HOLE}px var(--color-background), inset 0 0 0 999px ${color}`
          : `inset 0 0 0 ${FRAME}px var(--color-border)`,
      }}
    />
  );
}

export function GitHistoryToolbar(props: {
  worktrees: ReadonlyArray<GitWorktreeOption>;
  worktreePath: string;
  onWorktreeChange: (path: string) => void;
  /** Archived/unused worktrees are hidden unless the reader asks for them. */
  showAllWorktrees: boolean;
  onShowAllWorktreesChange: (value: boolean) => void;
  hiddenWorktreeCount: number;
  /** Local branches plus remote-only refs; a local branch and its same-named remotes share a row. */
  branchEntries: ReadonlyArray<GitHistoryBranchEntry>;
  /** The repository default branch, used to order and label the branch list. */
  defaultBranch: string | null;
  /** The selected row keys; every row not in this set is off. */
  selectedBranchKeys: readonly string[];
  /** Swatch colour per branch, the colour of its lane in the graph. */
  branchColors: ReadonlyMap<string, string>;
  /** Branch the last toggle dropped for the budget; its row explains the drop. */
  droppedBranch: string | null;
  branchBudget: number;
  onToggleBranch: (branch: string) => void;
  onShowOnlyBranch: (branch: string) => void;
  onHideRestBranches: (branch: string) => void;
  onShowAllBranches: () => void;
  /**
   * Opens the panel's push dialog for the branch that was right-clicked, or `null` when push
   * does not apply to that branch. Resolving per branch here (instead of one flag for the
   * whole toolbar) is what keeps the menu from offering a row that would do nothing.
   */
  resolvePushAction?: (branch: string) => (() => void) | null;
  /** Same, for pull: only the current branch with an upstream has one. */
  resolvePullAction?: (branch: string) => (() => void) | null;
  /** False while the selection already equals the smart default, so Reset stays inert. */
  canResetBranches: boolean;
  onResetBranches: () => void;
  /** The "Show remote branches" switch: remote refs leave the list when off. */
  showRemoteBranches: boolean;
  onShowRemoteBranchesChange: (value: boolean) => void;
  /** True while the list groups unmerged rows first; off keeps git's recency order. */
  groupBranchMergeState: boolean;
  onGroupBranchMergeStateChange: (value: boolean) => void;
  /** The pane's time setting, used for each branch's date in the branch list. */
  timestampFormat: TimestampFormat;
  search: string;
  onSearchChange: (value: string) => void;
  refreshing: boolean;
  onRefresh: () => void;
  fetching: boolean;
  onFetch: () => void;
}) {
  const { t } = useTranslation();
  const selectedSet = new Set(props.selectedBranchKeys);
  // The search field only takes a row while it is in use: opened from the icon, or still
  // holding a query. Closing it clears the query so the list never stays filtered unseen.
  const [searchOpen, setSearchOpen] = useState(false);
  const showSearch = searchOpen || props.search.length > 0;
  const closeSearch = () => {
    setSearchOpen(false);
    props.onSearchChange("");
  };

  const showBranchContextMenu = useCallback(
    async (entry: GitHistoryBranchEntry, event: ReactMouseEvent) => {
      event.preventDefault();
      const api = readNativeApi();
      if (!api) return;
      // Pull then push, each resolved for THIS row's local branch, then the selection rows.
      const pullAction = props.resolvePullAction?.(entry.branch.name) ?? null;
      const pushAction = props.resolvePushAction?.(entry.branch.name) ?? null;
      const items = [
        ...(pullAction ? [{ id: "branch-pull" as const, label: t("git:historyPullBranch") }] : []),
        ...(pushAction ? [{ id: "branch-push" as const, label: t("git:historyPushBranch") }] : []),
        { id: "branch-show-only" as const, label: t("git:historyBranchShowOnly") },
        { id: "branch-hide-rest" as const, label: t("git:historyBranchHideRest") },
        { id: "branch-show-all" as const, label: t("git:historyBranchShowAll") },
      ];
      const action = await api.contextMenu.show(items, { x: event.clientX, y: event.clientY });
      if (action === "branch-pull") pullAction?.();
      else if (action === "branch-push") pushAction?.();
      else if (action === "branch-show-only") props.onShowOnlyBranch(entry.key);
      else if (action === "branch-hide-rest") props.onHideRestBranches(entry.key);
      else if (action === "branch-show-all") props.onShowAllBranches();
    },
    [props, t],
  );

  const selectedWorktree = props.worktrees.find((entry) => entry.path === props.worktreePath);
  const viewingOtherWorktree = selectedWorktree !== undefined && !selectedWorktree.active;

  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-1.5 py-1.5">
      <div className="flex min-w-0 items-center gap-1">
        <BranchScopePopover
          branchEntries={props.branchEntries}
          defaultBranch={props.defaultBranch}
          selectedBranchKeys={props.selectedBranchKeys}
          selectedSet={selectedSet}
          branchColors={props.branchColors}
          droppedBranch={props.droppedBranch}
          branchBudget={props.branchBudget}
          timestampFormat={props.timestampFormat}
          canResetBranches={props.canResetBranches}
          showRemoteBranches={props.showRemoteBranches}
          groupBranchMergeState={props.groupBranchMergeState}
          onToggleBranch={props.onToggleBranch}
          onShowOnlyBranch={props.onShowOnlyBranch}
          onShowAllBranches={props.onShowAllBranches}
          onResetBranches={props.onResetBranches}
          onShowRemoteBranchesChange={props.onShowRemoteBranchesChange}
          onGroupBranchMergeStateChange={props.onGroupBranchMergeStateChange}
          onBranchContextMenu={(entry, event) => void showBranchContextMenu(entry, event)}
        />
        <div className="min-w-0 flex-1" />
        {props.worktrees.length > 1 ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="max-w-[9rem] min-w-0 shrink justify-start gap-1.5 px-1.5 text-muted-foreground"
                  aria-label={t("git:historyWorktree")}
                  title={t("git:historyWorktree")}
                >
                  <WorktreeIcon className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate">
                    {selectedWorktree?.label ?? t("git:historyWorktree")}
                  </span>
                  {viewingOtherWorktree ? (
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-[var(--color-status-neutral)]"
                    />
                  ) : null}
                </Button>
              }
            />
            <ComposerPickerMenuPopup align="end" side="bottom" className="w-72 min-w-72">
              <MenuGroup>
                <MenuGroupLabel>{t("git:historyWorktree")}</MenuGroupLabel>
                <MenuRadioGroup
                  value={props.worktreePath}
                  onValueChange={(value) => props.onWorktreeChange(value as string)}
                >
                  {props.worktrees.map((entry) => (
                    <MenuRadioItem key={entry.path} value={entry.path}>
                      <span className="flex min-w-0 flex-col">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">{entry.label}</span>
                          {entry.active ? (
                            <span className="shrink-0 rounded-full border border-[var(--color-status-success)]/40 bg-[var(--color-status-success)]/10 px-1.5 text-ui-xs font-medium text-[var(--color-status-success)]">
                              {t("git:historyWorktreeActive")}
                            </span>
                          ) : null}
                          {entry.archived ? (
                            <span className="shrink-0 rounded-full border border-border bg-muted/50 px-1.5 text-ui-xs font-medium text-muted-foreground">
                              {t("git:historyWorktreeArchived")}
                            </span>
                          ) : null}
                        </span>
                        <span className="truncate text-ui-xs text-muted-foreground">
                          {entry.branch ?? entry.path}
                        </span>
                      </span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
              {props.hiddenWorktreeCount > 0 || props.showAllWorktrees ? (
                <>
                  <MenuSeparator />
                  <MenuCheckboxItem
                    checked={props.showAllWorktrees}
                    onCheckedChange={(checked) => props.onShowAllWorktreesChange(checked === true)}
                  >
                    {props.showAllWorktrees
                      ? t("git:historyWorktreeHideArchived")
                      : t("git:historyWorktreeShowArchived", { value0: props.hiddenWorktreeCount })}
                  </MenuCheckboxItem>
                </>
              ) : null}
            </ComposerPickerMenuPopup>
          </Menu>
        ) : null}
        <IconButton
          size="icon-xs"
          variant="ghost"
          label={t("git:historySearchPlaceholder")}
          tooltip={t("git:historySearchPlaceholder")}
          aria-pressed={showSearch}
          className={showSearch ? "bg-[var(--color-background-button-secondary-hover)]" : undefined}
          onClick={() => (showSearch ? closeSearch() : setSearchOpen(true))}
        >
          <SearchIcon className="size-3.5" />
        </IconButton>
        <IconButton
          size="icon-xs"
          variant="ghost"
          label={t("git:historyFetch")}
          tooltip={t("git:historyFetch")}
          disabled={props.fetching}
          onClick={props.onFetch}
        >
          {props.fetching ? (
            <Spinner aria-hidden className="size-3.5" />
          ) : (
            <DownloadIcon className="size-3.5" />
          )}
        </IconButton>
        <IconButton
          size="icon-xs"
          variant="ghost"
          label={t("git:historyRefresh")}
          tooltip={t("git:historyRefresh")}
          disabled={props.refreshing}
          onClick={props.onRefresh}
        >
          <RefreshCwIcon className={cn("size-3.5", props.refreshing && "animate-spin")} />
        </IconButton>
      </div>

      {showSearch ? (
        <SearchInput
          // Opening the field is a request to type in it.
          autoFocus
          value={props.search}
          onChange={(event) => props.onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              closeSearch();
            }
          }}
          placeholder={t("git:historySearchPlaceholder")}
          aria-label={t("git:historySearchPlaceholder")}
        />
      ) : null}
    </div>
  );
}

/**
 * Short status word and hover explanation per merge hint. `unknown` has no badge: a missing
 * or capped check should read as "no information", not as a claim about the branch.
 */
const MERGE_STATE_BADGES = {
  merged: {
    labelKey: "git:historyMergeStateMerged",
    titleKey: "git:historyMergeStateMergedHint",
    className: "text-[var(--color-status-merged)]",
  },
  "rebase-merged": {
    labelKey: "git:historyMergeStateRebaseMerged",
    titleKey: "git:historyMergeStateRebaseMergedHint",
    className: "text-[var(--color-status-merged)]",
  },
  "squash-merged": {
    labelKey: "git:historyMergeStateSquashMerged",
    titleKey: "git:historyMergeStateSquashMergedHint",
    className: "text-[var(--color-status-merged)]",
  },
  unmerged: {
    labelKey: "git:historyMergeStateUnmerged",
    titleKey: "git:historyMergeStateUnmergedHint",
    className: "text-muted-foreground",
  },
} as const;

/**
 * The branch scope: one trigger that names what the graph walks (the first selected branch,
 * "+N" for the rest, and their lane colours), opening the list where branches are toggled.
 * It replaces the chip bar and the count/reset line, which took two rows of the pane.
 *
 * The list's name filter lives here, not in the pane: typing it hides rows only, so the
 * selected set, the graph walk, and the git calls are untouched. It resets on every open so
 * a stale query never hides rows the reader did not expect to be missing.
 */
function BranchScopePopover(props: {
  branchEntries: ReadonlyArray<GitHistoryBranchEntry>;
  defaultBranch: string | null;
  selectedBranchKeys: readonly string[];
  selectedSet: ReadonlySet<string>;
  branchColors: ReadonlyMap<string, string>;
  droppedBranch: string | null;
  branchBudget: number;
  timestampFormat: TimestampFormat;
  canResetBranches: boolean;
  showRemoteBranches: boolean;
  groupBranchMergeState: boolean;
  onToggleBranch: (entryKey: string) => void;
  onShowOnlyBranch: (entryKey: string) => void;
  onShowAllBranches: () => void;
  onResetBranches: () => void;
  onShowRemoteBranchesChange: (value: boolean) => void;
  onGroupBranchMergeStateChange: (value: boolean) => void;
  /**
   * The branch menu (pull, push, show only, hide the rest, show all), opened from a row:
   * one menu everywhere a branch is listed.
   */
  onBranchContextMenu: (entry: GitHistoryBranchEntry, event: ReactMouseEvent) => void;
}) {
  const { t, formatLocale } = useTranslation();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const rows = useMemo(
    () =>
      sortBranchEntriesForHistory(
        props.branchEntries,
        props.defaultBranch,
        props.groupBranchMergeState,
      )
        .filter((entry) => entryMatchesFilter(entry, filter))
        .map((entry) => {
          const badge =
            entry.mergeState !== undefined &&
            entry.mergeState !== "unknown" &&
            !entryIsDefault(entry, props.defaultBranch)
              ? MERGE_STATE_BADGES[entry.mergeState]
              : null;
          return {
            entry,
            badge,
            date: formatBranchDate(entry.lastCommitAt, props.timestampFormat, formatLocale),
            // The compact label matches the commit rows, so the row's hover title carries
            // the exact date.
            fullDate: formatBranchDateFull(entry.lastCommitAt, formatLocale),
          };
        }),
    [
      props.branchEntries,
      props.defaultBranch,
      props.groupBranchMergeState,
      props.timestampFormat,
      filter,
      formatLocale,
    ],
  );

  const primaryKey = props.selectedBranchKeys[0] ?? null;
  const primaryEntry = primaryKey
    ? props.branchEntries.find((entry) => entry.key === primaryKey)
    : undefined;
  const primaryLabel = primaryEntry?.label ?? t("git:historyBranchScopeAll");
  const extraCount = Math.max(0, props.selectedBranchKeys.length - 1);
  const swatches = props.selectedBranchKeys.slice(0, 3).flatMap((key) => {
    const entry = props.branchEntries.find((candidate) => candidate.key === key);
    const color = entry ? branchEntryColor(entry, props.branchColors) : undefined;
    return color ? [{ key, color }] : [];
  });
  const matchCount = rows.length;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setFilter("");
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-git-branch-scope=""
            aria-label={t("git:historyBranchFilter")}
            title={t("git:historyBranchFilter")}
            className="max-w-[16rem] min-w-0 shrink justify-start gap-1.5 px-2"
          />
        }
      >
        {swatches.length > 0 ? (
          <span aria-hidden="true" className="flex shrink-0 items-center gap-0.5">
            {swatches.map((swatch) => (
              <span
                key={swatch.key}
                className="size-1.5 rounded-full"
                style={{ backgroundColor: swatch.color }}
              />
            ))}
          </span>
        ) : (
          <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 truncate font-medium">{primaryLabel}</span>
        {extraCount > 0 ? (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {t("git:historyMoreRefs", { value0: extraCount })}
          </span>
        ) : null}
        <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        side="bottom"
        className="w-80 min-w-80 border border-border ![background:var(--popover)] p-0 [&_[data-slot=popover-viewport]]:py-0 [&_[data-slot=popover-viewport]]:[--viewport-inline-padding:0px]"
      >
        <div className="flex min-w-0 items-center gap-2 border-b border-border/60 p-1.5">
          <div className="min-w-0 flex-1">
            <SearchInput
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={t("git:historyBranchFilterSearch")}
              aria-label={t("git:historyBranchFilterSearch")}
              data-testid="branch-filter-search"
            />
          </div>
          <span className="shrink-0 pr-1 text-ui-2xs text-muted-foreground tabular-nums">
            {t("git:historyBranchSelectionCount", {
              value0: props.selectedBranchKeys.length,
              value1: props.branchBudget,
            })}
          </span>
        </div>
        {/* Merge-state grouping orders the checklist; turning it off pins only the current
            and default branches and keeps git's recency order for the rest. */}
        <label className="flex cursor-pointer items-center justify-between gap-2 border-b border-border/60 px-2 py-1 text-ui-2xs text-muted-foreground">
          <span title={t("git:historyBranchGroupByMergeStateHint")}>
            {t("git:historyBranchGroupByMergeState")}
          </span>
          <Switch
            checked={props.groupBranchMergeState}
            onCheckedChange={(checked) => props.onGroupBranchMergeStateChange(checked)}
            aria-label={t("git:historyBranchGroupByMergeState")}
          />
        </label>
        {/* A vertical checklist with its own scroll. A local branch and its same-named
            remotes are one row, so no branch is listed twice. */}
        <div
          role="group"
          aria-label={t("git:historyBranchFilter")}
          className="max-h-80 overflow-y-auto overscroll-contain p-1"
        >
          {rows.map(({ entry, badge, date, fullDate }) => {
            const selected = props.selectedSet.has(entry.key);
            const ref = entry.refs[0] ?? entry.label;
            const color = branchEntryColor(entry, props.branchColors);
            return (
              <div
                key={entry.key}
                data-branch-checklist-item={ref}
                onContextMenu={(event) => props.onBranchContextMenu(entry, event)}
                className="group/branch flex items-center gap-1 rounded-sm pr-1 hover:bg-[var(--color-background-button-secondary-hover)]"
              >
                <button
                  type="button"
                  aria-pressed={selected}
                  aria-label={t("git:historyBranchToggle", { value0: entry.label })}
                  onClick={() => props.onToggleBranch(entry.key)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-left text-ui-xs focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                >
                  <BranchCheckbox selected={selected} color={color} />
                  <span
                    title={entry.refs.join(", ")}
                    className={cn(
                      "min-w-0 truncate",
                      selected ? "text-foreground" : "text-muted-foreground",
                      entry.current ? "font-medium" : undefined,
                    )}
                  >
                    {entry.label}
                  </span>
                  {entry.current ? (
                    <span className="shrink-0 text-ui-2xs font-semibold text-[var(--color-status-open)]">
                      {t("git:historyHeadBadge")}
                    </span>
                  ) : null}
                  {badge ? (
                    <span
                      title={t(badge.titleKey)}
                      className={cn("shrink-0 text-ui-2xs font-medium", badge.className)}
                    >
                      {t(badge.labelKey)}
                    </span>
                  ) : null}
                  {props.droppedBranch === entry.key ? (
                    <span className="shrink-0 text-ui-2xs text-muted-foreground">
                      {t("git:historyBranchDroppedChip", { value0: props.branchBudget })}
                    </span>
                  ) : null}
                  {date ? (
                    <span
                      data-branch-date={ref}
                      title={fullDate ?? undefined}
                      className="ml-auto shrink-0 text-ui-timestamp text-muted-foreground tabular-nums group-hover/branch:hidden group-focus-within/branch:hidden"
                    >
                      {date}
                    </span>
                  ) : null}
                </button>
                {/* "Only" narrows the graph to this branch; it takes the date's place
                    on hover so the row keeps one trailing column. */}
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  title={t("git:historyBranchShowOnly")}
                  onClick={() => props.onShowOnlyBranch(entry.key)}
                  className="hidden h-5 shrink-0 px-1.5 text-ui-2xs group-hover/branch:inline-flex group-focus-within/branch:inline-flex"
                >
                  {t("git:historyBranchOnly")}
                </Button>
              </div>
            );
          })}
          {matchCount === 0 ? (
            <p className="px-1.5 py-1 text-ui-xs text-muted-foreground">
              {t("git:historyBranchFilterNoMatches")}
            </p>
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-1 border-t border-border/60 px-1.5 py-1">
          <Button type="button" variant="ghost" size="xs" onClick={props.onShowAllBranches}>
            {t("git:historyBranchShowAll")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={!props.canResetBranches}
            onClick={props.onResetBranches}
            title={t("git:historyBranchResetHint")}
          >
            {t("git:historyBranchReset")}
          </Button>
          <label className="ml-auto flex shrink-0 cursor-pointer items-center gap-2 pr-1 text-ui-xs text-muted-foreground">
            {t("git:historyRemoteChip")}
            <Switch
              checked={props.showRemoteBranches}
              onCheckedChange={(checked) => props.onShowRemoteBranchesChange(checked)}
              aria-label={t("git:historyShowRemoteBranches")}
            />
          </label>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
