// FILE: GitHubItemHeader.tsx
// Purpose: The header a GitHub item's detail opens with, the same for pull requests and issues:
//          a state pill (its chevron opens the host's state menu) beside "repo #n"; the large
//          title; then author, time, and (pull requests) head to base, the head branch shortened
//          in the middle. Labels live in the info card under it. The actions (and, on a narrow
//          window, the back control) live in the page's top bar. Hosts that show the detail as a
//          page use it (the inbox); the chat dock keeps its compact header. With `onRenameTitle`
//          a pencil beside the title turns it into a field in place.
// Layer: Pull request presentation
// Exports: GitHubItemHeader, GitHubItemHeaderItem, GitHubItemBackButton, MiddleTruncatedText

import {
  PULL_REQUEST_TITLE_MAX_LENGTH,
  type GitHubIssueDetail,
  type GitPullRequestMergeability,
  type PullRequestDetail,
} from "@synara/contracts";
import { useState, type ReactNode } from "react";

import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { IconButton } from "~/components/ui/icon-button";
import { Menu, MenuTrigger } from "~/components/ui/menu";
import { useCommitDraft, useCommitDraftBlurHandlers } from "~/lib/automationInlineDraft";
import { ArrowLeftIcon, ArrowRightIcon, ChevronDownIcon, PencilIcon } from "~/lib/icons";
import { formatRelativeTimeAgo } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { PullRequestActorLabel } from "./PullRequestActorLabel";
import { PullRequestMetaLine } from "./PullRequestMetaLine";
import {
  IssueStateGlyph,
  PullRequestStateGlyph,
  pullRequestStateLabel,
} from "./PullRequestStateGlyph";
import {
  ISSUE_STATE_SHORT_LABEL_KEYS,
  resolveIssueStatePresentation,
  resolvePrStatePresentation,
} from "./pullRequestStatePresentation";
import { PR_BODY_TEXT_CLASS_NAME, PR_QUIET_INK_CLASS_NAME } from "./pullRequestText";
import { useTranslation } from "~/i18n";

type HeaderFields =
  | "number"
  | "repository"
  | "url"
  | "title"
  | "author"
  | "createdAt"
  | "updatedAt"
  | "labels";

/** What the header shows, from either detail. Pull request detail carries no assignees. */
export type GitHubItemHeaderItem =
  | ({
      kind: "pullRequest";
      mergeability?: GitPullRequestMergeability | undefined;
    } & Pick<PullRequestDetail, HeaderFields | "state" | "isDraft" | "headBranch" | "baseBranch">)
  | ({ kind: "issue" } & Pick<
      GitHubIssueDetail,
      HeaderFields | "state" | "stateReason" | "assignees"
    >);

/** Characters a middle-shortened name keeps at its end ("docs/keybindings-re…e-sync"). */
const MIDDLE_TRUNCATION_TAIL_LENGTH = 6;

/**
 * A name that gives up characters from its middle rather than its end, so a long branch keeps
 * the suffix that tells it apart. CSS only: the head truncates with an ellipsis and the tail
 * never shrinks, so the name reads whole whenever it fits. The title carries the full name.
 */
export function MiddleTruncatedText({ text, className }: { text: string; className?: string }) {
  if (text.length <= MIDDLE_TRUNCATION_TAIL_LENGTH * 2) {
    return (
      <span className={cn("min-w-0 truncate", className)} title={text}>
        {text}
      </span>
    );
  }
  return (
    <span className={cn("flex min-w-0", className)} title={text}>
      <span className="min-w-0 truncate">{text.slice(0, -MIDDLE_TRUNCATION_TAIL_LENGTH)}</span>
      <span className="shrink-0">{text.slice(-MIDDLE_TRUNCATION_TAIL_LENGTH)}</span>
    </span>
  );
}

/** Large heading: one of the two places a fixed size is allowed. The field shares it. */
const TITLE_TEXT_CLASS_NAME =
  "text-[1.5rem] leading-[1.25] font-semibold tracking-tight break-words";

const trimTitle = (value: string) => value.trim();
const titleError = (value: string) => (value.length === 0 ? "empty" : null);

/**
 * The title as a field in place, at the heading's size. Enter or leaving the field saves a
 * changed, non-empty title; Escape keeps the old one. Either way `onDone` closes the field.
 */
function GitHubItemTitleField({
  title,
  onCommit,
  onDone,
}: {
  title: string;
  onCommit: (title: string) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const draft = useCommitDraft({
    value: title,
    onCommit,
    validate: titleError,
    normalize: trimTitle,
  });
  const { onBlur, revertAndBlur } = useCommitDraftBlurHandlers(draft);
  return (
    <textarea
      autoFocus
      rows={1}
      value={draft.draft}
      maxLength={PULL_REQUEST_TITLE_MAX_LENGTH}
      aria-label={t("git:pullRequestTitle")}
      aria-invalid={draft.error !== null || undefined}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => draft.setDraft(event.target.value.replace(/\s*\n\s*/g, " "))}
      onBlur={() => {
        onBlur();
        onDone();
      }}
      onKeyDown={(event) => {
        // Enter that confirms an IME composition must not save the title.
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          revertAndBlur(event.currentTarget);
        }
      }}
      className={cn(
        TITLE_TEXT_CLASS_NAME,
        "font-system-ui field-sizing-content -mx-2 -my-1 min-w-0 flex-1 resize-none rounded-lg bg-foreground/4 px-2 py-1 text-foreground outline-none ring-1 ring-[color:var(--color-border)] focus-visible:ring-ring",
      )}
    />
  );
}

/** Returns a narrow layout from the detail to the list; leads the detail page's top bar. */
export function GitHubItemBackButton({
  onBack,
  className,
}: {
  onBack: () => void;
  className?: string;
}) {
  const { t } = useTranslation();

  return (
    <IconButton
      variant="chrome"
      label={t("git:backToCodeReview")}
      tooltip={t("common:app_back")}
      className={cn("shrink-0", className)}
      onClick={onBack}
    >
      <ArrowLeftIcon />
    </IconButton>
  );
}

export function GitHubItemHeader({
  item,
  stateMenu,
  onRenameTitle,
  className,
}: {
  item: GitHubItemHeaderItem;
  /** The entries of the state pill's menu (Draft / Ready for review). Absent: a plain pill. */
  stateMenu?: ReactNode;
  /** Saves a new title. Absent: the title cannot be edited and shows no pencil. */
  onRenameTitle?: ((title: string) => void) | undefined;
  className?: string;
}) {
  const { t, formatLocale } = useTranslation();
  const [editingTitle, setEditingTitle] = useState(false);

  const state =
    item.kind === "pullRequest"
      ? {
          word: pullRequestStateLabel(item.state, item.isDraft, item.mergeability),
          colorClass: resolvePrStatePresentation(item).colorClass,
          glyph: (
            <PullRequestStateGlyph
              state={item.state}
              isDraft={item.isDraft}
              mergeability={item.mergeability}
              className="size-4"
            />
          ),
        }
      : {
          word: t(ISSUE_STATE_SHORT_LABEL_KEYS[resolveIssueStatePresentation(item).shortLabel]),
          colorClass: resolveIssueStatePresentation(item).colorClass,
          glyph: (
            <IssueStateGlyph state={item.state} stateReason={item.stateReason} className="size-4" />
          ),
        };
  const repositoryName = item.repository.split("/").pop() ?? item.repository;
  const pillClassName = cn(
    PR_BODY_TEXT_CLASS_NAME,
    "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 font-medium",
    "bg-[color-mix(in_srgb,currentColor_12%,transparent)]",
    state.colorClass,
  );
  const pillContent = (
    <>
      {state.glyph}
      <span>{state.word}</span>
    </>
  );
  return (
    <header className={cn("shrink-0 pb-6", className)}>
      <div className="flex min-w-0 items-center gap-2">
        {stateMenu ? (
          <Menu>
            <MenuTrigger
              aria-label={t("git:stateChangeState", { value0: state.word })}
              className={cn(
                pillClassName,
                "cursor-pointer pr-1.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              )}
            >
              {pillContent}
              <ChevronDownIcon aria-hidden className="size-3.5" />
            </MenuTrigger>
            <ComposerPickerMenuPopup align="start" side="bottom" className="w-48 min-w-48">
              {stateMenu}
            </ComposerPickerMenuPopup>
          </Menu>
        ) : (
          <span className={pillClassName}>{pillContent}</span>
        )}
        <span
          className={cn(PR_BODY_TEXT_CLASS_NAME, "min-w-0 truncate text-muted-foreground")}
          title={item.repository}
        >
          {repositoryName} #{item.number}
        </span>
      </div>
      <div className="mt-4 flex min-w-0 items-start gap-3">
        {onRenameTitle && editingTitle ? (
          <GitHubItemTitleField
            title={item.title}
            onCommit={onRenameTitle}
            onDone={() => setEditingTitle(false)}
          />
        ) : (
          <h1 className={cn(TITLE_TEXT_CLASS_NAME, "min-w-0 flex-1")}>{item.title}</h1>
        )}
        {onRenameTitle ? (
          <IconButton
            variant="ghost"
            size="icon-sm"
            label={t("git:editTitle")}
            tooltip={t("git:editTitle")}
            className={cn("mt-0.5 shrink-0 text-muted-foreground", editingTitle && "invisible")}
            onClick={() => setEditingTitle(true)}
          >
            <PencilIcon />
          </IconButton>
        ) : null}
      </div>
      {/* The author leads in full ink; time and the separators recede to the quiet tier, and
          the branches sit between the two. */}
      <PullRequestMetaLine className={cn(PR_BODY_TEXT_CLASS_NAME, "mt-3", PR_QUIET_INK_CLASS_NAME)}>
        <PullRequestActorLabel
          actor={item.author}
          className="shrink-0 gap-2 font-medium text-foreground"
          avatarClassName="size-6 text-ui-2xs"
        />
        <span
          className="shrink-0 whitespace-nowrap"
          title={new Date(item.createdAt).toLocaleString(formatLocale)}
        >
          {formatRelativeTimeAgo(item.createdAt, undefined, formatLocale, t)}
        </span>
        {item.kind === "pullRequest" ? (
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <MiddleTruncatedText text={item.headBranch} />
            <ArrowRightIcon aria-hidden className="size-4 shrink-0" />
            <span className="shrink-0">{item.baseBranch}</span>
          </span>
        ) : null}
      </PullRequestMetaLine>
    </header>
  );
}
