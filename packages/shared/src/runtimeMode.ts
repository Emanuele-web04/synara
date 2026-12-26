import type { ProviderKind, RuntimeMode } from "@synara/contracts";

const AUTO_RUNTIME_MODE_PROVIDERS = new Set<ProviderKind>(["codex", "claudeAgent", "devin"]);
const RUNTIME_MODE_PRIVILEGE = {
  "approval-required": 0,
  auto: 1,
  "full-access": 2,
} as const satisfies Record<RuntimeMode, number>;

export function providerSupportsAutoRuntimeMode(provider: ProviderKind): boolean {
  return AUTO_RUNTIME_MODE_PROVIDERS.has(provider);
}

export function providerSupportsDelegatedRuntimeMode(
  provider: ProviderKind,
  mode: RuntimeMode,
): boolean {
  if (provider === "antigravity") return mode === "full-access";
  return mode !== "auto" || providerSupportsAutoRuntimeMode(provider);
}

export function unsupportedAutoRuntimeModeMessage(provider: ProviderKind): string {
  return `Provider "${provider}" does not support Auto runtime mode. Auto is available only for Codex, Claude Code, and Devin.`;
}

export function autoRuntimeModeSelectionIssue(input: {
  readonly runtimeMode: RuntimeMode;
  readonly modelSelection: {
    readonly provider: ProviderKind;
    readonly model: string;
    readonly supportsAutoMode?: boolean | undefined;
  };
}): string | null {
  if (input.runtimeMode !== "auto") {
    return null;
  }
  if (!providerSupportsAutoRuntimeMode(input.modelSelection.provider)) {
    return unsupportedAutoRuntimeModeMessage(input.modelSelection.provider);
  }
  if (
    input.modelSelection.provider === "claudeAgent" &&
    input.modelSelection.supportsAutoMode !== true
  ) {
    // Fail closed on an unknown capability: the Claude adapter refuses Auto sessions without a confirmed flag.
    return input.modelSelection.supportsAutoMode === false
      ? `Claude model "${input.modelSelection.model}" does not support Auto mode.`
      : `Claude model "${input.modelSelection.model}" has not been verified to support Auto mode.`;
  }
  return null;
}

export function runtimeModeEscalatesPrivilege(
  callerRuntimeMode: RuntimeMode,
  targetRuntimeMode: RuntimeMode,
): boolean {
  return RUNTIME_MODE_PRIVILEGE[targetRuntimeMode] > RUNTIME_MODE_PRIVILEGE[callerRuntimeMode];
}

interface ThreadReach {
  readonly runtimeMode: RuntimeMode;
  readonly envMode?: string | null | undefined;
}

export function threadDriveBlock(
  caller: ThreadReach,
  target: ThreadReach,
): "runtime-mode" | "local-checkout" | null {
  if (runtimeModeEscalatesPrivilege(caller.runtimeMode, target.runtimeMode)) return "runtime-mode";
  if (caller.envMode === "worktree" && (target.envMode ?? "local") === "local") {
    return "local-checkout";
  }
  return null;
}

export function normalizeRuntimeModeForProvider(
  runtimeMode: RuntimeMode,
  provider: ProviderKind,
): RuntimeMode {
  return runtimeMode === "auto" && !providerSupportsAutoRuntimeMode(provider)
    ? "approval-required"
    : runtimeMode;
}
