import {
  type DesktopNotchIslandChat,
  type DesktopNotchIslandChatApproval,
  type DesktopNotchIslandChatDetail,
  type DesktopNotchIslandChatItem,
  type DesktopNotchIslandRow,
  NOTCH_ISLAND_CHAT_LIMITS,
} from "@synara/contracts";

import {
  chunkCollapsedTurnItems,
  foldedTurnItems,
  formatTurnHeaderLabel,
  formatTurnResumedBy,
  inlineWorkLines,
  isPinnedSubagentRunEntry,
  type LiveToolCallTarget,
  type MessagesTimelineRow,
  resolveAssistantMessageDisplayText,
  resolveLiveTailClaim,
  standaloneWorkGroupListEntries,
  standaloneWorkLines,
  turnHeaderShowsWithoutWork,
  withoutLiveToolCallRun,
  type WorkLine,
} from "../components/chat/MessagesTimeline.logic";
import {
  summarizeToolCallGroup,
  type ToolCallGroupSummary,
} from "../components/chat/toolCallGroup.logic";
import { isWaitingOnUserWorkingLabel, type WorkingLabel } from "../components/ChatView.logic";
import type { t as translateMessage } from "../i18n";
import type { WorkLogEntry } from "../session-logic";

export interface NotchIslandChatIcon {
  readonly key: string;
  readonly svg: string;
}

export interface NotchIslandWorkLine {
  readonly text: string;
  readonly icon?: NotchIslandChatIcon | null;
  readonly failure?: string | null;
  readonly added?: number;
  readonly removed?: number;
  readonly prose?: boolean;
  /** Present on a line that opens; read only while it is open. */
  readonly details?: () => ReadonlyArray<NotchIslandWorkDetail>;
}

export interface NotchIslandWorkDetail extends DesktopNotchIslandChatDetail {
  readonly text: string;
}

export interface NotchIslandChatInput {
  readonly threadId: string;
  readonly title: string;
  readonly row: DesktopNotchIslandRow | null;
  readonly working: boolean;
  readonly timelineRows: ReadonlyArray<MessagesTimelineRow>;
  readonly openItemIds: ReadonlySet<string>;
  readonly activeTurnInProgress: boolean;
  readonly workingLabel: WorkingLabel;
  readonly liveSubagentRunEntryIds?: ReadonlySet<string>;
  readonly describeWork: (entry: WorkLogEntry) => ReadonlyArray<NotchIslandWorkLine>;
  readonly describeLiveWork: (entry: WorkLogEntry) => NotchIslandWorkLine;
  readonly groupIcon?: (summary: ToolCallGroupSummary) => NotchIslandChatIcon | null;
  readonly approval: DesktopNotchIslandChatApproval | null;
  readonly translate: typeof translateMessage;
}

interface DraftItem extends Omit<DesktopNotchIslandChatItem, "icon"> {
  readonly icon?: NotchIslandChatIcon | null;
  readonly depth: number;
}

type MessageRow = Extract<MessagesTimelineRow, { kind: "message" }>;

const CLIPPED = "\n…\n";

/** Keeps both ends: a command's start says what ran, its end how it went. */
function clipDetailText(text: string): string {
  const limit = NOTCH_ISLAND_CHAT_LIMITS.detailLength;
  if (text.length <= limit) return text;
  const tail = Math.floor((limit - CLIPPED.length) / 2);
  return `${text.slice(0, limit - CLIPPED.length - tail)}${CLIPPED}${text.slice(-tail)}`;
}

const overflowId = (groupId: string) => `more:${groupId}`;

const note = (id: string, text: string): DraftItem => ({ id, kind: "note", text, depth: 0 });

function createRowReader(input: NotchIslandChatInput) {
  const { openItemIds, translate: t } = input;
  const claim: LiveToolCallTarget | null = resolveLiveTailClaim(
    input.timelineRows,
    input.workingLabel === "Thinking",
  );

  const workItems = (
    entry: WorkLogEntry,
    depth: number,
    options: { nested?: boolean; muted?: boolean } = {},
  ): DraftItem[] =>
    input.describeWork(entry).flatMap((line, index): DraftItem[] => {
      const id = index === 0 ? entry.id : `${entry.id}:${index}`;
      const nested = options.nested ? { nested: true as const } : {};
      const open = line.details ? openItemIds.has(id) : undefined;
      return [
        {
          id,
          kind: line.prose ? (options.muted ? "narration" : "assistant") : "tool",
          text: line.text,
          depth,
          icon: line.icon ?? null,
          ...(line.failure ? { failure: line.failure } : {}),
          ...(line.added ? { added: line.added } : {}),
          ...(line.removed ? { removed: line.removed } : {}),
          ...(open === undefined ? {} : { open }),
          ...nested,
        },
        ...(open && line.details
          ? line.details().map(
              ({ text, ...detail }, block): DraftItem => ({
                id: `${id}:detail:${block}`,
                kind: "detail",
                text: clipDetailText(text),
                depth: depth + 1,
                detail,
                ...nested,
              }),
            )
          : []),
      ];
    });

  const groupItems = (
    id: string,
    summary: ToolCallGroupSummary,
    entries: ReadonlyArray<WorkLogEntry>,
    depth: number,
    muted: boolean,
  ): DraftItem[] => {
    const open = openItemIds.has(id);
    return [
      {
        id,
        kind: "group",
        text: summary.label,
        depth,
        open,
        icon: input.groupIcon?.(summary) ?? null,
        ...(summary.failedLabel ? { failure: summary.failedLabel } : {}),
        ...(summary.runningLabel ? { running: summary.runningLabel } : {}),
      },
      ...(open
        ? entries.flatMap((entry) => workItems(entry, depth + 1, { nested: true, muted }))
        : []),
    ];
  };

  const lineItems = (
    lines: ReadonlyArray<WorkLine>,
    options: {
      prefix: string;
      groupId: string;
      overflowLabel: (count: number) => string;
    },
  ): DraftItem[] =>
    lines.flatMap((line): DraftItem[] => {
      if (line.kind === "entry") return workItems(line.entry, 0);
      if (line.kind === "group") {
        return groupItems(`${options.prefix}:${line.id}`, line.summary, line.entries, 0, false);
      }
      const id = overflowId(options.groupId);
      const open = openItemIds.has(id);
      return [
        {
          id,
          kind: "more",
          text: open ? t("workspace:timeline_showLess") : options.overflowLabel(line.hiddenCount),
          depth: 0,
          open,
        },
      ];
    });

  const withoutLiveCall = (entries: WorkLogEntry[], groupId: string | undefined) =>
    claim && groupId === claim.groupId
      ? withoutLiveToolCallRun(entries, claim.chunkId, claim.entryOnly)
      : entries;

  const inlineItems = (row: MessageRow, placement: "leading" | "inline"): DraftItem[] => {
    const leading = placement === "leading";
    const groupId = leading ? row.leadingWorkGroupId : row.inlineWorkGroupId;
    const entries = leading ? row.leadingWorkEntries : row.inlineWorkEntries;
    if (!groupId || !entries) return [];
    return lineItems(
      inlineWorkLines(withoutLiveCall(entries, groupId), {
        expanded: openItemIds.has(overflowId(groupId)),
        keep: input.activeTurnInProgress ? "last" : "first",
      }),
      {
        prefix: `${placement}:${row.message.id}`,
        groupId,
        overflowLabel: (count) => t("chat:moreToolCalls", { value0: count }),
      },
    );
  };

  const endMarker = (row: MessagesTimelineRow): DraftItem[] =>
    "turnEndMarker" in row && row.turnEndMarker
      ? [note(`end:${row.id}`, formatTurnHeaderLabel({ ...row.turnEndMarker, resumedBy: null }, t))]
      : [];

  const settledTurnItems = (row: MessageRow): DraftItem[] => {
    const header = row.turnHeader;
    if (!header) return [];
    const folded = foldedTurnItems(row.collapsedTurnItems, input.liveSubagentRunEntryIds);
    const id = `turn:${row.message.id}`;
    const text = formatTurnHeaderLabel(header, t);
    if (folded.length === 0) {
      return turnHeaderShowsWithoutWork(header) ? [note(id, text)] : [];
    }
    const open = openItemIds.has(id);
    return [
      {
        id,
        kind: "turn",
        text,
        depth: 0,
        open,
        ...(header.resumedBy?.length ? {} : { rule: true as const }),
      },
      ...(open
        ? chunkCollapsedTurnItems(folded).flatMap((chunk): DraftItem[] => {
            if (chunk.kind === "tool-group") {
              const summary = summarizeToolCallGroup(chunk.entries, t);
              return summary
                ? groupItems(`${id}:${chunk.id}`, summary, chunk.entries, 1, true)
                : chunk.entries.flatMap((entry) => workItems(entry, 1, { muted: true }));
            }
            return chunk.item.kind === "work"
              ? workItems(chunk.item.entry, 1, { muted: true })
              : [
                  {
                    id: `narration:${chunk.item.id}`,
                    kind: "narration",
                    text: chunk.item.message.text,
                    depth: 1,
                  },
                ];
          })
        : []),
    ];
  };

  const messageItems = (row: MessageRow): DraftItem[] => {
    const { message } = row;
    if (message.role === "system") return [];
    if (message.role === "user") {
      return [
        { id: row.id, kind: "user", text: message.text, depth: 0 },
        ...(row.turnHeader && row.turnHeader.outcome !== "completed"
          ? [note(`turn:${message.id}`, formatTurnHeaderLabel(row.turnHeader, t))]
          : []),
      ];
    }
    return [
      ...settledTurnItems(row),
      ...inlineItems(row, "leading"),
      {
        id: row.id,
        kind: "assistant",
        text: resolveAssistantMessageDisplayText(row) ?? "",
        depth: 0,
      },
      ...inlineItems(row, "inline"),
      ...(row.collapsedTurnItems ?? []).flatMap((item) =>
        item.kind === "work" && isPinnedSubagentRunEntry(item.entry, input.liveSubagentRunEntryIds)
          ? workItems(item.entry, 0)
          : [],
      ),
    ];
  };

  const workRowItems = (row: Extract<MessagesTimelineRow, { kind: "work" }>): DraftItem[] => {
    const listed = standaloneWorkGroupListEntries(row.groupedEntries);
    const cards = row.groupedEntries.filter((entry) => !listed.includes(entry));
    return [
      ...lineItems(
        standaloneWorkLines(withoutLiveCall(listed, row.id), openItemIds.has(overflowId(row.id))),
        {
          prefix: row.id,
          groupId: row.id,
          overflowLabel: (count) => t("chat:showMore", { value0: count }),
        },
      ),
      ...cards.flatMap((entry) => workItems(entry, 0)),
    ];
  };

  const workingItem = (): DraftItem => {
    const live = claim?.display ?? null;
    if (!live) {
      return {
        id: "working",
        kind: "working",
        text: input.workingLabel,
        depth: 0,
        ...(isWaitingOnUserWorkingLabel(input.workingLabel) ? {} : { shimmer: true as const }),
      };
    }
    const line = input.describeLiveWork(live.entry);
    const failed = live.tone === "failed";
    return {
      id: "working",
      kind: "working",
      text: line.text,
      icon: line.icon ?? null,
      depth: 0,
      ...(failed && line.failure ? { failure: line.failure } : {}),
      ...(failed ? {} : { shimmer: true as const }),
    };
  };

  return (row: MessagesTimelineRow): DraftItem[] => {
    switch (row.kind) {
      case "message":
        return [...messageItems(row), ...endMarker(row)];
      case "message-segment":
        return [
          {
            id: row.id,
            kind: "assistant",
            text: row.message.textSegments?.[row.segmentIndex]?.text ?? row.message.text,
            depth: 0,
          },
        ];
      case "work":
        return [...workRowItems(row), ...endMarker(row)];
      case "user-input":
        return workItems(row.entry, 0);
      case "working-header": {
        const resumedBy = row.resumedBy?.length ? row.resumedBy : null;
        return [
          {
            id: "working-header",
            kind: "turn",
            text: resumedBy
              ? t("chat:resumed", { value0: formatTurnResumedBy(resumedBy, t) })
              : t("chat:workingFor"),
            startedAt: Date.parse(row.createdAt),
            depth: 0,
            ...(resumedBy ? {} : { rule: true as const }),
          },
        ];
      }
      case "working":
        return [workingItem()];
      case "inline-visual":
        return endMarker(row);
      default:
        return [];
    }
  };
}

function openFoldHeaders(items: DraftItem[], start: number): DraftItem[] {
  const headers: DraftItem[] = [];
  let depth = items[start]?.depth ?? 0;
  for (let index = start - 1; index >= 0 && depth > 0; index -= 1) {
    const item = items[index]!;
    if (item.depth >= depth) continue;
    headers.unshift(item);
    depth = item.depth;
  }
  return headers;
}

const sentLength = (item: DraftItem) =>
  item.kind === "detail"
    ? item.text.length
    : Math.min(item.text.length, NOTCH_ISLAND_CHAT_LIMITS.messageLength);

const fitsIsland = (items: DraftItem[]) =>
  items.length <= NOTCH_ISLAND_CHAT_LIMITS.items &&
  items.reduce((total, item) => total + sentLength(item), 0) <=
    NOTCH_ISLAND_CHAT_LIMITS.totalLength;

/** Keeps the newest lines, plus the headers of the open folds the cut lands in. */
function newestItems(items: DraftItem[]): DraftItem[] {
  let start = items.length;
  let length = 0;
  while (start > 0 && items.length - start < NOTCH_ISLAND_CHAT_LIMITS.items) {
    length += sentLength(items[start - 1]!);
    if (length > NOTCH_ISLAND_CHAT_LIMITS.totalLength) break;
    start -= 1;
  }
  let kept = items.slice(start);
  // The headers take room too, so older lines give way until everything fits.
  for (; start < items.length; start += 1) {
    kept = [...openFoldHeaders(items, start), ...items.slice(start)];
    if (fitsIsland(kept)) break;
  }
  return kept;
}

export function buildNotchIslandChat(input: NotchIslandChatInput): DesktopNotchIslandChat {
  const readRow = createRowReader(input);
  let drafts: DraftItem[] = [];
  for (
    let index = input.timelineRows.length - 1;
    index >= 0 && drafts.length < NOTCH_ISLAND_CHAT_LIMITS.items;
    index -= 1
  ) {
    const rowItems = readRow(input.timelineRows[index]!).filter(
      (item) => item.text.trim().length > 0,
    );
    drafts = [...rowItems, ...drafts];
  }
  const icons: Record<string, string> = {};
  const items = newestItems(drafts).map(
    ({ depth: _depth, icon, ...item }): DesktopNotchIslandChatItem => {
      if (!icon) return item;
      icons[icon.key] = icon.svg;
      return { ...item, icon: icon.key };
    },
  );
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
