import { Schema } from "effect";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  SpaceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas";
import { ProviderInstanceId, ProviderKind } from "./providerInstance";

export const ProjectImportProvider = ProviderKind;
export type ProjectImportProvider = typeof ProjectImportProvider.Type;

/** Conversations a project carries inline when the catalog is requested with this limit. */
export const PROJECT_IMPORT_THREAD_PREVIEW_LIMIT = 20;
/** Largest page `listProjectImportThreads` returns. */
export const PROJECT_IMPORT_THREAD_PAGE_MAX = 500;
/** Newest conversations scanned per account store; an older remainder sets `truncated`. */
export const PROJECT_IMPORT_SOURCE_SESSION_LIMIT = 2000;
/** Most hits `findProjectImportSessions` returns. */
export const PROJECT_IMPORT_FIND_LIMIT_MAX = 50;

/** One native conversation in one account; lets a server with a cold catalog re-resolve it. */
export const ProjectImportSessionRef = Schema.Struct({
  provider: ProjectImportProvider,
  providerInstanceId: ProviderInstanceId,
  externalId: TrimmedNonEmptyString,
});
export type ProjectImportSessionRef = typeof ProjectImportSessionRef.Type;

export const ProjectImportThread = Schema.Struct({
  key: TrimmedNonEmptyString,
  provider: ProjectImportProvider,
  /**
   * Account the conversation was found in. The copy continues with it unless the
   * import names another `destinationProviderInstanceId`.
   */
  providerInstanceId: ProviderInstanceId,
  /** Display name of a non-default account; absent for the default account. */
  accountLabel: Schema.optional(Schema.String),
  /** Native session (Claude) or thread (Codex) ID in that account's store. */
  externalId: TrimmedNonEmptyString,
  title: Schema.String,
  cwd: Schema.String,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archived: Schema.Boolean,
  alreadyImported: Schema.Boolean,
  /** The Synara conversation that already holds this source when `alreadyImported`. */
  importedThreadId: Schema.optional(ThreadId),
});
export type ProjectImportThread = typeof ProjectImportThread.Type;

/** Conversations of one project, in one account, that are not in Synara yet. */
export const ProjectImportAccountPending = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  /** Not archived in the source tool. */
  active: NonNegativeInt,
  archived: NonNegativeInt,
});
export type ProjectImportAccountPending = typeof ProjectImportAccountPending.Type;

const ProjectImportCatalogThread = Schema.Struct({
  ...ProjectImportThread.fields,
  externalId: Schema.optional(TrimmedNonEmptyString),
});
export type ProjectImportCatalogThread = typeof ProjectImportCatalogThread.Type;

export const ProjectImportProject = Schema.Struct({
  key: TrimmedNonEmptyString,
  title: Schema.String,
  workspaceRoot: Schema.String,
  directoryExists: Schema.Boolean,
  emptyWorkspace: Schema.optional(Schema.Boolean),
  existingProjectId: Schema.NullOr(ProjectId),
  providers: Schema.Array(ProjectImportProvider),
  /**
   * Newest first. Every conversation, unless the catalog was requested with a
   * `threadLimit`; page the rest with `listProjectImportThreads`.
   */
  threads: Schema.Array(ProjectImportCatalogThread),
  /** Newest conversation update; null for a folder without conversations. */
  lastActiveAt: Schema.NullOr(IsoDateTime),
  /** Every conversation found, archived included. */
  threadCount: NonNegativeInt,
  archivedCount: NonNegativeInt,
  /** Conversations already present in Synara. */
  importedCount: NonNegativeInt,
  /**
   * Conversations left to import, per account, so a client can count a
   * selection exactly while only the newest conversations are inline.
   */
  pendingByAccount: Schema.Array(ProjectImportAccountPending),
  /** Distinct Git worktrees, other than the main checkout, the conversations ran in. */
  worktreeCount: NonNegativeInt,
  /** Active in the last 30 days and has at least one conversation not imported yet. */
  recommended: Schema.Boolean,
  /**
   * Missing folder only: the single existing directory with the same name next
   * to a known project folder. Null when there is none or more than one.
   */
  suggestedWorkspaceRoot: Schema.NullOr(Schema.String),
});
export type ProjectImportProject = typeof ProjectImportProject.Type;

/**
 * An account an imported copy can continue with. Claude Code: any enabled
 * Claude Code account (the copy moves into its store). Codex: only enabled
 * accounts that read the same history store.
 */
export const ProjectImportDestination = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  /** Display name of a non-default account; absent for the default account. */
  accountLabel: Schema.optional(Schema.String),
});
export type ProjectImportDestination = typeof ProjectImportDestination.Type;

export const ListProjectImportsInput = Schema.Struct({
  providers: Schema.Array(ProjectImportProvider),
  /**
   * Inline at most this many newest conversations per project; counts stay
   * complete. Omit to inline every conversation.
   */
  threadLimit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: PROJECT_IMPORT_THREAD_PAGE_MAX })),
  ),
});
export type ListProjectImportsInput = typeof ListProjectImportsInput.Type;

/** One account (provider instance) and the history store it reads. */
export const ProjectImportSourceSummary = Schema.Struct({
  provider: ProjectImportProvider,
  providerInstanceId: ProviderInstanceId,
  /** Display name of a non-default account; absent for the default account. */
  accountLabel: Schema.optional(Schema.String),
  /** Store location in display form, with the home directory as `~`. */
  sourceHome: Schema.String,
  /** Disabled non-default accounts are listed without being scanned. */
  enabled: Schema.Boolean,
  /** Conversations listed under this account in this result. */
  sessionCount: NonNegativeInt,
  /** Projects holding at least one of those conversations. */
  projectCount: NonNegativeInt,
  /**
   * Other accounts reading the same store. Its conversations are listed once,
   * under the first of them (the default account when it is one).
   */
  sharedWith: Schema.Array(Schema.String),
  /** The store holds more than PROJECT_IMPORT_SOURCE_SESSION_LIMIT conversations; only the newest were scanned. */
  truncated: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /**
   * Accounts a copy from this store can continue with, this account first (the
   * default). A single entry means there is no choice to offer.
   */
  destinations: Schema.Array(ProjectImportDestination),
});
export type ProjectImportSourceSummary = typeof ProjectImportSourceSummary.Type;

export const ListProjectImportsResult = Schema.Struct({
  /** Most recently active first. */
  projects: Schema.Array(ProjectImportProject),
  sources: Schema.Array(ProjectImportSourceSummary),
});
export type ListProjectImportsResult = typeof ListProjectImportsResult.Type;

// Before the paged catalog, hosts returned every thread inline without native IDs.
const LegacyProjectImportThread = Schema.Struct({
  key: ProjectImportThread.fields.key,
  provider: ProjectImportThread.fields.provider,
  providerInstanceId: Schema.optional(ProviderInstanceId),
  accountLabel: ProjectImportThread.fields.accountLabel,
  title: ProjectImportThread.fields.title,
  cwd: ProjectImportThread.fields.cwd,
  createdAt: ProjectImportThread.fields.createdAt,
  updatedAt: ProjectImportThread.fields.updatedAt,
  archived: ProjectImportThread.fields.archived,
  alreadyImported: ProjectImportThread.fields.alreadyImported,
  externalId: Schema.optional(Schema.Never),
});
const LegacyListProjectImportsResult = Schema.Struct({
  projects: Schema.Array(
    Schema.Struct({
      key: ProjectImportProject.fields.key,
      title: ProjectImportProject.fields.title,
      workspaceRoot: ProjectImportProject.fields.workspaceRoot,
      directoryExists: ProjectImportProject.fields.directoryExists,
      existingProjectId: ProjectImportProject.fields.existingProjectId,
      providers: ProjectImportProject.fields.providers,
      threads: Schema.Array(LegacyProjectImportThread),
      threadCount: Schema.optional(Schema.Never),
    }),
  ),
  sources: Schema.Array(
    Schema.Struct({
      provider: ProjectImportProvider,
      providerInstanceId: Schema.optional(ProviderInstanceId),
      accountLabel: Schema.optional(Schema.String),
      error: Schema.NullOr(Schema.String),
      enabled: Schema.optional(Schema.Never),
    }),
  ),
});
export const ListProjectImportsWireResult = Schema.Union([
  ListProjectImportsResult,
  LegacyListProjectImportsResult,
]);
export type ListProjectImportsWireResult = typeof ListProjectImportsWireResult.Type;

export const ProjectImportArchivedFilter = Schema.Literals(["include", "exclude", "only"]);
export type ProjectImportArchivedFilter = typeof ProjectImportArchivedFilter.Type;

export const ListProjectImportThreadsInput = Schema.Struct({
  projectKey: TrimmedNonEmptyString,
  /** Echo `nextCursor` to continue; omit for the newest page. */
  cursor: Schema.optional(TrimmedNonEmptyString),
  /** Defaults to PROJECT_IMPORT_THREAD_PREVIEW_LIMIT. */
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: PROJECT_IMPORT_THREAD_PAGE_MAX })),
  ),
  /** Defaults to "include". */
  archived: Schema.optional(ProjectImportArchivedFilter),
});
export type ListProjectImportThreadsInput = typeof ListProjectImportThreadsInput.Type;

export const ListProjectImportThreadsResult = Schema.Struct({
  /** Newest first. */
  threads: Schema.Array(ProjectImportThread),
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
});
export type ListProjectImportThreadsResult = typeof ListProjectImportThreadsResult.Type;

export const FindProjectImportSessionsInput = Schema.Struct({
  /**
   * A session or thread ID, `claude --resume <id>` / `claude -r <id>`,
   * `codex resume <id>`, an absolute transcript path, or title text. Empty
   * lists the most recent conversations.
   */
  query: Schema.String.check(Schema.isMaxLength(4096)),
  /** Defaults to PROJECT_IMPORT_THREAD_PREVIEW_LIMIT. */
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: PROJECT_IMPORT_FIND_LIMIT_MAX })),
  ),
});
export type FindProjectImportSessionsInput = typeof FindProjectImportSessionsInput.Type;

export const ProjectImportQueryKind = Schema.Literals(["recent", "id", "path", "title"]);
export type ProjectImportQueryKind = typeof ProjectImportQueryKind.Type;

export const ProjectImportSessionHit = Schema.Struct({
  thread: ProjectImportThread,
  /** Display form of the account store the conversation lives in. */
  sourceHome: Schema.String,
  /** The project the conversation joins; the same one the projects catalog lists it under. */
  project: Schema.Struct({
    key: TrimmedNonEmptyString,
    title: Schema.String,
    workspaceRoot: Schema.String,
    directoryExists: Schema.Boolean,
    emptyWorkspace: Schema.optional(Schema.Boolean),
    existingProjectId: Schema.NullOr(ProjectId),
  }),
  /** Where the conversation ran relative to the project folder. */
  location: Schema.Literals(["root", "subfolder", "worktree", "elsewhere"]),
  /** Accounts the copy can continue with, the account it was found in first. */
  destinations: Schema.Array(ProjectImportDestination),
});
export type ProjectImportSessionHit = typeof ProjectImportSessionHit.Type;

export const FindProjectImportSessionsResult = Schema.Struct({
  kind: ProjectImportQueryKind,
  /** Newest first; an ID found in several stores yields one hit per store, default account first. */
  hits: Schema.Array(ProjectImportSessionHit),
  /** Accounts that could not be searched; the hits come from the others. */
  failedSources: Schema.Array(
    Schema.Struct({
      provider: ProjectImportProvider,
      providerInstanceId: ProviderInstanceId,
      accountLabel: Schema.optional(Schema.String),
      error: Schema.String,
    }),
  ),
});
export type FindProjectImportSessionsResult = typeof FindProjectImportSessionsResult.Type;

// One item per request gives progress and cancellation between durable imports.
// A null thread key links an empty project without creating any conversation.
export const ImportProjectInput = Schema.Struct({
  /** Follow the source transcript instead of forking its native session. */
  sync: Schema.optional(Schema.Boolean),
  projectKey: TrimmedNonEmptyString,
  threadKey: Schema.NullOr(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  spaceId: Schema.optional(Schema.NullOr(SpaceId)),
  /**
   * The conversation behind `threadKey`. Send it with every thread import: a
   * server whose catalog expired or restarted re-resolves this one
   * conversation instead of asking for a refresh.
   */
  session: Schema.optional(ProjectImportSessionRef),
  /**
   * Explicit destination for a single conversation. Accepted only when the
   * project's folder contains the conversation's working directory, or equals
   * the relinked `workspaceRoot`.
   */
  projectId: Schema.optional(ProjectId),
  /**
   * The account the copy continues with; omit for the account it was found in.
   * Must be one of the conversation's `destinations`. A retry of an interrupted
   * import keeps the account its first attempt chose.
   */
  destinationProviderInstanceId: Schema.optional(ProviderInstanceId),
});
export type ImportProjectInput = typeof ImportProjectInput.Type;

export const ImportProjectResult = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.NullOr(ThreadId),
  status: Schema.Literals(["imported", "already-present", "project-linked"]),
});
export type ImportProjectResult = typeof ImportProjectResult.Type;

export const LoadProjectImportHistoryInput = Schema.Struct({
  threadId: ThreadId,
  /** Omit to inspect availability; echo the returned cursor to load one older page. */
  cursor: Schema.optional(TrimmedNonEmptyString),
});
export type LoadProjectImportHistoryInput = typeof LoadProjectImportHistoryInput.Type;

export const LoadProjectImportHistoryResult = Schema.Struct({
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
  messages: Schema.Array(
    Schema.Struct({
      messageId: MessageId,
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
      createdAt: IsoDateTime,
      updatedAt: IsoDateTime,
    }),
  ),
});
export type LoadProjectImportHistoryResult = typeof LoadProjectImportHistoryResult.Type;
