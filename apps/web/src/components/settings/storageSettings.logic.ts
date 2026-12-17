import {
  type ServerStorageCategoryId,
  type ServerStorageUsage,
  type ServerStorageWorktree,
  type ServerStorageWorktreeStatus,
  STORAGE_CLEANUP_MAX_WORKTREES,
} from "@synara/contracts";

import { resolveThreadStatusPill, type ThreadStatusPill } from "~/components/Sidebar.logic";
import type { SidebarThreadSummary } from "~/types";
import { isThreadAssociatedWithWorktree, type WorktreeAssociation } from "~/worktreeCleanup";

export const COLLAPSED_WORKTREE_COUNT = 8;

export const STORAGE_CATEGORY_LABEL: Record<ServerStorageCategoryId, string> = {
  worktrees: "settings:storage_worktrees",
  database: "settings:storage_database",
  "database-backups": "settings:storage_databaseBackups",
  accounts: "settings:storage_accounts",
  attachments: "settings:storage_attachments",
  snapshots: "settings:storage_snapshots",
  logs: "settings:storage_logs",
  other: "settings:storage_other",
};

export const STORAGE_CATEGORY_DESCRIPTION: Record<
  Exclude<ServerStorageCategoryId, "worktrees">,
  string
> = {
  database: "settings:storage_databaseDescription",
  "database-backups": "settings:storage_databaseBackupsDescription",
  accounts: "settings:storage_accountsDescription",
  attachments: "settings:storage_attachmentsDescription",
  snapshots: "settings:storage_snapshotsDescription",
  logs: "settings:storage_logsDescription",
  other: "settings:storage_otherDescription",
};

const STATUS_RANK: Record<ServerStorageWorktreeStatus, number> = {
  safe: 0,
  "uncommitted-changes": 1,
  "unreferenced-commits": 1,
  unknown: 1,
  recent: 2,
  "in-use": 2,
};

const UNCHECKED_RANK = 3;

const rankOf = (worktree: ServerStorageWorktree) =>
  worktree.status === null ? UNCHECKED_RANK : STATUS_RANK[worktree.status];

export function sortStorageWorktrees(
  worktrees: ReadonlyArray<ServerStorageWorktree>,
): ReadonlyArray<ServerStorageWorktree> {
  return worktrees.toSorted(
    (left, right) =>
      rankOf(left) - rankOf(right) ||
      (right.bytes ?? 0) - (left.bytes ?? 0) ||
      left.path.localeCompare(right.path),
  );
}

export function summarizeSafeWorktrees(worktrees: ReadonlyArray<ServerStorageWorktree>): {
  readonly paths: ReadonlyArray<string>;
  readonly bytes: number;
} {
  const safe = worktrees
    .filter((worktree) => worktree.status === "safe")
    .toSorted((left, right) => (right.bytes ?? 0) - (left.bytes ?? 0))
    .slice(0, STORAGE_CLEANUP_MAX_WORKTREES);
  return {
    paths: safe.map((worktree) => worktree.path),
    bytes: safe.reduce((total, worktree) => total + (worktree.bytes ?? 0), 0),
  };
}

export type StorageSegmentId = Extract<
  ServerStorageCategoryId,
  "worktrees" | "database" | "database-backups" | "accounts" | "other"
>;

const SEGMENT_ORDER: ReadonlyArray<StorageSegmentId> = [
  "worktrees",
  "database",
  "database-backups",
  "accounts",
  "other",
];

export function storageSegments(categories: ServerStorageUsage["categories"]): {
  readonly totalBytes: number;
  readonly segments: ReadonlyArray<{ readonly id: StorageSegmentId; readonly bytes: number }>;
} {
  const bytesById = new Map<StorageSegmentId, number>();
  let totalBytes = 0;
  for (const category of categories) {
    const id = SEGMENT_ORDER.find((segment) => segment === category.id) ?? "other";
    bytesById.set(id, (bytesById.get(id) ?? 0) + category.bytes);
    totalBytes += category.bytes;
  }
  return {
    totalBytes,
    segments: SEGMENT_ORDER.flatMap((id) => {
      const bytes = bytesById.get(id) ?? 0;
      return bytes > 0 ? [{ id, bytes }] : [];
    }),
  };
}

export type LinkedStorageThread = WorktreeAssociation & {
  readonly title: string;
  readonly archivedAt?: string | null | undefined;
};

export function linkedStorageThreads<T extends LinkedStorageThread>(
  threads: ReadonlyArray<T>,
  worktreePath: string,
): { readonly active: ReadonlyArray<T>; readonly archived: ReadonlyArray<T> } {
  const linked = threads.filter((thread) => isThreadAssociatedWithWorktree(thread, worktreePath));
  return {
    active: linked.filter((thread) => !thread.archivedAt),
    archived: linked
      .filter((thread) => thread.archivedAt)
      .toSorted((left, right) => (right.archivedAt ?? "").localeCompare(left.archivedAt ?? "")),
  };
}

export function storageChatTitles(
  threads: ReadonlyArray<LinkedStorageThread>,
): ReadonlyMap<string, string> {
  const named = new Map<string, LinkedStorageThread>();
  for (const thread of threads) {
    for (const recorded of [thread.worktreePath, thread.associatedWorktreePath]) {
      const worktreePath = recorded?.trim();
      if (!worktreePath) continue;
      const current = named.get(worktreePath);
      if (
        current === undefined ||
        (current.archivedAt && (!thread.archivedAt || thread.archivedAt > current.archivedAt))
      ) {
        named.set(worktreePath, thread);
      }
    }
  }
  return new Map([...named].map(([worktreePath, thread]) => [worktreePath, thread.title]));
}

const LIVE_STATUS_LABELS: ReadonlySet<ThreadStatusPill["label"]> = new Set([
  "Working",
  "Connecting",
  "Pending Approval",
  "Awaiting Input",
  "In Background",
]);

export interface LiveStorageChat {
  readonly title: string;
  readonly status: ThreadStatusPill["label"];
  readonly startedAt: string | null;
}

export function liveStorageChats(
  threads: ReadonlyArray<SidebarThreadSummary>,
): ReadonlyMap<string, LiveStorageChat> {
  const chats = new Map<string, LiveStorageChat>();
  for (const thread of threads) {
    const worktreePath = (thread.worktreePath ?? thread.associatedWorktreePath)?.trim();
    if (!worktreePath || thread.archivedAt || chats.get(worktreePath)?.status === "Working") {
      continue;
    }
    const status = resolveThreadStatusPill({
      thread,
      hasPendingApprovals: thread.hasPendingApprovals,
      hasPendingUserInput: thread.hasPendingUserInput,
    });
    if (status === null || !LIVE_STATUS_LABELS.has(status.label)) continue;
    chats.set(worktreePath, {
      title: thread.title,
      status: status.label,
      startedAt: status.label === "Working" ? (thread.latestTurn?.startedAt ?? null) : null,
    });
  }
  return chats;
}
