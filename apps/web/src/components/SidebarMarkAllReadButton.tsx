import { useTranslation } from "~/i18n";
import { MarkAllReadIcon } from "~/lib/icons";
import { SidebarIconButton } from "./SidebarIconButton";

/** Stays in place when nothing is unread (aria-disabled keeps it focusable and its tooltip reachable) so the header never shifts. */
export function SidebarMarkAllReadButton({
  disabled,
  onMarkAllRead,
}: {
  disabled: boolean;
  onMarkAllRead: () => void;
}) {
  const { t } = useTranslation();
  const label = t("workspace:markAllAsRead");

  return (
    <SidebarIconButton
      icon={MarkAllReadIcon}
      label={label}
      tooltip={label}
      tooltipSide="bottom"
      aria-disabled={disabled || undefined}
      className="aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground/60"
      onClick={() => {
        if (!disabled) onMarkAllRead();
      }}
    />
  );
}
