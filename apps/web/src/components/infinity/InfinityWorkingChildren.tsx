import type { ThreadId } from "@synara/contracts";

import { useTranslation } from "~/i18n";
import { ChildThreadsIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useInfinityWorkingChildCount } from "./useInfinityThreads";

export function InfinityWorkingChildren({
  threadId,
  tooltip = false,
  className,
}: {
  threadId: ThreadId;
  tooltip?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const count = useInfinityWorkingChildCount(threadId);
  if (count === 0) return null;
  const label = t("workspace:infinityWorkingChildren", { count });
  const badge = (
    <span
      role="img"
      aria-label={label}
      data-infinity-working-children={count}
      className={cn(
        "flex shrink-0 items-center gap-0.5 text-ui-xs text-muted-foreground tabular-nums",
        className,
      )}
    >
      <ChildThreadsIcon className="size-3.5" aria-hidden />
      {count}
    </span>
  );
  if (!tooltip) return badge;
  return (
    <Tooltip>
      <TooltipTrigger render={badge} />
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}
