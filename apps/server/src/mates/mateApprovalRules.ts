import { MATE_RULE_COMMAND_MAX_LENGTH, MATE_RULE_PROVIDERS } from "@synara/contracts";

export interface RuleRequest {
  readonly provider: string;
  readonly requestType: string;
  readonly args: unknown;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const isSet = (value: unknown) =>
  value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0);

export const normalizeRuleCommand = (command: string): string => command.trim();

const bounded = (command: unknown): string | null => {
  if (typeof command !== "string") return null;
  const normalized = normalizeRuleCommand(command);
  return normalized.length > 0 && normalized.length <= MATE_RULE_COMMAND_MAX_LENGTH
    ? normalized
    : null;
};

/**
 * Codex (`item/commandExecution/requestApproval`): its params carry the command as one string.
 * A request that also asks for network access or extra permissions is more than a command, and
 * one that cannot be approved once (no plain `accept` among its decisions) is not offered.
 */
function codexCommand(args: unknown): string | null {
  const params = asRecord(args);
  if (!params) return null;
  if (
    isSet(params.networkApprovalContext) ||
    isSet(params.additionalPermissions) ||
    isSet(params.proposedNetworkPolicyAmendments)
  ) {
    return null;
  }
  const decisions = params.availableDecisions;
  if (Array.isArray(decisions) && !decisions.includes("accept")) return null;
  return bounded(params.command);
}

/**
 * Claude (`canUseTool` for its Bash tool): the tool input's `command` is what runs when the
 * request is allowed unchanged. A call that turns the sandbox off asks for more than the command.
 */
function claudeCommand(args: unknown): string | null {
  const request = asRecord(args);
  if (!request || request.toolName !== "Bash") return null;
  const input = asRecord(request.input);
  if (!input) return null;
  if (input.dangerouslyDisableSandbox !== undefined && input.dangerouslyDisableSandbox !== false) {
    return null;
  }
  return bounded(input.command);
}

/**
 * The exact command a rule must equal to answer this request, or null when the request can
 * never be answered by a rule. OpenCode (whose bash permission carries command patterns, not the
 * command) and ACP agents (whose tool input differs per agent) are not covered.
 */
export function ruleCommandOf(request: RuleRequest): string | null {
  if (request.requestType !== "command_execution_approval") return null;
  if (!MATE_RULE_PROVIDERS.has(request.provider)) return null;
  switch (request.provider) {
    case "codex":
      return codexCommand(request.args);
    case "claudeAgent":
      return claudeCommand(request.args);
    default:
      return null;
  }
}
