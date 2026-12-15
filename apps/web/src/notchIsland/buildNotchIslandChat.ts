// FILE: buildNotchIslandChat.ts
// Purpose: Turn one chat's timeline into the short transcript the notch island shows.
// Layer: Web runtime helper
// Exports: bindIslandApproval, buildNotchIslandChat, NotchIslandChatIcon, NOTCH_ISLAND_CHAT_ITEM_LIMIT

import type {
  DesktopNotchIslandChat,
  DesktopNotchIslandChatCommand,
  DesktopNotchIslandChatApproval,
  DesktopNotchIslandChatItem,
  DesktopNotchIslandRow,
} from "@synara/contracts";

import { randomUUID } from "../lib/utils";
import type { PendingApproval, TimelineEntry, WorkLogEntry } from "../session-logic";

// The helper can still show the previous card while an update is throttled.
// Never resolve its click against a newer generation of the same provider ID.
export function bindIslandApproval(
  threadId: string,
  requestId: PendingApproval["requestId"] | undefined,
  lifecycleGeneration: string | undefined,
  requestKind: PendingApproval["requestKind"] | undefined,
  responseAttemptKey: string | undefined,
) {
  if (!requestId || !requestKind) return null;
  const token = randomUUID();
  return {
    token,
    resolve(command: Extract<DesktopNotchIslandChatCommand, { type: "approval" }>) {
      return command.threadId === threadId && command.requestId === token
        ? { requestId, lifecycleGeneration, requestKind, responseAttemptKey }
        : null;
    },
  };
}

/** The newest lines the island keeps; desktop main enforces the same cap. */
export const NOTCH_ISLAND_CHAT_ITEM_LIMIT = 40;

export interface NotchIslandChatInput {
  readonly threadId: string;
  readonly title: string;
  /** The chat's row in the island, when it has one: its project, provider and state. */
  readonly row: DesktopNotchIslandRow | null;
  readonly working: boolean;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  /** The one-line sentence the chat itself shows for a line of work. */
  readonly describeWork: (entry: WorkLogEntry) => string;
  /** The glyph the chat draws beside that line, as SVG markup under a stable key. */
  readonly workIcon?: (entry: WorkLogEntry) => NotchIslandChatIcon | null;
  readonly approval: DesktopNotchIslandChatApproval | null;
}

export interface NotchIslandChatIcon {
  readonly key: string;
  readonly svg: string;
}

function toItem(
  entry: TimelineEntry,
  describeWork: NotchIslandChatInput["describeWork"],
  icons: Record<string, string>,
  workIcon: NotchIslandChatInput["workIcon"],
): DesktopNotchIslandChatItem | null {
  switch (entry.kind) {
    case "message":
    case "message-segment": {
      const { message } = entry;
      if (message.role === "system") return null;
      const text =
        entry.kind === "message-segment"
          ? (message.textSegments?.[entry.segmentIndex]?.text ?? "")
          : message.text;
      return text.trim().length > 0 ? { id: entry.id, kind: message.role, text } : null;
    }
    case "work": {
      const text = describeWork(entry.entry);
      if (text.trim().length === 0) return null;
      const icon = workIcon?.(entry.entry) ?? null;
      if (!icon) return { id: entry.id, kind: "tool", text };
      icons[icon.key] = icon.svg;
      return { id: entry.id, kind: "tool", text, icon: icon.key };
    }
    default:
      // Plans and other cards stay in the app; the island links there.
      return null;
  }
}

/** Messages and work in the chat's own order, newest last, capped to the newest few. */
export function buildNotchIslandChat(input: NotchIslandChatInput): DesktopNotchIslandChat {
  const items: DesktopNotchIslandChatItem[] = [];
  const icons: Record<string, string> = {};
  for (let index = input.timelineEntries.length - 1; index >= 0; index -= 1) {
    const entry = input.timelineEntries[index];
    const item = entry ? toItem(entry, input.describeWork, icons, input.workIcon) : null;
    if (!item) continue;
    items.unshift(item);
    if (items.length === NOTCH_ISLAND_CHAT_ITEM_LIMIT) break;
  }
  return {
    threadId: input.threadId,
    title: input.row?.title ?? input.title,
    project: input.row?.project ?? null,
    provider: input.row?.provider ?? null,
    state: input.row?.state ?? null,
    working: input.working,
    items,
    icons,
    approval: input.approval,
  };
}
