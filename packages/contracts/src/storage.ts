import { Schema } from "effect";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas";

export const STORAGE_CLEANUP_MAX_WORKTREES = 1_000;

export const ServerStorageCategoryId = Schema.Literals([
  "worktrees",
  "database",
  "database-backups",
  "accounts",
  "attachments",
  "snapshots",
  "logs",
  "other",
]);
export type ServerStorageCategoryId = typeof ServerStorageCategoryId.Type;

export const ServerStorageCategory = Schema.Struct({
  id: ServerStorageCategoryId,
  bytes: NonNegativeInt,
});
export type ServerStorageCategory = typeof ServerStorageCategory.Type;

export const ServerStorageWorktreeStatus = Schema.Literals([
  "safe",
  "in-use",
  "recent",
  "uncommitted-changes",
  "unreferenced-commits",
  "unknown",
]);
export type ServerStorageWorktreeStatus = typeof ServerStorageWorktreeStatus.Type;

export const ServerStorageWorktree = Schema.Struct({
  path: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  project: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  bytes: Schema.NullOr(NonNegativeInt),
  status: Schema.NullOr(ServerStorageWorktreeStatus),
});
export type ServerStorageWorktree = typeof ServerStorageWorktree.Type;

export const ServerStorageCleanupTarget = Schema.Literals(["worktrees", "logs"]);

export const ServerStorageCleanup = Schema.Struct({
  id: TrimmedNonEmptyString,
  target: ServerStorageCleanupTarget,
  running: Schema.Boolean,
  currentPath: Schema.NullOr(TrimmedNonEmptyString),
  completed: NonNegativeInt,
  total: NonNegativeInt,
  removed: NonNegativeInt,
  freedBytes: NonNegativeInt,
  failures: Schema.Array(
    Schema.Struct({ name: TrimmedNonEmptyString, message: TrimmedNonEmptyString }),
  ),
});
export type ServerStorageCleanup = typeof ServerStorageCleanup.Type;

export const ServerStorageUsage = Schema.Struct({
  scannedAt: Schema.NullOr(IsoDateTime),
  scan: Schema.NullOr(Schema.Struct({ completed: NonNegativeInt, total: NonNegativeInt })),
  scanError: Schema.NullOr(Schema.String),
  freeBytes: Schema.NullOr(NonNegativeInt),
  categories: Schema.Array(ServerStorageCategory),
  worktrees: Schema.Array(ServerStorageWorktree),
  removableLogBytes: NonNegativeInt,
  sharedDependenciesExcluded: Schema.Boolean,
  cleanup: Schema.NullOr(ServerStorageCleanup),
});
export type ServerStorageUsage = typeof ServerStorageUsage.Type;

export const ServerGetStorageUsageInput = Schema.Struct({
  refresh: Schema.optional(Schema.Boolean),
});
export type ServerGetStorageUsageInput = typeof ServerGetStorageUsageInput.Type;

export const ServerGetWorktreeFoldersInput = Schema.Struct({
  path: TrimmedNonEmptyString,
});
export type ServerGetWorktreeFoldersInput = typeof ServerGetWorktreeFoldersInput.Type;

export const ServerWorktreeFolders = Schema.Struct({
  folders: Schema.Array(Schema.Struct({ path: Schema.String, bytes: NonNegativeInt })),
  otherBytes: NonNegativeInt,
});
export type ServerWorktreeFolders = typeof ServerWorktreeFolders.Type;

export const ServerCleanStorageInput = Schema.Struct({
  target: ServerStorageCleanupTarget,
  paths: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(STORAGE_CLEANUP_MAX_WORKTREES)),
  ),
});
export type ServerCleanStorageInput = typeof ServerCleanStorageInput.Type;
