import {
  SECRET_REQUEST_LABEL_MAX_LENGTH,
  SECRET_REQUEST_REASON_MAX_LENGTH,
  SECRET_REQUEST_TOOL_NAME,
  SECRET_REQUESTED_ACTIVITY_KIND,
  SECRET_RESOLVED_ACTIVITY_KIND,
  type SecretRequestedActivityPayload,
  type SecretRequestStatus,
  type SecretResolvedActivityPayload,
} from "@synara/contracts";
import { decodeOutboundJson, outboundHttp } from "@synara/shared/outboundHttp";
import { Effect } from "effect";

import { SecretRequestError, type SecretRequestGate } from "../secrets/SecretRequestGate.ts";
import {
  readCheckTarget,
  SecretChecks,
  secretDeliveryGuidance,
  secretDeliveryProperties,
} from "./secretChecks.ts";
import { mcpToolResultError, mcpToolResultJson } from "./protocol.ts";
import {
  ToolInputError,
  readNumberArg,
  readStringArg,
  readVerbatimStringArg,
} from "./toolInput.ts";
import type { ToolEntry } from "./toolRuntime.ts";

export const SECRET_REQUEST_DEFAULT_TIMEOUT_MS = 10 * 60_000;
const SECRET_REQUEST_MIN_TIMEOUT_MS = 10_000;
const SECRET_REQUEST_MAX_TIMEOUT_MS = 60 * 60_000;
const GITHUB_API_ORIGIN = "https://api.github.com";

const DESCRIPTION =
  "Request a secret in a private card. Use timeoutMs to limit how long the card waits for an answer. " +
  "For a private GitHub issue, pass owner, repo and issueNumber. The host uses the token only to read that issue via the GitHub API and returns issue metadata. " +
  secretDeliveryGuidance;

const STATUS_NOTES = {
  declined:
    "The user declined. Don't ask for it in chat or another way; say what's blocked and go on without it.",
  cancelled: "The request closed before an answer. Ask again only if the secret is still needed.",
  timed_out: "No answer in time. Don't ask in chat; ask again only if it is still needed.",
} as const;

function readCardText(args: Record<string, unknown>, name: string, max: number) {
  const value = readVerbatimStringArg(args, name);
  if (value === undefined || value.length > max || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)) {
    throw new ToolInputError(
      `Expected "${name}" to be plain text of 1 to ${max} characters on one line.`,
    );
  }
  return value.trim();
}

function readSecretRequestArgs(args: Record<string, unknown>) {
  const isCard = Object.hasOwn(args, "label") || Object.hasOwn(args, "reason");
  const allowed = isCard
    ? ["label", "reason", "timeoutMs", "delivery", "target"]
    : ["owner", "repo", "issueNumber", "timeoutMs"];
  if (Object.keys(args).some((key) => !allowed.includes(key))) {
    throw new ToolInputError(
      "Provide only label and reason or owner, repo and issueNumber, with optional timeoutMs.",
    );
  }
  const requestedTimeout = readNumberArg(args, "timeoutMs");
  if (isCard && Object.hasOwn(args, "timeoutMs") && !Number.isSafeInteger(requestedTimeout)) {
    throw new ToolInputError('Argument "timeoutMs" must be an integer.');
  }
  const timeoutMs = Math.min(
    SECRET_REQUEST_MAX_TIMEOUT_MS,
    Math.max(
      SECRET_REQUEST_MIN_TIMEOUT_MS,
      Math.round(requestedTimeout ?? SECRET_REQUEST_DEFAULT_TIMEOUT_MS),
    ),
  );
  if (isCard) {
    const target = readCheckTarget(args);
    return {
      timeoutMs,
      card: {
        label: readCardText(args, "label", SECRET_REQUEST_LABEL_MAX_LENGTH),
        reason: readCardText(args, "reason", SECRET_REQUEST_REASON_MAX_LENGTH),
        ...(target
          ? { target, delivery: "secretRef" as const }
          : { delivery: "temporary_file" as const }),
      },
    };
  }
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
  return {
    timeoutMs,
    location: { owner, repo, issueNumber },
    card: {
      label: `GitHub token for ${owner}/${repo} #${issueNumber}`,
      reason: `Allow one read of ${owner}/${repo} issue #${issueNumber} on api.github.com.`,
      url: `https://github.com/${owner}/${repo}/issues/${issueNumber}`,
      placeholder: "GitHub personal access token",
    },
  };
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
  readonly gate: Pick<SecretRequestGate, "request" | "requestFile" | "requestReference">;
  readonly checks?: SecretChecks;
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
  const checks = input.checks ?? new SecretChecks();
  const requestSecret: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: SECRET_REQUEST_TOOL_NAME,
      description: DESCRIPTION,
      inputSchema: {
        type: "object",
        properties: {
          ...secretDeliveryProperties,
          label: {
            type: "string",
            minLength: 1,
            maxLength: SECRET_REQUEST_LABEL_MAX_LENGTH,
            description: "Name of the requested secret, such as Stripe API key.",
          },
          reason: {
            type: "string",
            minLength: 1,
            maxLength: SECRET_REQUEST_REASON_MAX_LENGTH,
            description: "Explain why the secret is needed and where it will be used.",
          },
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
        additionalProperties: false,
      },
      annotations: {
        title: "Request a secret",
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
        if (Object.hasOwn(args, "secretRef")) return yield* checks.run(args, context);
        const { card, location, timeoutMs } = yield* Effect.try({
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
        const outcome = yield* Effect.tryPromise({
          try: async (signal) => {
            const common = {
              threadId,
              turnId,
              assertActive: () => Effect.runPromise(context.assertCallerTurnActive()),
              timeoutMs,
              signal,
              publish: (requestId: string) =>
                Effect.runPromise(
                  input.appendActivity({
                    threadId,
                    turnId,
                    requestId,
                    kind: SECRET_REQUESTED_ACTIVITY_KIND,
                    summary: `Asking for a secret: ${card.label}`,
                    payload: { requestId, ...card },
                  }),
                ),
              onSettled: (requestId: string, status: SecretRequestStatus) =>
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
            };
            if (location) {
              return input.gate.request({
                ...common,
                useSecret: (token, operationSignal) =>
                  readGitHubIssue(location, token, operationSignal),
              });
            }
            if ("target" in card && card.target) {
              const target = card.target;
              return input.gate.requestReference({
                ...common,
                authorize: (value) => checks.authorize(context, target, value),
                discard: (id) => checks.discard(id),
              });
            }
            return input.gate.requestFile(common);
          },
          catch: (cause) => cause,
        });
        if (outcome.status === "saved") {
          if ("secretRef" in outcome) return mcpToolResultJson(outcome);
          return mcpToolResultJson(
            "path" in outcome
              ? { status: "fulfilled", path: outcome.path }
              : { status: "saved", issue: outcome.issue },
          );
        }
        return mcpToolResultJson({ status: outcome.status, note: STATUS_NOTES[outcome.status] });
      }).pipe(
        Effect.catch((error) => {
          const message =
            error instanceof ToolInputError || error instanceof SecretRequestError
              ? error.message
              : "Unable to request a secret.";
          return Effect.succeed(mcpToolResultError(message));
        }),
      ),
  };

  return [requestSecret];
}
