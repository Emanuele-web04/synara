import type { PullRequestDetail, PullRequestMergeMethod, ProjectId } from "@synara/contracts";
import type { ComponentProps } from "react";

import { MENU_ICON_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { Button } from "~/components/ui/button";
import { MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { ChatBubbleIcon, HammerIcon, LinkIcon, LoaderIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { SendToAgentMenuItems, type GitHubItemSendTarget } from "./GitHubItemAgentActions";
import { copyPullRequestLink } from "./PullRequestConfirmActionDialog";
import { PR_STATE_PRESENTATION_ICONS } from "./pullRequestStatePresentation";
import { useTranslation } from "~/i18n";

const MergeIcon = PR_STATE_PRESENTATION_ICONS["merged-simple"];
const OpenIcon = PR_STATE_PRESENTATION_ICONS["pull-request"];
const DraftIcon = PR_STATE_PRESENTATION_ICONS.draft;
const ClosedIcon = PR_STATE_PRESENTATION_ICONS["pull-request-closed"];
const ConflictIcon = PR_STATE_PRESENTATION_ICONS["merge-conflict"];

export type PullRequestPrimaryAction =
  | { kind: "ready" }
  | {
      kind: "merge";
      blockedReason: string | null;
      stackCount: number | null;
    };

export function isPullRequestPrimaryActionBlocked(
  action: PullRequestPrimaryAction | null,
): boolean {
  return action?.kind === "merge" && action.blockedReason !== null;
}

export function resolvePullRequestPrimaryAction(
  detail: Pick<PullRequestDetail, "state" | "isDraft" | "stack">,
  input: { mergeBlocker: string | null; allowedMethodCount: number; stackCount: number | null },
): PullRequestPrimaryAction | null {
  if (detail.state !== "open") return null;
  if (detail.isDraft) return { kind: "ready" };
  if (input.mergeBlocker === null && input.allowedMethodCount === 0) return null;
  return {
    kind: "merge",
    blockedReason: input.mergeBlocker,
    stackCount: detail.stack ? input.stackCount : null,
  };
}

/** Blocked Merge uses aria-disabled, since disabled sets pointer-events-none and would swallow the reason tooltip's hover. */
export function PullRequestPrimaryButton({
  action,
  merging,
  disabled,
  onReady,
  onMerge,
  size,
  variant: variantProp,
  shape,
  className,
  labelClassName,
}: {
  action: PullRequestPrimaryAction;
  merging: boolean;
  disabled: boolean;
  onReady: () => void;
  onMerge: () => void;
  size: ComponentProps<typeof Button>["size"];
  variant?: "default" | "subtle";
  shape?: ComponentProps<typeof Button>["shape"];
  className?: string;
  labelClassName?: string;
}) {
  const { t } = useTranslation();
  const variant = variantProp ?? "default";

  if (action.kind === "ready") {
    return (
      <Button
        size={size}
        variant={variant}
        shape={shape}
        className={className}
        disabled={disabled}
        onClick={onReady}
      >
        <OpenIcon />
        <span className={labelClassName}>{t("git:readyForReview")}</span>
      </Button>
    );
  }
  const stacked = action.stackCount !== null;
  const label = merging ? (
    <>
      <LoaderIcon className="size-3.5 animate-spin" />
      <span className={labelClassName}>{stacked ? t("git:mergingStack") : t("git:merging")}</span>
    </>
  ) : (
    <>
      <MergeIcon />
      {stacked ? (
        <>
          <span className={labelClassName}>{t("git:mergeStack")}</span>
          <span
            className={cn(
              "rounded-full px-1.5 text-ui-xs tabular-nums",
              action.blockedReason === null && variant === "default"
                ? "bg-primary-foreground/16"
                : "bg-foreground/10",
            )}
          >
            {action.stackCount}
          </span>
        </>
      ) : (
        <span className={labelClassName}>{t("git:merge")}</span>
      )}
    </>
  );
  if (action.blockedReason !== null) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size={size}
              variant="subtle"
              shape={shape}
              aria-disabled="true"
              className={cn("cursor-not-allowed text-muted-foreground", className)}
            />
          }
        >
          {label}
        </TooltipTrigger>
        <TooltipPopup side="bottom">{action.blockedReason}</TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <Button
      size={size}
      variant={variant}
      shape={shape}
      className={className}
      disabled={disabled}
      onClick={onMerge}
    >
      {label}
    </Button>
  );
}

export function PullRequestDraftStateItems({
  isDraft,
  disabled,
  onChange,
}: {
  isDraft: boolean;
  disabled: boolean;
  onChange: (next: "draft" | "ready") => void;
}) {
  const { t } = useTranslation();

  return (
    <MenuRadioGroup
      value={isDraft ? "draft" : "ready"}
      onValueChange={(value) => {
        if (disabled) return;
        if (value === "draft" && !isDraft) onChange("draft");
        if (value === "ready" && isDraft) onChange("ready");
      }}
    >
      <MenuRadioItem value="draft" disabled={disabled}>
        <DraftIcon className={MENU_ICON_CLASS_NAME} />
        <span>{t("git:column_draft")}</span>
      </MenuRadioItem>
      <MenuRadioItem value="ready" disabled={disabled}>
        <OpenIcon className={MENU_ICON_CLASS_NAME} />
        <span>{t("git:readyForReview")}</span>
      </MenuRadioItem>
    </MenuRadioGroup>
  );
}

export type PreparingThreadAction = "send" | "findings" | "conflicts" | null;

export function PullRequestActionMenuItems({
  detail,
  host,
  actionPending,
  mergeMethods,
  selectedMergeMethod,
  mergeBlocker,
  preparingThread,
  sendTargets,
  askPending,
  onStateChange,
  onMergeMethodChange,
  onSendToAgent,
  onAsk,
  onFixFindings,
  onResolveConflicts,
  onClose,
  onReopen,
}: {
  detail: Pick<PullRequestDetail, "state" | "isDraft" | "mergeability" | "url">;
  host: "dock" | "page";
  actionPending: boolean;
  mergeMethods: ReadonlyArray<PullRequestMergeMethod>;
  selectedMergeMethod: PullRequestMergeMethod;
  mergeBlocker: string | null;
  preparingThread: PreparingThreadAction;
  sendTargets: ReadonlyArray<GitHubItemSendTarget>;
  askPending: boolean;
  onStateChange: (next: "draft" | "ready") => void;
  onMergeMethodChange: (method: PullRequestMergeMethod) => void;
  onSendToAgent: (projectId: ProjectId) => void;
  onAsk: (() => void) | undefined;
  onFixFindings: () => void;
  onResolveConflicts: () => void;
  onClose: () => void;
  onReopen: () => void;
}) {
  const { t } = useTranslation();

  const open = detail.state === "open";
  return (
    <>
      {open ? (
        <>
          <PullRequestDraftStateItems
            isDraft={detail.isDraft}
            disabled={actionPending}
            onChange={onStateChange}
          />
          <MenuSeparator />
        </>
      ) : null}
      {open && !detail.isDraft && mergeBlocker === null && mergeMethods.length > 0 ? (
        <>
          <MenuRadioGroup
            value={selectedMergeMethod}
            onValueChange={(value) => onMergeMethodChange(value as PullRequestMergeMethod)}
          >
            {mergeMethods.map((method) => (
              <MenuRadioItem key={method} value={method} disabled={actionPending}>
                <MergeIcon className={MENU_ICON_CLASS_NAME} />
                <span className="capitalize">{method}</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
        </>
      ) : null}
      {host === "dock" ? (
        <>
          <MenuItem onClick={() => copyPullRequestLink(detail.url)}>
            <LinkIcon className={MENU_ICON_CLASS_NAME} />
            <span>{t("computer:panel_copyLink")}</span>
          </MenuItem>
          <SendToAgentMenuItems
            sendTargets={sendTargets}
            sending={preparingThread === "send"}
            disabled={preparingThread !== null}
            onSendToAgent={onSendToAgent}
          />
          {onAsk ? (
            <MenuItem onClick={onAsk} disabled={askPending}>
              <ChatBubbleIcon className={MENU_ICON_CLASS_NAME} />
              <span>{t("git:askInASideChat")}</span>
            </MenuItem>
          ) : null}
        </>
      ) : null}
      <MenuItem onClick={onFixFindings} disabled={preparingThread !== null}>
        <HammerIcon className={MENU_ICON_CLASS_NAME} />
        <span>
          {preparingThread === "findings" ? t("git:preparingFindings") : t("git:fixFindings")}
        </span>
      </MenuItem>
      {open && detail.mergeability === "conflicting" ? (
        <MenuItem onClick={onResolveConflicts} disabled={preparingThread !== null}>
          <ConflictIcon className={MENU_ICON_CLASS_NAME} />
          <span>
            {preparingThread === "conflicts"
              ? t("git:preparingConflicts")
              : t("git:resolveConflicts")}
          </span>
        </MenuItem>
      ) : null}
      {detail.state !== "merged" ? <MenuSeparator /> : null}
      {open ? (
        <MenuItem variant="destructive" disabled={actionPending} onClick={onClose}>
          <ClosedIcon className={MENU_ICON_CLASS_NAME} />
          <span>{t("git:closePullRequest")}</span>
        </MenuItem>
      ) : detail.state === "closed" ? (
        <MenuItem disabled={actionPending} onClick={onReopen}>
          <OpenIcon className={MENU_ICON_CLASS_NAME} />
          <span>{t("git:reopenPullRequest")}</span>
        </MenuItem>
      ) : null}
    </>
  );
}
