import { StatusChip } from "~/components/ui/status-chip";
import { cn } from "~/lib/utils";
import type { ThreadStatusPill } from "./Sidebar.logic";

export function ThreadStatusPillChip({
  pill,
  className,
}: {
  pill: ThreadStatusPill;
  className?: string;
}) {
  return (
    <StatusChip
      variant="inline"
      dotClassName={pill.dotClass}
      pulse={pill.pulse}
      className={cn(pill.colorClass, className)}
    >
      <span className="truncate">{pill.label}</span>
    </StatusChip>
  );
}
