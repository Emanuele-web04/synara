// FILE: GitHubItemPageLayout.tsx
// Purpose: The shell of a GitHub item's detail on the code review page, one for pull requests and
//          issues: a top bar (back on a narrow window, the tabs, then the actions at the right),
//          the loading / unavailable / not found states, and the tab bodies. The Summary body
//          scrolls in one reading column: the header, the info card, then the item's own
//          content, at every pane width. Every tab floats the question composer over its bottom.
// Layer: Pull request presentation
// Exports: GitHubItemDetailPage, GitHubItemTabs, GitHubItemPageBody, GitHubItemTabBody,
//          GitHubItemPageIconActions, GitHubItemAskComposer, GitHubItemPageHost,
//          PullRequestDetailSkeleton

import { useInPageGlassOverlay } from "~/hooks/useInPageGlassOverlay";
import type { ProjectId, ThreadId } from "@synara/contracts";
import { useState, type ReactNode } from "react";

import {
  CHAT_SURFACE_CHIP_CLASS_NAME,
  CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME,
} from "~/components/chat/chatHeaderControls";
import { MENU_ICON_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { IconButton } from "~/components/ui/icon-button";
import { MenuItem } from "~/components/ui/menu";
import { Skeleton } from "~/components/ui/skeleton";
import { ChatBubbleIcon, GitHubMarkIcon, LinkIcon } from "~/lib/icons";
import { PinStatusIcon, pinActionLabel } from "~/lib/pin";
import { cn } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { SendToAgentMenuItems, type GitHubItemSendTarget } from "./GitHubItemAgentActions";
import { GitHubItemFloatingComposer } from "./GitHubItemFloatingComposer";
import { GitHubItemBackButton } from "./GitHubItemHeader";
import type { GitHubItemInfoThread } from "./GitHubItemInfo";
import type { GitHubItemAgentTarget } from "./githubItemAgentContext";
import { copyPullRequestLink } from "./PullRequestConfirmActionDialog";
import { PullRequestsUnavailableState } from "./PullRequestsUnavailableState";
import { useTranslation } from "~/i18n";

/** What the code review page gives a detail panel beyond the item itself. */
export interface GitHubItemPageHost {
  /** The list row's pin, for the top bar's pin control. */
  pin?: { pinned: boolean; onToggle: () => void } | undefined;
  /** The item's side chats, for the Threads row. */
  threads: ReadonlyArray<GitHubItemInfoThread>;
  /** Shows that side chat in the dock, opening the dock when it is closed. */
  onOpenThread?: ((id: ThreadId) => void) | undefined;
  /** Opens the side chat dock without sending anything. */
  onAsk?: ((target: GitHubItemAgentTarget) => void) | undefined;
  /** The floating composer's submit; absent hides the composer. */
  onAskQuestion?: ((target: GitHubItemAgentTarget, text: string) => void) | undefined;
  askPending: boolean;
  /** False while the side chat dock is open: its own composer takes over. */
  composerVisible: boolean;
}

/** A page without the code review page around it: no pin, threads, or composer. */
export const DETACHED_GITHUB_ITEM_PAGE_HOST: GitHubItemPageHost = {
  threads: [],
  askPending: false,
  composerVisible: false,
};

export function PullRequestDetailSkeleton() {
  return (
    <div className="space-y-4 p-5">
      <Skeleton className="h-7 w-4/5" />
      <Skeleton className="h-4 w-2/5" />
      <Skeleton className="h-28 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

/** The floating composer of a detail page, wired to the host's side chat. */
export function GitHubItemAskComposer({
  noun,
  defaultProjectId,
  sendTargets,
  buildTarget,
  host,
  onSendToAgent,
}: {
  noun: "pull request" | "issue";
  defaultProjectId: ProjectId;
  sendTargets: ReadonlyArray<GitHubItemSendTarget>;
  buildTarget: (projectId: ProjectId) => GitHubItemAgentTarget;
  host: GitHubItemPageHost;
  onSendToAgent: (projectId: ProjectId) => void;
}) {
  const { t } = useTranslation();

  const [chosenProjectId, setChosenProjectId] = useState<ProjectId | null>(null);
  const projectId =
    chosenProjectId !== null && sendTargets.some((target) => target.projectId === chosenProjectId)
      ? chosenProjectId
      : defaultProjectId;
  if (!host.onAskQuestion || !host.composerVisible) return null;
  const { onAskQuestion, onAsk } = host;
  return (
    <GitHubItemFloatingComposer
      placeholder={t("git:askAboutThis", { value0: noun })}
      projects={sendTargets}
      projectId={projectId}
      onProjectChange={setChosenProjectId}
      pending={host.askPending}
      onSubmit={(text) => onAskQuestion(buildTarget(projectId), text)}
      plusMenu={
        <>
          {onAsk ? (
            <MenuItem onClick={() => onAsk(buildTarget(projectId))}>
              <ChatBubbleIcon className={MENU_ICON_CLASS_NAME} />
              <span>{t("git:openSideChat")}</span>
            </MenuItem>
          ) : null}
          <SendToAgentMenuItems sendTargets={sendTargets} onSendToAgent={onSendToAgent} />
        </>
      }
    />
  );
}

export interface GitHubItemTabOption<T extends string> {
  value: T;
  label: string;
  /** Rides after the label (the Changes tab's diff counts). */
  trailing?: ReactNode;
}

/**
 * The faint track the page top bar's grouped controls sit on (the tabs, the icon actions, the
 * secondary pills): the secondary button fill, so the groups read as one material with the
 * buttons beside them in either theme.
 */
export const TOP_BAR_TRACK_CLASS_NAME = "bg-[var(--color-background-button-secondary)]";

/** A round 28px icon button on the top bar track. */
const TOP_BAR_ICON_BUTTON_CLASS_NAME = "size-7 rounded-full sm:size-7";

/**
 * A detail's tab row. `chips` (the dock) is the flat chip skin of the chat surfaces' own tabs,
 * so the dock switches tabs like the dock tab strip. `segmented` (the page top bar) puts the tabs
 * on one rounded track with the selected tab raised: a white thumb in light mode, as the app's
 * SegmentedPicker draws it, and a lighter fill on the dark track.
 */
export function GitHubItemTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  appearance: appearanceProp,
  className,
}: {
  tabs: ReadonlyArray<GitHubItemTabOption<T>>;
  value: T;
  onChange: (value: T) => void;
  /** Accessible name of the row ("Pull request detail tabs"). */
  label: string;
  appearance?: "chips" | "segmented";
  className?: string;
}) {
  const segmented = (appearanceProp ?? "chips") === "segmented";
  return (
    <nav
      className={cn(
        "flex min-w-0 items-center gap-0.5",
        segmented && cn("rounded-full p-0.5", TOP_BAR_TRACK_CLASS_NAME),
        className,
      )}
      aria-label={label}
    >
      {tabs.map((tab) => {
        const active = value === tab.value;
        return (
          <button
            key={tab.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(tab.value)}
            className={cn(
              "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              segmented
                ? cn(
                    "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-ui whitespace-nowrap transition-colors @max-[46rem]/topbar:px-2.5",
                    active
                      ? "bg-white text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.12)] dark:bg-foreground/7 dark:shadow-none"
                      : "text-muted-foreground hover:text-foreground",
                  )
                : cn(
                    CHAT_SURFACE_CHIP_CLASS_NAME,
                    "inline-flex items-center px-2.5 @max-[46rem]/topbar:px-2",
                    active && CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME,
                  ),
            )}
          >
            {tab.label}
            {tab.trailing}
          </button>
        );
      })}
    </nav>
  );
}

/** Pin, copy link, and open on GitHub: the quiet icon actions at the top bar's right, grouped
 *  on one rounded track. */
export function GitHubItemPageIconActions({
  url,
  itemLabel,
  pin,
  openLabel: openLabelProp,
  openIcon,
}: {
  url: string;
  /** "pull request #12", for the pin control's accessible name. */
  itemLabel: string;
  pin: { pinned: boolean; onToggle: () => void } | undefined;
  /** The external link's name; defaults to "Open on GitHub". */
  openLabel?: string;
  /** The external link's glyph; defaults to the GitHub mark (a GitLab item passes its own). */
  openIcon?: ReactNode;
}) {
  const { t } = useTranslation();
  const openLabel = openLabelProp ?? t("workspace:openOnGitHub");

  return (
    <div className={cn("flex shrink-0 items-center rounded-full p-0.5", TOP_BAR_TRACK_CLASS_NAME)}>
      {pin ? (
        <IconButton
          variant="ghost"
          size="icon-sm"
          className={TOP_BAR_ICON_BUTTON_CLASS_NAME}
          label={pinActionLabel(itemLabel, pin.pinned)}
          tooltip={pinActionLabel(itemLabel, pin.pinned)}
          tooltipSide="bottom"
          aria-pressed={pin.pinned}
          onClick={pin.onToggle}
        >
          <PinStatusIcon pinned={pin.pinned} className="size-4" aria-hidden />
        </IconButton>
      ) : null}
      <IconButton
        variant="ghost"
        size="icon-sm"
        className={TOP_BAR_ICON_BUTTON_CLASS_NAME}
        label={t("computer:panel_copyLink")}
        tooltip={t("computer:panel_copyLink")}
        tooltipSide="bottom"
        onClick={() => copyPullRequestLink(url)}
      >
        <LinkIcon className="size-4" />
      </IconButton>
      <IconButton
        variant="ghost"
        size="icon-sm"
        className={TOP_BAR_ICON_BUTTON_CLASS_NAME}
        label={openLabel}
        tooltip={openLabel}
        tooltipSide="bottom"
        onClick={() => void ensureNativeApi().shell.openExternal(url)}
      >
        {openIcon ?? <GitHubMarkIcon className="size-4" />}
      </IconButton>
    </div>
  );
}

/**
 * The whole detail page: the top bar, then the query's loading, unavailable, and not found
 * states, or the loaded tab body under any banners.
 */
export function GitHubItemDetailPage({
  onBack,
  tabs,
  actions,
  query,
  notFound,
  banners,
  children,
  overlay,
}: {
  /** Narrow windows show the detail in place of the list; this returns to it. */
  onBack?: (() => void) | undefined;
  tabs: ReactNode;
  actions: ReactNode;
  query: {
    isPending: boolean;
    /** The first load's failure; later refresh failures are banners. */
    initialError: unknown;
    /** What could not be loaded, for the unavailable state ("Issues"). */
    subject?: string;
    onRetry: () => void;
    loaded: boolean;
  };
  notFound: { title: string; description: string };
  /** Warnings over the body (a failed background refresh). */
  banners?: ReactNode;
  children: ReactNode;
  /** Rendered after the body, outside the layout (confirm dialogs). */
  overlay?: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 w-full flex-col app-content-surface text-foreground">
      {/* The top bar is its own container so its controls can tighten once it is narrow (the
          side chat is open) and stay on one row; if even that is too narrow the actions wrap
          under the tabs, still right-aligned. */}
      <div className="@container/topbar chat-surface-divider shrink-0">
        <div className="flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 @max-[46rem]/topbar:px-2">
          <div className="flex shrink-0 items-center gap-0.5">
            {onBack ? <GitHubItemBackButton onBack={onBack} /> : null}
            {tabs}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5 @max-[46rem]/topbar:gap-1">
            {actions}
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {query.isPending ? (
          <PullRequestDetailSkeleton />
        ) : query.initialError ? (
          <PullRequestsUnavailableState
            error={query.initialError}
            {...(query.subject ? { subject: query.subject } : {})}
            onRetry={query.onRetry}
          />
        ) : !query.loaded ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{notFound.title}</EmptyTitle>
              <EmptyDescription>{notFound.description}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            {banners}
            {children}
          </>
        )}
      </div>
      {overlay}
    </div>
  );
}

/** Floats the question composer over the bottom right of a tab body. */
function FloatingComposerSlot({ composer }: { composer: ReactNode }) {
  // The composer floats over the tab body; on a glass window that body is cut out from under
  // it, so it can take the same raised tint as the chat composer (see index.css).
  const glassOverlayRef = useInPageGlassOverlay<HTMLDivElement>(Boolean(composer));
  if (!composer) return null;
  return (
    <div
      ref={glassOverlayRef}
      data-glass-cutout=""
      className="pointer-events-none absolute right-4 bottom-4 left-4 flex justify-end"
    >
      <div className="pointer-events-auto w-full max-w-[40rem]">{composer}</div>
    </div>
  );
}

/** The Summary body: the header, the info card, and the item's own content, in one column. */
export function GitHubItemPageBody({
  header,
  info,
  children,
  composer,
}: {
  header: ReactNode;
  /** The info card, under the header. */
  info: ReactNode;
  children: ReactNode;
  composer?: ReactNode;
}) {
  return (
    <div className="relative min-h-0 flex-1">
      <div className="h-full overflow-y-auto">
        <div className="mx-auto w-full max-w-[56rem] px-6 pt-4 pb-44">
          {header}
          <div className="mb-7">{info}</div>
          {children}
        </div>
      </div>
      <FloatingComposerSlot composer={composer} />
    </div>
  );
}

/** Any other tab (Changes, Timeline): a one-line title over the tab's own scrolling content. */
export function GitHubItemTabBody({
  glyph,
  title,
  composer,
  children,
}: {
  glyph: ReactNode;
  title: string;
  composer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-6 pt-3 pb-2">
        {glyph}
        <h1 className="m-0 min-w-0 truncate text-ui-lg font-medium">{title}</h1>
      </div>
      <div className="min-h-0 flex-1">{children}</div>
      <FloatingComposerSlot composer={composer} />
    </div>
  );
}
