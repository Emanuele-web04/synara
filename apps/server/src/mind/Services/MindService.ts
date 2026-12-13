import type {
  MindAddInput,
  MindHistoryResult,
  MindJournalEntry,
  MindListResult,
  MindMemory,
  MindMemoryId,
  MindMemoryType,
  MindProfile,
  MindProjectSettings,
  MindProjectSettingsGetInput,
  MindRecallResult,
  MindSearchResult,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect } from "effect";

import type {
  MindInvalidTextError,
  MindMemoryNotFoundError,
  MindMemoryProtectedError,
  MindProjectCapReachedError,
  MindProjectMemoryDisabledError,
  MindSecretRejectedError,
  MindTextExistsError,
} from "../Errors.ts";
import type { MindRepositoryError } from "../../persistence/Services/MindRepository.ts";

/** Every MindService failure: distinct rejections plus the repository's SQL/decode errors. */
export type MindServiceError =
  | MindRepositoryError
  | MindInvalidTextError
  | MindSecretRejectedError
  | MindProjectCapReachedError
  | MindProjectMemoryDisabledError
  | MindMemoryNotFoundError
  | MindMemoryProtectedError
  | MindTextExistsError;

/** Journal actor shared by every mutating request (`agent:<provider>` | user). */
export type MindActor = MindJournalEntry["actor"];

export interface MindRememberRequest {
  readonly projectId: ProjectId;
  readonly text: string;
  readonly type: MindMemoryType;
  readonly actor: MindActor;
  readonly threadId: ThreadId | null;
  /**
   * Retry idempotency key. A retry with the same `(threadId, turnId, text)` replays the
   * prior durable result instead of double-bumping; null turns are never deduped.
   */
  readonly turnId: string | null;
}

export interface MindRememberResult {
  readonly memoryId: MindMemoryId;
  readonly created: boolean;
  readonly reinforced: boolean;
  /** True when the result was replayed from a durable receipt/journal row. */
  readonly replayed: boolean;
}

export interface MindRecallRequest {
  readonly projectId: ProjectId;
  /** Without a query the digest (top memories by effective weight) is returned. */
  readonly query?: string | undefined;
  /** Bounds a query recall; the result itself never exceeds the contracts' 8-item cap. */
  readonly limit?: number | undefined;
}

/**
 * Session-start context digest for one project: what an agent's provider
 * session is told about this project's memory when the session initializes.
 */
export interface MindContextDigestRequest {
  readonly projectId: ProjectId;
}

export interface MindConfirmRequest {
  readonly projectId: ProjectId;
  readonly memoryId: MindMemoryId;
  readonly actor: MindActor;
  readonly threadId: ThreadId | null;
  /** Repeat in the same turn is a durable no-op (receipt + journal replay). */
  readonly turnId: string | null;
}

export interface MindForgetRequest {
  readonly projectId: ProjectId;
  readonly memoryId: MindMemoryId;
  readonly actor: MindActor;
  readonly threadId: ThreadId | null;
  readonly turnId: string | null;
}

export interface MindForgetResult {
  readonly memoryId: MindMemoryId;
  readonly deleted: boolean;
  /** True when the memory no longer exists — forget is idempotent. */
  readonly alreadyGone: boolean;
}

export interface MindStatusRequest {
  readonly projectId: ProjectId;
}

/** Lets agents self-manage the project cap (plan 05 §6.3 `synara_memory_status`). */
export interface MindStatusResult {
  readonly count: number;
  readonly cap: number;
  readonly pinnedCount: number;
  readonly digestChars: number;
  readonly oldestIdleDays: number;
  /** The profile opt-in flag when the project has a saved profile; absent otherwise. */
  readonly profileOptedIn?: boolean | undefined;
}

export interface MindListRequest {
  /** Omitted lists one global page across all projects (the Mind view). */
  readonly projectId?: ProjectId | undefined;
}

/**
 * UI search: `projectId` scopes to one project, omitted searches every project
 * (the global Mind view). Server-side FTS — finds matches the bounded list
 * page never loaded.
 */
export interface MindSearchRequest {
  readonly projectId?: ProjectId | undefined;
  readonly query: string;
}

export interface MindSetPinnedRequest {
  readonly projectId: ProjectId;
  readonly memoryId: MindMemoryId;
  readonly pinned: boolean;
  readonly actor: MindActor;
  readonly threadId: ThreadId | null;
  readonly turnId: string | null;
}

/**
 * User affirm ("still true") from the Mind UI: no thread or turn context, so
 * no idempotency key — every affirm applies the confirm bump once. Reuses the
 * confirm path with actor user and journals op `confirm`.
 */
export interface MindAffirmRequest {
  readonly projectId: ProjectId;
  readonly memoryId: MindMemoryId;
}

/**
 * Inline edit from the Mind UI: new text plus an optional type change. The
 * edit touches the decay anchor but never the peak weight or access count.
 * `turnId` is the retry idempotency key; the UI passes null (no thread
 * context), so every save applies.
 */
export interface MindUpdateRequest {
  readonly projectId: ProjectId;
  readonly memoryId: MindMemoryId;
  readonly text: string;
  readonly type?: MindMemoryType | undefined;
  readonly actor: MindActor;
  readonly threadId: ThreadId | null;
  readonly turnId: string | null;
}

export interface MindHistoryRequest {
  readonly projectId: ProjectId;
  readonly memoryId: MindMemoryId;
}

/**
 * Profile read for one project: null when the project never saved a profile.
 * The recall digest consults this, never the memories table.
 */
export interface MindProfileGetRequest {
  readonly projectId: ProjectId | null;
}

/**
 * User-only profile write (the Mind UI): new text plus the opt-in flag.
 * Text is kept verbatim when opting out so the last text survives; opting in
 * requires trimmed 1–500 chars. Secret-shaped text is always rejected.
 */
export interface MindProfileSetRequest {
  readonly projectId: ProjectId | null;
  readonly text: string;
  readonly optedIn: boolean;
}

type MindAgentWrite<Input, Output> = <E extends Error>(
  input: Input,
  assertTurnActive: Effect.Effect<void, E>,
) => Effect.Effect<Output, MindServiceError | E>;

export interface MindServiceShape {
  /** Agent operations authorize opt-in in the transaction that accesses project memory. */
  readonly agent: Pick<MindServiceShape, "recall" | "status"> & {
    readonly remember: MindAgentWrite<MindRememberRequest, MindRememberResult>;
    readonly confirm: MindAgentWrite<MindConfirmRequest, MindMemory>;
    readonly forget: MindAgentWrite<MindForgetRequest, MindForgetResult>;
  };
  /** Owner add requires an active, enabled project and rejects duplicates without reinforcing. */
  readonly add: <E extends Error>(
    input: MindAddInput,
    projectExists: Effect.Effect<boolean, E>,
  ) => Effect.Effect<MindRememberResult, MindServiceError | E>;
  /**
   * Validates (≤ 500 chars non-empty after trim), rejects secret-shaped text,
   * then upserts on `(projectId, textHash)`: a new row starts at INITIAL_WEIGHT,
   * an existing hash reinforces at most once per turn across remember and confirm.
   * Agents cannot recreate exact text removed by the owner. Records a
   * durable receipt; retries with the same turn replay the prior result.
   */
  readonly remember: (
    input: MindRememberRequest,
  ) => Effect.Effect<MindRememberResult, MindServiceError>;
  /**
   * PURE READ: never mutates weight, access count, or the decay anchor. With a
   * query: FTS5 candidates re-ranked by rankScore. Without: the digest — top-8
   * by effective weight, ≤ 800 chars, `<`-escaped, framed by the hygiene note.
   */
  readonly recall: (input: MindRecallRequest) => Effect.Effect<MindRecallResult, MindServiceError>;
  /**
   * Session-start digest for agent context: a leading line marking the block
   * as quoted data, up to 8 memories (pinned first, then effective weight),
   * and the profile only when the owner opted in. At most 800 characters
   * including the leading line, and "" when the project has nothing to say so
   * the caller appends nothing at all. Computed per call — the caller runs it
   * for each MCP initialize, never once per gateway.
   */
  readonly contextDigest: (
    input: MindContextDigestRequest,
  ) => Effect.Effect<string, MindServiceError>;
  /**
   * Applies confirmedWeight (≤ +0.15, capped at 1.0), resets the decay anchor,
   * bumps the access count. Journals `confirm`; idempotent per (memoryId, turnId).
   */
  readonly confirm: (input: MindConfirmRequest) => Effect.Effect<MindMemory, MindServiceError>;
  /**
   * Real row delete (the FTS sync trigger keeps the index in step). Journals
   * `forget` (id only — journal rows never carry memory text). Agents cannot
   * delete pinned or owner-reviewed rows. A missing id returns `{alreadyGone: true}`.
   */
  readonly forget: (input: MindForgetRequest) => Effect.Effect<MindForgetResult, MindServiceError>;
  readonly status: (input: MindStatusRequest) => Effect.Effect<MindStatusResult, MindServiceError>;
  /**
   * Memory page for the UI, effective weights computed, weight-desc: one
   * project when `projectId` is set, otherwise one global page across all
   * projects (capped; `count` stays the true total).
   */
  readonly list: (input: MindListRequest) => Effect.Effect<MindListResult, MindServiceError>;
  /**
   * FTS search over every stored row, scoped to one project or all projects —
   * unlike the list page, matches outside the loaded cap stay discoverable.
   * Returns weight-desc memories plus the true match total.
   */
  readonly search: (input: MindSearchRequest) => Effect.Effect<MindSearchResult, MindServiceError>;
  /** Pin/unpin pass-through; journals `pin`/`unpin`. Pinned rows never decay or prune. */
  readonly setPinned: (input: MindSetPinnedRequest) => Effect.Effect<MindMemory, MindServiceError>;
  /**
   * User affirm from the UI: the confirm bump (≤ +0.15, capped at 1.0, decay
   * anchor reset, access +1) with actor user, journaled as `confirm`.
   */
  readonly affirm: (input: MindAffirmRequest) => Effect.Effect<MindMemory, MindServiceError>;
  /**
   * Inline edit: validates (≤ 500 chars non-empty after trim), rejects
   * secret-shaped text, rejects hash collisions with another row in the same
   * project, then updates text/type plus the decay anchor (peak weight and
   * access count untouched) and records hash-only revision evidence.
   * Retries with the same turn replay the prior result.
   */
  readonly update: (input: MindUpdateRequest) => Effect.Effect<MindMemory, MindServiceError>;
  /**
   * Op timeline for one memory: journal rows plus revision rows mapped as op
   * `edit`, oldest first, capped at 100. Carries who/when only — never text.
   */
  readonly history: (
    input: MindHistoryRequest,
  ) => Effect.Effect<MindHistoryResult, MindServiceError>;
  /**
   * The project's saved profile, or null when never saved. Pure read, no
   * journal touch — profiles are user context, not memory evidence.
   */
  readonly profileGet: (
    input: MindProfileGetRequest,
  ) => Effect.Effect<MindProfile | null, MindServiceError>;
  /**
   * Upserts text + opt-in flag; records hash-only revision evidence when the
   * text changes. No journal touch. Only the UI calls this — there is no
   * agent gateway tool for profiles, so agents cannot set opt-in.
   */
  readonly profileSet: (
    input: MindProfileSetRequest,
  ) => Effect.Effect<MindProfile, MindServiceError>;
  readonly projectSettingsGet: (
    input: MindProjectSettingsGetInput,
  ) => Effect.Effect<MindProjectSettings, MindServiceError>;
  readonly projectSettingsSet: (
    input: MindProjectSettings,
  ) => Effect.Effect<MindProjectSettings, MindServiceError>;
}

export class MindService extends ServiceMap.Service<MindService, MindServiceShape>()(
  "synara/mind/Services/MindService",
) {}
