import { Schema } from "effect";

export class GitCommandError extends Schema.TaggedErrorClass<GitCommandError>()("GitCommandError", {
  operation: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  detail: Schema.String,
  /**
   * The sentence to show a person when git refused on purpose (a branch held by a
   * worktree, say). Fields above stay the technical record; without this the message
   * is the command dump.
   */
  userMessage: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect),
}) {
  override get message(): string {
    if (this.userMessage !== undefined && this.userMessage.length > 0) return this.userMessage;
    return `Git command failed in ${this.operation}: ${this.command} (${this.cwd}) - ${this.detail}`;
  }
}

/** Use for commands whose output is matched against Git's English messages; never where the output is shown to the user. */
export const GIT_ENGLISH_MESSAGES_ENV: Readonly<Record<string, string>> = Object.freeze({
  LC_ALL: "C",
});

export function isNotAGitRepositoryResult(result: {
  readonly code: number;
  readonly stderr: string;
}): boolean {
  return result.code === 128 && result.stderr.toLowerCase().includes("not a git repository");
}

export function isMissingGitCwdError(error: GitCommandError): boolean {
  const reason = platformErrorReason(error.cause);
  if (reason !== null) {
    return reason._tag === "NotFound" && reason.module === "FileSystem";
  }
  // A timeout detail starts with the command line, whose arguments are not a
  // signal about the folder.
  const text = error.detail.startsWith(error.command)
    ? error.detail.slice(error.command.length)
    : error.detail;
  const normalized = text.toLowerCase();
  return (
    normalized.includes("no such file or directory") ||
    normalized.includes("notfound: filesystem.access") ||
    normalized.includes("enoent") ||
    normalized.includes("not a directory")
  );
}

function platformErrorReason(
  cause: unknown,
): { readonly _tag: string; readonly module: string } | null {
  if (typeof cause !== "object" || cause === null || !("reason" in cause)) return null;
  const reason = (cause as { readonly reason?: unknown }).reason;
  if (typeof reason !== "object" || reason === null) return null;
  const { _tag, module } = reason as { readonly _tag?: unknown; readonly module?: unknown };
  return typeof _tag === "string" && typeof module === "string" ? { _tag, module } : null;
}

export class GitCheckoutDirtyWorktreeError extends Schema.TaggedErrorClass<GitCheckoutDirtyWorktreeError>()(
  "GitCheckoutDirtyWorktreeError",
  {
    branch: Schema.String,
    cwd: Schema.String,
    conflictingFiles: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    const fileList = this.conflictingFiles.map((file) => `  - ${file}`).join("\n");
    return `Uncommitted changes block checkout to ${this.branch}:\n${fileList}`;
  }
}

export class GitHubCliError extends Schema.TaggedErrorClass<GitHubCliError>()("GitHubCliError", {
  operation: Schema.String,
  detail: Schema.String,
  reason: Schema.optional(
    Schema.Literals(["not-installed", "not-authenticated", "rate-limited", "other"]),
  ),
  cause: Schema.optional(Schema.Defect),
}) {
  override get message(): string {
    return `GitHub CLI failed in ${this.operation}: ${this.detail}`;
  }
}

export class GitLabCliError extends Schema.TaggedErrorClass<GitLabCliError>()("GitLabCliError", {
  operation: Schema.String,
  host: Schema.String,
  detail: Schema.String,
  reason: Schema.Literals(["not-installed", "not-authenticated", "not-found", "other"]),
  cause: Schema.optional(Schema.Defect),
}) {
  override get message(): string {
    return this.detail;
  }
}

export class TextGenerationError extends Schema.TaggedErrorClass<TextGenerationError>()(
  "TextGenerationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    reason: Schema.optionalKey(Schema.Literal("codex-workspace-config-unverified")),
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    return `Text generation failed in ${this.operation}: ${this.detail}`;
  }
}

export class GitManagerError extends Schema.TaggedErrorClass<GitManagerError>()("GitManagerError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect),
}) {
  override get message(): string {
    return `Git manager failed in ${this.operation}: ${this.detail}`;
  }
}

export type GitManagerServiceError =
  | GitManagerError
  | GitCommandError
  | GitCheckoutDirtyWorktreeError
  | GitHubCliError
  | TextGenerationError;
