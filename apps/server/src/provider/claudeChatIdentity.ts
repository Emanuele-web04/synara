// Only the Canary host controls this experiment. A workspace, provider environment
// or persisted session cannot enable it or choose an arbitrary client identity.
import { defaultInstanceIdForDriver } from "@synara/contracts";
import { CLAUDE_CHAT_IDENTITY_FEATURE } from "@synara/shared/betaFeatures";
import { Effect } from "effect";

import { version } from "../../package.json" with { type: "json" };
import { isServerBetaFeatureEnabled, SERVER_DESKTOP_FLAVOR } from "../betaFeatureGate.ts";
import { hasNativeClaudeChatProfile } from "../providerUsage/providers/claude.ts";
import type {
  ProviderAdapterSessionStartInput,
  ProviderInteractiveChat,
} from "./Services/ProviderAdapter.ts";
import type { ProviderHealthShape } from "./Services/ProviderHealth.ts";
import { CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS } from "./claudeProcessEnv.ts";

export function isClaudeChatIdentityEnabled(): boolean {
  const flag = process.env.SYNARA_CLAUDE_CHAT_IDENTITY;
  return (
    SERVER_DESKTOP_FLAVOR === "canary" &&
    isServerBetaFeatureEnabled(CLAUDE_CHAT_IDENTITY_FEATURE) &&
    (flag === undefined || flag === "1")
  );
}

export function shouldCheckClaudeChatIdentity(input: ProviderAdapterSessionStartInput): boolean {
  const options = input.providerOptions?.claudeAgent;
  const instance = input.providerInstanceId ?? input.modelSelection?.instanceId;
  return (
    isClaudeChatIdentityEnabled() &&
    input.interactiveChat !== undefined &&
    input.runtimeMode !== "auto" &&
    options?.permissionMode !== "auto" &&
    (instance === undefined || instance === defaultInstanceIdForDriver("claudeAgent")) &&
    !options?.homePath &&
    !options?.environment &&
    (!options?.binaryPath || options.binaryPath === "claude") &&
    !input.additionalDirectories?.length &&
    !input.autoApproveSynaraTools &&
    CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS.every((key) => !process.env[key]?.trim())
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
    if (
      !email ||
      !status.available ||
      status.enabled === false ||
      status.authStatus !== "authenticated" ||
      !["pro", "max", "team"].includes(status.authType?.toLowerCase() ?? "")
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

// Keep the SDK's own version and transport metadata intact. The entrypoint
// is experimental and must remain behind the host gate until supported.
export const SYNARA_CLAUDE_CHAT_ENV = {
  CLAUDE_AGENT_SDK_CLIENT_APP: `synara/${version}`,
  CLAUDE_CODE_ENTRYPOINT: "synara",
} as const;
