import { getEventListeners, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

const bootstrap = vi.hoisted(() => ({
  ensureSshHost: vi.fn(),
  copySshRuntime: vi.fn(),
  restartSshHost: vi.fn(),
  rotateSshCapability: vi.fn(),
  readSshCapability: vi.fn(),
}));

const transport = vi.hoisted(() => ({ openSshStream: vi.fn() }));

vi.mock("./sshBootstrap", () => ({ ...bootstrap, SSH_RUNTIME_UPLOAD_TIMEOUT_MS: 60_000 }));
vi.mock("./sshTransport", async (original) => ({
  ...(await original<typeof import("./sshTransport")>()),
  ...transport,
  sshControllerEnabled: () => true,
}));

import { controllerProtocol } from "./dialer";
import { classifyConnectionFailure } from "./failure";
import { readSshHostRecord, sshHostId, writeSshHostRecord } from "./sshHostRecords";
import { makeSshHostRuntime } from "./sshHostRuntime";

const binding = {
  controllerEnvironmentId: "controller",
  accountAuthority: "https://account.test",
  userId: "user-1",
  organizationId: "org-1",
};
let secretsDir: string;
let entitlement: ReturnType<typeof vi.fn>;

let servers: WebSocketServer[];

function runtime(overrides: Partial<Parameters<typeof makeSshHostRuntime>[0]> = {}) {
  return makeSshHostRuntime({
    config: { host: "127.0.0.1", publicUrl: undefined, secretsDir, stateDir: secretsDir },
    desktopVersion: "1.1.0",
    readBinding: async () => binding,
    remoteEntitlement: entitlement as never,
    upgradeDelayMs: 0,
    ...overrides,
  });
}

async function remoteHost(options: { readonly refuse?: boolean } = {}) {
  const server = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    verifyClient: () => !options.refuse,
  });
  servers.push(server);
  server.on("connection", (socket) =>
    socket.once("message", () =>
      socket.send(
        JSON.stringify({
          type: "session_ready",
          environmentId: "env-1",
          compatibility: {
            protocolEpoch: 1,
            negotiatedRevision: 1,
            serverBuild: "test",
            serverInstanceId: "test",
            capabilities: [],
          },
        }),
      ),
    ),
  );
  await once(server, "listening");
  transport.openSshStream.mockImplementation(() =>
    net.connect((server.address() as net.AddressInfo).port, "127.0.0.1"),
  );
  return server;
}

async function addRecord(environmentId: string, overrides: Partial<typeof binding> = {}) {
  await writeSshHostRecord(secretsDir, {
    alias: "sandbox",
    port: 50_000,
    version: "1.0.0",
    environmentId,
    label: "sandbox",
    desired: true,
    addedAt: "2026-12-01T00:00:00.000Z",
    binding: { ...binding, ...overrides },
  });
}

beforeEach(async () => {
  secretsDir = await mkdtemp(join(tmpdir(), "synara-ssh-hosts-"));
  entitlement = vi.fn(async () => ({ leaseSeconds: 60 }));
  servers = [];
  transport.openSshStream.mockReset();
  for (const mock of Object.values(bootstrap)) mock.mockReset();
  bootstrap.readSshCapability.mockResolvedValue("c".repeat(43));
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers) {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await rm(secretsDir, { recursive: true, force: true });
});

describe("makeSshHostRuntime", () => {
  it("lists only this account's SSH hosts, as account-shaped linked hosts", async () => {
    await addRecord("env-1");
    await addRecord("env-other", { userId: "someone-else" });
    const ssh = runtime();

    expect(await ssh.listHosts()).toEqual([
      expect.objectContaining({
        id: "ssh:env-1",
        environmentId: "env-1",
        kind: "ssh-managed",
        linked: true,
        mine: true,
        discoverable: false,
      }),
    ]);
    expect(await ssh.listPaired()).toEqual([{ hostId: "ssh:env-1", environmentId: "env-1" }]);
    expect(await ssh.listDesired()).toEqual([
      { hostId: "ssh:env-1", environmentId: "env-1", label: "sandbox" },
    ]);
    await ssh.setDesired("ssh:env-1", false);
    expect(await ssh.listDesired()).toEqual([]);
  });

  it("never touches the host when the account has no remote entitlement", async () => {
    await addRecord("env-1");
    entitlement.mockRejectedValue(
      new Error("Remote access requires an active Synara Alto subscription"),
    );
    const ssh = runtime();

    await expect(
      ssh.dial("ssh:env-1", {} as never, AbortSignal.timeout(1_000), {
        start: true,
        onEntitlementLost: () => {},
      }),
    ).rejects.toThrow("Alto");
    expect(bootstrap.ensureSshHost).not.toHaveBeenCalled();
    expect(bootstrap.readSshCapability).not.toHaveBeenCalled();
  });

  it("copies a newer runtime once in the background and does not retry a failed copy", async () => {
    await addRecord("env-1");
    bootstrap.ensureSshHost.mockResolvedValue({ running: "1.0.0", preferredInstalled: false });
    const upload = Promise.withResolvers<void>();
    bootstrap.copySshRuntime.mockImplementation(() => upload.promise);
    bootstrap.readSshCapability.mockRejectedValue(new Error("stop after ensure"));
    const ssh = runtime();
    const dial = () =>
      ssh
        .dial("ssh:env-1", {} as never, AbortSignal.timeout(1_000), {
          start: true,
          onEntitlementLost: () => {},
        })
        .catch(() => {});

    await dial();
    await vi.waitFor(() => expect(bootstrap.copySshRuntime).toHaveBeenCalledOnce());
    expect(await ssh.versions()).toEqual([
      { hostId: "ssh:env-1", running: "1.0.0", updateReady: false, updating: true },
    ]);
    upload.reject(new Error("no published runtime"));
    await vi.waitFor(async () => expect((await ssh.versions())[0]?.updating).toBe(false));
    await dial();
    expect((await ssh.versions())[0]?.updating).toBe(false);
    expect(bootstrap.copySshRuntime).toHaveBeenCalledTimes(1);
  });

  it("restarts onto the desktop version and reports it", async () => {
    await addRecord("env-1");
    bootstrap.restartSshHost.mockResolvedValue({ running: "1.1.0", preferredInstalled: true });
    const ssh = runtime();

    await ssh.restart("ssh:env-1", AbortSignal.timeout(1_000));
    expect(bootstrap.restartSshHost).toHaveBeenCalledWith(
      expect.objectContaining({ alias: "sandbox", environmentId: "env-1" }),
      expect.any(String),
      "1.1.0",
      expect.any(AbortSignal),
    );
    expect(await ssh.versions()).toEqual([
      { hostId: "ssh:env-1", running: "1.1.0", updateReady: false, updating: false },
    ]);
  });

  it("forgets a host and rotates its key so an earlier copy stops working", async () => {
    await addRecord("env-1");
    bootstrap.rotateSshCapability.mockResolvedValue(undefined);
    const ssh = runtime();

    await ssh.forget("env-1", AbortSignal.timeout(1_000));
    expect(await readSshHostRecord(secretsDir, binding, "env-1")).toBeUndefined();
    expect(bootstrap.rotateSshCapability).toHaveBeenCalledTimes(1);
    expect(await ssh.listHosts()).toEqual([]);
    expect(sshHostId("env-1")).toBe("ssh:env-1");
  });
});

it("keeps a forgotten host forgotten if the queued upgrade finishes", async () => {
  await addRecord("env-1");
  const copy = Promise.withResolvers<void>();
  bootstrap.ensureSshHost.mockResolvedValue({ running: "1.0.0", preferredInstalled: false });
  bootstrap.copySshRuntime.mockImplementation(() => copy.promise);
  bootstrap.readSshCapability.mockRejectedValue(new Error("stop after scheduling"));
  bootstrap.rotateSshCapability.mockResolvedValue(undefined);
  const ssh = runtime();
  await expect(
    ssh.dial("ssh:env-1", {} as never, AbortSignal.timeout(1000), {
      start: true,
      onEntitlementLost: () => {},
    }),
  ).rejects.toThrow("stop after scheduling");
  await vi.waitFor(() => expect(bootstrap.copySshRuntime).toHaveBeenCalled());
  await ssh.forget("env-1", AbortSignal.timeout(1000));
  expect(await ssh.listDesired()).toEqual([]);
  copy.resolve();
  expect(bootstrap.copySshRuntime.mock.calls[0]?.[0].signal.aborted).toBe(true);
  await copy.promise;
  expect(await ssh.listDesired()).toEqual([]);
});

it("checks Alto again on the next dial after a previous approval", async () => {
  await addRecord("env-1");
  const ssh = runtime();
  await ssh.requireEntitlement(binding);
  entitlement.mockRejectedValue(new Error("Alto expired"));
  await expect(
    ssh.dial("ssh:env-1", {} as never, AbortSignal.timeout(1000), {
      start: true,
      onEntitlementLost: () => {},
    }),
  ).rejects.toThrow("Alto expired");
  expect(bootstrap.ensureSshHost).not.toHaveBeenCalled();
});

describe("SSH session cleanup", () => {
  const dial = (ssh: ReturnType<typeof makeSshHostRuntime>, signal: AbortSignal) =>
    ssh.dial("ssh:env-1", controllerProtocol, signal, {
      start: false,
      onEntitlementLost: () => {},
    });

  it("rejects a session whose socket closed during the final account check", async () => {
    await addRecord("env-1");
    const server = await remoteHost();
    const ssh = runtime({
      entitlementRecheckMs: 5,
      readBinding: async () => {
        const stream = transport.openSshStream.mock.results[0]?.value as net.Socket | undefined;
        if (stream) {
          const closed = once(stream, "close");
          for (const socket of server.clients) socket.terminate();
          await closed;
          await nextTurn();
        }
        return binding;
      },
    });

    const failure = await dial(ssh, new AbortController().signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ message: "The SSH host closed the connection" });
    expect(classifyConnectionFailure(failure)).toBe("reconnecting");
    const checks = entitlement.mock.calls.length;
    await delay(40);
    expect(entitlement).toHaveBeenCalledTimes(checks);
  });

  it("rechecks the entitlement only while the session is open", async () => {
    await addRecord("env-1");
    await remoteHost();
    const session = await dial(runtime({ entitlementRecheckMs: 5 }), new AbortController().signal);
    const opened = entitlement.mock.calls.length;
    await vi.waitFor(() => expect(entitlement.mock.calls.length).toBeGreaterThan(opened));

    session.socket.terminate();
    await once(session.socket, "close");
    await delay(20);
    const checks = entitlement.mock.calls.length;
    await delay(40);
    expect(entitlement).toHaveBeenCalledTimes(checks);
  });

  it.each(["refused upgrade", "failed forward"])(
    "leaves no abort listener on the dial signal after a %s",
    async (reason) => {
      await addRecord("env-1");
      await remoteHost({ refuse: true });
      if (reason === "failed forward")
        transport.openSshStream.mockImplementation(() => {
          const stream = new PassThrough();
          process.nextTick(() => stream.destroy(new Error("The SSH forward closed.")));
          return stream;
        });
      const { signal } = new AbortController();

      await expect(dial(runtime(), signal)).rejects.toThrow(
        reason === "failed forward"
          ? "The SSH forward closed."
          : "The SSH host refused this desktop's session key",
      );
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
    },
  );

  it("cancels a dial whose signal was aborted before the socket opened", async () => {
    await addRecord("env-1");
    await remoteHost();
    await expect(dial(runtime(), AbortSignal.abort())).rejects.toThrow("SSH connection cancelled");
  });
});
