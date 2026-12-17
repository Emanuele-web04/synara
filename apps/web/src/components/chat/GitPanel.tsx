import { type ProjectId, type ThreadId } from "@synara/contracts";
import { useMemo } from "react";

import { useTheme } from "~/hooks/useTheme";
import { useStore } from "~/store";
import { createProjectSelector, createThreadWorkspaceMetadataSelector } from "~/storeSelectors";
import { useTranslation } from "~/i18n";
import { PanelStateMessage } from "./PanelStateMessage";
import { GitHistoryPanel } from "./gitHistory/GitHistoryPanel";

// The pane is history-only: staging lives in the Environment/Diff surfaces, so the graph
// gets the pane's full height.
export function GitPanel(props: { hostThreadId: ThreadId; projectId: ProjectId | null }) {
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  // Only `worktreePath` is read; the full thread selector would re-render the pane on every streamed token.
  const threadWorkspace = useStore(
    useMemo(() => createThreadWorkspaceMetadataSelector(props.hostThreadId), [props.hostThreadId]),
  );
  const project = useStore(
    useMemo(() => createProjectSelector(props.projectId), [props.projectId]),
  );
  const cwd = threadWorkspace.worktreePath ?? project?.cwd ?? null;

  if (!cwd) {
    return <PanelStateMessage>{t("git:gitPanel_unavailableForThread")}</PanelStateMessage>;
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <GitHistoryPanel
        activeCwd={cwd}
        primaryCwd={project?.cwd ?? null}
        theme={resolvedTheme as "light" | "dark"}
        className="min-h-0 flex-1"
      />
    </div>
  );
}

export default GitPanel;
