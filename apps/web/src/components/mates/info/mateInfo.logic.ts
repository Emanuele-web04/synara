import type {
  AutomationDefinition,
  AutomationRun,
  MateDelegation,
  HubWorkItem,
  ThreadId,
} from "@synara/contracts";

import { describeLinkChip, LINK_TOKEN_SOURCE, normalizeComposerLinkUrl } from "~/lib/linkChips";
import type { ChatMessage } from "~/types";

export type LibraryKind = "media" | "link" | "file";
export type LibraryFilter = "all" | LibraryKind;
export const LIBRARY_FILTERS: readonly LibraryFilter[] = ["all", "media", "link", "file"];
export type SortOrder = "newest" | "oldest";

export interface LibraryItem {
  readonly id: string;
  readonly kind: LibraryKind;
  readonly title: string;
  readonly target: string;
  readonly previewUrl: string | null;
  readonly messageId: string;
  readonly at: string;
}

export type LibraryMessage = Pick<ChatMessage, "id" | "text" | "attachments" | "createdAt">;

const MARKDOWN_LINK = /(!?)\[([^\]\n]*)\]\(\s*<?([^\s<>()]+)>?(?:\s+"[^"\n]*")?\s*\)/g;
const HTTP_URL = /^https?:\/\//i;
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
      readonly direction: "out" | "in";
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
