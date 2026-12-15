import { EnvironmentId } from "@synara/contracts";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ copySshRuntime: vi.fn() }));

vi.mock("../accountAuth", async (original) => ({
  ...(await original<typeof import("../accountAuth")>()),
  readAccountFile: async () => ({
    accountUrl: "https://account.test",
    userId: "user-1",
    organizationId: "org-1",
  }),
}));
vi.mock("../remoteFeaturePolicy", () => ({ requireRemoteConnections: () => {} }));
vi.mock("../hostConnections/sshTransport", async (original) => ({
  ...(await original<typeof import("../hostConnections/sshTransport")>()),
  sshControllerEnabled: () => true,
}));
vi.mock("../hostConnections/sshBootstrap", async (original) => ({
  ...(await original<typeof import("../hostConnections/sshBootstrap")>()),
  copySshRuntime: mocks.copySshRuntime,
}));

import { makeRemoteAccessManagement, type RemoteAccessManagementOptions } from "./management";

function harness() {
  const order: string[] = [];
  const sshHosts = {
    requireEntitlement: vi.fn(async () => {
      order.push("entitlement");
    }),
    add: vi.fn(async () => {
      order.push("add");
      return { hostId: "ssh:env-host", environmentId: "env-host" };
    }),
    forget: vi.fn(async () => {}),
    restart: vi.fn(async () => {}),
    versions: () => [],
  };
  const connections = { remove: vi.fn(), closeAll: vi.fn() };
  mocks.copySshRuntime.mockImplementation(async () => {
    order.push("copy");
  });
  const manage = makeRemoteAccessManagement({
    config: { baseDir: "/unused", stateDir: "/unused", secretsDir: "/unused" },
    environment: {
      getDescriptor: Effect.succeed({
        environmentId: EnvironmentId.makeUnsafe("controller"),
        label: "MacBook",
      }),
    },
    hosts: {
      get: () => Effect.succeed(undefined),
      forget: () => Effect.void,
    },
    connections,
    sshHosts,
  } as unknown as RemoteAccessManagementOptions);
  return { manage, sshHosts, connections, order };
}

const signal = () => AbortSignal.timeout(5_000);

beforeEach(() => mocks.copySshRuntime.mockReset());
afterEach(() => vi.restoreAllMocks());

describe("SSH host management without a host link (ADR 0017)", () => {
  it("checks Alto, copies the runtime, then records the host; nothing goes to the account", async () => {
    const { manage, order } = harness();
    await expect(
      manage({ operation: "add-ssh-host", alias: "sandbox" }, signal()),
    ).resolves.toEqual({
      kind: "paired",
      environmentId: "env-host",
      hostId: "ssh:env-host",
    });
    expect(order).toEqual(["entitlement", "copy", "add"]);
  });

  it("stops before touching the host when the account has no remote entitlement", async () => {
    const { manage, sshHosts } = harness();
    sshHosts.requireEntitlement.mockRejectedValue(
      new Error("Remote access requires an active Synara Alto subscription"),
    );
    await expect(manage({ operation: "add-ssh-host", alias: "sandbox" }, signal())).rejects.toThrow(
      "Alto",
    );
    await expect(
      manage({ operation: "copy-ssh-runtime", alias: "sandbox" }, signal()),
    ).rejects.toThrow("Alto");
    expect(mocks.copySshRuntime).not.toHaveBeenCalled();
    expect(sshHosts.add).not.toHaveBeenCalled();
  });

  it("refuses to add this desktop's own environment", async () => {
    const { manage, sshHosts } = harness();
    sshHosts.add.mockResolvedValue({ hostId: "ssh:controller", environmentId: "controller" });
    await expect(manage({ operation: "add-ssh-host", alias: "self" }, signal())).rejects.toThrow(
      "different SSH host",
    );
  });

  it("forgets an SSH host by closing its connection and rotating its key", async () => {
    const { manage, sshHosts, connections } = harness();
    await manage(
      { operation: "forget-host", environmentId: EnvironmentId.makeUnsafe("env-host") },
      signal(),
    );
    expect(connections.remove).toHaveBeenCalledWith("ssh:env-host");
    expect(sshHosts.forget).toHaveBeenCalledWith("env-host", expect.any(AbortSignal));
  });

  it("restarts only an SSH host id that matches its environment", async () => {
    const { manage, sshHosts } = harness();
    await expect(
      manage(
        {
          operation: "restart-ssh-host",
          hostId: "11111111-1111-4111-8111-111111111111",
          environmentId: EnvironmentId.makeUnsafe("env-host"),
        },
        signal(),
      ),
    ).rejects.toThrow("not an SSH host");
    await manage(
      {
        operation: "restart-ssh-host",
        hostId: "ssh:env-host",
        environmentId: EnvironmentId.makeUnsafe("env-host"),
      },
      signal(),
    );
    expect(sshHosts.restart).toHaveBeenCalledWith("ssh:env-host", expect.any(AbortSignal));
  });
});
