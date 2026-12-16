import { toTitleCaseWords } from "./providerCliOutput";

/** The account fields a Claude session reports while it starts. */
export interface ClaudeSessionAccount {
  readonly email?: string | undefined;
  readonly organization?: string | undefined;
  readonly subscriptionType?: string | undefined;
  /** Where the session's OAuth token came from; "none" when no token is stored. */
  readonly tokenSource?: string | undefined;
  readonly apiKeySource?: string | undefined;
  /** "firstParty" for Anthropic; Bedrock, Vertex and others authenticate elsewhere. */
  readonly apiProvider?: string | undefined;
}

function hasClaudeApiKey(apiKeySource: string | undefined): boolean {
  return Boolean(apiKeySource) && apiKeySource !== "none";
}

/**
 * A completed startup only proves the CLI ran. `tokenSource: "none"` with no
 * API key and no account fields is the one signature of a signed-out account.
 */
export function claudeAuthStatusFromSessionAccount(
  account: ClaudeSessionAccount,
): "authenticated" | "unauthenticated" {
  if (account.apiProvider !== undefined && account.apiProvider !== "firstParty") {
    return "authenticated";
  }
  if (account.tokenSource !== "none") return "authenticated";
  return hasClaudeApiKey(account.apiKeySource) || account.email || account.subscriptionType
    ? "authenticated"
    : "unauthenticated";
}

export type ClaudeSubscriptionPlan = "max" | "enterprise" | "team" | "pro" | "free";

const CLAUDE_SUBSCRIPTION_LABELS: Record<ClaudeSubscriptionPlan, string> = {
  max: "Max",
  enterprise: "Enterprise",
  team: "Team",
  pro: "Pro",
  free: "Free",
};

export function claudeSubscriptionPlan(
  subscriptionType: string | undefined,
): ClaudeSubscriptionPlan | undefined {
  switch (subscriptionType?.toLowerCase().replace(/[\s_-]+/g, "")) {
    case "max":
    case "maxplan":
    case "max5":
    case "max20":
      return "max";
    case "enterprise":
      return "enterprise";
    case "team":
      return "team";
    case "pro":
      return "pro";
    case "free":
      return "free";
    default:
      return undefined;
  }
}

/** A session reports the plan as a display name ("Claude Team"); status consumers key on the bare plan ("team"). */
function normalizeClaudeSubscriptionType(subscriptionType: string | undefined): string | undefined {
  const bare = subscriptionType
    ?.trim()
    .replace(/^claude[\s_-]+/i, "")
    .replace(/[\s_-]+(subscription|plan)$/i, "")
    .trim()
    .toLowerCase();
  return bare || undefined;
}

function claudeSubscriptionLabel(subscriptionType: string | undefined): string | undefined {
  if (!subscriptionType?.replace(/[\s_-]+/g, "")) return undefined;
  const plan = claudeSubscriptionPlan(subscriptionType);
  return plan ? CLAUDE_SUBSCRIPTION_LABELS[plan] : toTitleCaseWords(subscriptionType);
}

export function claudeAuthMetadata(input: {
  readonly subscriptionType: string | undefined;
  readonly apiKeySource: string | undefined;
}): { readonly type: string; readonly label: string } | undefined {
  if (hasClaudeApiKey(input.apiKeySource)) {
    return { type: "apiKey", label: "Claude API Key" };
  }
  const subscriptionType = normalizeClaudeSubscriptionType(input.subscriptionType);
  if (subscriptionType) {
    const subscriptionLabel = claudeSubscriptionLabel(subscriptionType);
    return {
      type: subscriptionType,
      label: `Claude ${subscriptionLabel ?? toTitleCaseWords(subscriptionType)} Subscription`,
    };
  }
  return undefined;
}

export interface ClaudeAccountIdentity {
  readonly email?: string;
  readonly organization?: string;
}

/** Only a claude.ai login names an account; an API key or third-party provider has none. */
export function claudeAccountIdentityFromSessionAccount(
  account: ClaudeSessionAccount,
): ClaudeAccountIdentity {
  if (
    hasClaudeApiKey(account.apiKeySource) ||
    (account.apiProvider !== undefined && account.apiProvider !== "firstParty")
  ) {
    return {};
  }
  const email = account.email?.trim();
  const organization = account.organization?.trim();
  return { ...(email ? { email } : {}), ...(organization ? { organization } : {}) };
}
