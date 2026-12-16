// FILE: notchIslandSnapshot.ts
// Purpose: Validate the renderer's notch island snapshot, decide what the closed island
//          shows, and encode both as the `--island` helper's stdin lines.
// Layer: Desktop main process (pure; no Electron)
// Depends on: the snapshot contract in @synara/contracts.

import type {
  DesktopNotchIslandChat,
  DesktopNotchIslandChatApproval,
  DesktopNotchIslandChatItem,
  DesktopNotchIslandChatItemKind,
  DesktopNotchIslandRow,
  DesktopNotchIslandRowState,
  DesktopNotchIslandSnapshot,
} from "@synara/contracts";

/** Rows the open island has room for. */
export const MAX_NOTCH_ISLAND_ROWS = 4;
const MAX_TITLE_LENGTH = 120;
const MAX_PROJECT_LENGTH = 60;
const MAX_THREAD_ID_LENGTH = 256;
const MAX_COUNT = 999;
const MAX_ICONS = 8;
const MAX_ICON_BYTES = 16_384;
const PROVIDER_KEY = /^[A-Za-z0-9_-]{1,32}$/;
const ROW_STATES: ReadonlySet<DesktopNotchIslandRowState> = new Set([
  "approval",
  "input",
  "plan",
  "working",
  "done",
  "failed",
]);

export const EMPTY_NOTCH_ISLAND_SNAPSHOT: DesktopNotchIslandSnapshot = {
  needsYou: 0,
  working: 0,
  done: 0,
  failed: 0,
  rows: [],
  icons: {},
};

function count(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;
  return Math.min(value, MAX_COUNT);
}

function text(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (trimmed.length === 0) return null;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
}

function row(value: unknown): DesktopNotchIslandRow | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const threadId = candidate.threadId;
  if (
    typeof threadId !== "string" ||
    threadId.length === 0 ||
    threadId.length > MAX_THREAD_ID_LENGTH
  ) {
    return null;
  }
  const title = text(candidate.title, MAX_TITLE_LENGTH);
  const state = candidate.state;
  if (!title || typeof state !== "string" || !ROW_STATES.has(state as DesktopNotchIslandRowState)) {
    return null;
  }
  const provider =
    typeof candidate.provider === "string" && PROVIDER_KEY.test(candidate.provider)
      ? candidate.provider
      : null;
  return {
    threadId,
    title,
    project: text(candidate.project, MAX_PROJECT_LENGTH),
    provider,
    state: state as DesktopNotchIslandRowState,
  };
}

/**
 * The renderer is trusted, but its payload still crosses a process boundary into a
 * native parser, so every field is type-checked and capped. Icons are kept only for
 * providers that appear in the rows, and only when they look like SVG markup.
 */
export function sanitizeNotchIslandSnapshot(value: unknown): DesktopNotchIslandSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const needsYou = count(candidate.needsYou);
  const working = count(candidate.working);
  const done = count(candidate.done);
  const failed = count(candidate.failed);
  if (needsYou === null || working === null || done === null || failed === null) return null;
  if (!Array.isArray(candidate.rows)) return null;

  const rows: DesktopNotchIslandRow[] = [];
  for (const raw of candidate.rows) {
    const parsed = row(raw);
    if (parsed) rows.push(parsed);
    if (rows.length === MAX_NOTCH_ISLAND_ROWS) break;
  }

  const icons: Record<string, string> = {};
  const rawIcons =
    candidate.icons && typeof candidate.icons === "object"
      ? (candidate.icons as Record<string, unknown>)
      : {};
  const providers = new Set(rows.flatMap((entry) => (entry.provider ? [entry.provider] : [])));
  for (const provider of providers) {
    const svg = rawIcons[provider];
    if (
      typeof svg === "string" &&
      svg.length <= MAX_ICON_BYTES &&
      svg.trimStart().startsWith("<svg") &&
      Object.keys(icons).length < MAX_ICONS
    ) {
      icons[provider] = svg;
    }
  }

  return { needsYou, working, done, failed, rows, icons };
}

export type NotchIslandLead = "needs-you" | "working" | "failed" | "finished" | "idle";

/** What the closed island shows: the most urgent state and its count. */
export function resolveNotchIslandLead(snapshot: DesktopNotchIslandSnapshot): {
  readonly lead: NotchIslandLead;
  readonly count: number;
} {
  if (snapshot.needsYou > 0) return { lead: "needs-you", count: snapshot.needsYou };
  if (snapshot.working > 0) return { lead: "working", count: snapshot.working };
  if (snapshot.failed > 0) return { lead: "failed", count: snapshot.failed };
  if (snapshot.done > 0) return { lead: "finished", count: snapshot.done };
  return { lead: "idle", count: 0 };
}

export function encodeNotchIslandSnapshotCommand(snapshot: DesktopNotchIslandSnapshot): string {
  const { lead, count: leadCount } = resolveNotchIslandLead(snapshot);
  return `${JSON.stringify({
    type: "snapshot",
    lead,
    count: leadCount,
    needsYou: snapshot.needsYou,
    working: snapshot.working,
    done: snapshot.done,
    failed: snapshot.failed,
    rows: snapshot.rows,
  })}\n`;
}

export function encodeNotchIslandIconsCommand(icons: Readonly<Record<string, string>>): string {
  return `${JSON.stringify({ type: "icons", icons })}\n`;
}

// ── The chat opened from the island ──────────────────────────────────────────

/** The newest lines of the transcript; the island is for a glance, not the whole chat. */
export const MAX_NOTCH_ISLAND_CHAT_ITEMS = 120;
const MAX_CHAT_ITEM_LENGTH = 4_000;
const MAX_CHAT_LINE_LENGTH = 240;
const MAX_CHAT_LINE_META_LENGTH = 60;
const MAX_CHAT_LINE_COUNT = 1_000_000;
/** Keeps one stdin line well under the helper's 256 KB limit, escapes included. */
const MAX_CHAT_TOTAL_LENGTH = 48_000;
/** Glyphs for lines of work share the helper's icon table with providers, under their own prefix. */
const CHAT_ICON_KEY = /^work-[A-Za-z0-9_-]{1,27}$/;
const MAX_CHAT_ICONS = 16;
const MAX_CHAT_ICON_BYTES = 6_000;
const MAX_APPROVAL_SUMMARY_LENGTH = 200;
const MAX_APPROVAL_DETAIL_LENGTH = 1_200;
const CHAT_PROSE_KINDS: ReadonlySet<DesktopNotchIslandChatItemKind> = new Set([
  "user",
  "assistant",
  "narration",
]);
const CHAT_LINE_KINDS: ReadonlySet<DesktopNotchIslandChatItemKind> = new Set([
  "tool",
  "group",
  "turn",
  "more",
  "note",
  "working",
]);

function chatId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_THREAD_ID_LENGTH
    ? value
    : null;
}

/** Message text keeps its line breaks; only its length is capped. */
function chatText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
}

function chatItem(value: unknown): DesktopNotchIslandChatItem | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const id = chatId(candidate.id);
  const kind = candidate.kind as DesktopNotchIslandChatItemKind;
  const isLine = CHAT_LINE_KINDS.has(kind);
  if (!id || (!isLine && !CHAT_PROSE_KINDS.has(kind))) return null;
  const body = isLine
    ? text(candidate.text, MAX_CHAT_LINE_LENGTH)
    : chatText(candidate.text, MAX_CHAT_ITEM_LENGTH);
  if (!body) return null;
  const nested = candidate.nested === true ? { nested: true as const } : {};
  if (!isLine) return { id, kind, text: body, ...nested };
  const { icon, open, startedAt } = candidate;
  const failure = text(candidate.failure, MAX_CHAT_LINE_META_LENGTH);
  const running = text(candidate.running, MAX_CHAT_LINE_META_LENGTH);
  const added = lineCount(candidate.added);
  const removed = lineCount(candidate.removed);
  return {
    id,
    kind,
    text: body,
    ...nested,
    ...(typeof icon === "string" && CHAT_ICON_KEY.test(icon) ? { icon } : {}),
    ...(failure ? { failure } : {}),
    ...(running ? { running } : {}),
    ...(added ? { added } : {}),
    ...(removed ? { removed } : {}),
    ...(typeof open === "boolean" ? { open } : {}),
    ...(typeof startedAt === "number" && Number.isFinite(startedAt) ? { startedAt } : {}),
    ...(candidate.rule === true ? { rule: true as const } : {}),
    ...(candidate.shimmer === true ? { shimmer: true as const } : {}),
  };
}

function lineCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? Math.min(value, MAX_CHAT_LINE_COUNT)
    : null;
}

function chatApproval(value: unknown): DesktopNotchIslandChatApproval | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const requestId = chatId(candidate.requestId);
  const summary = text(candidate.summary, MAX_APPROVAL_SUMMARY_LENGTH);
  if (!requestId || !summary) return null;
  return { requestId, summary, detail: chatText(candidate.detail, MAX_APPROVAL_DETAIL_LENGTH) };
}

/**
 * Validates and caps the transcript the same way as the snapshot. The newest lines win:
 * older ones are dropped first when there are too many or they are too long together.
 */
export function sanitizeNotchIslandChat(value: unknown): DesktopNotchIslandChat | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const threadId = chatId(candidate.threadId);
  if (!threadId || !Array.isArray(candidate.items)) return null;

  const items: DesktopNotchIslandChatItem[] = [];
  let total = 0;
  for (let index = candidate.items.length - 1; index >= 0; index -= 1) {
    const parsed = chatItem(candidate.items[index]);
    if (!parsed) continue;
    total += parsed.text.length;
    if (total > MAX_CHAT_TOTAL_LENGTH && items.length > 0) break;
    items.unshift(parsed);
    if (items.length === MAX_NOTCH_ISLAND_CHAT_ITEMS) break;
  }

  // Only glyphs a kept line uses travel on; a line whose glyph was refused loses its key.
  const rawIcons =
    candidate.icons && typeof candidate.icons === "object"
      ? (candidate.icons as Record<string, unknown>)
      : {};
  const icons: Record<string, string> = {};
  const withIcons = items.map((item) => {
    if (item.icon === undefined || icons[item.icon] !== undefined) return item;
    const svg = rawIcons[item.icon];
    if (
      typeof svg === "string" &&
      svg.length <= MAX_CHAT_ICON_BYTES &&
      svg.trimStart().startsWith("<svg") &&
      Object.keys(icons).length < MAX_CHAT_ICONS
    ) {
      icons[item.icon] = svg;
      return item;
    }
    const { icon: _refused, ...withoutIcon } = item;
    return withoutIcon;
  });

  const state = candidate.state;
  return {
    threadId,
    title: text(candidate.title, MAX_TITLE_LENGTH) ?? "",
    project: text(candidate.project, MAX_PROJECT_LENGTH),
    provider:
      typeof candidate.provider === "string" && PROVIDER_KEY.test(candidate.provider)
        ? candidate.provider
        : null,
    state:
      typeof state === "string" && ROW_STATES.has(state as DesktopNotchIslandRowState)
        ? (state as DesktopNotchIslandRowState)
        : null,
    working: candidate.working === true,
    items: withIcons,
    icons,
    approval: chatApproval(candidate.approval),
  };
}

export function encodeNotchIslandChatCommand(chat: DesktopNotchIslandChat): string {
  return `${JSON.stringify({
    type: "chat",
    threadId: chat.threadId,
    title: chat.title,
    ...(chat.project ? { project: chat.project } : {}),
    ...(chat.provider ? { provider: chat.provider } : {}),
    ...(chat.state ? { state: chat.state } : {}),
    working: chat.working,
    items: chat.items,
    ...(chat.approval
      ? {
          approval: {
            requestId: chat.approval.requestId,
            summary: chat.approval.summary,
            ...(chat.approval.detail ? { detail: chat.approval.detail } : {}),
          },
        }
      : {}),
  })}\n`;
}
