import type { ServerStorageWorktree } from "@synara/contracts";
import { formatBytes } from "@synara/shared/formatBytes";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Popover,
  PopoverClose,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";
import { Skeleton } from "~/components/ui/skeleton";
import { copyTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useTranslation } from "~/i18n";
import { revealFolderInShell } from "~/lib/revealFolder";
import { serverWorktreeFoldersQueryOptions } from "~/lib/serverReactQuery";
import type { StorageCategoryBubble } from "./storageGraph.logic";
import { STORAGE_CATEGORY_DESCRIPTION, STORAGE_CATEGORY_LABEL } from "./storageSettings.logic";
import { worktreeFullName, WorktreeStatusChip } from "./StorageWorktreeMenu";

const LOADING_ROWS = ["w-40", "w-32", "w-36", "w-24", "w-28"];

function StorageBubbleCard({
  trigger,
  title,
  bytes,
  children,
}: {
  readonly trigger: ReactElement;
  readonly title: string;
  readonly bytes: number | null;
  readonly children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger render={trigger} />
      <PopoverPopup sideOffset={8} className="w-80">
        <div className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <PopoverTitle
              className="min-w-0 truncate text-ui-lg leading-snug font-medium"
              title={title}
            >
              {title}
            </PopoverTitle>
            <span className="shrink-0 text-ui text-muted-foreground tabular-nums">
              {bytes === null ? "–" : formatBytes(bytes)}
            </span>
          </div>
          {children}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function FolderRow({
  name,
  bytes,
  share,
}: {
  readonly name: string;
  readonly bytes: number;
  readonly share: number;
}) {
  return (
    <li className="relative flex h-6 items-center justify-between gap-3 overflow-hidden rounded-sm px-1.5 text-ui-sm">
      <span
        aria-hidden
        className="absolute inset-y-0 start-0 rounded-sm bg-foreground/8"
        style={{ width: `${share * 100}%` }}
      />
      <span className="relative min-w-0 truncate text-foreground" title={name}>
        {name}
      </span>
      <span className="relative shrink-0 text-muted-foreground tabular-nums">
        {formatBytes(bytes)}
      </span>
    </li>
  );
}

function WorktreeFolders({ path }: { readonly path: string }) {
  const { t } = useTranslation();
  const query = useQuery(serverWorktreeFoldersQueryOptions(path));
  if (query.isError) {
    return (
      <p className="text-ui-sm text-muted-foreground">{t("settings:storage_foldersUnavailable")}</p>
    );
  }
  const contents = query.data;
  const total = contents
    ? contents.folders.reduce((sum, folder) => sum + folder.bytes, contents.otherBytes)
    : 0;
  if (contents && total === 0) return null;
  return (
    <div className="space-y-1">
      <div className="text-ui-sm text-muted-foreground">{t("settings:storage_foldersTitle")}</div>
      {contents ? (
        <ul className="space-y-0.5">
          {contents.folders.map((folder) => (
            <FolderRow
              key={folder.path}
              name={folder.path}
              bytes={folder.bytes}
              share={folder.bytes / total}
            />
          ))}
          {contents.otherBytes > 0 ? (
            <FolderRow
              name={t("settings:storage_foldersRest")}
              bytes={contents.otherBytes}
              share={contents.otherBytes / total}
            />
          ) : null}
        </ul>
      ) : (
        <div className="space-y-0.5" aria-busy>
          {LOADING_ROWS.map((width) => (
            <div key={width} className="flex h-6 items-center">
              <Skeleton className={`h-3 ${width}`} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function WorktreeDetails({
  worktree,
  describeChats,
}: {
  readonly worktree: ServerStorageWorktree;
  readonly describeChats: (worktree: ServerStorageWorktree) => string | null;
}) {
  const chats = describeChats(worktree);
  return (
    <div className="space-y-1 text-ui-sm text-muted-foreground">
      <WorktreeStatusChip worktree={worktree} detail={null} />
      {chats === null ? null : (
        <div className="truncate" title={chats}>
          {chats}
        </div>
      )}
    </div>
  );
}

export function StorageWorktreeCard({
  trigger,
  worktree,
  describeChats,
  disabled,
  onDelete,
}: {
  readonly trigger: ReactElement;
  readonly worktree: ServerStorageWorktree;
  readonly describeChats: (worktree: ServerStorageWorktree) => string | null;
  readonly disabled: boolean;
  readonly onDelete: () => void;
}) {
  const { t } = useTranslation();
  return (
    <StorageBubbleCard trigger={trigger} title={worktreeFullName(worktree)} bytes={worktree.bytes}>
      <WorktreeDetails worktree={worktree} describeChats={describeChats} />
      <WorktreeFolders path={worktree.path} />
      <div className="flex items-center gap-1.5">
        {window.desktopBridge ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => revealFolderInShell({ path: worktree.path })}
          >
            {t("settings:storage_showFolder")}
          </Button>
        ) : null}
        <Button size="xs" variant="outline" onClick={() => void copyTextToClipboard(worktree.path)}>
          {t("settings:storage_copyPath")}
        </Button>
        <PopoverClose
          render={
            <Button
              size="xs"
              variant="destructive-outline"
              className="ms-auto"
              disabled={disabled}
              onClick={onDelete}
            />
          }
        >
          {t("computer:detail_delete")}
        </PopoverClose>
      </div>
    </StorageBubbleCard>
  );
}

export function StorageCategoryCard({
  trigger,
  category,
  removableLogBytes,
  disabled,
  onDeleteLogs,
}: {
  readonly trigger: ReactElement;
  readonly category: StorageCategoryBubble;
  readonly removableLogBytes: number;
  readonly disabled: boolean;
  readonly onDeleteLogs: () => void;
}) {
  const { t } = useTranslation();
  return (
    <StorageBubbleCard
      trigger={trigger}
      title={t(STORAGE_CATEGORY_LABEL[category.id])}
      bytes={category.bytes}
    >
      <PopoverDescription>{t(STORAGE_CATEGORY_DESCRIPTION[category.id])}</PopoverDescription>
      {category.id === "logs" && removableLogBytes > 0 ? (
        <PopoverClose
          render={<Button size="xs" variant="outline" disabled={disabled} onClick={onDeleteLogs} />}
        >
          {t("settings:storage_deleteOldLogs", { size: formatBytes(removableLogBytes) })}
        </PopoverClose>
      ) : null}
    </StorageBubbleCard>
  );
}
