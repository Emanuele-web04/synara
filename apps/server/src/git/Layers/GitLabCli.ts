// Runs read-only glab commands for repository issues using host-scoped saved authentication.
import type { PullRequestActor, PullRequestLabel } from "@synara/contracts";
import { gitlabProjectWebUrl, type GitLabProjectRef } from "@synara/shared/gitlabRepository";
import { Effect, Layer } from "effect";

import { runProcess } from "../../processRunner";
import { GitLabCliError } from "../Errors.ts";
import {
  GitLabCli,
  type GitLabCliShape,
  type GitLabIssueData,
  type GitLabIssueList,
} from "../Services/GitLabCli.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const AUTH_STATUS_TIMEOUT_MS = 10_000;
/** GitLab's largest page. One page is enough for a read-only browser; the UI says when more exist. */
export const GITLAB_ISSUE_LIST_LIMIT = 100;
const GITLAB_ISSUE_LIST_MAX_BYTES = 16 * 1024 * 1024;
const MAX_ERROR_LINE_LENGTH = 300;
const UNSCOPED_GLAB_ENV_KEYS = new Set([
  "API_PROTOCOL",
  "CI_JOB_TOKEN",
  "GITLAB_ACCESS_TOKEN",
  "GITLAB_API_HOST",
  "GITLAB_HOST",
  "GITLAB_REPO",
  "GITLAB_TOKEN",
  "GITLAB_URI",
  "GLAB_API_PROTOCOL",
  "GLAB_ENABLE_CI_AUTOLOGIN",
  "GL_HOST",
  "OAUTH_TOKEN",
]);

// ── Parsing untrusted `glab` JSON ────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isoDate(value: unknown): string | null {
  const text = nonEmptyString(value);
  if (!text) return null;
  const time = Date.parse(text);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** Only absolute http(s) links on the project's own host are kept, so `glab` output cannot point
 * the "Open in GitLab" button anywhere else. */
function sameHostWebUrl(value: unknown, host: string): string | null {
  const text = nonEmptyString(value);
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.host.toLowerCase() === host || url.hostname.toLowerCase() === host
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function httpsUrl(value: unknown): string | null {
  const text = nonEmptyString(value);
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function parseActor(value: unknown, host: string): PullRequestActor | null {
  const record = asRecord(value);
  const login = nonEmptyString(record?.username);
  if (!record || !login) return null;
  return {
    login,
    name: nonEmptyString(record.name),
    avatarUrl: httpsUrl(record.avatar_url),
    url: sameHostWebUrl(record.web_url, host),
  };
}

function parseLabel(value: unknown): PullRequestLabel | null {
  const name = nonEmptyString(value) ?? nonEmptyString(asRecord(value)?.name);
  if (!name) return null;
  const color = /^#?([0-9a-f]{6})$/i.exec(nonEmptyString(asRecord(value)?.color) ?? "")?.[1];
  return { name, color: color ?? null };
}

function parseList<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = parse(item);
    return parsed === null ? [] : [parsed];
  });
}

/** Normalize one GitLab API issue object from `glab ... --output json`; null when unusable. */
export function parseGlabIssue(value: unknown, project: GitLabProjectRef): GitLabIssueData | null {
  const record = asRecord(value);
  if (!record) return null;
  const number = record.iid;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) return null;
  const title = nonEmptyString(record.title);
  const createdAt = isoDate(record.created_at);
  if (!title || !createdAt) return null;
  const notes = record.user_notes_count;
  return {
    number,
    title,
    url:
      sameHostWebUrl(record.web_url, project.host) ??
      `${gitlabProjectWebUrl(project)}/-/issues/${number}`,
    author: parseActor(record.author, project.host),
    // GitLab says "opened"; "locked" issues are still open.
    state: record.state === "closed" ? "closed" : "open",
    labels: parseList(record.labels, parseLabel),
    assignees: parseList(record.assignees, (item) => parseActor(item, project.host)),
    commentCount: typeof notes === "number" && Number.isSafeInteger(notes) && notes > 0 ? notes : 0,
    createdAt,
    updatedAt: isoDate(record.updated_at) ?? createdAt,
    closedAt: isoDate(record.closed_at),
    body: typeof record.description === "string" ? record.description : "",
  };
}

function parseJson(stdout: string, operation: string, host: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch (cause) {
    throw new GitLabCliError({
      operation,
      host,
      detail: "GitLab CLI returned output Synara could not read. Update `glab` and retry.",
      reason: "other",
      cause,
    });
  }
}

export function parseGlabIssueList(stdout: string, project: GitLabProjectRef): GitLabIssueList {
  const parsed = stdout.trim().length === 0 ? [] : parseJson(stdout, "listIssues", project.host);
  if (!Array.isArray(parsed)) {
    throw new GitLabCliError({
      operation: "listIssues",
      host: project.host,
      detail: "GitLab CLI returned output Synara could not read. Update `glab` and retry.",
      reason: "other",
    });
  }
  return {
    issues: parseList(parsed, (item) => parseGlabIssue(item, project)),
    truncated: parsed.length >= GITLAB_ISSUE_LIST_LIMIT,
  };
}

// ── Errors ───────────────────────────────────────────────────────────

/** The stderr of a failed `glab` run, without the command line `runProcess` puts first. */
function failureOutput(message: string): { readonly stderr: string; readonly timedOut: boolean } {
  const exit = /(failed \(code=[^)]*\)|timed out)\.\s*([\s\S]*)$/.exec(message);
  if (!exit) return { stderr: message, timedOut: false };
  return { stderr: exit[2] ?? "", timedOut: exit[1] === "timed out" };
}

/** Short reason for the UI: the last stderr line, never the command line. */
function stderrSummary(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const line = (lines.at(-1) ?? "").replace(/^(?:glab:\s*)?(?:error:\s*)?/i, "");
  return line.length > MAX_ERROR_LINE_LENGTH
    ? `${line.slice(0, MAX_ERROR_LINE_LENGTH - 3)}...`
    : line;
}

export function normalizeGitLabCliError(
  operation: string,
  host: string,
  error: unknown,
): GitLabCliError {
  if (error instanceof GitLabCliError) return error;
  const message = error instanceof Error ? error.message : "";
  if (message.includes("Command not found: glab")) {
    return new GitLabCliError({
      operation,
      host,
      detail: "GitLab CLI (`glab`) is required to list GitLab issues. Install it, then retry.",
      reason: "not-installed",
      cause: error,
    });
  }
  // Classify on stderr only: the command line holds the project path and issue number.
  const { stderr, timedOut } = failureOutput(message);
  const lower = stderr.toLowerCase();
  if (
    lower.includes("401") ||
    lower.includes("unauthorized") ||
    lower.includes("glab auth login") ||
    lower.includes("not authenticated") ||
    lower.includes("no token") ||
    lower.includes("token is invalid") ||
    lower.includes("invalid_token")
  ) {
    return new GitLabCliError({
      operation,
      host,
      detail: `GitLab CLI is not signed in to ${host}. Run \`glab auth login --hostname ${host}\`, then retry.`,
      reason: "not-authenticated",
      cause: error,
    });
  }
  if (lower.includes("404") || lower.includes("not found")) {
    return new GitLabCliError({
      operation,
      host,
      detail: `GitLab project or issue not found on ${host}, or this account cannot see it.`,
      reason: "not-found",
      cause: error,
    });
  }
  const summary = timedOut ? "glab timed out." : stderrSummary(stderr);
  return new GitLabCliError({
    operation,
    host,
    detail: summary.length > 0 ? `GitLab CLI failed: ${summary}` : "GitLab CLI failed.",
    reason: "other",
    cause: error,
  });
}

// ── Layer ────────────────────────────────────────────────────────────

/** Select the remote's host while letting glab retrieve only its saved credentials. Adding
 * GITLAB_HOST would make inherited tokens trusted for a host taken from repository data. */
function glabProcessOptions(cwd: string, host: string, signal: AbortSignal, timeoutMs: number) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !UNSCOPED_GLAB_ENV_KEYS.has(key.toUpperCase())),
  );
  return {
    cwd,
    timeoutMs,
    signal,
    env: { ...env, GITLAB_HOST: host, NO_PROMPT: "true", NO_COLOR: "1" },
  };
}

export const makeGitLabCli = Effect.sync(() => {
  const listIssues: GitLabCliShape["listIssues"] = (input) =>
    Effect.tryPromise({
      try: async (signal) => {
        const args = [
          "issue",
          "list",
          "--repo",
          gitlabProjectWebUrl(input.project),
          "--output",
          "json",
          "--per-page",
          String(GITLAB_ISSUE_LIST_LIMIT),
          "--order",
          input.sort === "created" ? "created_at" : "updated_at",
          "--sort",
          "desc",
          ...(input.state === "closed" ? ["--closed"] : []),
        ];
        const result = await runProcess("glab", args, {
          ...glabProcessOptions(input.cwd, input.project.host, signal, DEFAULT_TIMEOUT_MS),
          maxBufferBytes: GITLAB_ISSUE_LIST_MAX_BYTES,
        });
        return parseGlabIssueList(result.stdout, input.project);
      },
      catch: (error) => normalizeGitLabCliError("listIssues", input.project.host, error),
    });

  const getIssue: GitLabCliShape["getIssue"] = (input) =>
    Effect.tryPromise({
      try: async (signal) => {
        const args = [
          "issue",
          "view",
          String(input.number),
          "--repo",
          gitlabProjectWebUrl(input.project),
          "--output",
          "json",
        ];
        const result = await runProcess(
          "glab",
          args,
          glabProcessOptions(input.cwd, input.project.host, signal, DEFAULT_TIMEOUT_MS),
        );
        const issue = parseGlabIssue(
          parseJson(result.stdout, "getIssue", input.project.host),
          input.project,
        );
        if (!issue || issue.number !== input.number) {
          throw new GitLabCliError({
            operation: "getIssue",
            host: input.project.host,
            detail: `GitLab issue #${input.number} could not be read.`,
            reason: "not-found",
          });
        }
        return issue;
      },
      catch: (error) => normalizeGitLabCliError("getIssue", input.project.host, error),
    });

  const isAuthenticatedHost: GitLabCliShape["isAuthenticatedHost"] = (input) =>
    Effect.tryPromise({
      try: async (signal) => {
        const result = await runProcess("glab", ["auth", "status", "--hostname", input.host], {
          ...glabProcessOptions(input.cwd, input.host, signal, AUTH_STATUS_TIMEOUT_MS),
          allowNonZeroExit: true,
        });
        return result.code === 0 && !result.timedOut;
      },
      catch: () => false,
    }).pipe(Effect.catch(() => Effect.succeed(false)));

  return { listIssues, getIssue, isAuthenticatedHost } satisfies GitLabCliShape;
});

export const GitLabCliLive = Layer.effect(GitLabCli, makeGitLabCli);
