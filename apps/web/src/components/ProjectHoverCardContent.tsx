import { BotIcon, MessageCircleIcon, SettingsIcon, FolderIcon } from "~/lib/icons";
import { PinStatusIcon, pinActionLabel } from "~/lib/pin";
import type { ProjectAppearance } from "~/lib/projectAppearance";
import { cn } from "~/lib/utils";
import { ProjectSidebarIcon } from "./ProjectSidebarIcon";
import {
  SIDEBAR_HOVER_CARD_CONTAINER_PADDING_CLASS_NAME,
  SIDEBAR_HOVER_CARD_ROW_CLASS_NAME,
} from "./sidebarHoverCardStyles";
import { useTranslation } from "~/i18n";

export type ProjectHoverCardContentProps = {
  name: string;
  cwd: string;
  appearance: ProjectAppearance | null;
  isPinned: boolean;
  chatCount: number;
  path: string;
  onTogglePin: () => void;
  onEditProject: () => void;
  onEditProjectAgent?: (() => void) | undefined;
};

const ROW_CLASS_NAME = SIDEBAR_HOVER_CARD_ROW_CLASS_NAME;
const ICON_CLASS_NAME = "size-3.5 shrink-0 text-muted-foreground";

function formatChatCount(count: number): string {
  return `${count} ${count === 1 ? "chat" : "chats"}`;
}

export function ProjectHoverCardContent({
  name,
  cwd,
  appearance,
  isPinned,
  chatCount,
  path,
  onTogglePin,
  onEditProject,
  onEditProjectAgent,
}: ProjectHoverCardContentProps) {
  const { t } = useTranslation();

  return (
    <div
      className={cn("flex w-full flex-col gap-0", SIDEBAR_HOVER_CARD_CONTAINER_PADDING_CLASS_NAME)}
    >
      <div className={cn(ROW_CLASS_NAME, "gap-2.5")}>
        <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
          <ProjectSidebarIcon
            cwd={cwd}
            expanded
            appearance={appearance}
            glyphClassName="size-3.5"
          />
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{name}</span>
        <button
          type="button"
          aria-label={pinActionLabel(name, isPinned)}
          aria-pressed={isPinned}
          onClick={onTogglePin}
          className={cn(
            "-mr-1 shrink-0 cursor-pointer rounded-sm p-1 transition-colors",
            isPinned
              ? "text-foreground"
              : "text-[var(--color-text-foreground-tertiary)] hover:text-foreground",
          )}
        >
          <PinStatusIcon pinned={isPinned} className="size-3" aria-hidden />
        </button>
      </div>
      <div className={cn(ROW_CLASS_NAME, "text-muted-foreground")}>
        <MessageCircleIcon className={ICON_CLASS_NAME} aria-hidden />
        <span className="min-w-0 truncate">{formatChatCount(chatCount)}</span>
      </div>
      <div className="-mx-0.5 my-0.5 h-px bg-[color:var(--color-border)]" aria-hidden />
      <div className={cn(ROW_CLASS_NAME, "text-muted-foreground")}>
        <FolderIcon className={ICON_CLASS_NAME} aria-hidden />
        <span className="min-w-0 truncate">{path}</span>
      </div>
      <div className="-mx-0.5 my-0.5 h-px bg-[color:var(--color-border)]" aria-hidden />
      <button
        type="button"
        onClick={onEditProject}
        className={cn(
          ROW_CLASS_NAME,
          "cursor-pointer text-left text-muted-foreground transition-colors hover:bg-[var(--color-background-button-secondary-hover)] hover:text-foreground",
        )}
      >
        <SettingsIcon className={ICON_CLASS_NAME} aria-hidden />
        <span className="min-w-0 truncate">{t("workspace:editProject")}</span>
      </button>
      {onEditProjectAgent ? (
        <button
          type="button"
          onClick={onEditProjectAgent}
          className={cn(
            ROW_CLASS_NAME,
            "cursor-pointer text-left text-muted-foreground transition-colors hover:bg-[var(--color-background-button-secondary-hover)] hover:text-foreground",
          )}
        >
          <BotIcon className={ICON_CLASS_NAME} aria-hidden />
          <span className="min-w-0 truncate">{t("workspace:editCoordinator")}</span>
        </button>
      ) : null}
    </div>
  );
}
