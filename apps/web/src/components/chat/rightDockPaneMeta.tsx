import {
  isPinnedSiteId,
  PINNED_SITE_IDS,
  PINNED_SITES,
  type PinnedSiteId,
} from "@synara/shared/browserSession";
import { pinnedSiteIcon } from "~/components/Icons";
import type { ReactNode } from "react";
import { t } from "~/i18n";

import { basenameOfPath } from "~/file-icons";
import type { LucideIcon } from "~/lib/icons";
import {
  BackgroundTrayIcon,
  BotIcon,
  CanvasIcon,
  DeviceMobileIcon,
  DiffIcon,
  FileIcon,
  FoldersIcon,
  GitCommitIcon,
  GitPullRequestIcon,
  GlobeIcon,
  InfoIcon,
  SidechatIcon,
  TerminalIcon,
} from "~/lib/icons";
import { type RightDockPane, type RightDockPaneKind } from "~/rightDockStore.logic";
import { CHAT_SURFACE_CHIP_ICON_CLASS_NAME, SurfaceChipIcon } from "./chatHeaderControls";
import { FileEntryIcon } from "./FileEntryIcon";
import { pullRequestPaneTabLabel } from "../pullRequest/pullRequestDetail.logic";

export interface RightDockPaneMeta {
  label: string;
  Icon: LucideIcon;
}

export interface RightDockLauncherItem extends RightDockPaneMeta {
  kind: RightDockPaneKind;
}

export const RIGHT_DOCK_PANE_META: Record<
  Exclude<RightDockPaneKind, PinnedSiteId>,
  RightDockPaneMeta
> = {
  browser: { label: "Browser", Icon: GlobeIcon },
  device: { label: "iOS Simulator", Icon: DeviceMobileIcon },
  diff: { label: "Diff", Icon: DiffIcon },
  explorer: { label: "Explorer", Icon: FoldersIcon },
  file: { label: "File", Icon: FileIcon },
  terminal: { label: "Terminal", Icon: TerminalIcon },
  sidechat: { label: "Side chats", Icon: SidechatIcon },
  git: { label: "Git", Icon: GitCommitIcon },
  pullRequest: { label: "Pull request", Icon: GitPullRequestIcon },
  subagents: { label: "Subagents", Icon: BotIcon },
  artifact: { label: "Artifact", Icon: GlobeIcon },
  canvas: { label: "Synara Design", Icon: CanvasIcon },
  backgroundTasks: { label: "Background tasks", Icon: BackgroundTrayIcon },
  swarm: { label: "Swarm", Icon: BotIcon },
};

const RIGHT_DOCK_PANE_LABEL_KEYS: Record<Exclude<RightDockPaneKind, PinnedSiteId>, string> = {
  browser: "computer:browser",
  device: "computer:iOSSimulator",
  diff: "workspace:toolCallDetails_diffSection",
  explorer: "chat:explorer",
  file: "chat:file",
  terminal: "workspace:viewportPane_terminal",
  sidechat: "chat:sideChats",
  git: "chat:git",
  pullRequest: "git:general_environmentPullRequest",
  subagents: "chat:subagents",
  artifact: "workspace:artifactTitle",
  canvas: "workspace:canvasTitle",
  backgroundTasks: "chat:backgroundTasks",
  swarm: "chat:swarm_title",
};

const FALLBACK_RIGHT_DOCK_PANE_META: RightDockPaneMeta = {
  label: "Panel",
  Icon: InfoIcon,
};

export function getRightDockPaneMeta(
  kind: RightDockPaneKind,
  translate: typeof t = t,
): RightDockPaneMeta {
  if (isPinnedSiteId(kind)) return { label: PINNED_SITES[kind].name, Icon: pinnedSiteIcon(kind) };
  const meta = RIGHT_DOCK_PANE_META[kind] ?? FALLBACK_RIGHT_DOCK_PANE_META;
  return { ...meta, label: translate(RIGHT_DOCK_PANE_LABEL_KEYS[kind] ?? "common:panel") };
}

const RIGHT_DOCK_LAUNCHER_ORDER: readonly RightDockPaneKind[] = [
  "diff",
  "terminal",
  "browser",
  ...PINNED_SITE_IDS,
  "explorer",
  "sidechat",
  "device",
  "git",
];

const RIGHT_DOCK_LAUNCHER_LABEL_KEYS: Partial<Record<RightDockPaneKind, string>> = {
  diff: "chat:review",
  explorer: "workspace:toolCallDetails_filesSection",
  sidechat: "chat:sideChats",
  git: "git:gitPanel_title",
};

export function resolveRightDockLauncherItems(
  input: {
    hasWorkspace: boolean;
    hasGitRepository: boolean;
    hasReview: boolean;
    hasDeviceSupport?: boolean;
    pinnedSiteIds?: readonly PinnedSiteId[];
  },
  translate: typeof t = t,
): readonly RightDockLauncherItem[] {
  return RIGHT_DOCK_LAUNCHER_ORDER.flatMap((kind) => {
    if (isPinnedSiteId(kind) && !input.pinnedSiteIds?.includes(kind)) return [];
    if (kind === "diff" && !input.hasReview) {
      return [];
    }
    if (kind === "git" && !input.hasGitRepository) {
      return [];
    }
    if (kind === "explorer" && !input.hasWorkspace) {
      return [];
    }
    if (kind === "device" && input.hasDeviceSupport !== true) {
      return [];
    }
    const meta = getRightDockPaneMeta(kind, translate);
    const launcherLabel = RIGHT_DOCK_LAUNCHER_LABEL_KEYS[kind];
    return [
      {
        kind,
        Icon: meta.Icon,
        label: launcherLabel ? translate(launcherLabel) : meta.label,
      },
    ];
  });
}

export function resolveRightDockPaneLabel(
  pane: RightDockPane,
  overrides?: Record<string, string | undefined>,
  translate: typeof t = t,
): string {
  return overrides?.[pane.id] ?? getRightDockPaneMeta(pane.kind, translate).label;
}

export function buildRightDockPaneLabelOverrides(
  panes: readonly RightDockPane[],
  threadSummaries: readonly { id: string; title: string }[],
): Record<string, string | undefined> | undefined {
  const sidechatTitleByThreadId = new Map(
    threadSummaries.map((thread) => [thread.id, thread.title] as const),
  );
  const overrides: Record<string, string | undefined> = {};

  for (const pane of panes) {
    if (pane.kind === "file" && pane.filePath) {
      overrides[pane.id] = basenameOfPath(pane.filePath);
    } else if (pane.kind === "pullRequest" && pane.pullRequestNumber !== null) {
      overrides[pane.id] = pullRequestPaneTabLabel(pane.pullRequestNumber);
    } else if (pane.kind === "sidechat" && pane.threadId) {
      const title = sidechatTitleByThreadId.get(pane.threadId)?.trim();
      if (title) {
        overrides[pane.id] = title;
      }
    }
  }

  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

export function resolveRightDockPaneIcon(pane: RightDockPane): ReactNode {
  if (pane.kind === "file" && pane.filePath) {
    return (
      <FileEntryIcon
        pathValue={pane.filePath}
        kind="file"
        colorMode="inherit"
        className={CHAT_SURFACE_CHIP_ICON_CLASS_NAME}
      />
    );
  }
  return <SurfaceChipIcon icon={getRightDockPaneMeta(pane.kind).Icon} />;
}
