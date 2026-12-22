import type { ServerStorageWorktree, ServerStorageWorktreeStatus } from "@synara/contracts";
import type { ReactElement } from "react";

import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { Menu, MenuItem, MenuTrigger } from "~/components/ui/menu";
import { StatusChip } from "~/components/ui/status-chip";
import { copyTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useTranslation } from "~/i18n";
import { revealFolderInShell } from "~/lib/revealFolder";

const STATUS_PRESENTATION: Record<
  ServerStorageWorktreeStatus,
  { readonly label: string; readonly dotClassName: string }
> = {
  safe: { label: "settings:storage_statusSafe", dotClassName: "bg-success" },
  "in-use": { label: "settings:storage_statusInUse", dotClassName: "bg-muted-foreground/50" },
  recent: { label: "settings:storage_statusRecent", dotClassName: "bg-muted-foreground/50" },
  "uncommitted-changes": {
    label: "settings:storage_statusUncommittedChanges",
    dotClassName: "bg-warning",
  },
  "unreferenced-commits": {
    label: "settings:storage_statusUnreferencedCommits",
    dotClassName: "bg-warning",
  },
  unknown: { label: "settings:storage_statusUnknown", dotClassName: "bg-warning" },
};

const UNCHECKED_PRESENTATION = {
  label: "settings:storage_statusChecking",
  dotClassName: "bg-muted-foreground/50",
};

export const worktreeStatusPresentation = (worktree: ServerStorageWorktree) =>
  worktree.status === null ? UNCHECKED_PRESENTATION : STATUS_PRESENTATION[worktree.status];

export const worktreeFullName = (worktree: ServerStorageWorktree) =>
  `${worktree.project} / ${worktree.name}`;

export function WorktreeStatusChip({
  worktree,
  detail,
}: {
  readonly worktree: ServerStorageWorktree;
  readonly detail: string | null;
}) {
  const { t } = useTranslation();
  const { label, dotClassName } = worktreeStatusPresentation(worktree);
  return (
    <StatusChip dotClassName={dotClassName}>
      <span className="min-w-0 truncate">
        {t(label)}
        {detail === null ? null : ` · ${detail}`}
      </span>
    </StatusChip>
  );
}

export function StorageWorktreeMenu({
  worktree,
  trigger,
  disabled,
  onDelete,
}: {
  readonly worktree: ServerStorageWorktree;
  readonly trigger: ReactElement;
  readonly disabled: boolean;
  readonly onDelete: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Menu>
      <MenuTrigger render={trigger} />
      <ComposerPickerMenuPopup align="end" side="bottom" sideOffset={6} className="w-44 min-w-44">
        {window.desktopBridge ? (
          <MenuItem onClick={() => revealFolderInShell({ path: worktree.path })}>
            {t("settings:storage_showFolder")}
          </MenuItem>
        ) : null}
        <MenuItem onClick={() => void copyTextToClipboard(worktree.path)}>
          {t("settings:storage_copyPath")}
        </MenuItem>
        <MenuItem variant="destructive" disabled={disabled} onClick={onDelete}>
          {t("computer:detail_delete")}
        </MenuItem>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}
