// FILE: secretTools.ts
// Purpose: Read a GitHub issue with a private, one-use token supplied by the user.
// Layer: Agent Gateway tool (provider-neutral; every provider with the thread-scoped gateway)
// Exports: makeAgentGatewaySecretTools

import {
  SECRET_REQUEST_TOOL_NAME,
  SECRET_REQUESTED_ACTIVITY_KIND,
  SECRET_RESOLVED_ACTIVITY_KIND,
  type SecretRequestedActivityPayload,
  type SecretResolvedActivityPayload,
} from "@synara/contracts";
import { decodeOutboundJson, outboundHttp } from "@synara/shared/outboundHttp";
import { Effect } from "effect";

import type { SecretRequestGate } from "../secrets/SecretRequestGate.ts";
import { mcpToolResultError, mcpToolResultJson } from "./protocol.ts";
import { ToolInputError, errorText, readNumberArg, readStringArg } from "./toolInput.ts";
import type { ToolEntry } from "./toolRuntime.ts";

export const SECRET_REQUEST_DEFAULT_TIMEOUT_MS = 10 * 60_000;
const SECRET_REQUEST_MIN_TIMEOUT_MS = 10_000;
const SECRET_REQUEST_MAX_TIMEOUT_MS = 60 * 60_000;
const GITHUB_API_ORIGIN = "https://api.github.com";

const DESCRIPTION =
  "Read a GitHub issue with a one-time token entered by the user in a private card. " +
  "The host calls only the GitHub API and returns issue metadata. Never ask for a token in chat.";

const STATUS_NOTES = {
  declined:
    "The user declined. Don't ask for it in chat or another way; say what's blocked and go on without it.",
  cancelled: "The request closed before an answer. Ask again only if the secret is still needed.",
  timed_out: "No answer in time. Don't ask in chat; ask again only if it is still needed.",
} as const;

function readSecretRequestArgs(args: Record<string, unknown>) {
  const owner = readStringArg(args, "owner", { required: true })!;
  const repo = readStringArg(args, "repo", { required: true })!;
  const issueNumber = readNumberArg(args, "issueNumber");
  if (!/^[a-z\d][a-z\d-]{0,38}$/i.test(owner)) {
    throw new ToolInputError("Expected a GitHub owner name.");
  }
  if (!/^[a-z\d_.-]{1,100}$/i.test(repo) || repo === "." || repo === "..") {
    throw new ToolInputError("Expected a GitHub repository name.");
  }
  if (issueNumber === undefined || !Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
    throw new ToolInputError("Expected a positive GitHub issue number.");
  }
  const requestedTimeout = readNumberArg(args, "timeoutMs");
  const timeoutMs = Math.min(
    SECRET_REQUEST_MAX_TIMEOUT_MS,
    Math.max(
      SECRET_REQUEST_MIN_TIMEOUT_MS,
      Math.round(requestedTimeout ?? SECRET_REQUEST_DEFAULT_TIMEOUT_MS),
    ),
  );
  return { owner, repo, issueNumber, timeoutMs };
}

async function readGitHubIssue(
  location: { readonly owner: string; readonly repo: string; readonly issueNumber: number },
  secret: string,
  signal: AbortSignal,
) {
  const { owner, repo, issueNumber } = location;
  const path = `/${owner}/${repo}/issues/${issueNumber}`;
  const tokenMatch = /^(?:github_pat_[A-Za-z0-9_]+|ghp_[A-Za-z0-9]+)$/.exec(secret);
  if (tokenMatch?.[0] !== secret) {
    throw new ToolInputError("Expected a GitHub personal access token.");
  }
  const response = await outboundHttp.request({
    policy: {
      service: "github-private-issue",
      allowedOrigins: [GITHUB_API_ORIGIN],
      timeoutMs: 10_000,
      maxRequestBytes: 16 * 1024,
      maxResponseBytes: 512 * 1024,
      maxRedirects: 0,
      maxConcurrent: 2,
      maxQueued: 4,
      requirePublicAddress: true,
    },
    url: `${GITHUB_API_ORIGIN}/repos${path}`,
    method: "GET",
    headers: {
      Authorization: `Bearer ${secret}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "Synara",
    },
    signal,
  });
  if (response.status !== 200) throw new ToolInputError("GitHub issue lookup failed.");
  const issue = decodeOutboundJson(response, { maxDepth: 20, maxNodes: 10_000 });
  if (!issue || typeof issue !== "object") throw new ToolInputError("Invalid GitHub issue.");
  const { number, title, state, pull_request } = issue as Record<string, unknown>;
  if (
    number !== issueNumber ||
    typeof title !== "string" ||
    (state !== "open" && state !== "closed") ||
    pull_request !== undefined
  ) {
    throw new ToolInputError("Invalid GitHub issue.");
  }
  return {
    number,
    title: title.includes(secret) ? "[redacted]" : title,
    state,
    url: `https://github.com${path}`,
  } as const;
}

export interface AgentGatewaySecretToolsInput {
  readonly gate: Pick<SecretRequestGate, "request">;
  readonly appendActivity: (input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly requestId: string;
    readonly kind: typeof SECRET_REQUESTED_ACTIVITY_KIND | typeof SECRET_RESOLVED_ACTIVITY_KIND;
    readonly summary: string;
    readonly payload: SecretRequestedActivityPayload | SecretResolvedActivityPayload;
  }) => Effect.Effect<void, unknown>;
}

export function makeAgentGatewaySecretTools(
  input: AgentGatewaySecretToolsInput,
): ReadonlyArray<ToolEntry> {
  const requestSecret: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: SECRET_REQUEST_TOOL_NAME,
      description: DESCRIPTION,
      inputSchema: {
        type: "object",
        properties: {
          owner: { type: "string", description: "GitHub repository owner." },
          repo: { type: "string", description: "GitHub repository name." },
          issueNumber: { type: "integer", minimum: 1, description: "GitHub issue number." },
          timeoutMs: {
            type: "integer",
            minimum: SECRET_REQUEST_MIN_TIMEOUT_MS,
            maximum: SECRET_REQUEST_MAX_TIMEOUT_MS,
            description: `How long to wait for an answer. Defaults to ${SECRET_REQUEST_DEFAULT_TIMEOUT_MS / 60_000} minutes.`,
          },
        },
        required: ["owner", "repo", "issueNumber"],
        additionalProperties: false,
      },
      annotations: {
        title: "Read a GitHub issue with a one-time token",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      // Claude defers MCP tools behind ToolSearch; agents that never load this one ask in chat.
      _meta: { "anthropic/alwaysLoad": true },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const { owner, repo, issueNumber, timeoutMs } = yield* Effect.try({
          try: () => readSecretRequestArgs(args),
          catch: (cause) => cause,
        });
        const turnId = context.callerTurnId;
        if (turnId === null) {
          return yield* Effect.fail(
            new ToolInputError("Secrets can only be requested during an active turn."),
          );
        }
        const threadId = context.callerThreadId;
        const label = `GitHub token for ${owner}/${repo} #${issueNumber}`;
        const url = `https://github.com/${owner}/${repo}/issues/${issueNumber}`;
        const reason = `Allow one read of ${owner}/${repo} issue #${issueNumber} on api.github.com.`;
        const outcome = yield* Effect.tryPromise({
          try: (signal) =>
            input.gate.request({
              threadId,
              useSecret: (token, operationSignal) =>
                readGitHubIssue({ owner, repo, issueNumber }, token, operationSignal),
              timeoutMs,
              onApprovalWait: context.onApprovalWait,
              signal,
              publish: (requestId) =>
                Effect.runPromise(
                  input.appendActivity({
                    threadId,
                    turnId,
                    requestId,
                    kind: SECRET_REQUESTED_ACTIVITY_KIND,
                    summary: `Asking for a secret: ${label}`,
                    payload: {
                      requestId,
                      label,
                      reason,
                      url,
                      placeholder: "GitHub personal access token",
                    },
                  }),
                ),
              onSettled: (requestId, status) =>
                Effect.runPromise(
                  input.appendActivity({
                    threadId,
                    turnId,
                    requestId,
                    kind: SECRET_RESOLVED_ACTIVITY_KIND,
                    summary: `Secret request ${status.replace("_", " ")}`,
                    payload: { requestId, status },
                  }),
                ),
            }),
          catch: (cause) => new ToolInputError(errorText(cause)),
        });
        if (outcome.status === "saved") {
          return mcpToolResultJson({ status: "saved", issue: outcome.issue });
        }
        return mcpToolResultJson({ status: outcome.status, note: STATUS_NOTES[outcome.status] });
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  return [requestSecret];
}
