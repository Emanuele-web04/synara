import type {
  RemoteAccessRequest,
  RemoteAccessResult,
  AccountDevice,
  AccountHost,
  AccountHostPlatform,
  HostConnection,
  ListHostConnectionsResponse,
  HostSession,
  ConfirmSyncKeyPairingRequest,
  SyncKeyPairingCode,
  SyncKeyPairingRequest,
} from "@synara/contracts";

import { ensureNativeApi, readNativeApi } from "~/nativeApi";
import type { HostReachability } from "./reachability";

/** organizationMemberCount is nullable so an identity-provider outage cannot answer the discoverability question (ADR 0002); fails closed. */
export interface HostEnrollment {
  readonly host: AccountHost | null;
  readonly organizationMemberCount: number | null;
  /** Persisted with the host, not the client, so a second device does not re-ask a question already answered. */
  readonly discoverabilityAcknowledged: boolean;
}

/** Calls are brokered by the local server, which owns the account credentials; the browser never holds an access token. */
export interface HostsApi {
  remoteAccess?: (
    input: RemoteAccessRequest,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<RemoteAccessResult>;
  listHosts: () => Promise<{ readonly hosts: readonly AccountHost[] }>;
  updateHost: (input: {
    readonly hostId: string;
    readonly discoverable?: boolean;
    readonly name?: string;
  }) => Promise<AccountHost>;
  deleteHost: (input: { readonly hostId: string }) => Promise<void>;
  listDevices: () => Promise<{ readonly devices: readonly AccountDevice[] }>;
  revokeDevice: (input: { readonly deviceId: string }) => Promise<void>;
  approveDeviceLink: (input: { readonly userCode: string }) => Promise<void>;
  requestGrant: (input: { readonly hostId: string }) => Promise<{ readonly grant: string }>;
  enrollment: () => Promise<HostEnrollment>;
  unlinkLocalHost: () => Promise<void>;
  listSessions: () => Promise<{ readonly sessions: readonly HostSession[] }>;
  endSession: (input: { readonly sessionId: string }) => Promise<void>;
  beginSyncKeyPairing: () => Promise<SyncKeyPairingRequest>;
  offerSyncKey: (input: SyncKeyPairingRequest) => Promise<SyncKeyPairingCode>;
  receiveSyncKey: () => Promise<SyncKeyPairingCode>;
  confirmSyncKey: (input: ConfirmSyncKeyPairingRequest) => Promise<void>;
  connect: (input: { readonly hostId: string }) => Promise<HostConnection>;
  disconnect: (input: { readonly hostId: string }) => Promise<void>;
  listConnections: () => Promise<ListHostConnectionsResponse>;
  /** Probing needs sockets the browser cannot open (TCP, SSH); absence reads as "no known address", never "offline" (ADR 0010). */
  checkReachability?: (input: { readonly hostId: string }) => Promise<HostReachability>;
}

/** Probed structurally: assuming the namespace exists would fail with undefined-is-not-a-function instead of saying the server is too old. */
function readHostsNamespace(api: unknown): HostsApi | null {
  if (typeof api !== "object" || api === null) return null;
  const candidate = (api as { hosts?: unknown }).hosts;
  if (typeof candidate !== "object" || candidate === null) return null;
  const required: readonly (keyof HostsApi)[] = [
    "listHosts",
    "updateHost",
    "deleteHost",
    "listDevices",
    "revokeDevice",
    "approveDeviceLink",
    "requestGrant",
    "enrollment",
    "unlinkLocalHost",
    "listSessions",
    "endSession",
    "beginSyncKeyPairing",
    "offerSyncKey",
    "receiveSyncKey",
    "confirmSyncKey",
    "connect",
    "disconnect",
    "listConnections",
  ];
  const namespace = candidate as Record<string, unknown>;
  for (const method of required) {
    if (typeof namespace[method] !== "function") return null;
  }
  return candidate as HostsApi;
}

export function readHostsApi(): HostsApi | null {
  return readHostsNamespace(readNativeApi());
}

export function ensureHostsApi(): HostsApi {
  const hosts = readHostsNamespace(ensureNativeApi());
  if (!hosts) {
    throw new Error("This Synara server does not support hosts yet.");
  }
  return hosts;
}

const PLATFORM_LABELS: Record<AccountHostPlatform, string> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
};

export function hostPlatformLabel(platform: AccountHostPlatform): string {
  return PLATFORM_LABELS[platform];
}

/** An absent mine flag reads as not mine; claiming ownership would offer controls the API will refuse. */
export function hostOwnerBadgeLabel(host: AccountHost): "Mine" | "Workspace" {
  return host.mine === true ? "Mine" : "Workspace";
}

export function canManageHost(host: AccountHost): boolean {
  return host.mine === true;
}
