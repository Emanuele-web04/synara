import type {
  GitPullRequestCheck,
  GitPullRequestComment,
  OrchestrationThreadPullRequest,
  OrchestrationThreadPullRequestLink,
  ProjectId,
  PullRequestAction,
  PullRequestDetailInput,
  PullRequestMergeMethod,
  PullRequestAutoFixState,
  ThreadId,
} from "@synara/contracts";
import { githubAvatarUrlForLogin } from "@synara/shared/githubAvatar";
import { parseGitHubRepositoryNameWithOwnerFromPullRequestUrl } from "@synara/shared/githubRepository";
import {
  compareLinkedPullRequests,
  isPullRequestDismissed,
  pullRequestLinkKey,
  resolveCurrentPullRequestLink,
  visiblePullRequestLinks,
} from "@synara/shared/threadPullRequestLinks";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { ComposerPickerMenuPopup, ComposerPickerMenuSubPopup } from "../ComposerPickerMenuPopup";
import { MENU_ICON_CLASS_NAME } from "../composerPickerStyles";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubTrigger,
  MenuTrigger,
} from "../../ui/menu";
import { Checkbox } from "../../ui/checkbox";
import { toastManager } from "../../ui/toast";
import { DEFAULT_TOAST_TIMEOUT_MS } from "../../ui/toast.logic";
import { PullRequestAvatar } from "../../pullRequest/PullRequestAvatar";
import {
  copyPullRequestLink,
  PullRequestConfirmActionDialog,
  type PullRequestConfirmAction,
} from "../../pullRequest/PullRequestConfirmActionDialog";
import { PullRequestCheckStatusIcon } from "../../pullRequest/PullRequestCheckStatusIcon";
import { PullRequestDiffStat } from "../../pullRequest/PullRequestDiffStat";
import {
  PR_STATE_PRESENTATION_ICONS,
  resolvePrStatePresentation,
} from "../../pullRequest/pullRequestStatePresentation";
import { PR_QUIET_INK_CLASS_NAME } from "../../pullRequest/pullRequestText";
import {
  assessPullRequestStack,
  pullRequestMergeBlocker,
} from "../../pullRequest/pullRequestStack.logic";
import { PULL_REQUEST_AUTO_FIX_ON } from "~/betaFeatures";
import { addChatPullRequestContext } from "~/lib/chatReferences";
import { gitPullRequestSnapshotQueryOptions, gitStatusQueryOptions } from "~/lib/gitReactQuery";
import {
  ChatBubbleIcon,
  ChatBubblePlusIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  DiffIcon,
  GitHubMarkIcon,
  GitMergeConflictIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  HammerIcon,
  LinkIcon,
  Loader2Icon,
  PageTextIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
} from "~/lib/icons";
import { useAppSettings } from "~/appSettings";
import {
  pullRequestActionMutationOptions,
  pullRequestAutoFixQueryOptions,
  pullRequestDetailQueryOptions,
  pullRequestSetAutoFixMutationOptions,
} from "~/lib/pullRequestReactQuery";
import { type PullRequestContextScope } from "~/lib/pullRequestContext";
import { formatRelativeTime } from "~/lib/relativeTime";
import { cn, newCommandId } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { useRightDockStore } from "~/rightDockStore";
import { useStore } from "~/store";
import { toThreadPullRequest } from "~/hooks/useThreadPullRequests";
import { PullRequestThreadDialog } from "../../PullRequestThreadDialog";
import {
  ENVIRONMENT_ROW_CLASS_NAME,
  ENVIRONMENT_ROW_ICON_CLASS_NAME,
  EnvironmentCollapsibleSection,
  EnvironmentCount,
  EnvironmentRowBody,
  EnvironmentRowChevron,
  EnvironmentSectionDivider,
} from "./EnvironmentRow";
import {
  buildPullRequestContextCard,
  describePullRequestAutoFix,
  describePullRequestComment,
  findPullRequestAutoFixState,
  PULL_REQUEST_CHECK_STATUS_LABELS,
  PULL_REQUEST_CHECKS_TONE_TEXT_CLASS,
  summarizePullRequestChecks,
  summarizePullRequestComments,
  summarizePullRequestDiffStat,
  summarizePullRequestRepairs,
  withStableCheckKeys,
  type PullRequestChecksTone,
} from "./environmentPullRequest.logic";
import { useTranslation } from "~/i18n";

const EMPTY_PULL_REQUEST_LINKS: ReadonlyArray<OrchestrationThreadPullRequestLink> = [];

function PullRequestAutoFixToggle(props: {
  threadId: ThreadId;
  url: string;
  state: PullRequestAutoFixState | null;
  disabled: boolean;
  number?: number;
}) {
  const { t } = useTranslation();

  const queryClient = useQueryClient();
  const { updateSettings } = useAppSettings();
  const autoFixMutation = useMutation(pullRequestSetAutoFixMutationOptions(queryClient));
  const setAutoFix = (threadId: ThreadId, enabled: boolean, pullRequestUrl: string) =>
    autoFixMutation.mutate(
      { threadId, enabled, pullRequestUrl },
      {
        onSuccess: () => {
          if (enabled) updateSettings({ dismissedPullRequestAutoFixHint: true });
        },
        onError: (error) => {
          toastManager.add({
            type: "error",
            timeout: DEFAULT_TOAST_TIMEOUT_MS,
            title: t("git:couldnTUpdateAutoFixCI"),
            description: error instanceof Error ? error.message : undefined,
          });
        },
      },
    );

  const display = describePullRequestAutoFix(props.state);
  const onCheckedChange = (checked: boolean) =>
    setAutoFix(props.threadId, checked, props.state?.pullRequestUrl ?? props.url);
  const disabled = props.disabled || autoFixMutation.isPending;
  return props.number === undefined ? (
    <MenuCheckboxItem
      variant="checkbox"
      checked={display.checked}
      disabled={disabled}
      closeOnClick={false}
      title={display.title}
      data-testid="pr-auto-fix-ci"
      onCheckedChange={onCheckedChange}
    >
      <MenuRowLabel icon={null} label={t("git:autoFixCI")} trailing={display.trailing} />
    </MenuCheckboxItem>
  ) : (
    <span className="flex shrink-0 items-center gap-2">
      {display.trailing ? (
        <span className="text-ui-sm text-muted-foreground">{display.trailing}</span>
      ) : null}
      <Checkbox
        aria-label={t("git:autoFixCIFor", { value0: props.number })}
        title={display.title}
        checked={display.checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </span>
  );
}

const MENU_INLINE_ACTION_CLASS_NAME = "shrink-0 px-1.5";
/** The label grows instead of this span using ml-auto: sub-trigger chevrons already have an auto margin, so two would float the value mid-row. */
const MENU_TRAILING_CLASS_NAME = "shrink-0 pl-3 text-muted-foreground tabular-nums";
const SUBMENU_SIDE = "inline-start";

const MERGE_METHOD_LABELS: Record<PullRequestMergeMethod, string> = {
  merge: "Merge commit",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};

const ACTION_SUCCESS_TITLES: Record<PullRequestAction, string> = {
  merge: "Pull request merged",
  ready: "Marked ready for review",
  draft: "Converted to draft",
  close: "Pull request closed",
  reopen: "Pull request reopened",
  approve: "Pull request approved",
};

const ACTION_PENDING_TITLES: Record<Exclude<PullRequestAction, "merge">, string> = {
  ready: "Marking ready for review...",
  draft: "Converting to draft...",
  close: "Closing pull request...",
  reopen: "Reopening pull request...",
  approve: "Approving pull request...",
};

const MERGE_PENDING_TITLES: Record<PullRequestMergeMethod, string> = {
  merge: "Merging pull request...",
  squash: "Squashing and merging...",
  rebase: "Rebasing and merging...",
};

function checksToneIcon(tone: PullRequestChecksTone) {
  const colorClass = PULL_REQUEST_CHECKS_TONE_TEXT_CLASS[tone];
  switch (tone) {
    case "failure":
      return <CircleAlertIcon className={cn("size-3.5 shrink-0", colorClass)} aria-hidden />;
    case "pending":
      return (
        <Loader2Icon className={cn("size-3.5 shrink-0 animate-spin", colorClass)} aria-hidden />
      );
    case "success":
      return <CircleCheckIcon className={cn("size-3.5 shrink-0", colorClass)} aria-hidden />;
    default:
      return <CircleCheckIcon className="size-3.5 shrink-0 opacity-50" aria-hidden />;
  }
}

function MenuRow({
  url,
  onOpenUrl,
  className,
  children,
}: {
  url: string | null;
  onOpenUrl: (url: string) => void;
  className: string;
  children: ReactNode;
}) {
  if (!url) {
    return (
      <div className={cn("w-full cursor-default rounded-[0.5rem] text-left", className)}>
        {children}
      </div>
    );
  }

  return (
    <MenuItem
      onClick={() => onOpenUrl(url)}
      className={cn(
        "w-full cursor-pointer rounded-[0.5rem] text-left data-highlighted:bg-[var(--color-background-elevated-secondary)]",
        className,
      )}
    >
      {children}
    </MenuItem>
  );
}

function ChecksMenuRow({
  check,
  onOpenUrl,
}: {
  check: GitPullRequestCheck;
  onOpenUrl: (url: string) => void;
}) {
  return (
    <MenuRow
      url={check.url}
      onOpenUrl={onOpenUrl}
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-2 py-1 text-ui"
    >
      <PullRequestCheckStatusIcon status={check.status} />
      <span className="min-w-0 truncate text-[var(--color-text-foreground)]">{check.name}</span>
      <span className="shrink-0 text-ui-xs text-muted-foreground">
        {PULL_REQUEST_CHECK_STATUS_LABELS[check.status]}
      </span>
    </MenuRow>
  );
}

function CommentsMenuRow({
  comment,
  onOpenUrl,
}: {
  comment: GitPullRequestComment;
  onOpenUrl: (url: string) => void;
}) {
  const { formatLocale } = useTranslation();

  const display = describePullRequestComment(comment);
  return (
    <MenuRow
      url={comment.url}
      onOpenUrl={onOpenUrl}
      className="flex flex-col items-stretch gap-0.5 px-2 py-1.5"
    >
      <span className="line-clamp-2 text-ui text-[var(--color-text-foreground)]">
        {display.title}
      </span>
      {display.snippet ? (
        <span className="line-clamp-2 text-ui-xs text-muted-foreground">{display.snippet}</span>
      ) : null}
      <span
        className={cn(
          PR_QUIET_INK_CLASS_NAME,
          "flex items-center justify-between gap-2 text-ui-xs",
        )}
      >
        {comment.author ? (
          <span className="shrink-0" title={comment.author}>
            <PullRequestAvatar
              actor={{
                login: comment.author,
                name: null,
                // Review-thread authors are users or bots, never team slugs, so the
                // login-derived avatar is safe here (same as pullRequestOperations).
                avatarUrl: githubAvatarUrlForLogin(comment.author),
                url: null,
              }}
            />
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{comment.path ?? comment.author ?? ""}</span>
        {comment.createdAt ? (
          <span className="shrink-0 tabular-nums">
            {formatRelativeTime(comment.createdAt, undefined, formatLocale)}
          </span>
        ) : null}
      </span>
    </MenuRow>
  );
}

function MenuPlaceholder({ text }: { text: string }) {
  return <div className="px-3 py-3 text-center text-ui text-muted-foreground">{text}</div>;
}

function MenuRowLabel({
  icon,
  label,
  trailing,
}: {
  icon: ReactNode;
  label: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing ? <span className={MENU_TRAILING_CLASS_NAME}>{trailing}</span> : null}
    </>
  );
}

function PullRequestSectionShell({
  count,
  dialogs,
  children,
}: {
  count: number;
  dialogs: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <EnvironmentSectionDivider />
      <EnvironmentCollapsibleSection
        label={t("git:pullRequests")}
        trailing={<EnvironmentCount count={count} />}
      >
        <div className="flex flex-col gap-0.5">{children}</div>
      </EnvironmentCollapsibleSection>
      {dialogs}
    </>
  );
}

export function EnvironmentPullRequestSection({
  gitCwd,
  enabled,
  activeThreadId,
  projectId,
  configuredRepositories,
  showDiffColors: showDiffColorsProp,
  onOpenUrl,
  onClose,
}: {
  gitCwd: string | null;
  enabled: boolean;
  activeThreadId: ThreadId | null;
  projectId: ProjectId | null;
  configuredRepositories: ReadonlyArray<{ readonly nameWithOwner: string }>;
  showDiffColors?: boolean;
  onOpenUrl: (url: string) => void;
  onClose: () => void;
}) {
  const { t, formatLocale } = useTranslation();

  const showDiffColors = showDiffColorsProp ?? true;
  const openPane = useRightDockStore((store) => store.openPane);
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<PullRequestConfirmAction | null>(null);
  const { data: gitStatus } = useQuery(gitStatusQueryOptions(gitCwd, enabled));
  const threadPullRequestLinks = useStore((state) =>
    activeThreadId
      ? (state.threadShellById?.[activeThreadId]?.pullRequests ??
        (state.threadShellById?.[activeThreadId] ? EMPTY_PULL_REQUEST_LINKS : null))
      : null,
  );
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const linkedPullRequests = visiblePullRequestLinks(threadPullRequestLinks);
  const currentLink = resolveCurrentPullRequestLink(threadPullRequestLinks);
  const reportedBranchPr = gitStatus?.pr ?? null;
  const branchPr =
    reportedBranchPr && !isPullRequestDismissed(threadPullRequestLinks, reportedBranchPr.url)
      ? reportedBranchPr
      : null;
  const pr = currentLink
    ? branchPr &&
      pullRequestLinkKey(branchPr.url) === pullRequestLinkKey(currentLink.pullRequest.url)
      ? branchPr
      : toThreadPullRequest(currentLink.pullRequest)
    : branchPr;

  const snapshotQuery = useQuery(
    gitPullRequestSnapshotQueryOptions({
      cwd: gitCwd,
      reference: pr?.url ?? null,
      enabled: enabled && pr !== null && pr.state === "open",
    }),
  );

  const livePr = snapshotQuery.data?.pullRequest ?? null;
  const displayPr = pr?.state === "open" ? (livePr ?? pr) : pr;

  const pullRequestRepository = displayPr
    ? parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(displayPr.url)
    : null;
  const repositoryBelongsToProject = configuredRepositories.some(
    (repository) => repository.nameWithOwner.toLowerCase() === pullRequestRepository?.toLowerCase(),
  );
  const actionInput: PullRequestDetailInput | null =
    displayPr && projectId && pullRequestRepository && repositoryBelongsToProject
      ? { projectId, repository: pullRequestRepository, number: displayPr.number }
      : null;
  const autoFixAvailable =
    PULL_REQUEST_AUTO_FIX_ON && activeThreadId !== null && displayPr?.state === "open";
  const detailQuery = useQuery({
    ...pullRequestDetailQueryOptions(actionInput, { pollingEnabled: false }),
    enabled: actionInput !== null && (menuOpen || (enabled && autoFixAvailable)),
  });
  const actionMutation = useMutation(pullRequestActionMutationOptions(queryClient));

  const autoFixQuery = useQuery(
    pullRequestAutoFixQueryOptions(activeThreadId, enabled && autoFixAvailable),
  );

  const linkPullRequest = async (pullRequest: OrchestrationThreadPullRequest) => {
    if (!activeThreadId) return;
    await ensureNativeApi().orchestration.dispatchCommand({
      type: "thread.pull-request.link",
      commandId: newCommandId(),
      threadId: activeThreadId,
      pullRequest,
      source: "user",
    });
  };

  const unlinkPullRequest = (url: string) => {
    if (!activeThreadId) return;
    void ensureNativeApi()
      .orchestration.dispatchCommand({
        type: "thread.pull-request.unlink",
        commandId: newCommandId(),
        threadId: activeThreadId,
        url,
      })
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          timeout: DEFAULT_TOAST_TIMEOUT_MS,
          title: t("git:unlinkPullRequestFailed"),
          description: error instanceof Error ? error.message : undefined,
        });
      });
  };

  const renderUnlinkButton = (url: string) => (
    <button
      type="button"
      className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-60 outline-none hover:opacity-100 focus-visible:opacity-100"
      aria-label={t("git:unlinkPullRequest")}
      title={t("git:unlinkPullRequest")}
      onClick={() => unlinkPullRequest(url)}
    >
      <XIcon className="size-3.5" aria-hidden />
    </button>
  );

  const linkDialog =
    threadPullRequestLinks !== null ? (
      <PullRequestThreadDialog
        mode="link"
        open={linkDialogOpen}
        cwd={gitCwd}
        initialReference={null}
        onOpenChange={setLinkDialogOpen}
        onLink={linkPullRequest}
      />
    ) : null;

  if (!displayPr) {
    if (threadPullRequestLinks === null) return null;
    return (
      <PullRequestSectionShell count={0} dialogs={linkDialog}>
        <button
          type="button"
          className={ENVIRONMENT_ROW_CLASS_NAME}
          onClick={() => setLinkDialogOpen(true)}
          data-testid="pr-link-row"
        >
          <EnvironmentRowBody
            icon={<PlusIcon className={ENVIRONMENT_ROW_ICON_CLASS_NAME} aria-hidden />}
            label={<span className="text-muted-foreground">{t("git:linkPullRequest")}</span>}
          />
        </button>
      </PullRequestSectionShell>
    );
  }

  const settledState = displayPr.state !== "open" ? displayPr.state : null;
  const autoFixStates = autoFixQuery.data?.states ?? [];
  const autoFixState = findPullRequestAutoFixState(autoFixStates, displayPr.url);
  const stackRows =
    autoFixAvailable && detailQuery.data?.stack
      ? detailQuery.data.stack.entries.filter((entry) => entry.number !== displayPr.number)
      : [];
  const displayPrKey = pullRequestLinkKey(displayPr.url);
  const linkedPullRequestKeys = new Set(
    linkedPullRequests.map((link) => pullRequestLinkKey(link.pullRequest.url)),
  );
  const displayPrIsLinked = linkedPullRequestKeys.has(displayPrKey);
  const stackRowKeys = new Set(stackRows.map((entry) => pullRequestLinkKey(entry.url)));
  const otherLinkedPullRequests = linkedPullRequests
    .filter((link) => {
      const key = pullRequestLinkKey(link.pullRequest.url);
      return key !== displayPrKey && !stackRowKeys.has(key);
    })
    .toSorted(compareLinkedPullRequests);
  const diffStat = summarizePullRequestDiffStat(displayPr);
  const checks = snapshotQuery.data?.checks ?? [];
  const comments = snapshotQuery.data?.comments ?? [];
  const commentsTruncated = snapshotQuery.data?.commentsTruncated ?? false;
  const commentsError = snapshotQuery.data?.commentsError ?? null;
  const checksSummary = summarizePullRequestChecks(checks);
  const repairs = summarizePullRequestRepairs({
    checks,
    comments,
    mergeability: displayPr.mergeability,
  });
  const loading = snapshotQuery.isLoading;
  const failed = snapshotQuery.isError;
  const statePresentation = resolvePrStatePresentation(displayPr);
  const StateIcon = PR_STATE_PRESENTATION_ICONS[statePresentation.iconKind];

  const openPullRequest = (initialTab: "summary" | "code" = "summary") => {
    if (activeThreadId && actionInput) {
      openPane(activeThreadId, {
        kind: "pullRequest",
        pullRequestProjectId: actionInput.projectId,
        pullRequestRepository: actionInput.repository,
        pullRequestNumber: displayPr.number,
        pullRequestInitialTab: initialTab,
      });
    } else {
      onOpenUrl(initialTab === "code" ? `${displayPr.url}/files` : displayPr.url);
    }
    onClose();
  };

  const openLinkedPullRequest = (target: { url: string; number: number }) => {
    const repository = parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(target.url);
    const ownedRepository = configuredRepositories.find(
      (candidate) => candidate.nameWithOwner.toLowerCase() === repository?.toLowerCase(),
    );
    if (activeThreadId && projectId && ownedRepository) {
      openPane(activeThreadId, {
        kind: "pullRequest",
        pullRequestProjectId: projectId,
        pullRequestRepository: ownedRepository.nameWithOwner,
        pullRequestNumber: target.number,
        pullRequestInitialTab: "summary",
      });
    } else {
      onOpenUrl(target.url);
    }
    onClose();
  };

  const openInGitHub = () => {
    void ensureNativeApi()
      .shell.openExternal(displayPr.url)
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: t("git:couldNotOpenGitHub"),
          description: error instanceof Error ? error.message : t("git:theLinkCouldNotBeOpened"),
        });
      });
    onClose();
  };

  const attachContextCard = (scope: PullRequestContextScope) => {
    if (!activeThreadId) {
      return;
    }
    const card = buildPullRequestContextCard({
      scope,
      pr: displayPr,
      checks,
      comments,
      commentsTruncated,
    });
    if (!card) {
      return;
    }
    if (addChatPullRequestContext(activeThreadId, card)) {
      onClose();
    }
  };

  const runAction = (action: PullRequestAction, method?: PullRequestMergeMethod) => {
    if (!actionInput || actionMutation.isPending) {
      return;
    }
    const toastId = toastManager.add({
      type: "loading",
      title:
        action === "merge"
          ? MERGE_PENDING_TITLES[method ?? "merge"]
          : ACTION_PENDING_TITLES[action],
      timeout: 0,
    });
    void actionMutation
      .mutateAsync({
        ...actionInput,
        action,
        ...(method ? { mergeMethod: method } : {}),
        ...(action === "reopen" && activeThreadId && displayPrIsLinked
          ? { threadId: activeThreadId }
          : {}),
      })
      .then((result) => {
        toastManager.update(toastId, {
          type: "success",
          timeout: DEFAULT_TOAST_TIMEOUT_MS,
          title:
            action === "merge" && result.mergeOutcome === "enqueued"
              ? t("git:pullRequestAddedToMergeQueue")
              : ACTION_SUCCESS_TITLES[action],
        });
      })
      .catch((error: unknown) => {
        toastManager.update(toastId, {
          type: "error",
          timeout: DEFAULT_TOAST_TIMEOUT_MS,
          title: t("git:pullRequestActionFailed"),
          description: error instanceof Error ? error.message : t("git:gitHubCLIActionFailed"),
        });
      });
  };

  const actionPending = actionMutation.isPending;
  const detail = detailQuery.data ?? null;
  const stackAssessment = detail?.stack ? assessPullRequestStack(detail.stack) : null;
  const allowedMergeMethods: PullRequestMergeMethod[] = detail
    ? (["merge", "squash", "rebase"] as const).filter((method) => detail.mergeCapabilities[method])
    : [];
  const mergeBlocker = displayPr.isDraft
    ? "Mark the pull request ready for review before merging"
    : displayPr.mergeability === "conflicting"
      ? "Resolve merge conflicts before merging"
      : detail
        ? (pullRequestMergeBlocker(detail, stackAssessment) ??
          (allowedMergeMethods.length === 0
            ? "No merge method is allowed for this repository"
            : null))
        : null;
  const mergeDetailStatus: "ready" | "loading" | "error" =
    mergeBlocker !== null || detail ? "ready" : detailQuery.isError ? "error" : "loading";
  const mergeDisabled = actionPending || mergeBlocker !== null || mergeDetailStatus !== "ready";
  const mergeTrailing =
    mergeBlocker !== null
      ? "Blocked"
      : mergeDetailStatus === "loading"
        ? "Loading…"
        : mergeDetailStatus === "error"
          ? "Unavailable"
          : null;
  const canRunActions = actionInput !== null && settledState === null;
  const canReopen = actionInput !== null && settledState === "closed";
  const repairDisabled = loading || failed || !activeThreadId || repairs.total === 0;
  const stateLabel = settledState
    ? settledState === "merged"
      ? t("git:merged")
      : t("chat:closed")
    : displayPr.isDraft
      ? t("git:column_draft")
      : t("git:readyForReview");
  const settledAt = settledState === "merged" ? detail?.mergedAt : detail?.closedAt;
  const settledAgo = settledAt ? formatRelativeTime(settledAt, undefined, formatLocale) : null;
  const statusTrailing =
    settledState && settledAgo
      ? `${stateLabel} ${settledAgo === "now" ? "just now" : `${settledAgo} ago`}`
      : stateLabel;

  const rowTrailing = settledState ? (
    <span className={cn("text-muted-foreground", PR_QUIET_INK_CLASS_NAME)}>{stateLabel}</span>
  ) : loading ? (
    <RefreshCwIcon className="size-3.5 shrink-0 animate-spin opacity-60" aria-hidden />
  ) : failed ? (
    <CircleAlertIcon className="size-3.5 shrink-0 text-destructive" aria-hidden />
  ) : (
    checksToneIcon(checksSummary.tone)
  );
  const rowTitle = settledState
    ? t("git:onGitHub", { value0: stateLabel })
    : loading
      ? t("git:loadingChecksAndComments")
      : failed
        ? t("git:pullRequest_couldNotLoadData")
        : checksSummary.label;

  return (
    <PullRequestSectionShell
      count={1 + stackRows.length + otherLinkedPullRequests.length}
      dialogs={
        <>
          {linkDialog}

          <PullRequestConfirmActionDialog
            action={confirmAction}
            number={displayPr.number}
            baseBranch={displayPr.baseBranch}
            stack={detail?.stack ?? null}
            stackMergeTargetCount={stackAssessment?.mergeTargetCount ?? 0}
            pending={actionPending}
            onDismiss={() => setConfirmAction(null)}
            onConfirm={(action) => {
              if (action.kind === "close") {
                runAction("close");
              } else if (detail && allowedMergeMethods.includes(action.method)) {
                runAction("merge", action.method);
              }
            }}
          />
        </>
      }
    >
      <Menu open={menuOpen} onOpenChange={setMenuOpen} keepOpenOnSubmenuInteraction>
        <MenuTrigger
          render={<button type="button" className={ENVIRONMENT_ROW_CLASS_NAME} title={rowTitle} />}
        >
          <EnvironmentRowBody
            icon={
              <StateIcon
                className={cn(ENVIRONMENT_ROW_ICON_CLASS_NAME, statePresentation.colorClass)}
                aria-hidden
              />
            }
            label={
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">
                  {t("git:symbol", {
                    value0: displayPr.number,
                    value1: displayPr.title,
                  })}
                </span>
              </span>
            }
            trailing={
              <>
                {rowTrailing}
                <EnvironmentRowChevron />
              </>
            }
          />
        </MenuTrigger>
        <ComposerPickerMenuPopup
          align="start"
          side="left"
          sideOffset={8}
          collisionAvoidance={{ fallbackAxisSide: "end" }}
          className="w-72 min-w-72"
        >
          <div className="flex items-center gap-0.5">
            <MenuItem className="min-w-0 flex-1" onClick={() => openPullRequest()}>
              <MenuRowLabel
                icon={<PageTextIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                label={t("git:viewPR")}
              />
            </MenuItem>
            <MenuItem
              aria-label={t("computer:panel_copyLink")}
              title={t("computer:panel_copyLink")}
              className={MENU_INLINE_ACTION_CLASS_NAME}
              onClick={() => copyPullRequestLink(displayPr.url)}
            >
              <LinkIcon className={MENU_ICON_CLASS_NAME} aria-hidden />
            </MenuItem>
            <MenuItem
              aria-label={t("git:openInGitHub")}
              title={t("git:openInGitHub")}
              className={MENU_INLINE_ACTION_CLASS_NAME}
              onClick={openInGitHub}
            >
              <GitHubMarkIcon className={MENU_ICON_CLASS_NAME} aria-hidden />
            </MenuItem>
          </div>
          <MenuItem onClick={() => openPullRequest("code")}>
            <MenuRowLabel
              icon={<DiffIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
              label={t("git:codeChanges")}
              trailing={
                diffStat ? (
                  <PullRequestDiffStat
                    additions={diffStat.additions}
                    deletions={diffStat.deletions}
                    tone={showDiffColors ? "diff" : "muted"}
                  />
                ) : null
              }
            />
          </MenuItem>

          {settledState === null ? (
            <>
              <MenuSub keepOpenOnFocusOut>
                <MenuSubTrigger disabled={loading}>
                  <MenuRowLabel
                    icon={checksToneIcon(checksSummary.tone)}
                    label={t("git:checks")}
                    trailing={loading ? "Loading…" : failed ? "Unavailable" : checksSummary.label}
                  />
                </MenuSubTrigger>
                <ComposerPickerMenuSubPopup side={SUBMENU_SIDE} className="w-72 min-w-72">
                  {failed ? (
                    <MenuItem onClick={() => void snapshotQuery.refetch()}>
                      <MenuRowLabel
                        icon={<RefreshCwIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                        label={t("git:retryLoadingChecks")}
                      />
                    </MenuItem>
                  ) : checks.length === 0 ? (
                    <MenuPlaceholder text="No checks reported for this PR." />
                  ) : (
                    <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto [&>*]:shrink-0">
                      {withStableCheckKeys(checks).map(({ key, check }) => (
                        <ChecksMenuRow
                          key={key}
                          check={check}
                          onOpenUrl={(url) => {
                            onOpenUrl(url);
                            onClose();
                          }}
                        />
                      ))}
                    </div>
                  )}
                </ComposerPickerMenuSubPopup>
              </MenuSub>
              <MenuSub keepOpenOnFocusOut>
                <MenuSubTrigger disabled={loading}>
                  <MenuRowLabel
                    icon={<ChatBubbleIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                    label={t("git:comments")}
                    trailing={
                      loading
                        ? "Loading…"
                        : failed || commentsError
                          ? "Unavailable"
                          : summarizePullRequestComments(comments.length, commentsTruncated)
                    }
                  />
                </MenuSubTrigger>
                <ComposerPickerMenuSubPopup side={SUBMENU_SIDE} className="w-80 min-w-80">
                  {failed ? (
                    <MenuItem onClick={() => void snapshotQuery.refetch()}>
                      <MenuRowLabel
                        icon={<RefreshCwIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                        label={t("git:retryLoadingComments")}
                      />
                    </MenuItem>
                  ) : commentsError ? (
                    <MenuPlaceholder text={`Couldn't load review comments: ${commentsError}`} />
                  ) : comments.length === 0 ? (
                    <MenuPlaceholder
                      text={
                        commentsTruncated
                          ? "Review comments may be hidden by the bounded preview. Open the PR on GitHub."
                          : "No unresolved review comments."
                      }
                    />
                  ) : (
                    // Children are shrink-0 because line-clamp overflow-hidden spans have no minimum size, so flex would clip the text instead of scrolling.
                    <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto [&>*]:shrink-0">
                      {comments.map((comment) => (
                        <CommentsMenuRow
                          key={comment.id}
                          comment={comment}
                          onOpenUrl={(url) => {
                            onOpenUrl(url);
                            onClose();
                          }}
                        />
                      ))}
                      {commentsTruncated ? (
                        <MenuPlaceholder text="More review comments may be available on GitHub." />
                      ) : null}
                    </div>
                  )}
                </ComposerPickerMenuSubPopup>
              </MenuSub>

              <MenuSub keepOpenOnFocusOut>
                <MenuSubTrigger disabled={repairDisabled} data-testid="pr-repair-trigger">
                  <MenuRowLabel
                    icon={<HammerIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                    label={t("git:repair")}
                    trailing={
                      repairs.total > 0 ? (
                        <span className={cn(!repairDisabled && "text-destructive")}>
                          {repairs.total}
                        </span>
                      ) : null
                    }
                  />
                </MenuSubTrigger>
                <ComposerPickerMenuSubPopup side={SUBMENU_SIDE} className="w-60 min-w-60">
                  <MenuItem
                    disabled={repairs.comments === 0}
                    onClick={() => attachContextCard("comments")}
                  >
                    <MenuRowLabel
                      icon={<ChatBubbleIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                      label={t("git:comments")}
                      trailing={repairs.comments > 0 ? repairs.comments : null}
                    />
                  </MenuItem>
                  <MenuItem
                    disabled={repairs.failingChecks === 0}
                    onClick={() => attachContextCard("checks")}
                  >
                    <MenuRowLabel
                      icon={<CircleAlertIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                      label={t("git:failingChecks")}
                      trailing={repairs.failingChecks > 0 ? repairs.failingChecks : null}
                    />
                  </MenuItem>
                  <MenuItem
                    disabled={!repairs.conflicts}
                    onClick={() => attachContextCard("conflicts")}
                  >
                    <MenuRowLabel
                      icon={<GitMergeConflictIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                      label={t("git:mergeConflicts")}
                    />
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem onClick={() => attachContextCard("everything")}>
                    <MenuRowLabel
                      icon={<HammerIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                      label={t("git:everything")}
                    />
                  </MenuItem>
                </ComposerPickerMenuSubPopup>
              </MenuSub>

              {autoFixAvailable && activeThreadId ? (
                <PullRequestAutoFixToggle
                  threadId={activeThreadId}
                  url={displayPr.url}
                  state={autoFixState}
                  disabled={autoFixQuery.isPending}
                />
              ) : null}

              {canRunActions ? (
                <MenuSub keepOpenOnFocusOut>
                  <MenuSubTrigger
                    disabled={mergeDisabled}
                    title={
                      mergeBlocker ??
                      (detailQuery.error instanceof Error ? detailQuery.error.message : undefined)
                    }
                  >
                    <MenuRowLabel
                      icon={<GitMergeIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                      label={
                        actionPending && actionMutation.variables?.action === "merge"
                          ? t("git:merging")
                          : t("git:merge")
                      }
                      trailing={mergeTrailing}
                    />
                  </MenuSubTrigger>
                  <ComposerPickerMenuSubPopup side={SUBMENU_SIDE} className="w-56 min-w-56">
                    {allowedMergeMethods.map((method) => (
                      <MenuItem
                        key={method}
                        onClick={() => setConfirmAction({ kind: "merge", method })}
                      >
                        <MenuRowLabel
                          icon={<GitMergeIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                          label={MERGE_METHOD_LABELS[method]}
                        />
                      </MenuItem>
                    ))}
                  </ComposerPickerMenuSubPopup>
                </MenuSub>
              ) : null}
            </>
          ) : null}

          {settledState === null ? <MenuSeparator /> : null}

          {canRunActions || canReopen ? (
            <MenuSub keepOpenOnFocusOut>
              <MenuSubTrigger disabled={actionPending}>
                <MenuRowLabel
                  icon={<GitPullRequestIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                  label={t("chat:detail_status")}
                  trailing={statusTrailing}
                />
              </MenuSubTrigger>
              <ComposerPickerMenuSubPopup side={SUBMENU_SIDE} className="w-56 min-w-56">
                {canReopen ? (
                  <MenuItem disabled={actionPending} onClick={() => runAction("reopen")}>
                    <MenuRowLabel
                      icon={<GitPullRequestIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                      label={t("git:reopen")}
                    />
                  </MenuItem>
                ) : (
                  <MenuRadioGroup
                    value={displayPr.isDraft ? "draft" : "ready"}
                    onValueChange={(value) => {
                      if (value === "draft" && !displayPr.isDraft) runAction("draft");
                      if (value === "ready" && displayPr.isDraft) runAction("ready");
                      if (value === "closed") setConfirmAction({ kind: "close" });
                    }}
                  >
                    <MenuRadioItem value="draft" disabled={actionPending}>
                      <GitPullRequestDraftIcon className={MENU_ICON_CLASS_NAME} aria-hidden />
                      <span>{t("git:column_draft")}</span>
                    </MenuRadioItem>
                    <MenuRadioItem value="ready" disabled={actionPending}>
                      <GitPullRequestIcon className={MENU_ICON_CLASS_NAME} aria-hidden />
                      <span>{t("git:readyForReview")}</span>
                    </MenuRadioItem>
                    <MenuRadioItem value="closed" disabled={actionPending}>
                      <GitPullRequestClosedIcon className={MENU_ICON_CLASS_NAME} aria-hidden />
                      <span>{t("chat:closed")}</span>
                    </MenuRadioItem>
                  </MenuRadioGroup>
                )}
              </ComposerPickerMenuSubPopup>
            </MenuSub>
          ) : (
            <MenuItem disabled>
              <MenuRowLabel
                icon={<GitPullRequestIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                label={t("chat:detail_status")}
                trailing={statusTrailing}
              />
            </MenuItem>
          )}
          {activeThreadId ? (
            <MenuItem onClick={() => attachContextCard("reference")}>
              <MenuRowLabel
                icon={<ChatBubblePlusIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                label={t("git:transcriptSelection_addToChat")}
              />
            </MenuItem>
          ) : null}
          {threadPullRequestLinks !== null ? (
            <>
              <MenuSeparator />
              {displayPrIsLinked ? (
                <MenuItem
                  onClick={() => {
                    unlinkPullRequest(displayPr.url);
                    setMenuOpen(false);
                  }}
                >
                  <MenuRowLabel
                    icon={<XIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                    label={t("git:unlinkPullRequest")}
                  />
                </MenuItem>
              ) : null}
              <MenuItem
                onClick={() => {
                  setMenuOpen(false);
                  setLinkDialogOpen(true);
                }}
              >
                <MenuRowLabel
                  icon={<PlusIcon className={MENU_ICON_CLASS_NAME} aria-hidden />}
                  label={t("git:linkPullRequest")}
                />
              </MenuItem>
            </>
          ) : null}
        </ComposerPickerMenuPopup>
      </Menu>

      {stackRows.map((entry) => {
        const presentation = resolvePrStatePresentation(entry);
        const EntryIcon = PR_STATE_PRESENTATION_ICONS[presentation.iconKind];
        const entryAutoFix = findPullRequestAutoFixState(autoFixStates, entry.url);
        const label = t("git:symbol", { value0: entry.number, value1: entry.title });
        return (
          <div
            key={entry.url}
            className={cn(ENVIRONMENT_ROW_CLASS_NAME, "cursor-default")}
            title={label}
            data-testid="pr-stack-row"
          >
            <EnvironmentRowBody
              icon={
                <EntryIcon
                  className={cn(ENVIRONMENT_ROW_ICON_CLASS_NAME, presentation.colorClass)}
                  aria-hidden
                />
              }
              label={<span className="truncate">{label}</span>}
              trailing={
                entry.state === "open" && activeThreadId ? (
                  <PullRequestAutoFixToggle
                    threadId={activeThreadId}
                    url={entry.url}
                    state={entryAutoFix}
                    disabled={autoFixQuery.isPending}
                    number={entry.number}
                  />
                ) : null
              }
            />
            {linkedPullRequestKeys.has(pullRequestLinkKey(entry.url))
              ? renderUnlinkButton(entry.url)
              : null}
          </div>
        );
      })}

      {otherLinkedPullRequests.map((link) => {
        const linkedPr = link.pullRequest;
        const presentation = resolvePrStatePresentation(linkedPr);
        const LinkedIcon = PR_STATE_PRESENTATION_ICONS[presentation.iconKind];
        const label = t("git:symbol", { value0: linkedPr.number, value1: linkedPr.title });
        return (
          <div
            key={linkedPr.url}
            className={cn(ENVIRONMENT_ROW_CLASS_NAME, "cursor-default")}
            data-testid="pr-linked-row"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none"
              title={label}
              onClick={() => openLinkedPullRequest(linkedPr)}
            >
              <EnvironmentRowBody
                icon={
                  <LinkedIcon
                    className={cn(ENVIRONMENT_ROW_ICON_CLASS_NAME, presentation.colorClass)}
                    aria-hidden
                  />
                }
                label={<span className="truncate">{label}</span>}
              />
            </button>
            {renderUnlinkButton(linkedPr.url)}
          </div>
        );
      })}
    </PullRequestSectionShell>
  );
}
