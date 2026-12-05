// FILE: ThreadHoverCardContent.tsx
// Purpose: Rich hover-card body shown when hovering a sidebar thread/chat row —
//          the title with a relative time on the header line, then project,
//          source folder, the remote computer, git branch, worktree identity, child threads,
//          pull request,
//          and the chat's current model rows when available, plus an excerpt of any unsent draft.
// Layer: Sidebar UI component
// Exports: ThreadHoverCardContent
// Why: Shared by both the pinned and the nested thread-row tooltips so the two
//      surfaces cannot drift apart.

import type { ModelSelection, OrchestrationThreadPullRequest, ThreadId } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import type { MouseEvent, ReactNode } from "react";

import { useThreadDraftPreviewText } from "~/composerDraftStore";
import { useThreadFastModeNotice } from "~/hooks/useThreadFastModeNotice";
import { ChildThreadsIcon, GitBranchIcon, GlobeIcon, WorktreeIcon, FolderIcon } from "~/lib/icons";
import type { ProjectAppearance } from "~/lib/projectAppearance";
import type { providerModelsQueryOptions } from "~/lib/providerDiscoveryReactQuery";
import { resolveThreadModelSummary } from "~/lib/threadModelSummary";
import { cn } from "~/lib/utils";
import { ProjectSidebarIcon } from "./ProjectSidebarIcon";
import { ProviderIcon } from "./ProviderIcon";
import { resolveRuntimeModelDescriptor } from "./chat/runtimeModelCapabilities";
import {
  PR_STATE_PRESENTATION_ICONS,
  PR_STATE_LABEL_KEYS,
  resolvePrStatePresentation,
} from "./pullRequest/pullRequestStatePresentation";
import { FastModeBadgeIcon } from "./chat/FastModeBadgeIcon";
import { THREAD_STATUS_LABEL_KEYS, type ThreadStatusPill } from "./Sidebar.logic";
import { SidebarDraftGlyph, SidebarStatusTrailingGlyph } from "./SidebarStatusTrailingGlyph";
import {
  SIDEBAR_HOVER_CARD_CONTAINER_PADDING_CLASS_NAME,
  SIDEBAR_HOVER_CARD_ROW_CLASS_NAME,
} from "./sidebarHoverCardStyles";
import { useTranslation } from "~/i18n";

export type ThreadHoverCardContentProps = {
  threadId: ThreadId;
  title: string;
  /** Pre-formatted relative time (e.g. "2h"); omitted when unavailable. */
  timeLabel: string | null;
  projectName: string | null;
  /** Project cwd, used to render the matching folder/favicon glyph. */
  projectCwd: string | null;
  projectAppearance: ProjectAppearance | null;
  /** Underlying project folder/repo name, shown for worktree-backed chats. */
  sourceProjectName: string | null;
  branch: string | null;
  /** Last path segment of the associated worktree path. */
  worktreeName: string | null;
  /** The same resolved PR shown on the thread row. */
  pullRequest: OrchestrationThreadPullRequest | null;
  onOpenPullRequest: (event: MouseEvent<HTMLElement>, prUrl: string) => void;
  /** Provider/model/effort currently selected for this chat. */
  model: ModelSelection | null;
  /** Observe the composer's account/workspace catalog without starting discovery on hover. */
  modelCatalogQueryOptions: ReturnType<typeof providerModelsQueryOptions>;
  /** Current live/actionable state, shown as text so compact row glyphs stay discoverable. */
  status: ThreadStatusPill | null;
  /** Computer a remote chat runs on: the row's connection globe, repeated on the card. */
  hostName?: string | null;
  /** Agent-created child threads, shown when the nesting setting is on. */
  childThreadCount?: number;
};

const META_ROW_CLASS_NAME = `${SIDEBAR_HOVER_CARD_ROW_CLASS_NAME} text-muted-foreground`;
const META_ICON_CLASS_NAME = "size-3.5 shrink-0 text-[var(--color-text-foreground-tertiary)]";
// Same sky globe the sidebar rows use to mark a chat on another computer.
const REMOTE_GLOBE_CLASS_NAME = "size-3.5 shrink-0 text-sky-600 dark:text-sky-400";

function MetaRow({ icon, children }: { icon: ReactNode; children: string }) {
  return (
    <span className={META_ROW_CLASS_NAME}>
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

// Model row: provider glyph, model name, then the reasoning/effort label so the
// line reads like the composer's model trigger.
function ModelRow({
  threadId,
  modelSelection,
  catalogQueryOptions,
}: {
  threadId: ThreadId;
  modelSelection: ModelSelection;
  catalogQueryOptions: ThreadHoverCardContentProps["modelCatalogQueryOptions"];
}) {
  const { t } = useTranslation();
  const catalog = useQuery({
    ...catalogQueryOptions,
    enabled: false,
    // A hover must not carry another account/workspace's catalog across a key change.
    placeholderData: () => undefined,
  });
  const model = resolveThreadModelSummary(
    modelSelection,
    resolveRuntimeModelDescriptor({
      provider: modelSelection.provider,
      model: modelSelection.model,
      runtimeModels: catalog.data?.models,
    }),
    t,
  );
  const fastModeNotice = useThreadFastModeNotice(
    modelSelection.provider === "claudeAgent" ? threadId : null,
  );
  if (!model) return null;
  return (
    <span className={META_ROW_CLASS_NAME}>
      <ProviderIcon provider={model.provider} className={META_ICON_CLASS_NAME} />
      <span className="min-w-0 truncate">{model.modelLabel}</span>
      {model.fastMode ? (
        <FastModeBadgeIcon
          notice={fastModeNotice}
          className="size-3.5 shrink-0 text-[var(--color-text-foreground-tertiary)]"
        />
      ) : null}
      {model.statusLabel ? (
        <span className="shrink-0 text-[var(--color-text-foreground-tertiary)]">
          {model.statusLabel}
        </span>
      ) : null}
    </span>
  );
}

export function ThreadHoverCardContent({
  threadId,
  title,
  timeLabel,
  projectName,
  projectCwd,
  projectAppearance,
  sourceProjectName,
  branch,
  worktreeName,
  pullRequest,
  onOpenPullRequest,
  model,
  modelCatalogQueryOptions,
  status,
  hostName = null,
  childThreadCount = 0,
}: ThreadHoverCardContentProps) {
  const { t } = useTranslation();
  const hasMeta =
    Boolean(projectName) ||
    Boolean(sourceProjectName) ||
    Boolean(hostName) ||
    Boolean(branch) ||
    Boolean(worktreeName) ||
    Boolean(pullRequest) ||
    Boolean(model) ||
    Boolean(status) ||
    childThreadCount > 0;

  return (
    <div
      className={`flex w-full flex-col gap-0 ${SIDEBAR_HOVER_CARD_CONTAINER_PADDING_CLASS_NAME}`}
    >
      <div className={SIDEBAR_HOVER_CARD_ROW_CLASS_NAME}>
        <span className="min-w-0 flex-1 whitespace-normal font-medium leading-tight text-foreground">
          {title}
          {hostName ? (
            <GlobeIcon
              className={cn(REMOTE_GLOBE_CLASS_NAME, "ml-1.5 inline-block align-[-0.15em]")}
              aria-hidden
            />
          ) : null}
        </span>
        {timeLabel ? (
          <span className="shrink-0 text-ui-xs tabular-nums text-[var(--color-text-foreground-tertiary)]">
            {timeLabel}
          </span>
        ) : null}
      </div>
      {hasMeta ? (
        <div className="flex flex-col gap-0">
          {status ? (
            <MetaRow
              icon={
                <span
                  aria-hidden="true"
                  className="inline-flex size-3.5 items-center justify-center"
                >
                  <SidebarStatusTrailingGlyph status={status} />
                </span>
              }
            >
              {t(THREAD_STATUS_LABEL_KEYS[status.label])}
            </MetaRow>
          ) : null}
          {projectName ? (
            <MetaRow
              icon={
                projectCwd ? (
                  <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center text-[var(--color-text-foreground-tertiary)]">
                    <ProjectSidebarIcon
                      cwd={projectCwd}
                      expanded={false}
                      appearance={projectAppearance}
                      glyphClassName="size-3.5"
                    />
                  </span>
                ) : (
                  <FolderIcon className={META_ICON_CLASS_NAME} aria-hidden />
                )
              }
            >
              {projectName}
            </MetaRow>
          ) : null}
          {sourceProjectName ? (
            <MetaRow icon={<FolderIcon className={META_ICON_CLASS_NAME} aria-hidden />}>
              {sourceProjectName}
            </MetaRow>
          ) : null}
          {hostName ? (
            <span className={META_ROW_CLASS_NAME}>
              <GlobeIcon className={REMOTE_GLOBE_CLASS_NAME} aria-hidden />
              <span className="sr-only">Computer:</span>
              <span className="min-w-0 truncate">{hostName}</span>
            </span>
          ) : null}
          {branch ? (
            <MetaRow icon={<GitBranchIcon className={META_ICON_CLASS_NAME} aria-hidden />}>
              {branch}
            </MetaRow>
          ) : null}
          {worktreeName ? (
            <MetaRow icon={<WorktreeIcon className={META_ICON_CLASS_NAME} aria-hidden />}>
              {worktreeName}
            </MetaRow>
          ) : null}
          {childThreadCount > 0 ? (
            <MetaRow icon={<ChildThreadsIcon className={META_ICON_CLASS_NAME} aria-hidden />}>
              {t("workspace:childThreadCount", { count: childThreadCount })}
            </MetaRow>
          ) : null}
          {pullRequest ? <PullRequestRow pr={pullRequest} onOpen={onOpenPullRequest} /> : null}
          {model ? (
            <ModelRow
              threadId={threadId}
              modelSelection={model}
              catalogQueryOptions={modelCatalogQueryOptions}
            />
          ) : null}
        </div>
      ) : null}
      <DraftPreviewRow threadId={threadId} />
    </div>
  );
}

// Unsent composer text, clamped so a long draft cannot stretch the card.
function DraftPreviewRow({ threadId }: { threadId: ThreadId }) {
  const { t } = useTranslation();

  const previewText = useThreadDraftPreviewText(threadId);
  if (!previewText) return null;
  return (
    <div className={cn(SIDEBAR_HOVER_CARD_ROW_CLASS_NAME, "items-start text-muted-foreground")}>
      <span
        aria-hidden="true"
        className="inline-flex size-3.5 shrink-0 items-center justify-center"
      >
        <SidebarDraftGlyph />
      </span>
      <span className="sr-only">{t("common:unsentDraft")}</span>
      <span className="line-clamp-3 min-w-0 whitespace-normal break-words leading-snug">
        {previewText}
      </span>
    </div>
  );
}

function PullRequestRow({
  pr,
  onOpen,
}: {
  pr: OrchestrationThreadPullRequest;
  onOpen: ThreadHoverCardContentProps["onOpenPullRequest"];
}) {
  const { t } = useTranslation();

  const presentation = resolvePrStatePresentation(pr);
  const PrIcon = PR_STATE_PRESENTATION_ICONS[presentation.iconKind];

  return (
    <a
      href={pr.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t("workspace:symbol4", {
        value0: pr.number,
        value1: t(PR_STATE_LABEL_KEYS[presentation.label]),
        value2: pr.title,
      })}
      className={`${META_ROW_CLASS_NAME} cursor-pointer outline-hidden hover:bg-[var(--color-background-button-secondary-hover)] focus-visible:ring-1 focus-visible:ring-ring`}
      onClick={(event) => onOpen(event, pr.url)}
      onAuxClick={(event) => {
        if (event.button === 1) onOpen(event, pr.url);
      }}
    >
      <PrIcon aria-hidden className={`size-3.5 shrink-0 ${presentation.colorClass}`} />
      <span className="min-w-0 truncate">
        <span className={presentation.colorClass}>#{pr.number}</span> {pr.title}
      </span>
    </a>
  );
}
