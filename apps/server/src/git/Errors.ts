import { Schema } from "effect";

/**
 * GitCommandError - Git command execution failed.
 */
export class GitCommandError extends Schema.TaggedErrorClass<GitCommandError>()("GitCommandError", {
  operation: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect),
}) {
  override get message(): string {
    return `Git command failed in ${this.operation}: ${this.command} (${this.cwd}) - ${this.detail}`;
  }
}

/**
 * Environment for a Git command whose output is matched against Git's English
 * messages (see `isNotAGitRepositoryResult`). A localized Git translates those
 * lines, so the match would miss. Never use it for a command whose output is
 * shown to the user: it would force the English text on them.
 */
export const GIT_ENGLISH_MESSAGES_ENV: Readonly<Record<string, string>> = Object.freeze({
  LC_ALL: "C",
});

/**
 * True when a finished Git probe reports a plain folder: exit 128 with the
 * "not a git repository" fatal line. Every other non-zero exit (a repository
 * Git refuses to open, for example) is a probe failure, not absence. Run the
 * command with `GIT_ENGLISH_MESSAGES_ENV` so the line is not translated.
 */
export function isNotAGitRepositoryResult(result: {
  readonly code: number;
  readonly stderr: string;
}): boolean {
  return result.code === 128 && result.stderr.toLowerCase().includes("not a git repository");
}

/**
 * True when a Git command failed because its working folder does not exist.
 *
 * A structured platform error (what the process spawner reports) is decided by
 * its own reason, so a folder or command whose name contains "enoent" cannot
 * change the answer and a missing `git` binary or an unreadable folder stays a
 * failure. Only an error without one falls back to the text of `detail`, minus
 * a leading command line; the rendered `message` is never read because it
 * embeds the cwd and command.
 */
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

/**
 * GitCheckoutDirtyWorktreeError - Checkout would overwrite local files.
 */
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

/**
 * GitHubCliError - GitHub CLI execution or authentication failed.
 */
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

/**
 * GitLabCliError - GitLab CLI (`glab`) execution or authentication failed. `detail` is short and
 * safe to show: it never carries the raw command line or `glab` output beyond one stderr line.
 */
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

/**
 * TextGenerationError - Commit or PR text generation failed.
 */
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

/**
 * GitManagerError - Stacked Git workflow orchestration failed.
 */
export class GitManagerError extends Schema.TaggedErrorClass<GitManagerError>()("GitManagerError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect),
}) {
  override get message(): string {
    return `Git manager failed in ${this.operation}: ${this.detail}`;
  }
}

/**
 * GitManagerServiceError - Errors emitted by stacked Git workflow orchestration.
 */
export type GitManagerServiceError =
  | GitManagerError
  | GitCommandError
  | GitCheckoutDirtyWorktreeError
  | GitHubCliError
  | TextGenerationError;
