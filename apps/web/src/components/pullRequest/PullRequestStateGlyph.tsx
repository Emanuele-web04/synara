import type {
  GitHubInboxItem,
  GitHubIssueState,
  GitHubIssueStateReason,
  GitPullRequestMergeability,
  PullRequestState,
} from "@synara/contracts";

import { cn } from "~/lib/utils";
import {
  ISSUE_STATE_PRESENTATION_ICONS,
  PR_STATE_PRESENTATION_ICONS,
  ISSUE_STATE_LABEL_KEYS,
  ISSUE_STATE_SHORT_LABEL_KEYS,
  resolveIssueStatePresentation,
  PR_STATE_LABEL_KEYS,
  resolvePrStatePresentation,
} from "./pullRequestStatePresentation";
import { t, useTranslation } from "~/i18n";

const SIZE_CLASS_NAME = {
  sm: "size-4",
  md: "size-[1.125rem]",
} as const;

type GlyphSize = keyof typeof SIZE_CLASS_NAME;

export function pullRequestStateLabel(
  state: PullRequestState,
  isDraft: boolean,
  mergeability: GitPullRequestMergeability | undefined,
): string {
  if (isDraft && state === "open") return t("git:column_draft");
  if (state === "open" && mergeability === "conflicting") return t("git:hasConflicts");
  if (state === "open") return t("onboarding:notification_open");
  if (state === "merged") return t("git:merged");
  return t("chat:closed");
}

// Draft always shows as draft (a draft isn't heading for a merge); an open non-draft PR
// with conflicts shows the conflict glyph — precedence lives in resolvePrStatePresentation
// so the thread badge, kanban chip, and every PR surface agree.
export function PullRequestStateGlyph({
  state,
  isDraft,
  mergeability,
  size: sizeProp,
  className,
}: {
  state: PullRequestState;
  isDraft: boolean;
  mergeability?: GitPullRequestMergeability | undefined;
  size?: GlyphSize;
  className?: string;
}) {
  const { t } = useTranslation();
  const size = sizeProp ?? "sm";
  const presentation = resolvePrStatePresentation({ state, isDraft, mergeability });
  const Icon = PR_STATE_PRESENTATION_ICONS[presentation.iconKind];
  return (
    <span
      className={cn("flex shrink-0 items-center justify-center", SIZE_CLASS_NAME[size], className)}
      title={pullRequestStateLabel(state, isDraft, mergeability)}
      role="img"
      aria-label={t(PR_STATE_LABEL_KEYS[presentation.label])}
    >
      <Icon className={cn("size-full", presentation.colorClass)} aria-hidden="true" />
    </span>
  );
}

export function IssueStateGlyph({
  state,
  stateReason,
  size: sizeProp,
  className,
}: {
  state: GitHubIssueState;
  stateReason: GitHubIssueStateReason | null;
  size?: GlyphSize;
  className?: string;
}) {
  const { t } = useTranslation();
  const size = sizeProp ?? "sm";
  const presentation = resolveIssueStatePresentation({ state, stateReason });
  const Icon = ISSUE_STATE_PRESENTATION_ICONS[presentation.iconKind];
  return (
    <span
      className={cn("flex shrink-0 items-center justify-center", SIZE_CLASS_NAME[size], className)}
      title={t(ISSUE_STATE_SHORT_LABEL_KEYS[presentation.shortLabel])}
      role="img"
      aria-label={t(ISSUE_STATE_LABEL_KEYS[presentation.label])}
    >
      <Icon className={cn("size-full", presentation.colorClass)} aria-hidden="true" />
    </span>
  );
}

export function GitHubItemStateGlyph({
  item,
  size,
  className,
}: {
  item: GitHubInboxItem;
  size?: GlyphSize;
  className?: string;
}) {
  return item.kind === "pullRequest" ? (
    <PullRequestStateGlyph
      state={item.state}
      isDraft={item.isDraft}
      mergeability={item.mergeability}
      {...(size ? { size } : {})}
      {...(className ? { className } : {})}
    />
  ) : (
    <IssueStateGlyph
      state={item.state}
      stateReason={item.stateReason}
      {...(size ? { size } : {})}
      {...(className ? { className } : {})}
    />
  );
}
