import { t } from "~/i18n";
import type { ServerProviderStatus, ServerProviderUsageSnapshot } from "@synara/contracts";

export function providerSetupStatusLabel(
  input: {
    readonly status: ServerProviderStatus | undefined;
    readonly reconciled: boolean;
    readonly disabled: boolean;
  },
  translate: typeof t = t,
): string {
  if (input.disabled) return translate("settings:accountDisabledSetup");
  if (!input.reconciled || !input.status) return translate("settings:checkingSetup");
  const status = input.status;
  // Missing CLIs and failed probes both report available=false; the server's message gives the specific diagnosis in Settings.
  if (!status.available) return translate("chat:providerModelPicker_unavailable");
  if (status.authStatus === "unauthenticated") return translate("common:needsSignIn");
  if (status.status !== "ready") return translate("common:triageOutcome_needsAttention");
  if (status.authStatus === "unknown") {
    return (status.driver ?? status.provider) === "opencode"
      ? translate("settings:accountInstalledOpenCode")
      : translate("settings:accountInstalledUnverified");
  }
  return translate("chat:connected");
}

export type ProviderAccountStatusTone = "ready" | "warning" | "error" | "idle";

export interface ProviderAccountStatusSummary {
  readonly tone: ProviderAccountStatusTone;
  readonly headline: string;
  readonly detail: string | null;
}

export function canStartAccountSignIn(
  status: ServerProviderStatus | undefined,
  enabled: boolean,
): boolean {
  if (!enabled || status?.enabled === false || status?.installed === false) return false;
  // Antigravity's models probe reports a signed-out CLI as unavailable until login succeeds.
  return (
    status?.available !== false ||
    ((status.driver ?? status.provider) === "antigravity" &&
      status.authStatus === "unauthenticated")
  );
}

export function providerAccountNeedsSignIn(input: {
  readonly status: Pick<ServerProviderStatus, "available" | "authStatus"> | undefined;
  readonly enabled: boolean;
}): boolean {
  return (
    input.enabled &&
    input.status?.available !== false &&
    input.status?.authStatus === "unauthenticated"
  );
}

export function providerAccountStatusSummary(
  input: {
    readonly status: ServerProviderStatus | undefined;
    readonly enabled: boolean;
    readonly usageSnapshot?: ServerProviderUsageSnapshot | undefined;
  },
  translate: typeof t = t,
): ProviderAccountStatusSummary {
  if (!input.enabled) {
    return { tone: "idle", headline: translate("chat:disabled"), detail: null };
  }
  const status = input.status;
  if (!status) {
    return { tone: "idle", headline: translate("settings:accountCheckingStatus"), detail: null };
  }
  const detail = status.message?.trim() || null;
  if (!status.available) {
    return { tone: "error", headline: translate("chat:providerModelPicker_unavailable"), detail };
  }
  if (status.authStatus === "unauthenticated") {
    return { tone: "warning", headline: translate("settings:accountNotAuthenticated"), detail };
  }
  if (status.status === "error") {
    return { tone: "error", headline: translate("chat:providerModelPicker_unavailable"), detail };
  }
  if (status.status === "warning") {
    return { tone: "warning", headline: translate("common:triageOutcome_needsAttention"), detail };
  }
  if (status.authStatus === "authenticated") {
    const claude = (status.driver ?? status.provider) === "claudeAgent";
    const usage = input.usageSnapshot;
    if (claude && usage && (usage.status === "needs-auth" || usage.status === "error")) {
      return {
        tone: "warning",
        headline: translate("settings:accountUsageNeedsAttention"),
        detail: usage.detail ?? translate("settings:accountClaudeUsageUnverified"),
      };
    }
    const authLabel = status.authLabel?.trim() || status.authType?.trim();
    const headline = claude
      ? translate("settings:accountSignedInLocally")
      : translate("settings:accountAuthenticated");
    return {
      tone: "ready",
      headline: authLabel ? `${headline} · ${authLabel}` : headline,
      detail,
    };
  }
  return { tone: "ready", headline: translate("chat:available"), detail };
}
