// The host decides how Claude Code identifies Synara. A workspace, provider
// environment or persisted session cannot enable it or choose another identity.
// Chat sessions and auxiliary text generation share the same rules.
import { defaultInstanceIdForDriver } from "@synara/contracts";
import { Effect } from "effect";

import { version } from "../../package.json" with { type: "json" };
import { hasNativeClaudeChatProfile } from "../providerUsage/providers/claude.ts";
import type {
  ProviderAdapterSessionStartInput,
  ProviderInteractiveChat,
} from "./Services/ProviderAdapter.ts";
import type { ProviderHealthShape } from "./Services/ProviderHealth.ts";
import { claudeSubscriptionPlan, type ClaudeSubscriptionPlan } from "./claudeAuthStatus.ts";
import { CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS } from "./claudeProcessEnv.ts";

const IDENTITY_PLANS: ReadonlySet<ClaudeSubscriptionPlan> = new Set(["pro", "max", "team"]);

type ClaudeAgentOptions = NonNullable<
  ProviderAdapterSessionStartInput["providerOptions"]
>["claudeAgent"];

/** On in every flavor. `SYNARA_CLAUDE_CHAT_IDENTITY=0` on the host restores the SDK defaults. */
export function isClaudeChatIdentityEnabled(): boolean {
  const flag = process.env.SYNARA_CLAUDE_CHAT_IDENTITY;
  return flag === undefined || flag === "1";
}

/** The default CLI account with no custom route. Anything else keeps the SDK defaults. */
export function isDefaultClaudeIdentityRoute(input: {
  readonly instanceId?: string | undefined;
  readonly options?: ClaudeAgentOptions;
}): boolean {
  const { instanceId, options } = input;
  return (
    isClaudeChatIdentityEnabled() &&
    (instanceId === undefined || instanceId === defaultInstanceIdForDriver("claudeAgent")) &&
    !options?.homePath &&
    !options?.environment &&
    (!options?.binaryPath || options.binaryPath === "claude") &&
    CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS.every((key) => !process.env[key]?.trim())
  );
}

export function shouldCheckClaudeChatIdentity(input: ProviderAdapterSessionStartInput): boolean {
  const options = input.providerOptions?.claudeAgent;
  return (
    isDefaultClaudeIdentityRoute({
      instanceId: input.providerInstanceId ?? input.modelSelection?.instanceId,
      options,
    }) &&
    input.interactiveChat !== undefined &&
    input.runtimeMode !== "auto" &&
    options?.permissionMode !== "auto" &&
    !input.additionalDirectories?.length &&
    !input.autoApproveSynaraTools
  );
}

export function checkClaudeChatIdentity(
  env: NodeJS.ProcessEnv,
  cwd: string,
  chat: ProviderInteractiveChat,
  health: ProviderHealthShape | undefined,
) {
  const homeDir = env.HOME;
  if (!health || !homeDir || env.CLAUDE_CONFIG_DIR || env.CLAUDE_SECURESTORAGE_CONFIG_DIR) {
    return Effect.succeed(false);
  }
  return Effect.gen(function* () {
    // Only the CLI's successful claude.ai status probe reports accountEmail.
    // Reading the cached snapshot never triggers another auth status probe.
    const status = (yield* health.getStatuses).find(
      (entry) =>
        entry.provider === "claudeAgent" &&
        entry.instanceId === defaultInstanceIdForDriver("claudeAgent"),
    );
    const email = status?.accountEmail;
    const plan = claudeSubscriptionPlan(status?.authType);
    if (
      !email ||
      !status.available ||
      status.enabled === false ||
      status.authStatus !== "authenticated" ||
      plan === undefined ||
      !IDENTITY_PLANS.has(plan)
    )
      return false;
    return yield* Effect.tryPromise(() =>
      hasNativeClaudeChatProfile(
        {
          homeDir,
          workingDirectory: cwd,
          ...(chat.projectRoot ? { projectRoot: chat.projectRoot } : {}),
          env,
          platform: process.platform,
          nowMs: Date.now(),
        },
        email,
      ),
    );
  }).pipe(
    Effect.timeout("1 second"),
    Effect.orElseSucceed(() => false),
  );
}

// Keep the SDK's own version and transport metadata intact. Anthropic documents
// the client app identifier; the entrypoint is undocumented, so the host switch
// above stays as the rollback.
export const SYNARA_CLAUDE_CHAT_ENV = {
  CLAUDE_AGENT_SDK_CLIENT_APP: `synara/${version}`,
  CLAUDE_CODE_ENTRYPOINT: "synara",
} as const;
