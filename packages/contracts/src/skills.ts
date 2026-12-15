// FILE: skills.ts
// Purpose: Contracts for the cross-provider skill manager: inventory, diagnostics,
//          and safe read/write/create/delete/copy/import operations.
// Layer: Shared contracts

import { Schema } from "effect";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas";
import { ProviderKind } from "./orchestration";
import { ProviderInstanceId } from "./providerInstance";

export const SKILL_FILE_MAX_BYTES = 1_000_000;
export const SKILL_IMPORT_MAX_FILES = 2_000;
export const SKILL_IMPORT_MAX_BYTES = 32 * 1024 * 1024;
export const SKILL_IMPORT_MAX_DEPTH = 16;
export const SKILL_INLINE_MAX_BYTES = 24_000;

const SkillPath = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
const SkillAbsolutePath = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));
export const SKILL_NAME_MAX_LENGTH = 256;
const SkillName = TrimmedNonEmptyString.check(Schema.isMaxLength(SKILL_NAME_MAX_LENGTH));
const SkillDescription = Schema.String.check(Schema.isMaxLength(4_096));
const SkillVersion = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

export const SkillScope = Schema.Literals(["global", "project"]);
export type SkillScope = typeof SkillScope.Type;

export const SkillRootOrigin = Schema.Literals([
  "synara",
  "codex",
  "claude",
  "cursor",
  "grok",
  "factory",
  "opencode",
  "pi",
  "devin",
  "omp",
  "agents",
  "claudePlugin",
  "project",
]);
export type SkillRootOrigin = typeof SkillRootOrigin.Type;

export const SkillRootState = Schema.Literals([
  "present",
  "missing",
  "not-directory",
  "unreadable",
]);
export type SkillRootState = typeof SkillRootState.Type;

export const SkillLinkState = Schema.Literals(["real", "symlink", "broken"]);
export type SkillLinkState = typeof SkillLinkState.Type;

export const SkillIssueSeverity = Schema.Literals(["info", "warning", "error"]);
export type SkillIssueSeverity = typeof SkillIssueSeverity.Type;

export const SkillIssueCode = Schema.Literals([
  "root-missing",
  "root-not-directory",
  "root-unreadable",
  "broken-symlink",
  "missing-skill-md",
  "unrecognized-folder",
  "missing-frontmatter",
  "missing-name",
  "missing-description",
  "oversized-skill",
  "stale-disabled",
]);
export type SkillIssueCode = typeof SkillIssueCode.Type;

export const SkillIssue = Schema.Struct({
  code: SkillIssueCode,
  severity: SkillIssueSeverity,
  message: TrimmedNonEmptyString,
  path: Schema.optional(SkillAbsolutePath),
  rootId: Schema.optional(TrimmedNonEmptyString),
  skillName: Schema.optional(SkillName),
});
export type SkillIssue = typeof SkillIssue.Type;

export const SkillRootStatus = Schema.Struct({
  id: TrimmedNonEmptyString,
  origin: SkillRootOrigin,
  scope: SkillScope,
  path: SkillAbsolutePath,
  state: SkillRootState,
  writable: Schema.Boolean,
  skillCount: NonNegativeInt,
  issues: Schema.Array(SkillIssue).pipe(Schema.withDecodingDefault(() => [])),
});
export type SkillRootStatus = typeof SkillRootStatus.Type;

export const SkillCopy = Schema.Struct({
  readable: Schema.optional(Schema.Boolean),
  id: TrimmedNonEmptyString,
  rootId: TrimmedNonEmptyString,
  name: SkillName,
  displayName: Schema.optional(TrimmedNonEmptyString),
  description: Schema.optional(SkillDescription),
  shortDescription: Schema.optional(TrimmedNonEmptyString),
  path: SkillAbsolutePath,
  directory: SkillAbsolutePath,
  realPath: Schema.optional(SkillAbsolutePath),
  link: SkillLinkState,
  scope: SkillScope,
  origin: SkillRootOrigin,
  provider: Schema.optional(ProviderKind),
  providerInstanceId: Schema.optional(ProviderInstanceId),
  enabled: Schema.Boolean,
  visible: Schema.Boolean,
  writable: Schema.Boolean,
  active: Schema.Boolean,
  shadowedBy: Schema.optional(SkillAbsolutePath),
  version: Schema.optional(SkillVersion),
  sizeBytes: NonNegativeInt,
  modifiedAt: Schema.optional(IsoDateTime),
  issues: Schema.Array(SkillIssue).pipe(Schema.withDecodingDefault(() => [])),
});
export type SkillCopy = typeof SkillCopy.Type;

export const SkillEntry = Schema.Struct({
  key: TrimmedNonEmptyString,
  name: SkillName,
  displayName: Schema.optional(TrimmedNonEmptyString),
  description: Schema.optional(SkillDescription),
  disabled: Schema.Boolean,
  activeCopyId: Schema.optional(TrimmedNonEmptyString),
  copies: Schema.Array(SkillCopy),
  issues: Schema.Array(SkillIssue).pipe(Schema.withDecodingDefault(() => [])),
});
export type SkillEntry = typeof SkillEntry.Type;

export const SkillInventoryInput = Schema.Struct({
  cwd: Schema.optional(SkillAbsolutePath),
  provider: Schema.optional(ProviderKind),
  instanceId: Schema.optional(ProviderInstanceId),
});
export type SkillInventoryInput = typeof SkillInventoryInput.Type;

export const SkillDisabledNames = Schema.Struct({
  global: Schema.Array(Schema.String.check(Schema.isMaxLength(SKILL_NAME_MAX_LENGTH))).pipe(
    Schema.withDecodingDefault(() => []),
  ),
  project: Schema.Array(Schema.String.check(Schema.isMaxLength(SKILL_NAME_MAX_LENGTH))).pipe(
    Schema.withDecodingDefault(() => []),
  ),
});
export type SkillDisabledNames = typeof SkillDisabledNames.Type;

export const SkillInventoryResult = Schema.Struct({
  entries: Schema.Array(SkillEntry),
  roots: Schema.Array(SkillRootStatus),
  diagnostics: Schema.Array(SkillIssue).pipe(Schema.withDecodingDefault(() => [])),
  disabled: SkillDisabledNames,
  synaraSkillsDir: SkillAbsolutePath,
  projectCwd: Schema.optional(SkillAbsolutePath),
  generatedAt: IsoDateTime,
});
export type SkillInventoryResult = typeof SkillInventoryResult.Type;

export const SkillTarget = Schema.Struct({
  scope: SkillScope,
  cwd: Schema.optional(SkillAbsolutePath),
  relativePath: SkillPath,
});
export type SkillTarget = typeof SkillTarget.Type;

export const SkillReadInput = Schema.Struct({
  instanceId: Schema.optional(ProviderInstanceId),
  // Absolute SKILL.md path from the inventory. Reads are validated against the
  // inventoried roots before the file is opened; writes and deletes use SkillTarget.
  path: SkillAbsolutePath,
  // Project folder for project-scoped copies; omitted for machine-level roots.
  cwd: Schema.optional(SkillAbsolutePath),
});
export type SkillReadInput = typeof SkillReadInput.Type;

export const SkillReadResult = Schema.Struct({
  path: SkillAbsolutePath,
  directory: SkillAbsolutePath,
  realPath: SkillAbsolutePath,
  contents: Schema.String.check(Schema.isMaxLength(SKILL_FILE_MAX_BYTES)),
  version: SkillVersion,
  link: SkillLinkState,
  writable: Schema.Boolean,
  sizeBytes: NonNegativeInt,
  modifiedAt: Schema.optional(IsoDateTime),
});
export type SkillReadResult = typeof SkillReadResult.Type;

export const SkillWriteInput = Schema.Struct({
  target: SkillTarget,
  contents: Schema.String.check(Schema.isMaxLength(SKILL_FILE_MAX_BYTES)),
  expectedVersion: Schema.optional(SkillVersion),
});
export type SkillWriteInput = typeof SkillWriteInput.Type;

export const SkillWriteResult = Schema.Struct({
  path: SkillAbsolutePath,
  directory: SkillAbsolutePath,
  version: SkillVersion,
});
export type SkillWriteResult = typeof SkillWriteResult.Type;

export const SkillCreateInput = Schema.Struct({
  target: SkillTarget,
  contents: Schema.String.check(Schema.isMaxLength(SKILL_FILE_MAX_BYTES)),
});
export type SkillCreateInput = typeof SkillCreateInput.Type;

export const SkillCreateResult = Schema.Struct({
  path: SkillAbsolutePath,
  directory: SkillAbsolutePath,
  version: SkillVersion,
});
export type SkillCreateResult = typeof SkillCreateResult.Type;

export const SkillDeleteInput = Schema.Struct({
  target: SkillTarget,
  expectedVersion: Schema.optional(SkillVersion),
});
export type SkillDeleteInput = typeof SkillDeleteInput.Type;

export const SkillDeleteResult = Schema.Struct({
  trashedPath: SkillAbsolutePath,
});
export type SkillDeleteResult = typeof SkillDeleteResult.Type;

export const SkillTrashInput = Schema.Struct({ cwd: Schema.optional(SkillAbsolutePath) });
export type SkillTrashInput = typeof SkillTrashInput.Type;
export const SkillTrashItem = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(96)),
  relativePath: SkillPath,
  deletedAt: IsoDateTime,
  version: SkillVersion,
});
export type SkillTrashItem = typeof SkillTrashItem.Type;
export const SkillTrashResult = Schema.Struct({
  items: Schema.Array(SkillTrashItem),
  unavailable: NonNegativeInt,
});
export type SkillTrashResult = typeof SkillTrashResult.Type;
export const SkillRestoreInput = Schema.Struct({ target: SkillTarget, item: SkillTrashItem });
export type SkillRestoreInput = typeof SkillRestoreInput.Type;

export const SkillImportInput = Schema.Struct({
  standalone: Schema.optional(Schema.Boolean),
  sourcePath: SkillAbsolutePath,
  target: SkillTarget,
  overwrite: Schema.optional(Schema.Boolean),
});
export type SkillImportInput = typeof SkillImportInput.Type;

export const SkillImportResult = Schema.Struct({
  path: SkillAbsolutePath,
  directory: SkillAbsolutePath,
  warnings: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(() => [])),
});
export type SkillImportResult = typeof SkillImportResult.Type;

export const SkillNamePattern = /^[a-z0-9][a-z0-9-]*$/u;

// A chat proposal contains editable text only. The chat's project determines the destination.
export const SkillProposal = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64), Schema.isPattern(SkillNamePattern)),
  description: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
  instructions: TrimmedNonEmptyString.check(Schema.isMaxLength(SKILL_INLINE_MAX_BYTES)),
});
export type SkillProposal = typeof SkillProposal.Type;
