// Keeps cross-computer handoffs on the controller and records the exact retry payload.
// Workspace frames contribute verified project metadata and bounded provider reads.

import {
  EnvironmentId,
  PROVIDER_DISPLAY_NAMES,
  REMOTE_THREAD_HANDOFF_CAPABILITY,
  RemoteThreadHandoffInput,
  RemoteThreadHandoffResult,
  WS_METHODS,
  type AccountStatus,
  type ListHostConnectionsResponse,
  type ProjectId,
  type ProviderListModelsInput,
  type RemoteExecutionScope,
  type ThreadId,
} from "@synara/contracts";
import { isProviderKind } from "@synara/shared/providerInstances";
import { Schema } from "effect";
import { t } from "~/i18n";
import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import { isProviderUsable } from "../providerAvailability";
import { getConnectionClients } from "./connectionClients";
import { accountStatusScope, controlAccountScope } from "./controlQueryScope";
import { readExecutionContext } from "./executionContext";
import {
  readAvailableWorkspaceNavigation,
  readWorkspaceSessions,
  type WorkspaceSession,
} from "./workspaceSessions";

type HandoffAccount = Pick<RemoteExecutionScope, "accountAuthority" | "userId" | "organizationId">;

export type HandoffComputer = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly session: WorkspaceSession | null;
};

const HandoffRecord = Schema.Struct({
  destinationPath: Schema.String,
  request: RemoteThreadHandoffInput,
  result: Schema.optional(RemoteThreadHandoffResult),
  rejected: Schema.optional(Schema.Literal(true)),
  // Display names captured at send time; older records fall back to the request's IDs.
  providerLabel: Schema.optional(Schema.String),
  modelLabel: Schema.optional(Schema.String),
});
export type HandoffRecord = typeof HandoffRecord.Type;

export function handoffAccount(account: AccountStatus | undefined): HandoffAccount | null {
  return account?.state === "signed-in" && account.accountAuthority
    ? {
        accountAuthority: account.accountAuthority,
        userId: account.me.id,
        organizationId: account.me.organization.id,
      }
    : null;
}

function accountMatches(scope: HandoffAccount, account: HandoffAccount): boolean {
  return (
    scope.accountAuthority === account.accountAuthority &&
    scope.userId === account.userId &&
    scope.organizationId === account.organizationId
  );
}

export function pairedHandoffComputer(
  session: WorkspaceSession,
  account: HandoffAccount,
  connections: ListHostConnectionsResponse | undefined,
  requireOnline: boolean,
): HandoffComputer | null {
  const { host } = session;
  const { executionScope: scope } = host;
  if (!connections || !accountMatches(scope, account)) return null;

  // SSH and pinned TLS may both pair the same environment. Only the pairing
  // owned by this frame can authorize its transfer or recover its receipt.
  const pairings = connections.pairedHosts?.filter((pair) => pair.hostId === host.hostId);
  if (!pairings?.length || pairings.some((pair) => pair.environmentId !== scope.environmentId)) {
    return null;
  }

  const hostConnections = connections.connections.filter(
    (connection) => connection.hostId === host.hostId,
  );
  const connection = hostConnections[0];
  if (
    hostConnections.length > 1 ||
    (connection &&
      (connection.wsPath !== host.wsPath ||
        (connection.environmentId !== undefined &&
          connection.environmentId !== scope.environmentId) ||
        connection.executionScope?.environmentId !== scope.environmentId ||
        connection.executionScope.channel !== scope.channel ||
        !accountMatches(connection.executionScope, account)))
  ) {
    return null;
  }
  if (
    requireOnline &&
    ((connection?.state !== "connected" && connection?.state !== "idle") ||
      !session.summary?.remoteThreadHandoff ||
      !readAvailableWorkspaceNavigation(session))
  )
    return null;

  return {
    environmentId: EnvironmentId.makeUnsafe(scope.environmentId),
    label: host.hostName,
    session,
  };
}

export function readHandoffRecord(key: string): HandoffRecord | null {
  const serialized = localStorage.getItem(key);
  return serialized ? Schema.decodeUnknownSync(HandoffRecord)(JSON.parse(serialized)) : null;
}

export function saveHandoffRecord(key: string, record: HandoffRecord): void {
  // Persist before the request can create the destination chat. A reload will
  // re-use the operation ID and the selected model, even if the defaults changed.
  localStorage.setItem(key, JSON.stringify(record));
}

export function hasControllerHandoffCapability(): boolean {
  const context = readExecutionContext();
  if (!context?.controller.capabilities.remoteConnections || context.remote) return false;
  const { controller } = getConnectionClients();
  return (
    controller.getCompatibility()?.capabilities.includes(REMOTE_THREAD_HANDOFF_CAPABILITY) === true
  );
}

// The caller captures the frame when the menu opens. A replacement frame or
// pairing must be selected afresh before any read, transfer, or navigation.
export function currentHandoffSession(expected: WorkspaceSession): WorkspaceSession | undefined {
  return readWorkspaceSessions().find(
    (session) => session.host === expected.host && session.navigation === expected.navigation,
  );
}

export async function assertHandoffComputers(input: {
  readonly accountScope: string;
  readonly account: HandoffAccount;
  readonly source: HandoffComputer;
  readonly destination: HandoffComputer;
  readonly requireSourceOnline: boolean;
}): Promise<void> {
  const { controller } = getConnectionClients();
  const status = await controller.request<AccountStatus>(WS_METHODS.accountStatus);
  if (accountStatusScope(status) !== input.accountScope || !hasControllerHandoffCapability()) {
    throw new Error(t("chat:remoteHandoff_accountChanged"));
  }
  const peers = [input.source, input.destination].filter((computer) => computer.session);
  if (!peers.length) return;
  const connections = await controller.request<ListHostConnectionsResponse>(
    WS_METHODS.hostsListConnections,
  );
  if (controlAccountScope() !== input.accountScope) {
    throw new Error(t("chat:remoteHandoff_accountChanged"));
  }
  for (const computer of peers) {
    const expected = computer.session!;
    const current = currentHandoffSession(expected);
    const online = computer === input.destination || input.requireSourceOnline;
    if (!current || !pairedHandoffComputer(current, input.account, connections, online)) {
      throw new Error(t("chat:remoteHandoff_reconnect", { name: computer.label }));
    }
  }
}

export function requestRemoteThreadHandoff(
  request: RemoteThreadHandoffInput,
): Promise<RemoteThreadHandoffResult> {
  return getConnectionClients().controller.request(WS_METHODS.remoteThreadHandoff, request, {
    timeoutMs: 310_000,
  });
}

export async function listHandoffProviders() {
  const { providers } = await ensureNativeApi().server.getConfig();
  return providers.flatMap((status) => {
    const { provider, instanceId, displayName } = status;
    if (!isProviderKind(provider) || status.enabled === false || !isProviderUsable(status))
      return [];
    return [
      {
        provider,
        instanceId,
        label:
          displayName ?? (provider === instanceId ? PROVIDER_DISPLAY_NAMES[provider] : instanceId),
      },
    ];
  });
}

type HandoffProvider = Awaited<ReturnType<typeof listHandoffProviders>>[number];

export async function listHandoffModels(
  cwd: string,
  { provider, instanceId }: Pick<ProviderListModelsInput, "provider" | "instanceId">,
) {
  const result = await ensureNativeApi().provider.listModels({
    cwd,
    provider,
    ...(instanceId ? { instanceId } : {}),
    refresh: "if-stale",
  });
  return result.models.map(({ slug, name }) => ({ slug, name }));
}

export interface HandoffDestinationDiscovery {
  providers(projectId: ProjectId): Promise<readonly HandoffProvider[]>;
  models(
    projectId: ProjectId,
    selection: HandoffProvider,
  ): Promise<Awaited<ReturnType<typeof listHandoffModels>>>;
  hasThread(projectId: ProjectId, threadId: ThreadId): Promise<boolean>;
}

// Refresh from the owner before opening a receipt that may outlive its chat.
export async function refreshHandoffThread(
  projectId: ProjectId,
  threadId: ThreadId,
  verify?: () => void,
): Promise<boolean> {
  const shell = await ensureNativeApi().orchestration.getShellSnapshot();
  verify?.();
  useStore.getState().syncServerShellSnapshot(shell);
  return shell.threads.some((thread) => thread.id === threadId && thread.projectId === projectId);
}
