// FILE: skillsReactQuery.ts
// Purpose: The one react-query definition of the cross-provider skill inventory plus
//   plain async helpers for the read/write/create/delete/import operations, so
//   every mutation path refreshes the same inventory after it lands.
// Layer: Web data access
// Exports: skillsQueryKeys, skillsInventoryQueryOptions, skillContentQueryOptions,
//   invalidateSkillsQueries, skillTargetFor, skillMutationErrorMessage, writeSkill,
//   createSkill, deleteSkill, importSkill, and the contract input/result types.

import { SkillNamePattern } from "@synara/contracts";
import type {
  ProviderKind,
  SkillCreateInput,
  SkillCreateResult,
  SkillRestoreInput,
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
import { sanitizeUserFacingErrorMessage } from "@synara/shared/errorMessages";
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
  trash: (cwd: string | null) => ["skills", "trash", cwd] as const,
  inventoryAll: ["skills", "inventory"] as const,
  inventory: (cwd: string | null, provider?: string | null, instanceId?: string | null) =>
    ["skills", "inventory", cwd, provider ?? null, instanceId ?? null] as const,
  // One key for a SKILL.md body, under the prefix invalidateSkillsQueries refreshes.
  // cwd is part of the key because the same path resolves differently per workspace.
  contentAll: ["skills", "content"] as const,
  content: (cwd: string | null, path: string | null) => ["skills", "content", cwd, path] as const,
};

/** The one definition of a SKILL.md body query; the detail sheet and editor share it. */
export function skillContentQueryOptions(input: {
  cwd?: string | null;
  path: string | null;
  enabled?: boolean;
}) {
  const cwd = input.cwd ?? null;
  const path = input.path;
  return queryOptions({
    queryKey: skillsQueryKeys.content(cwd, path),
    queryFn: async (): Promise<SkillReadResult | null> => {
      if (path === null) return null;
      return ensureNativeApi().skills.read({ path, ...(cwd ? { cwd } : {}) });
    },
    enabled: (input.enabled ?? true) && path !== null,
  });
}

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
  const prefixes = [
    skillsQueryKeys.inventoryAll,
    skillsQueryKeys.contentAll,
    LEGACY_SKILL_LIST_QUERY_KEY,
    LEGACY_SKILL_CATALOG_QUERY_KEY,
  ];
  // Invalidation alone can reuse an initial request that predates the mutation.
  await Promise.all(prefixes.map((queryKey) => queryClient.cancelQueries({ queryKey })));
  await Promise.all(prefixes.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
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

/**
 * The folder name a copy or import may create. The manager enforces the contract's
 * `SkillNamePattern` on the folder it writes, and a plugin skill is invoked as
 * `document-skills:pdf` — the plugin segment is a grouping label for invocation, not
 * part of the folder name. Returns "" when nothing usable is left, so a caller can
 * ask for a name instead of handing the manager one it must refuse.
 */
export function portableSkillFolderName(invocationName: string): string {
  const leaf = invocationName.split(":").at(-1) ?? invocationName;
  const normalized = leaf
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return SkillNamePattern.test(normalized) ? normalized : "";
}

/** The prefill for "import this folder": its basename, made to pass the same rule. */
export function importSkillFolderName(sourcePath: string): string {
  const segments = sourcePath.split(/[\\/]+/u).filter(Boolean);
  return portableSkillFolderName(segments.at(-1) ?? "");
}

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

const SKILL_ERROR_FALLBACK = "The skill change did not complete.";

// Host codes arrive namespaced ("SKILL_CONFLICT"), so every entry is a suffix.
const SKILL_ERROR_CODE_MESSAGES: ReadonlyArray<readonly [string, string]> = [
  ["CONFLICT", "This skill changed on disk. Reload it and try again."],
  ["FORBIDDEN", "You do not have permission to change this skill."],
  ["PERMISSION_DENIED", "You do not have permission to change this skill."],
  ["NOT_FOUND", "That skill no longer exists."],
  ["MISSING", "That skill no longer exists."],
  ["TOO_LARGE", "That skill file is too large to load."],
  ["TOO_BIG", "That skill file is too large to load."],
  ["INVALID", "That skill file is not valid."],
];

// An older host can answer with only a message, so the wording is matched too.
const SKILL_ERROR_MESSAGE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\bconflict\b|changed on disk|already exists/iu,
    "This skill changed on disk. Reload it and try again.",
  ],
  [
    /forbidden|permission|denied|read-only|not writable/iu,
    "You do not have permission to change this skill.",
  ],
  [/not found|no such file|does not exist|missing/iu, "That skill no longer exists."],
  [
    /too large|too big|maximum size|exceeds (?:the )?size/iu,
    "That skill file is too large to load.",
  ],
  [/invalid|not valid|malformed|frontmatter|parse/iu, "That skill file is not valid."],
];

// Absolute paths can appear in server messages. Strip anything that looks like a
// path (POSIX, Windows drive, home-relative) before showing the text to the user.
const PATH_LIKE_PATTERN = /(?:[A-Za-z]:)?[\\/][^\s"'`]*|~[\\/][^\s"'`]*/gu;
const MAX_FALLBACK_LENGTH = 160;

/**
 * Short user-facing text for a failed skill operation. The skill-specific codes
 * and wording live here; first-line/stack cleanup and the empty-message fallback
 * come from the shared helper, so this never shows a server path or a stack frame.
 */
export function skillMutationErrorMessage(error: unknown): string {
  const code = readErrorCode(error);
  const byCode = code
    ? SKILL_ERROR_CODE_MESSAGES.find(([suffix]) => code.endsWith(suffix))?.[1]
    : undefined;
  if (byCode) return byCode;

  const message = readErrorMessage(error);
  const byMessage = SKILL_ERROR_MESSAGE_PATTERNS.find(([pattern]) => pattern.test(message))?.[1];
  if (byMessage) return byMessage;

  const withoutPaths = message.replace(PATH_LIKE_PATTERN, " ").replace(/\s+/gu, " ").trim();
  const safe = sanitizeUserFacingErrorMessage(withoutPaths, SKILL_ERROR_FALLBACK);
  return safe.length > MAX_FALLBACK_LENGTH
    ? `${safe.slice(0, MAX_FALLBACK_LENGTH - 1).trimEnd()}\u2026`
    : safe;
}

// Every helper below is a plain async function, not a hook: the skill UI owns its
// own pending/error state, and the panel's dialogs can await a single call.
// A successful write refreshes the inventory and every cached SKILL.md body.

function skillMutation<TInput, TResult>(
  call: (input: TInput) => Promise<TResult>,
): (queryClient: QueryClient, input: TInput) => Promise<TResult> {
  return async (queryClient, input) => {
    const result = await call(input);
    await invalidateSkillsQueries(queryClient);
    return result;
  };
}

export const writeSkill = skillMutation((input: SkillWriteInput) =>
  ensureNativeApi().skills.write(input),
);
export const createSkill = skillMutation((input: SkillCreateInput) =>
  ensureNativeApi().skills.create(input),
);
export const restoreSkill = skillMutation((input: SkillRestoreInput) =>
  ensureNativeApi().skills.restore(input),
);
export const deleteSkill = skillMutation((input: SkillDeleteInput) =>
  ensureNativeApi().skills.delete(input),
);
export const importSkill = skillMutation((input: SkillImportInput) =>
  ensureNativeApi().skills.import(input),
);

export type {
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
