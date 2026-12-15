// FILE: skillsReactQuery.ts
import { SkillNamePattern } from "@synara/contracts";
import type {
  ProviderKind,
  SkillCreateInput,
  SkillRestoreInput,
  SkillDeleteInput,
  SkillImportInput,
  SkillInventoryResult,
  SkillReadResult,
  SkillScope,
  SkillTarget,
  SkillWriteInput,
} from "@synara/contracts";
import { sanitizeUserFacingErrorMessage } from "@synara/shared/errorMessages";
import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ensureNativeApi } from "~/nativeApi";
import { settleAttempt } from "./settle";

// Invalidate both the per-provider lists and the settings catalog.
const LEGACY_SKILL_LIST_QUERY_KEY = ["provider-discovery", "skills"] as const;
const LEGACY_SKILL_CATALOG_QUERY_KEY = ["provider-discovery", "skills-catalog"] as const;

export const SKILLS_INVENTORY_STALE_TIME_MS = 15_000;

export const skillsQueryKeys = {
  all: ["skills"] as const,
  trash: (cwd: string | null) => ["skills", "trash", cwd] as const,
  inventory: (cwd: string | null, provider?: string | null, instanceId?: string | null) =>
    ["skills", "inventory", cwd, provider ?? null, instanceId ?? null] as const,
  // One key for a SKILL.md body, under the prefix invalidateSkillsQueries refreshes.
  // cwd is part of the key because the same path resolves differently per workspace.
  content: (cwd: string | null, path: string | null, instanceId?: string | null) =>
    ["skills", "content", cwd, path, instanceId ?? null] as const,
};

/** The one definition of a SKILL.md body query; the detail sheet and editor share it. */
export function skillContentQueryOptions(input: {
  instanceId?: string | undefined;
  cwd?: string | null;
  path: string | null;
  enabled?: boolean;
}) {
  const cwd = input.cwd ?? null;
  const path = input.path;
  return queryOptions({
    queryKey: skillsQueryKeys.content(cwd, path, input.instanceId),
    queryFn: async (): Promise<SkillReadResult | null> => {
      if (path === null) return null;
      return ensureNativeApi().skills.read({
        path,
        ...(cwd ? { cwd } : {}),
        ...(input.instanceId ? { instanceId: input.instanceId } : {}),
      });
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

export async function invalidateSkillsQueries(queryClient: QueryClient): Promise<void> {
  const prefixes = [
    skillsQueryKeys.all,
    LEGACY_SKILL_LIST_QUERY_KEY,
    LEGACY_SKILL_CATALOG_QUERY_KEY,
  ];
  // Invalidation alone can reuse an initial request that predates the mutation.
  await Promise.all(prefixes.map((queryKey) => queryClient.cancelQueries({ queryKey })));
  await Promise.all(prefixes.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

export function skillTargetFor(
  scope: SkillScope,
  cwd: string | null,
  relativePath: string,
): SkillTarget {
  if (scope === "global") return { scope: "global", relativePath };
  if (!cwd) throw new Error("A project skill needs an open project folder.");
  return { scope: "project", cwd, relativePath };
}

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
  ["CONFLICT", "This skill changed on disk. The change was not saved."],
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
  [/\bconflict\b|changed on disk/iu, "This skill changed on disk. The change was not saved."],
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

export function skillMutationErrorMessage(error: unknown): string {
  const code = readErrorCode(error);
  const message = readErrorMessage(error);
  // Existing folders and stale file versions share the host's CONFLICT code.
  if ((!code || code.endsWith("CONFLICT")) && /already exists/iu.test(message)) {
    return "That destination already exists. Choose another name or move the existing folder.";
  }
  const byCode = code
    ? SKILL_ERROR_CODE_MESSAGES.find(([suffix]) => code.endsWith(suffix))?.[1]
    : undefined;
  if (byCode) return byCode;

  const byMessage = SKILL_ERROR_MESSAGE_PATTERNS.find(([pattern]) => pattern.test(message))?.[1];
  if (byMessage) return byMessage;

  const withoutPaths = message.replace(PATH_LIKE_PATTERN, " ").replace(/\s+/gu, " ").trim();
  const safe = sanitizeUserFacingErrorMessage(withoutPaths, SKILL_ERROR_FALLBACK);
  return safe.length > MAX_FALLBACK_LENGTH
    ? `${safe.slice(0, MAX_FALLBACK_LENGTH - 1).trimEnd()}\u2026`
    : safe;
}

function skillMutation<TInput, TResult>(
  call: (input: TInput) => Promise<TResult>,
): (queryClient: QueryClient, input: TInput) => Promise<TResult> {
  return async (queryClient, input) => {
    const result = await call(input);
    await invalidateSkillsQueries(queryClient);
    return result;
  };
}

export function useSkillSubmission() {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = (task: () => Promise<void>) => {
    setSaving(true);
    setError(null);
    return settleAttempt(
      task,
      (cause) => setError(skillMutationErrorMessage(cause)),
      () => setSaving(false),
    );
  };
  return { saving, error, setError, submit };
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
