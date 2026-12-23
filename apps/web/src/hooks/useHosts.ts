import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { canManageHost, ensureHostsApi } from "~/lib/hosts/api";
import {
  connectionsQueryOptions,
  invalidateHostConnections,
  invalidateRemoteDevices,
  invalidateRemoteHosts,
  devicesQueryOptions,
  remoteHostEnrollmentQueryOptions,
  hostsQueryOptions,
  invalidateHostSessions,
  sessionsQueryOptions,
} from "~/lib/hosts/queries";

export function useHosts(input: { enabled: boolean }) {
  const queryClient = useQueryClient();
  const hostsQuery = useQuery(hostsQueryOptions({ enabled: input.enabled }));
  const enrollmentQuery = useQuery(remoteHostEnrollmentQueryOptions({ enabled: input.enabled }));

  const setDiscoverable = useMutation({
    mutationFn: async (variables: { hostId: string; discoverable: boolean }) => {
      const hosts = ensureHostsApi();
      return hosts.updateHost({ hostId: variables.hostId, discoverable: variables.discoverable });
    },
    onSettled: () => invalidateRemoteHosts(queryClient),
  });

  const unlinkLocalHost = useMutation({
    mutationFn: async () => {
      const hosts = ensureHostsApi();
      await hosts.unlinkLocalHost();
    },
    onSettled: () => invalidateRemoteHosts(queryClient),
  });

  return {
    hostsQuery,
    enrollmentQuery,
    hosts: hostsQuery.data ?? [],
    enrollment: enrollmentQuery.data ?? null,
    canManageHost,
    setDiscoverable,
    unlinkLocalHost,
  } as const;
}

export function useDevices(input: { enabled: boolean }) {
  const queryClient = useQueryClient();
  const devicesQuery = useQuery(devicesQueryOptions({ enabled: input.enabled }));

  const revokeDevice = useMutation({
    mutationFn: async (variables: { deviceId: string }) => {
      const hosts = ensureHostsApi();
      await hosts.revokeDevice({ deviceId: variables.deviceId });
    },
    onSettled: () => invalidateRemoteDevices(queryClient),
  });

  return {
    devicesQuery,
    devices: devicesQuery.data ?? [],
    revokeDevice,
  } as const;
}

export function useHostSessions(input: { enabled: boolean }) {
  const queryClient = useQueryClient();
  const sessionsQuery = useQuery(sessionsQueryOptions({ enabled: input.enabled }));
  const endSession = useMutation({
    mutationFn: async (variables: { sessionId: string }) => {
      await ensureHostsApi().endSession({ sessionId: variables.sessionId });
    },
    onSettled: () => invalidateHostSessions(queryClient),
  });

  return {
    sessionsQuery,
    sessions: sessionsQuery.data ?? [],
    endSession,
  } as const;
}

/** connect is idempotent on the server: a second call for an open host returns the existing session. */
export function useHostConnections(input: { enabled: boolean }) {
  const queryClient = useQueryClient();
  const connectionsQuery = useQuery(connectionsQueryOptions({ enabled: input.enabled }));
  const connect = useMutation({
    mutationFn: async (variables: { hostId: string }) =>
      ensureHostsApi().connect({ hostId: variables.hostId }),
    onSettled: () => invalidateHostConnections(queryClient),
  });
  const disconnect = useMutation({
    mutationFn: async (variables: { hostId: string }) => {
      await ensureHostsApi().disconnect({ hostId: variables.hostId });
    },
    onSettled: () => invalidateHostConnections(queryClient),
  });

  return {
    connectionsQuery,
    connections: connectionsQuery.data?.connections ?? [],
    pairedHosts: connectionsQuery.data?.pairedHosts,
    connect,
    disconnect,
  } as const;
}
