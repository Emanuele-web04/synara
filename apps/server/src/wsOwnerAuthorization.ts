import {
  type ServerUpdateSettingsInput,
  type StatsUsageAnalyticsScope,
  WsRpcError,
} from "@synara/contracts";
import { Effect } from "effect";

import type { ServerSettingsShape } from "./serverSettings";
import { CurrentWsSessionRole } from "./wsConnectionSessions";

/** The authenticated connection supplies this role; request payloads cannot grant it. */
export const requireWsOwnerSession = Effect.gen(function* () {
  if ((yield* CurrentWsSessionRole) !== "owner") {
    return yield* Effect.fail(
      new WsRpcError({ message: "Owner authorization is required for this operation." }),
    );
  }
});

export function updateWsServerSettings(
  input: ServerUpdateSettingsInput,
  updateSettingsView: ServerSettingsShape["updateSettingsView"],
) {
  const providers = input.providers;
  // Both the current account registry and legacy account selectors affect the whole host.
  const changesAccount =
    input.providerInstances !== undefined ||
    input.providerInstanceChanges !== undefined ||
    input.codexAccountChanges !== undefined ||
    input.legacyProviders !== undefined ||
    input.legacyProviderInstances !== undefined ||
    providers?.codex?.accounts !== undefined ||
    providers?.codex?.selectedAccountId !== undefined ||
    providers?.codex?.homePath !== undefined ||
    providers?.claudeAgent?.homePath !== undefined ||
    providers?.cursor?.apiEndpoint !== undefined ||
    providers?.opencode?.serverUrl !== undefined ||
    providers?.opencode?.serverPassword !== undefined ||
    providers?.pi?.agentDir !== undefined ||
    providers?.omp?.agentDir !== undefined;
  return Effect.gen(function* () {
    if (changesAccount) yield* requireWsOwnerSession;
    return yield* updateSettingsView(input);
  });
}

/** Provider session files can include activity outside the paired Synara workspace. */
export function requireUsageAnalyticsAccess(scope: StatsUsageAnalyticsScope | undefined) {
  return scope === "mac" ? requireWsOwnerSession : Effect.succeed(undefined);
}
