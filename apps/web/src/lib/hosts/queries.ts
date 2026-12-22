import { controlAccountScope } from "./controlQueryScope";

import type {
  AccountDevice,
  AccountHost,
  ListHostConnectionsResponse,
  HostSession,
} from "@synara/contracts";
import { queryOptions, type QueryClient } from "@tanstack/react-query";

import { readHostsApi, type HostEnrollment } from "./api";

export const remoteHostQueryKeys = {
  all: ["remoteHosts"] as const,
  hosts: () => ["remoteHosts", "hosts", controlAccountScope()] as const,
  devices: () => ["remoteHosts", "devices", controlAccountScope()] as const,
  enrollment: () => ["remoteHosts", "enrollment", controlAccountScope()] as const,
  sessions: () => ["remoteHosts", "sessions", controlAccountScope()] as const,
  connections: () => ["remoteHosts", "connections", controlAccountScope()] as const,
};

export class HostsUnsupportedError extends Error {
  constructor() {
    super("This Synara server does not support hosts yet.");
    this.name = "HostsUnsupportedError";
  }
}

/** No polling: ADR 0010 means there is no live state; reachability comes from probing on demand. */
export function hostsQueryOptions(input: { enabled?: boolean } = {}) {
  return queryOptions({
    queryKey: remoteHostQueryKeys.hosts(),
    enabled: input.enabled ?? true,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<readonly AccountHost[]> => {
      const hosts = readHostsApi();
      if (!hosts) throw new HostsUnsupportedError();
      return (await hosts.listHosts()).hosts;
    },
  });
}

export function devicesQueryOptions(input: { enabled?: boolean } = {}) {
  return queryOptions({
    queryKey: remoteHostQueryKeys.devices(),
    enabled: input.enabled ?? true,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<readonly AccountDevice[]> => {
      const hosts = readHostsApi();
      if (!hosts) throw new HostsUnsupportedError();
      return (await hosts.listDevices()).devices;
    },
  });
}

/** Read apart from the host list, which is a directory that can contain hosts this shell is not. */
export function remoteHostEnrollmentQueryOptions(input: { enabled?: boolean } = {}) {
  return queryOptions({
    queryKey: remoteHostQueryKeys.enrollment(),
    enabled: input.enabled ?? true,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<HostEnrollment> => {
      const hosts = readHostsApi();
      if (!hosts) throw new HostsUnsupportedError();
      return hosts.enrollment();
    },
  });
}

export function sessionsQueryOptions(input: { enabled?: boolean } = {}) {
  return queryOptions({
    queryKey: remoteHostQueryKeys.sessions(),
    enabled: input.enabled ?? true,
    staleTime: 1_000,
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<readonly HostSession[]> => {
      const hosts = readHostsApi();
      if (!hosts) throw new HostsUnsupportedError();
      return (await hosts.listSessions()).sessions;
    },
  });
}

export function connectionsQueryOptions(input: { enabled?: boolean } = {}) {
  return queryOptions({
    queryKey: remoteHostQueryKeys.connections(),
    enabled: input.enabled ?? true,
    staleTime: 1_000,
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<ListHostConnectionsResponse> => {
      const hosts = readHostsApi();
      if (!hosts) throw new HostsUnsupportedError();
      return hosts.listConnections();
    },
  });
}

export async function invalidateHostConnections(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: remoteHostQueryKeys.connections() });
}

/** Hosts and enrollment are two views of one fact; invalidating only one leaves the UI disagreeing with itself. */
export async function invalidateRemoteHosts(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: remoteHostQueryKeys.hosts() }),
    queryClient.invalidateQueries({ queryKey: remoteHostQueryKeys.enrollment() }),
  ]);
}

export async function invalidateRemoteDevices(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: remoteHostQueryKeys.devices() });
}

export async function invalidateHostSessions(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: remoteHostQueryKeys.sessions() });
}

/** A host directory and device list belong to the account that read them; neither may render for the next one. */
export function removeRemoteHostQueries(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: remoteHostQueryKeys.all });
}
