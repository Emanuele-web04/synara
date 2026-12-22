import { renderStaticMarkup } from "./renderStaticMarkup";
import type { ReactElement } from "react";

import { THREAD_ARCHIVE_ICON } from "~/components/ThreadArchiveActionButton";
import {
  BELL_ICON_NAME,
  ClockIcon,
  COPY_ICON_NAME,
  DeviceLaptopIcon,
  DiffIcon,
  EYE_OPEN_ICON_NAME,
  FolderOpenIcon,
  GitBranchIcon,
  HandoffIcon,
  InfinityIcon,
  PENCIL_ICON_NAME,
  PICTURE_IN_PICTURE_ICON_NAME,
  PIN_ICON_NAME,
  TerminalIcon,
  Trash2,
  WorktreeIcon,
} from "./icons";

function lazyIconMarkup(render: () => ReactElement): () => string {
  let cached: string | undefined;
  return () => {
    cached ??= renderStaticMarkup(render());
    return cached;
  };
}

// Memoized getters keep SVG serialization off the cold-boot import path until a context menu actually opens.
const getHandoffIcon = lazyIconMarkup(() => <HandoffIcon />);
const getForkIcon = lazyIconMarkup(() => <GitBranchIcon />);
const getForkLocalIcon = lazyIconMarkup(() => <DeviceLaptopIcon />);
const getForkWorktreeIcon = lazyIconMarkup(() => <WorktreeIcon />);
const getGroupIcon = lazyIconMarkup(() => <FolderOpenIcon />);
const getSnoozeIcon = lazyIconMarkup(() => <ClockIcon />);
const getOpenInTerminalIcon = lazyIconMarkup(() => <TerminalIcon />);
const getQuickReviewIcon = lazyIconMarkup(() => <DiffIcon />);
// Same glyph as the rail's Infinity item.
const getInfinityIcon = lazyIconMarkup(() => <InfinityIcon />);
const getArchiveIcon = lazyIconMarkup(() => <THREAD_ARCHIVE_ICON size={24} />);
const getDeleteIcon = lazyIconMarkup(() => <Trash2 />);

export const THREAD_CONTEXT_MENU_ICONS = {
  rename: PENCIL_ICON_NAME,
  pin: PIN_ICON_NAME,
  clearNotification: BELL_ICON_NAME,
  markUnread: EYE_OPEN_ICON_NAME,
  get handoff(): string {
    return getHandoffIcon();
  },
  get fork(): string {
    return getForkIcon();
  },
  get forkLocal(): string {
    return getForkLocalIcon();
  },
  get forkWorktree(): string {
    return getForkWorktreeIcon();
  },
  // Quick Review reads the working-tree diff, so it uses the diff glyph.
  get quickReview(): string {
    return getQuickReviewIcon();
  },
  // Same glyph as the project rows' open folder.
  get group(): string {
    return getGroupIcon();
  },
  get snooze(): string {
    return getSnoozeIcon();
  },
  copy: COPY_ICON_NAME,
  get openInTerminal(): string {
    return getOpenInTerminalIcon();
  },
  popOut: PICTURE_IN_PICTURE_ICON_NAME,
  get infinity(): string {
    return getInfinityIcon();
  },
  // Same glyph as the thread row's hover archive button.
  get archive(): string {
    return getArchiveIcon();
  },
  get delete(): string {
    return getDeleteIcon();
  },
} as const;
