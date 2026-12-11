// FILE: mateInfo.logic.ts
// Purpose: Pure rules of a mate's info panel: its Library (the images, links and files of its
//          chat, from the messages and attachments already in the client store) with search,
//          kind filter and sort; its Activity (its tasks, hand-offs and its watches' runs, newest
//          first); and the "This week" / "Older" groups both lists are drawn in.
// Layer: SynMate info logic (no React, no I/O)
// Exports: LibraryKind, LibraryFilter, LIBRARY_FILTERS, SortOrder, LibraryItem, LibraryMessage,
//          libraryItems, filterLibrary, TimeGroupKey, TimeGroup, groupByTime, ActivityItem,
//          mateActivity

import type {
  AutomationDefinition,
  AutomationRun,
  MateDelegation,
  HubWorkItem,
  ThreadId,
} from "@synara/contracts";

import { describeLinkChip, LINK_TOKEN_SOURCE, normalizeComposerLinkUrl } from "~/lib/linkChips";
import type { ChatMessage } from "~/types";

// ── Library ──────────────────────────────────────────────────────────

export type LibraryKind = "media" | "link" | "file";
export type LibraryFilter = "all" | LibraryKind;
export const LIBRARY_FILTERS: readonly LibraryFilter[] = ["all", "media", "link", "file"];
export type SortOrder = "newest" | "oldest";

export interface LibraryItem {
  /** Unique per kind and target: the same link said twice is one item. */
  readonly id: string;
  readonly kind: LibraryKind;
  readonly title: string;
  /** link: the URL; file: its path (or its name, for an attachment); media: its source. */
  readonly target: string;
  /** An image that can be drawn as the item's thumbnail. */
  readonly previewUrl: string | null;
  /** The message it was last seen in (newest occurrence). */
  readonly messageId: string;
  readonly at: string;
}

export type LibraryMessage = Pick<ChatMessage, "id" | "text" | "attachments" | "createdAt">;

/** `[label](target)` and `![alt](target)`, with an optional `"title"` and `<target>`. */
const MARKDOWN_LINK = /(!?)\[([^\]\n]*)\]\(\s*<?([^\s<>()]+)>?(?:\s+"[^"\n]*")?\s*\)/g;
const HTTP_URL = /^https?:\/\//i;
/** Absolute, home-relative, dot-relative, `file://` and Windows drive paths. */
const LOCAL_PATH = /^(?:file:\/\/|~?\/|\.{1,2}\/|[A-Za-z]:[\\/])/;
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/** A local link target without its scheme, `#L12` anchor or `:12:3` position. */
function cleanPath(target: string): string {
  let path = target.replace(/^file:\/\//i, "");
  try {
    path = decodeURI(path);
  } catch {
    // Keep the raw path when it is not valid percent-encoding.
  }
  return path.replace(/#.*$/, "").replace(/(?::\d+){1,2}$/, "");
}

/** A URL's path, or "" when it does not parse. */
function urlPath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? path;
}

function linkItem(url: string, label: string, message: LibraryMessage): LibraryItem {
  const trimmed = label.trim();
  return {
    id: `link:${url}`,
    kind: "link",
    title: trimmed && trimmed !== url ? trimmed : describeLinkChip(url).label,
    target: url,
    previewUrl: null,
    messageId: message.id,
    at: message.createdAt,
  };
}

function fileItem(path: string, label: string, message: LibraryMessage): LibraryItem {
  const trimmed = label.trim().replace(/^`|`$/g, "");
  return {
    id: `file:${path}`,
    kind: "file",
    title: trimmed || baseName(path),
    target: path,
    previewUrl: null,
    messageId: message.id,
    at: message.createdAt,
  };
}

/** The items one message holds, in the order they appear. */
function itemsOfMessage(message: LibraryMessage): LibraryItem[] {
  const items: LibraryItem[] = [];
  for (const attachment of message.attachments ?? []) {
    if (attachment.type === "image") {
      items.push({
        id: `media:${attachment.id}`,
        kind: "media",
        title: attachment.name,
        target: attachment.sourcePath ?? attachment.name,
        previewUrl: attachment.previewUrl ?? null,
        messageId: message.id,
        at: message.createdAt,
      });
    } else if (attachment.type === "file") {
      items.push({
        id: `file:${attachment.id}`,
        kind: "file",
        title: attachment.name,
        target: attachment.name,
        previewUrl: null,
        messageId: message.id,
        at: message.createdAt,
      });
    }
  }

  const text = message.text ?? "";
  // Markdown links first; their spans are blanked so the bare-URL pass does not count them twice.
  const rest = text.replace(MARKDOWN_LINK, (whole, bang: string, label: string, target: string) => {
    if (HTTP_URL.test(target)) {
      const url = normalizeComposerLinkUrl(target);
      if (url && bang && IMAGE_FILE.test(urlPath(url))) {
        items.push({
          id: `media:${url}`,
          kind: "media",
          title: label.trim() || baseName(urlPath(url)),
          target: url,
          previewUrl: url,
          messageId: message.id,
          at: message.createdAt,
        });
      } else if (url) {
        items.push(linkItem(url, label, message));
      }
    } else if (LOCAL_PATH.test(target)) {
      const path = cleanPath(target);
      if (path) items.push(fileItem(path, label, message));
    }
    return " ".repeat(whole.length);
  });
  for (const match of rest.matchAll(new RegExp(LINK_TOKEN_SOURCE, "g"))) {
    const url = normalizeComposerLinkUrl(match[0]);
    if (url) items.push(linkItem(url, "", message));
  }
  return items;
}

/**
 * Every image, link and file of a chat, newest first. Messages come oldest first (the store's
 * order); an item said again later moves up to its newest message.
 */
export function libraryItems(messages: readonly LibraryMessage[]): LibraryItem[] {
  const byId = new Map<string, LibraryItem>();
  for (const message of messages) {
    for (const item of itemsOfMessage(message)) {
      const known = byId.get(item.id);
      if (!known || known.at <= item.at) {
        byId.delete(item.id);
        byId.set(item.id, item);
      }
    }
  }
  return [...byId.values()].toSorted((left, right) => right.at.localeCompare(left.at));
}

/** The items of one kind (or all) whose title or target holds `query`, ignoring case. */
export function filterLibrary(
  items: readonly LibraryItem[],
  filter: LibraryFilter,
  query: string,
): LibraryItem[] {
  const needle = query.trim().toLocaleLowerCase();
  return items.filter(
    (item) =>
      (filter === "all" || item.kind === filter) &&
      (!needle ||
        item.title.toLocaleLowerCase().includes(needle) ||
        item.target.toLocaleLowerCase().includes(needle)),
  );
}

// ── Time groups ──────────────────────────────────────────────────────

export type TimeGroupKey = "week" | "older";

export interface TimeGroup<Item> {
  readonly key: TimeGroupKey;
  readonly items: readonly Item[];
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * "This week" (the last seven days) and "Older", each sorted by `order`; with "oldest" the
 * older group comes first. Empty groups are left out.
 */
export function groupByTime<Item extends { readonly at: string }>(
  items: readonly Item[],
  nowMs: number,
  order: SortOrder,
): TimeGroup<Item>[] {
  const sorted = items.toSorted((left, right) =>
    order === "newest" ? right.at.localeCompare(left.at) : left.at.localeCompare(right.at),
  );
  const since = nowMs - WEEK_MS;
  const week = sorted.filter((item) => Date.parse(item.at) >= since);
  const older = sorted.filter((item) => !(Date.parse(item.at) >= since));
  const groups: TimeGroup<Item>[] = [
    { key: "week", items: week },
    { key: "older", items: older },
  ];
  if (order === "oldest") groups.reverse();
  return groups.filter((group) => group.items.length > 0);
}

// ── Activity ─────────────────────────────────────────────────────────

export type ActivityItem =
  | {
      readonly kind: "task";
      readonly id: string;
      readonly title: string;
      readonly at: string;
      readonly task: HubWorkItem;
    }
  | {
      readonly kind: "handoff";
      readonly id: string;
      readonly title: string;
      readonly at: string;
      readonly delegation: MateDelegation;
      /** "out": this mate handed it to another; "in": another mate handed it to this one. */
      readonly direction: "out" | "in";
      /** The other mate's chat. */
      readonly peerThreadId: ThreadId;
    }
  | {
      readonly kind: "run";
      readonly id: string;
      readonly title: string;
      readonly at: string;
      readonly run: AutomationRun;
    };

/** Runs that have not started, or were skipped, are not something the mate did. */
const QUIET_RUN_STATES: ReadonlySet<AutomationRun["status"]> = new Set(["pending", "skipped"]);

/**
 * What the mate did, newest first: its tasks, the hand-offs its chat sent or received (a hand-off
 * between two other chats is left out) and its watches' runs.
 */
export function mateActivity(input: {
  readonly threadId: ThreadId;
  readonly tasks: readonly HubWorkItem[];
  readonly delegations: readonly MateDelegation[];
  readonly watches: readonly AutomationDefinition[];
  readonly runs: readonly AutomationRun[];
}): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const task of input.tasks) {
    items.push({
      kind: "task",
      id: `task:${task.id}`,
      title: task.title,
      at: task.updatedAt,
      task,
    });
  }
  for (const delegation of input.delegations) {
    const out = delegation.fromThreadId === input.threadId;
    if (!out && delegation.toThreadId !== input.threadId) continue;
    items.push({
      kind: "handoff",
      id: `handoff:${delegation.id}`,
      title: delegation.brief,
      at: delegation.settledAt ?? delegation.startedAt ?? delegation.createdAt,
      delegation,
      direction: out ? "out" : "in",
      peerThreadId: out ? delegation.toThreadId : delegation.fromThreadId,
    });
  }
  const watchNames = new Map(input.watches.map((watch) => [watch.id, watch.name]));
  for (const run of input.runs) {
    const name = watchNames.get(run.automationId);
    if (name === undefined || QUIET_RUN_STATES.has(run.status)) continue;
    items.push({
      kind: "run",
      id: `run:${run.id}`,
      title: name,
      at: run.finishedAt ?? run.startedAt ?? run.scheduledFor,
      run,
    });
  }
  return items.toSorted((left, right) => right.at.localeCompare(left.at));
}
