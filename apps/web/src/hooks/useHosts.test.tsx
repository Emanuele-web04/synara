// FILE: useHosts.test.tsx
// Purpose: The mutations reach the right endpoint with the right arguments,
//          ownership gates the ones the API would refuse, and a device revoke
//          is account-wide.
// Layer: Web remote-access feature tests.

import type { AccountHost, EnvironmentId, NativeApi } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { remoteHostQueryKeys } from "~/lib/hosts/queries";
import * as useHostsModule from "./useHosts";

const { useDevices, useHosts } = useHostsModule;

const hostsApiMock = {
  listHosts: vi.fn(),
  updateHost: vi.fn(),
  deleteHost: vi.fn(),
  listDevices: vi.fn(),
  revokeDevice: vi.fn(),
  approveDeviceLink: vi.fn(),
  requestGrant: vi.fn(),
  enrollment: vi.fn(),
  unlinkLocalHost: vi.fn(),
  listSessions: vi.fn(),
  endSession: vi.fn(),
  beginSyncKeyPairing: vi.fn(),
  offerSyncKey: vi.fn(),
  receiveSyncKey: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  listConnections: vi.fn(),
  confirmSyncKey: vi.fn(),
};

vi.mock("~/nativeApi", () => ({
  ensureNativeApi: () => ({ hosts: hostsApiMock }) as unknown as NativeApi,
  readNativeApi: () => ({ hosts: hostsApiMock }) as unknown as NativeApi,
}));

afterEach(() => {
  vi.clearAllMocks();
});

function makeHost(overrides: Partial<AccountHost> = {}): AccountHost {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    environmentId: "env_1" as EnvironmentId,
    name: "Ada's MacBook",
    platform: "darwin",
    kind: "local",
    endpoints: [],
    ownerUserId: "user_1",
    discoverable: true,
    linked: true,
    keyGeneration: 1,
    mine: true,
    createdAt: "2026-08-13T10:00:00.000Z",
    lastSeenAt: "2026-08-13T10:00:00.000Z",
    ...overrides,
  };
}

function renderHook<T>(queryClient: QueryClient, use: () => T): T {
  const holder: { current: T | null } = { current: null };
  function Probe() {
    holder.current = use();
    return null;
  }
  renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>{(<Probe />) as ReactNode}</QueryClientProvider>,
  );
  const captured = holder.current;
  if (!captured) throw new Error("hook did not render");
  return captured;
}

describe("useHosts", () => {
  it("reports an empty directory rather than undefined", () => {
    const remote = renderHook(new QueryClient(), () => useHosts({ enabled: true }));

    expect(remote.hosts).toEqual([]);
    expect(remote.enrollment).toBeNull();
  });

  // The single sharing switch (ADR 0002) — one PATCH, one field.
  it("turns discoverability on through updateHost", async () => {
    const queryClient = new QueryClient();
    hostsApiMock.updateHost.mockResolvedValue(makeHost({ discoverable: true }));

    const remote = renderHook(queryClient, () => useHosts({ enabled: true }));
    await remote.setDiscoverable.mutateAsync({ hostId: "host_1", discoverable: true });

    expect(hostsApiMock.updateHost).toHaveBeenCalledWith({
      hostId: "host_1",
      discoverable: true,
    });
  });

  it("re-reads the directory after a discoverability change", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    hostsApiMock.updateHost.mockResolvedValue(makeHost());

    const remote = renderHook(queryClient, () => useHosts({ enabled: true }));
    await remote.setDiscoverable.mutateAsync({ hostId: "host_1", discoverable: true });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: remoteHostQueryKeys.hosts() });
    // Enrollment is the same fact seen from the local shell; leaving it stale
    // would let the consent prompt disagree with the row the user just moved.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: remoteHostQueryKeys.enrollment() });
  });

  // Only the owner may flip the switch; the API answers 403 to anyone else,
  // so the control must not be offered in the first place.
  it("reports the discoverability switch as owner-only", () => {
    const remote = renderHook(new QueryClient(), () => useHosts({ enabled: true }));

    expect(remote.canManageHost(makeHost({ mine: true }))).toBe(true);
    expect(remote.canManageHost(makeHost({ mine: false }))).toBe(false);
  });

  it("surfaces a failed toggle rather than swallowing it", async () => {
    const queryClient = new QueryClient();
    hostsApiMock.updateHost.mockRejectedValue(new Error("host_not_found"));

    const remote = renderHook(queryClient, () => useHosts({ enabled: true }));

    await expect(
      remote.setDiscoverable.mutateAsync({ hostId: "host_1", discoverable: true }),
    ).rejects.toThrow("host_not_found");
  });
});

describe("useDevices", () => {
  it("reports an empty list rather than undefined", () => {
    const remote = renderHook(new QueryClient(), () => useDevices({ enabled: true }));

    expect(remote.devices).toEqual([]);
  });

  it("re-reads the device list after a revoke", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    hostsApiMock.revokeDevice.mockResolvedValue(undefined);

    const remote = renderHook(queryClient, () => useDevices({ enabled: true }));
    await remote.revokeDevice.mutateAsync({ deviceId: "device_1" });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: remoteHostQueryKeys.devices() });
  });

  it("surfaces a failed revoke", async () => {
    const queryClient = new QueryClient();
    hostsApiMock.revokeDevice.mockRejectedValue(new Error("device_not_registered"));

    const remote = renderHook(queryClient, () => useDevices({ enabled: true }));

    await expect(remote.revokeDevice.mutateAsync({ deviceId: "device_1" })).rejects.toThrow(
      "device_not_registered",
    );
  });
});

describe("useHostSessions", () => {
  it("ends a session and invalidates the live-session projection", async () => {
    const useHostSessions = (
      useHostsModule as typeof useHostsModule & {
        useHostSessions?: (input: { enabled: boolean }) => {
          endSession: {
            mutateAsync(input: { sessionId: string }): Promise<void>;
          };
        };
      }
    ).useHostSessions;
    expect(useHostSessions, "useHostSessions export").toBeTypeOf("function");
    if (!useHostSessions) return;

    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    hostsApiMock.endSession.mockResolvedValue(undefined);
    const remote = renderHook(queryClient, () => useHostSessions({ enabled: true }));

    await remote.endSession.mutateAsync({ sessionId: "session-1" });

    expect(hostsApiMock.endSession).toHaveBeenCalledWith({ sessionId: "session-1" });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: remoteHostQueryKeys.sessions() });
  });
});
