// FILE: GitHubItemInfo.tsx
// Purpose: The status facts of a GitHub item's detail page: a rounded card of one-line rows
//          under the header, each row a glyph and a short sentence ("23 passing checks"), the
//          long lists folded under it. Pull requests show Reviews, Checks, Labels, and a
//          Conflicts row while the branch conflicts with its base; issues show Assignees and
//          Labels. Comments live in the thread below the description. Either can lead with
//          Threads, the item's side chats.
// Layer: Pull request presentation
// Exports: PullRequestInfo, IssueInfo, GitHubItemInfoThread

import type { GitHubIssueDetail, PullRequestDetail, ThreadId } from "@synara/contracts";
import { useState, type ReactNode } from "react";

import { DisclosureChevron } from "~/components/ui/DisclosureChevron";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { IconButton } from "~/components/ui/icon-button";
import { CentralIcon } from "~/lib/central-icons";
import { BotIcon, PlusIcon, TagIcon, UsersIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { withStableCheckKeys } from "~/components/chat/environment/environmentPullRequest.logic";
import { GitHubLabelChips } from "./GitHubLabelChips";
import { PullRequestActorLabel } from "./PullRequestActorLabel";
import { PullRequestCheckStatusIcon } from "./PullRequestCheckStatusIcon";
import { PullRequestChecksRing } from "./PullRequestChecksRing";
import {
  describePullRequestChecksBrief,
  describePullRequestMergeStatus,
} from "./pullRequestDetail.logic";
import { PullRequestConflictIcon } from "./pullRequestStatePresentation";
import {
  PR_BODY_TEXT_CLASS_NAME,
  PR_META_TEXT_CLASS_NAME,
  PR_FINE_TEXT_CLASS_NAME,
} from "./pullRequestText";
import { useTranslation } from "~/i18n";

export interface GitHubItemInfoThread {
  id: ThreadId;
  title: string;
}

/** Checks listed before "View more". */
const CHECKS_VISIBLE_LIMIT = 6;

/**
 * The card the rows sit in: a faint fill a step above the page and a hairline border, rows
 * divided by the same hairline, inset to the row padding.
 */
const INFO_CARD_CLASS_NAME =
  "flex flex-col divide-y divide-[color:var(--color-border)] rounded-2xl border border-[color:var(--color-border)] bg-foreground/4";

/** A row's whole-width toggle or link: the sentence, then any trailing glyph at the far end. */
const INFO_ROW_BUTTON_CLASS_NAME =
  "flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** The 28px round "+" at a card row's end; it opens the item on GitHub, where the edit lives. */
function InfoRowAddButton({ label, url }: { label: string; url: string }) {
  return (
    <IconButton
      variant="circle"
      size="icon-sm"
      label={label}
      tooltip={label}
      tooltipSide="bottom"
      className="size-7 shrink-0 bg-foreground/8 sm:size-7 [:hover,[data-pressed]]:bg-foreground/12"
      onClick={() => void ensureNativeApi().shell.openExternal(url)}
    >
      <PlusIcon className="size-4" />
    </IconButton>
  );
}

function InfoSection({
  label,
  icon,
  action,
  details,
  children,
}: {
  label: string;
  icon?: ReactNode;
  /** Sits at the row's far end (the round "+"). */
  action?: ReactNode;
  /** What the row unfolds under its line (the check list, the label chips). */
  details?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className={cn(PR_BODY_TEXT_CLASS_NAME, "mx-4 py-1.5")}>
      <div className="flex min-h-7 items-center gap-2.5">
        <span
          aria-hidden
          className="flex size-5 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4"
        >
          {icon}
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">{children}</div>
        {action}
      </div>
      {details}
    </section>
  );
}

function ThreadsSection({
  threads,
  onOpenThread,
}: {
  threads: ReadonlyArray<GitHubItemInfoThread>;
  onOpenThread: ((id: ThreadId) => void) | undefined;
}) {
  const { t } = useTranslation();

  if (threads.length === 0) return null;
  return (
    <InfoSection label={t("chat:views_threads")} icon={<BotIcon className="size-4" />}>
      {threads.map((thread) => (
        <button
          key={thread.id}
          type="button"
          onClick={() => onOpenThread?.(thread.id)}
          className="max-w-full truncate rounded-md text-left hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {thread.title.replace(/^Sidechat:\s*/, "")}
        </button>
      ))}
    </InfoSection>
  );
}

/** Only while the branch conflicts with its base: the Merge button cannot say why it waits. */
function ConflictSection({ detail }: { detail: PullRequestDetail }) {
  const { t } = useTranslation();

  const status = describePullRequestMergeStatus(detail);
  if (status.tone !== "conflict") return null;
  return (
    <InfoSection label={t("git:mergeStatus")} icon={<PullRequestConflictIcon />}>
      <span>{status.label}</span>
    </InfoSection>
  );
}

function ReviewsSection({ detail }: { detail: PullRequestDetail }) {
  const { t } = useTranslation();

  const requestable = detail.state === "open";
  const reviewCount = detail.comments.filter((comment) => comment.kind === "review").length;
  const hasReviews = detail.reviewers.length > 0 || reviewCount > 0 || detail.reviewDecision;
  const decision =
    detail.reviewDecision === "APPROVED"
      ? "Approved"
      : detail.reviewDecision === "CHANGES_REQUESTED"
        ? "Changes requested"
        : null;
  // GitHub has no request-review action here; its pull request page is where reviewers are picked.
  // Nothing to show yet on an open pull request: the row is the request itself.
  if (!hasReviews && requestable) {
    return (
      <InfoSection label={t("git:reviews")} icon={<PlusIcon className="text-foreground" />}>
        <button
          type="button"
          onClick={() => void ensureNativeApi().shell.openExternal(detail.url)}
          className={INFO_ROW_BUTTON_CLASS_NAME}
        >
          {t("git:requestReview")}
        </button>
      </InfoSection>
    );
  }
  return (
    <InfoSection
      label={t("git:reviews")}
      icon={<UsersIcon />}
      action={
        requestable ? <InfoRowAddButton label={t("git:requestReview")} url={detail.url} /> : null
      }
    >
      {hasReviews ? (
        <>
          {decision ? <span>{decision}</span> : null}
          {detail.reviewers.map((actor) => (
            <PullRequestActorLabel key={actor.login} actor={actor} className="max-w-full" />
          ))}
        </>
      ) : (
        <span className="text-muted-foreground">{t("git:noReviews")}</span>
      )}
    </InfoSection>
  );
}

function CheckRows({ checks }: { checks: PullRequestDetail["checks"] }) {
  const { t } = useTranslation();

  const [showAll, setShowAll] = useState(false);
  const rows = withStableCheckKeys(checks);
  const visible = showAll ? rows : rows.slice(0, CHECKS_VISIBLE_LIMIT);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {visible.map(({ key, check }) => (
        <button
          key={key}
          type="button"
          disabled={!check.url}
          onClick={() => check.url && void ensureNativeApi().shell.openExternal(check.url)}
          className="-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-muted/50 disabled:hover:bg-transparent"
        >
          <PullRequestCheckStatusIcon status={check.status} />
          <span className="min-w-0 truncate">{check.name}</span>
        </button>
      ))}
      {rows.length > CHECKS_VISIBLE_LIMIT ? (
        <button
          type="button"
          onClick={() => setShowAll((current) => !current)}
          className={cn(
            PR_FINE_TEXT_CLASS_NAME,
            "w-fit rounded-md text-left text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          )}
        >
          {showAll ? t("common:showFewer") : t("git:viewMore")}
        </button>
      ) : null}
    </div>
  );
}

function ChecksSection({ detail }: { detail: PullRequestDetail }) {
  const { t } = useTranslation();

  const [open, setOpen] = useState(false);
  const brief = describePullRequestChecksBrief(detail.checks);
  // All green reads as one sentence ("23 passing checks"); anything else keeps the breakdown.
  const passing = detail.checks.filter((check) => check.status === "success").length;
  return (
    <InfoSection
      label={t("git:checks")}
      icon={
        brief.tone === "success" ? (
          <CentralIcon name="circle-check" variant="fill" className="text-status-success" />
        ) : (
          <PullRequestChecksRing checks={detail.checks} />
        )
      }
      details={
        detail.checks.length === 0 ? null : (
          <DisclosureRegion open={open}>
            {/* Lined up under the sentence, past the row glyph and its gap. */}
            <div className={cn(PR_META_TEXT_CLASS_NAME, "pt-1 pb-1 pl-7.5")}>
              <CheckRows checks={detail.checks} />
            </div>
          </DisclosureRegion>
        )
      }
    >
      {detail.checks.length === 0 ? (
        <span className="text-muted-foreground">{t("git:noChecks")}</span>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className={cn(INFO_ROW_BUTTON_CLASS_NAME, "w-fit gap-1.5")}
        >
          <span className="min-w-0 truncate">
            {brief.tone === "success" ? t("git:passingChecks", { count: passing }) : brief.label}
          </span>
          <DisclosureChevron open={open} className="shrink-0 text-muted-foreground" />
        </button>
      )}
    </InfoSection>
  );
}

/**
 * The item's labels, counted ("2 labels") with the chips folded under the row, and a "+" that
 * opens the item on GitHub, where labels are edited.
 */
function LabelsSection({ labels, url }: { labels: PullRequestDetail["labels"]; url: string }) {
  const { t } = useTranslation();

  const [open, setOpen] = useState(false);
  return (
    <InfoSection
      label={t("git:labels")}
      icon={<TagIcon />}
      action={<InfoRowAddButton label={t("git:addLabelsOnGitHub")} url={url} />}
      details={
        labels.length === 0 ? null : (
          <DisclosureRegion open={open}>
            <div className="pt-1 pb-1.5 pl-7.5">
              <GitHubLabelChips labels={labels} className="flex-wrap" />
            </div>
          </DisclosureRegion>
        )
      }
    >
      {labels.length === 0 ? (
        <span className="text-muted-foreground">{t("git:noLabels")}</span>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className={cn(INFO_ROW_BUTTON_CLASS_NAME, "w-fit gap-1.5")}
        >
          {t("git:labelCount", { count: labels.length })}
          <DisclosureChevron open={open} className="shrink-0 text-muted-foreground" />
        </button>
      )}
    </InfoSection>
  );
}

/** The card the rows sit in. */
function InfoCard({ children }: { children: ReactNode }) {
  return (
    <div className={INFO_CARD_CLASS_NAME} data-github-item-info="">
      {children}
    </div>
  );
}

export function PullRequestInfo({
  detail,
  threads,
  onOpenThread,
}: {
  detail: PullRequestDetail;
  threads: ReadonlyArray<GitHubItemInfoThread>;
  onOpenThread?: ((id: ThreadId) => void) | undefined;
}) {
  return (
    <InfoCard>
      <ThreadsSection threads={threads} onOpenThread={onOpenThread} />
      <ConflictSection detail={detail} />
      <ReviewsSection detail={detail} />
      <ChecksSection detail={detail} />
      <LabelsSection labels={detail.labels} url={detail.url} />
    </InfoCard>
  );
}

export function IssueInfo({
  detail,
  threads,
  onOpenThread,
}: {
  detail: GitHubIssueDetail;
  threads: ReadonlyArray<GitHubItemInfoThread>;
  onOpenThread?: ((id: ThreadId) => void) | undefined;
}) {
  const { t } = useTranslation();

  return (
    <InfoCard>
      <ThreadsSection threads={threads} onOpenThread={onOpenThread} />
      <InfoSection label={t("git:assignees")} icon={<UsersIcon />}>
        {detail.assignees.length === 0 ? (
          <span className="text-muted-foreground">{t("git:unassigned")}</span>
        ) : (
          detail.assignees.map((actor) => (
            <PullRequestActorLabel key={actor.login} actor={actor} className="max-w-full" />
          ))
        )}
      </InfoSection>
      <LabelsSection labels={detail.labels} url={detail.url} />
    </InfoCard>
  );
}
