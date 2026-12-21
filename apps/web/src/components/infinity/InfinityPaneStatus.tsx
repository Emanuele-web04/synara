import type { ThreadId } from "@synara/contracts";

import { SidebarStatusTrailingGlyph } from "../SidebarStatusTrailingGlyph";
import { resolveActivityPriorityTier } from "../SidebarActivityView.logic";
import { ThreadStatusPillChip } from "../ThreadStatusPillChip";
import { useInfinityStatusPill } from "./useInfinityThreads";

export function InfinityPaneStatus({ threadId }: { threadId: ThreadId }) {
  const pill = useInfinityStatusPill(threadId);
  if (!pill) return null;
  return (
    <span data-infinity-pane-status={pill.label} className="flex shrink-0 items-center">
      {resolveActivityPriorityTier(pill) === "waiting" ? (
        <ThreadStatusPillChip pill={pill} className="text-ui-xs" />
      ) : (
        <SidebarStatusTrailingGlyph status={pill} />
      )}
    </span>
  );
}
