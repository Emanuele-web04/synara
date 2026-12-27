import type { ReactNode } from "react";

import type { ThreadPullRequest } from "~/hooks/useThreadPullRequests";
import { t } from "~/i18n";
import {
  PR_STATE_LABEL_KEYS,
  PR_STATE_PRESENTATION_ICONS,
  resolvePrStatePresentation,
} from "./pullRequest/pullRequestStatePresentation";
import { SidebarGlyph } from "./sidebarGlyphs";

export type ThreadMetaChip = {
  id: "automation" | "handoff" | "fork" | "worktree" | "pr";
  tooltip: string;
  icon: ReactNode;
};

export function resolveThreadRowPrChip(pr: NonNullable<ThreadPullRequest>): ThreadMetaChip {
  const presentation = resolvePrStatePresentation(pr);
  return {
    id: "pr",
    tooltip: t("workspace:symbol4", {
      value0: pr.number,
      value1: t(PR_STATE_LABEL_KEYS[presentation.label]),
      value2: pr.title,
    }),
    icon: (
      <SidebarGlyph
        icon={PR_STATE_PRESENTATION_ICONS[presentation.iconKind]}
        variant="meta"
        className={presentation.colorClass}
      />
    ),
  };
}
