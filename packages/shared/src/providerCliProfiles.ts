// FILE: providerCliProfiles.ts
// Purpose: Derives stable, shell-neutral command names for provider instances.
// Layer: Shared provider presentation/runtime utility

import type { ProviderInstanceId, ProviderKind } from "@synara/contracts";

export const PROVIDER_CLI_COMMAND_BY_KIND = {
  codex: "codex",
  claudeAgent: "claude",
  cursor: "cursor-agent",
  devin: "devin",
  antigravity: "agy",
  grok: "grok",
  droid: "droid",
  opencode: "opencode",
  pi: "pi",
  omp: "omp",
} as const satisfies Record<ProviderKind, string>;

const CLI_COMMAND_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const RESERVED_CLI_COMMANDS = new Set<string>(Object.values(PROVIDER_CLI_COMMAND_BY_KIND));

export function normalizeProviderCliAlias(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const alias = value.trim();
  return CLI_COMMAND_PATTERN.test(alias) && !RESERVED_CLI_COMMANDS.has(alias) ? alias : undefined;
}

function profileSuffix(provider: ProviderKind, instanceId: ProviderInstanceId): string {
  if (instanceId === provider) return "default";
  const command = PROVIDER_CLI_COMMAND_BY_KIND[provider];
  const prefixes = [provider.toLowerCase(), command.toLowerCase()]
    .flatMap((prefix) => [prefix, prefix.replaceAll("-", "")])
    .toSorted((left, right) => right.length - left.length);
  let candidate = String(instanceId);
  const normalizedCandidate = candidate.toLowerCase();
  const prefix = prefixes.find(
    (value) =>
      normalizedCandidate.startsWith(`${value}_`) || normalizedCandidate.startsWith(`${value}-`),
  );
  if (prefix) candidate = candidate.slice(prefix.length + 1);
  const slug = candidate
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/[_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return slug || String(instanceId).toLowerCase();
}

export function providerCliCommandName(input: {
  readonly provider: ProviderKind;
  readonly instanceId: ProviderInstanceId;
  readonly config?: Readonly<Record<string, unknown>> | undefined;
}): string {
  const configured = normalizeProviderCliAlias(input.config?.cliAlias);
  if (configured) return configured;
  return `${PROVIDER_CLI_COMMAND_BY_KIND[input.provider]}-${profileSuffix(
    input.provider,
    input.instanceId,
  )}`;
}

// Login entry points verified against each CLI's authentication documentation.
// Pi-family /login is a TUI command: never pass it as a model prompt argument.
// `flow` says how much of the login Synara can guide: a "browser" login prints a link and
// finishes in the browser, an "interactive" one asks questions in the terminal itself.
// `pastesCode` marks a browser login that always ends with a code pasted back into Synara.
export const PROVIDER_AUTHENTICATION = {
  codex: {
    flow: "browser",
    args: ["login"],
    instructions: "Complete the browser sign-in. Synara will check this account afterward.",
  },
  claudeAgent: {
    flow: "browser",
    args: ["auth", "login"],
    instructions:
      "Choose your login method and complete the browser sign-in, including any Apple or organization prompts.",
  },
  cursor: {
    flow: "browser",
    args: ["login"],
    instructions: "Complete the Cursor browser sign-in.",
  },
  devin: {
    flow: "interactive",
    args: ["auth", "login"],
    instructions:
      "Choose your Devin or Windsurf login and follow the browser or enterprise sign-in prompts.",
  },
  // `agy acp --login` is agy's own Google login for ACP clients: it opens Google's page,
  // prints the same link, reads the code (or the page's address) from stdin, then exits.
  // It writes the sign-in terminal `agy` and Synara's sessions both read.
  antigravity: {
    flow: "browser",
    args: ["acp", "--login"],
    instructions: "Sign in with Google in the browser, then paste the code the page shows.",
    pastesCode: true,
  },
  grok: {
    flow: "browser",
    args: ["login"],
    instructions: "Complete the Grok browser sign-in or the authorization steps shown below.",
  },
  droid: {
    flow: "interactive",
    args: [],
    instructions: "Follow Droid's startup and browser sign-in prompts.",
  },
  opencode: {
    flow: "interactive",
    args: ["auth", "login"],
    instructions: "Choose a model provider, then complete its OAuth or API-key setup.",
  },
  pi: {
    flow: "interactive",
    args: [],
    instructions:
      "Complete any startup prompts, then choose Sign-in options to select a model provider and authenticate.",
    interactiveCommand: "/login",
  },
  omp: {
    flow: "interactive",
    args: [],
    instructions:
      "Complete any startup prompts, then choose Sign-in options to select a model provider and authenticate.",
    interactiveCommand: "/login",
  },
} as const satisfies Record<
  ProviderKind,
  {
    readonly flow: "browser" | "interactive";
    readonly args: readonly string[];
    readonly instructions: string;
    readonly interactiveCommand?: string;
    readonly pastesCode?: true;
  }
>;
