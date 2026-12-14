// FILE: GitHubItemAgentActions.tsx
// Purpose: Send to agent for a GitHub item (a new draft thread with the item attached), in its
//          two shapes: the top bar button of the detail page (asking which project when the
//          item's repository belongs to several) and the menu entries the dock's "…" menu and
//          the floating composer's "+" menu list, one per project.
// Layer: Pull request presentation
// Exports: GitHubItemAgentActions, SendToAgentMenuItems, GitHubItemSendTarget,
//          TOP_BAR_NARROW_LABEL_CLASS_NAME, TOP_BAR_COMPACT_LABEL_CLASS_NAME,
//          TOP_BAR_PILL_CLASS_NAME

import type { ProjectId } from "@synara/contracts";

import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { MENU_ICON_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuTrigger } from "~/components/ui/menu";
import { BotIcon, ChevronDownIcon, LoaderIcon } from "~/lib/icons";
import { useTranslation } from "~/i18n";

/**
 * On a top bar control's words: once the page's top bar is narrow (the side chat is open) the
 * glyph carries the meaning and the words drop, so tabs and actions stay on one row.
 */
export const TOP_BAR_NARROW_LABEL_CLASS_NAME = "@max-[46rem]/topbar:sr-only";

/**
 * The words of a top bar control that gives up its label first, while the bar is still wide
 * enough for the ones beside it (a pull request's Send to agent next to Approve and Merge).
 */
export const TOP_BAR_COMPACT_LABEL_CLASS_NAME = "@max-[60rem]/topbar:sr-only";

/**
 * A text pill in the page top bar: as tall as the tab and icon tracks beside it (32px) and on
 * the same rounded shape. Pair with `shape="capsule"`.
 */
export const TOP_BAR_PILL_CLASS_NAME = "h-8 gap-1.5 px-3 font-medium sm:h-8";

export interface GitHubItemSendTarget {
  projectId: ProjectId;
  projectTitle: string;
}

/** "Send to agent" per project, for a menu; one project keeps the plain label. */
export function SendToAgentMenuItems({
  sendTargets,
  sending,
  disabled,
  onSendToAgent,
}: {
  sendTargets: ReadonlyArray<GitHubItemSendTarget>;
  /** Shows "Preparing…" while the thread is being prepared. */
  sending?: boolean;
  disabled?: boolean;
  onSendToAgent: (projectId: ProjectId) => void;
}) {
  const { t } = useTranslation();

  return sendTargets.map((target) => (
    <MenuItem
      key={target.projectId}
      onClick={() => onSendToAgent(target.projectId)}
      disabled={disabled === true}
    >
      <BotIcon className={MENU_ICON_CLASS_NAME} />
      <span className="truncate">
        {sending
          ? t("git:preparing")
          : sendTargets.length > 1
            ? t("git:sendToAgentIn", { value0: target.projectTitle })
            : t("git:sendToAgent")}
      </span>
    </MenuItem>
  ));
}

/** The top bar's Send to agent, led by the agent glyph. */
export function GitHubItemAgentActions({
  sendTargets,
  sending,
  onSendToAgent,
  labelClassName: labelClassNameProp,
}: {
  /** Projects Send to agent can open the thread in; one skips the picker. */
  sendTargets: ReadonlyArray<GitHubItemSendTarget>;
  sending: boolean;
  onSendToAgent: (projectId: ProjectId) => void;
  /** When the words drop to the glyph; defaults to the narrow top bar. */
  labelClassName?: string;
}) {
  const { t } = useTranslation();

  const sendLabel = sending ? t("git:preparing") : t("git:sendToAgent");
  const label = (
    <span className={labelClassNameProp ?? TOP_BAR_NARROW_LABEL_CLASS_NAME}>{sendLabel}</span>
  );
  const icon = sending ? <LoaderIcon className="animate-spin" /> : <BotIcon />;
  const [onlyTarget] = sendTargets;
  if (sendTargets.length > 1) {
    return (
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="subtle"
              shape="capsule"
              disabled={sending}
              aria-label={t("git:sendToAgentChooseProject")}
              className={TOP_BAR_PILL_CLASS_NAME}
            />
          }
        >
          {icon}
          {label}
          <ChevronDownIcon />
        </MenuTrigger>
        <ComposerPickerMenuPopup align="start" side="bottom" className="w-56 min-w-56">
          {sendTargets.map((target) => (
            <MenuItem key={target.projectId} onClick={() => onSendToAgent(target.projectId)}>
              <span className="truncate">{target.projectTitle}</span>
            </MenuItem>
          ))}
        </ComposerPickerMenuPopup>
      </Menu>
    );
  }
  if (!onlyTarget) return null;
  return (
    <Button
      variant="subtle"
      shape="capsule"
      disabled={sending}
      onClick={() => onSendToAgent(onlyTarget.projectId)}
      title={sendLabel}
      className={TOP_BAR_PILL_CLASS_NAME}
    >
      {icon}
      {label}
    </Button>
  );
}
