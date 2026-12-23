import { activeInfinityDesktop, summarizeInfinityStatuses } from "~/infinity.logic";
import { useInfinityStore } from "~/infinityStore";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { RouteInsetSurface } from "../RouteInsetSurface";
import { RouteSurfaceHeader } from "../RouteSurface";
import { THREAD_STATUS_LABEL_KEYS } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { StatusDot } from "../ui/status-chip";
import { InfinityCanvas } from "./InfinityCanvas";
import { InfinityPriorityPlacement } from "./InfinityPriorityPlacement";
import { useInfinityStatusPills } from "./useInfinityThreads";

/** "3 Working · 1 Pending approval · 2 Completed" for the active desktop's threads. */
export function InfinityStatusStrip() {
  const { t } = useTranslation();
  const desktop = useInfinityStore((state) => activeInfinityDesktop(state));
  const pills = useInfinityStatusPills(desktop.panes.map((pane) => pane.threadId));
  const counts = summarizeInfinityStatuses(pills);
  if (counts.length === 0) return null;
  return (
    <div
      role="status"
      aria-label={t("workspace:infinityStatus")}
      className="flex min-w-0 items-center gap-3.5 overflow-hidden font-system-ui"
    >
      {counts.map((entry) => (
        <span
          key={entry.label}
          className={cn("flex shrink-0 items-center gap-1.5 text-ui-sm", entry.pill.colorClass)}
        >
          <StatusDot className={entry.pill.dotClass} />
          {t("workspace:infinityStatusCount", {
            value0: entry.count,
            value1: t(THREAD_STATUS_LABEL_KEYS[entry.label]),
          })}
        </span>
      ))}
    </div>
  );
}

export default function InfinityView() {
  const { t } = useTranslation();
  return (
    <RouteInsetSurface>
      <InfinityPriorityPlacement />
      {/* The canvas lays the route surface out itself, beside its inspector. */}
      <InfinityCanvas
        header={({ center }) => (
          // The Beta label and the status on the left, the desktops in the middle; the canvas's
          // controls are in its dock.
          <RouteSurfaceHeader divider={false} rowClassName="@container" center={center}>
            <Badge variant="secondary" size="sm" className="shrink-0">
              {t("workspace:beta")}
            </Badge>
            <InfinityStatusStrip />
          </RouteSurfaceHeader>
        )}
      />
    </RouteInsetSurface>
  );
}
