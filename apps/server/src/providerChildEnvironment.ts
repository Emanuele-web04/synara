// FILE: providerChildEnvironment.ts
// Purpose: Builds provider child environments without Synara control-plane authority.
// Layer: Server provider process security

export type ProviderChildKind =
  | "acp"
  | "antigravity"
  | "claude"
  | "codex"
  | "cursor"
  | "devin"
  | "droid"
  | "grok"
  | "opencode"
  | "pi"
  | "omp";

const PROVIDER_CREDENTIAL_KEYS = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "OPENAI_API_KEY",
  "XAI_API_KEY",
  "GROK_CODE_XAI_API_KEY",
  "FACTORY_API_KEY",
  "CURSOR_API_KEY",
  "DEVIN_API_KEY",
  "WINDSURF_API_KEY",
  "DOCKER_AUTH_CONFIG",
]);

export function registerProviderCredentialKey(key: string): void {
  const normalized = key.trim().toUpperCase();
  if (/^[A-Z0-9_.-]+$/u.test(normalized)) {
    PROVIDER_CREDENTIAL_KEYS.add(normalized);
  }
}

export function isProviderCredentialKey(key: string): boolean {
  return PROVIDER_CREDENTIAL_KEYS.has(key.trim().toUpperCase());
}

/** Removes ambient provider credentials while retaining ordinary process state. */
export function withoutProviderCredentialEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !isProviderCredentialKey(key)));
}

const PROVIDER_CREDENTIAL_GRANTS: Record<ProviderChildKind, "all" | ReadonlySet<string>> = {
  antigravity: new Set(["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"]),
  claude: new Set([
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "GOOGLE_APPLICATION_CREDENTIALS",
  ]),
  cursor: new Set(["CURSOR_API_KEY"]),
  devin: new Set(["DEVIN_API_KEY", "WINDSURF_API_KEY"]),
  droid: new Set(["FACTORY_API_KEY"]),
  grok: new Set(["XAI_API_KEY", "GROK_CODE_XAI_API_KEY"]),
  // These profiles deliberately support arbitrary upstream model providers.
  acp: "all",
  codex: "all",
  opencode: "all",
  pi: "all",
  omp: "all",
};

export function providerCredentialKeysFor(provider: ProviderChildKind): readonly string[] {
  const grants = PROVIDER_CREDENTIAL_GRANTS[provider];
  return [...(grants === "all" ? PROVIDER_CREDENTIAL_KEYS : grants)];
}

const INHERITED_NATIVE_CAPABILITY_KEYS = new Set([
  "BUN_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_REPL_SANDBOX_ALLOWED_UNIX_SOCKETS",
]);

/**
 * Ordinary user environment for a program Synara launches on the user's behalf (a
 * debuggee or its adapter): no Synara control-plane keys or inherited injection hooks.
 * Keys are compared case-insensitively because Windows environments are. Environment
 * hygiene, not a sandbox; pair with `withoutProviderCredentialEnvironment`.
 */
export function stripSynaraControlPlaneEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => {
      const normalized = key.toUpperCase();
      return !normalized.startsWith("SYNARA_") && !INHERITED_NATIVE_CAPABILITY_KEYS.has(normalized);
    }),
  );
}

const isTestHarnessKey = (key: string, env: NodeJS.ProcessEnv): boolean =>
  Boolean(env.VITEST) && (key.startsWith("SYNARA_FAKE_") || key.startsWith("SYNARA_ACP_"));

export function buildProviderChildEnvironment(input: {
  readonly provider: ProviderChildKind;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly inheritedSynaraKeys?: ReadonlyArray<string>;
  readonly inheritedNativeCapabilityKeys?: ReadonlyArray<string>;
  readonly overrides?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const baseEnv = {
    ...(input.baseEnv ?? process.env),
    ...input.overrides,
  };
  const allowedSynaraKeys = new Set(
    (input.inheritedSynaraKeys ?? []).map((key) => key.toUpperCase()),
  );
  const allowedNativeCapabilities = new Set(
    (input.inheritedNativeCapabilityKeys ?? []).map((key) => key.toUpperCase()),
  );
  const credentialGrants = PROVIDER_CREDENTIAL_GRANTS[input.provider];
  const ambientEnv: NodeJS.ProcessEnv = {};
  const grantedEnv: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(baseEnv)) {
    const normalized = key.toUpperCase();
    const granted =
      (normalized.startsWith("SYNARA_") && allowedSynaraKeys.has(normalized)) ||
      (INHERITED_NATIVE_CAPABILITY_KEYS.has(normalized) &&
        allowedNativeCapabilities.has(normalized)) ||
      isTestHarnessKey(key, baseEnv);
    if (granted) {
      grantedEnv[key] = value;
    } else {
      ambientEnv[key] = value;
    }
  }

  return Object.fromEntries(
    Object.entries({ ...stripSynaraControlPlaneEnvironment(ambientEnv), ...grantedEnv }).filter(
      ([key]) =>
        !isProviderCredentialKey(key) ||
        credentialGrants === "all" ||
        credentialGrants.has(key.toUpperCase()),
    ),
  );
}
