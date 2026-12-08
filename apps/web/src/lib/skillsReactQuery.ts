// FILE: skillsReactQuery.ts
// Purpose: The one react-query definition of the cross-provider skill inventory plus
//   plain async helpers for the read/write/create/delete/copy/import operations, so
//   every mutation path refreshes the same inventory after it lands.
// Layer: Web data access
// Exports: skillsQueryKeys, skillsInventoryQueryOptions, invalidateSkillsQueries,
//   skillTargetFor, skillMutationErrorMessage, readSkill, writeSkill, createSkill,
//   deleteSkill, copySkill, importSkill, and the contract input/result types.

import type {
  ProviderKind,
  SkillCopyInput,
  SkillCopyResult,
  SkillCreateInput,
  SkillCreateResult,
  SkillDeleteInput,
  SkillDeleteResult,
  SkillImportInput,
  SkillImportResult,
  SkillInventoryResult,
  SkillReadInput,
  SkillReadResult,
  SkillScope,
  SkillTarget,
  SkillWriteInput,
  SkillWriteResult,
} from "@synara/contracts";
import { queryOptions, type QueryClient } from "@tanstack/react-query";

import { ensureNativeApi } from "~/nativeApi";

// The legacy provider-discovery skill lists are prefix keys, not callable entries:
// `["provider-discovery", "skills"]` matches every per-provider skill list, and
// `["provider-discovery", "skills-catalog"]` matches the settings catalog. Exact
// element match keeps them apart ("skills" is not a prefix of "skills-catalog").
const LEGACY_SKILL_LIST_QUERY_KEY = ["provider-discovery", "skills"] as const;
const LEGACY_SKILL_CATALOG_QUERY_KEY = ["provider-discovery", "skills-catalog"] as const;

export const SKILLS_INVENTORY_STALE_TIME_MS = 15_000;

export const skillsQueryKeys = {
  all: ["skills"] as const,
  inventoryAll: ["skills", "inventory"] as const,
  inventory: (cwd: string | null, provider?: string | null, instanceId?: string | null) =>
    ["skills", "inventory", cwd, provider ?? null, instanceId ?? null] as const,
};

export function skillsInventoryQueryOptions(input: {
  cwd?: string | null;
  provider?: ProviderKind | null;
  instanceId?: string | null;
  enabled?: boolean;
}) {
  const cwd = input.cwd ?? null;
  const provider = input.provider ?? null;
  const instanceId = input.instanceId ?? null;
  return queryOptions({
    queryKey: skillsQueryKeys.inventory(cwd, provider, instanceId),
    queryFn: async (): Promise<SkillInventoryResult> => {
      const api = ensureNativeApi();
      // Optional contract fields are omitted, never sent as null: the RPC body
      // schema rejects null for an optional absolute path or provider.
      return api.skills.getInventory({
        ...(cwd ? { cwd } : {}),
        ...(provider ? { provider } : {}),
        ...(instanceId ? { instanceId } : {}),
      });
    },
    enabled: input.enabled ?? true,
    staleTime: SKILLS_INVENTORY_STALE_TIME_MS,
  });
}

/**
 * Refreshes every skill surface after a filesystem change: the cross-provider
 * inventory and the older provider-discovery lists/catalog that still feed the
 * composer `@` menu and Settings.
 */
export async function invalidateSkillsQueries(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: skillsQueryKeys.inventoryAll }),
    queryClient.invalidateQueries({ queryKey: LEGACY_SKILL_LIST_QUERY_KEY }),
    queryClient.invalidateQueries({ queryKey: LEGACY_SKILL_CATALOG_QUERY_KEY }),
  ]);
}

/**
 * Builds the contract target for a skill operation. Global targets never carry a
 * cwd: the global roots are resolved server-side, and sending a project path would
 * scope the write to the wrong root. A project target without a cwd is unusable,
 * so it fails here instead of at the RPC boundary.
 */
export function skillTargetFor(
  scope: SkillScope,
  cwd: string | null,
  relativePath: string,
): SkillTarget {
  if (scope === "global") return { scope: "global", relativePath };
  if (!cwd) throw new Error("A project skill needs an open project folder.");
  return { scope: "project", cwd, relativePath };
}

const SKILL_ERROR_MESSAGES = {
  conflict: "This skill changed on disk. Reload it and try again.",
  forbidden: "You do not have permission to change this skill.",
  notFound: "That skill no longer exists.",
  tooLarge: "That skill file is too large to load.",
  invalid: "That skill file is not valid.",
  fallback: "The skill change did not complete.",
} as const;

// Absolute paths can appear in server messages. Strip anything that looks like a
// path (POSIX, Windows drive, home-relative) before showing the text to the user.
const PATH_LIKE_PATTERN = /(?:[A-Za-z]:)?[\\/][^\s"'`]*|~[\\/][^\s"'`]*/gu;
const MAX_FALLBACK_LENGTH = 160;

function readErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code.toUpperCase() : null;
}

function readErrorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (typeof error !== "object" || error === null) return "";
  const message = (error as { readonly message?: unknown }).message;
  return typeof message === "string" ? message : "";
}

function messageMatches(message: string, pattern: RegExp): boolean {
  return pattern.test(message);
}

function sanitizedFallback(message: string): string {
  const stripped = message.replace(PATH_LIKE_PATTERN, " ").replace(/\s+/gu, " ").trim();
  if (stripped.length === 0) return SKILL_ERROR_MESSAGES.fallback;
  return stripped.length > MAX_FALLBACK_LENGTH
    ? `${stripped.slice(0, MAX_FALLBACK_LENGTH - 1).trimEnd()}\u2026`
    : stripped;
}

/**
 * Short user-facing text for a failed skill operation. Codes win over messages;
 * both forms are matched because an older host can answer with only a message.
 * Returned text never includes a server path.
 */
export function skillMutationErrorMessage(error: unknown): string {
  const code = readErrorCode(error);
  if (code) {
    if (code.endsWith("CONFLICT")) return SKILL_ERROR_MESSAGES.conflict;
    if (code.endsWith("FORBIDDEN") || code.endsWith("PERMISSION_DENIED")) {
      return SKILL_ERROR_MESSAGES.forbidden;
    }
    if (code.endsWith("NOT_FOUND") || code.endsWith("MISSING")) {
      return SKILL_ERROR_MESSAGES.notFound;
    }
    if (code.endsWith("TOO_LARGE") || code.endsWith("TOO_BIG")) {
      return SKILL_ERROR_MESSAGES.tooLarge;
    }
    if (code.endsWith("INVALID")) return SKILL_ERROR_MESSAGES.invalid;
  }

  const message = readErrorMessage(error);
  if (messageMatches(message, /\bconflict\b|changed on disk|already exists/iu)) {
    return SKILL_ERROR_MESSAGES.conflict;
  }
  if (messageMatches(message, /forbidden|permission|denied|read-only|not writable/iu)) {
    return SKILL_ERROR_MESSAGES.forbidden;
  }
  if (messageMatches(message, /not found|no such file|does not exist|missing/iu)) {
    return SKILL_ERROR_MESSAGES.notFound;
  }
  if (messageMatches(message, /too large|too big|maximum size|exceeds (?:the )?size/iu)) {
    return SKILL_ERROR_MESSAGES.tooLarge;
  }
  if (messageMatches(message, /invalid|not valid|malformed|frontmatter|parse/iu)) {
    return SKILL_ERROR_MESSAGES.invalid;
  }

  return sanitizedFallback(message);
}

// Every helper below is a plain async function, not a hook: the skill UI owns its
// own pending/error state, and the panel's dialogs can await a single call.

export async function readSkill(
  _queryClient: QueryClient,
  input: SkillReadInput,
): Promise<SkillReadResult> {
  // Reading is not a mutation: never invalidate the inventory for a preview.
  return ensureNativeApi().skills.read(input);
}

export async function writeSkill(
  queryClient: QueryClient,
  input: SkillWriteInput,
): Promise<SkillWriteResult> {
  const result = await ensureNativeApi().skills.write(input);
  await invalidateSkillsQueries(queryClient);
  return result;
}

export async function createSkill(
  queryClient: QueryClient,
  input: SkillCreateInput,
): Promise<SkillCreateResult> {
  const result = await ensureNativeApi().skills.create(input);
  await invalidateSkillsQueries(queryClient);
  return result;
}

export async function deleteSkill(
  queryClient: QueryClient,
  input: SkillDeleteInput,
): Promise<SkillDeleteResult> {
  const result = await ensureNativeApi().skills.delete(input);
  await invalidateSkillsQueries(queryClient);
  return result;
}

export async function copySkill(
  queryClient: QueryClient,
  input: SkillCopyInput,
): Promise<SkillCopyResult> {
  const result = await ensureNativeApi().skills.copy(input);
  await invalidateSkillsQueries(queryClient);
  return result;
}

export async function importSkill(
  queryClient: QueryClient,
  input: SkillImportInput,
): Promise<SkillImportResult> {
  const result = await ensureNativeApi().skills.import(input);
  await invalidateSkillsQueries(queryClient);
  return result;
}

export type {
  SkillCopyInput,
  SkillCopyResult,
  SkillCreateInput,
  SkillCreateResult,
  SkillDeleteInput,
  SkillDeleteResult,
  SkillImportInput,
  SkillImportResult,
  SkillInventoryInput,
  SkillInventoryResult,
  SkillReadInput,
  SkillReadResult,
  SkillScope,
  SkillTarget,
  SkillWriteInput,
  SkillWriteResult,
} from "@synara/contracts";
