import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import WebSocket, { WebSocketServer } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionCredentialServiceShape } from "../auth/Services/SessionCredentialService";
import { RemoteSessionRegistry } from "../remoteSessions";

const forward = vi.hoisted(() => ({ port: 0, capability: "" }));
const bootstrap = vi.hoisted(() => ({
  ensureSshHost: vi.fn(async () => ({ running: "1.1.0", preferredInstalled: true })),
  readSshCapability: vi.fn(async () => forward.capability),
  copySshRuntime: vi.fn(),
  restartSshHost: vi.fn(),
  rotateSshCapability: vi.fn(),
}));

// `ssh -W` is replaced by a plain TCP stream to the ingress; everything above it is real.
vi.mock("./sshTransport", async (original) => ({
  ...(await original<typeof import("./sshTransport")>()),
  sshControllerEnabled: () => true,
  openSshStream: () => net.connect(forward.port, "127.0.0.1"),
}));
vi.mock("./sshBootstrap", () => ({ ...bootstrap, SSH_RUNTIME_UPLOAD_TIMEOUT_MS: 60_000 }));

import { controllerProtocol } from "./dialer";
import { writeSshHostRecord } from "./sshHostRecords";
import { makeSshHostRuntime } from "./sshHostRuntime";
import { startSshTrustedIngress } from "./sshTrustedIngress";

const binding = {
  controllerEnvironmentId: "controller",
  accountAuthority: "https://account.test",
  userId: "user-1",
  organizationId: "org-1",
};
const cleanups: Array<() => Promise<void> | void> = [];
let dir: string;
let issued: Array<Record<string, unknown>>;

function sessions(): SessionCredentialServiceShape {
  return {
    cookieName: "synara-test",
    issue: (input: Record<string, unknown>) => {
      issued.push(input);
      return Effect.succeed({
        sessionId: `session-${issued.length}`,
        token: "session-token",
        method: "bearer-session-token",
        client: { label: "ssh", deviceType: "unknown" },
        expiresAt: {} as never,
        role: "client" as const,
      });
    },
    issueWebSocketToken: () => Effect.succeed({ token: "ws-token", expiresAt: {} as never }),
    revoke: () => Effect.void,
  } as unknown as SessionCredentialServiceShape;
}

/** Stands in for the host's own `/ws`: it echoes, so a bridged frame proves the full path. */
async function localServer(): Promise<number> {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  server.on("connection", (socket) => socket.on("message", (data) => socket.send(data)));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise((resolve) => server.once("listening", resolve));
  return (server.address() as net.AddressInfo).port;
}

async function setup(options: { environmentId?: string } = {}) {
  const capabilityFile = join(dir, "ssh-capability");
  forward.capability = "c".repeat(43);
  await writeFile(capabilityFile, forward.capability, { mode: 0o600 });
  const free = net.createServer();
  await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
  forward.port = (free.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => free.close(() => resolve()));
  const remoteSessions = new RemoteSessionRegistry();
  const stop = await startSshTrustedIngress({
    port: forward.port,
    capabilityFile,
    environmentId: "env-host",
    listeningPort: await localServer(),
    localSessions: sessions(),
    remoteSessions,
  });
  cleanups.push(stop);
  await writeSshHostRecord(dir, {
    alias: "sandbox",
    port: forward.port,
    version: "1.1.0",
    environmentId: options.environmentId ?? "env-host",
    label: "sandbox",
    desired: true,
    addedAt: new Date().toISOString(),
    binding,
  });
  const ssh = makeSshHostRuntime({
    config: { host: "127.0.0.1", publicUrl: undefined, secretsDir: dir, stateDir: dir },
    desktopVersion: "1.1.0",
    readBinding: async () => binding,
    remoteEntitlement: async () => ({ leaseSeconds: 60 }),
  });
  return { ssh, capabilityFile, remoteSessions };
}

const dial = (ssh: ReturnType<typeof makeSshHostRuntime>, hostId = "ssh:env-host") =>
  ssh.dial(hostId, controllerProtocol, AbortSignal.timeout(5_000), {
    start: true,
    onEntitlementLost: () => {},
  });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "synara-ssh-trusted-"));
  issued = [];
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("SSH-trusted host sessions", () => {
  it("bridges the desktop as a remote client, never as the host's owner", async () => {
    const { ssh, remoteSessions } = await setup();
    const session = await dial(ssh);
    cleanups.push(() => session.socket.terminate());

    expect(session.environmentId).toBe("env-host");
    expect(session.transport).toBe("ssh");
    expect(issued).toEqual([
      expect.objectContaining({ role: "client", accessOrigin: "remote", subject: "ssh" }),
    ]);
    expect(remoteSessions.list()).toHaveLength(1);
    expect(remoteSessions.canAdmitRemoteSession()).toBe(true);
    const echoed = new Promise<string>((resolve) =>
      session.socket.once("message", (data) => resolve(data.toString())),
    );
    session.socket.send(JSON.stringify({ hello: "host" }));
    expect(await echoed).toBe('{"hello":"host"}');
  });

  it("refuses a desktop without the current capability, so rotation takes effect at once", async () => {
    const { ssh, capabilityFile } = await setup();
    await writeFile(capabilityFile, "r".repeat(43));
    await expect(dial(ssh)).rejects.toThrow("refused this desktop's session key");
    expect(issued).toEqual([]);

    const socket = new WebSocket(`ws://127.0.0.1:${forward.port}/ssh/v1/rpc`);
    const status = await new Promise<number>((resolve) =>
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode!)),
    );
    expect(status).toBe(401);
  });

  it("refuses a host whose runtime reports a different environment", async () => {
    const { ssh } = await setup({ environmentId: "env-recorded" });
    await expect(dial(ssh, "ssh:env-recorded")).rejects.toThrow("different Synara runtime");
  });
});
