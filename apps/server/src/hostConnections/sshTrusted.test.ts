import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { once } from "node:events";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { REMOTE_RESOURCE_PATH } from "@synara/shared/remoteResources";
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
import { sshCapabilityHeader } from "./sshTrustedProtocol";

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

async function setup(
  options: { environmentId?: string; localSessions?: SessionCredentialServiceShape } = {},
) {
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
    localSessions: options.localSessions ?? sessions(),
    remoteSessions,
  });
  cleanups.push(stop);
  await writeSshHostRecord(dir, {
    alias: "sandbox",
    port: 50_000,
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

  it("releases a connection on a transport error and accepts the next desktop session", async () => {
    const upgrades = vi.spyOn(WebSocketServer.prototype, "handleUpgrade");
    const { ssh, remoteSessions } = await setup();
    const first = await dial(ssh);
    cleanups.push(() => first.socket.terminate());
    const ingress = upgrades.mock.contexts.find(
      (server): server is WebSocketServer =>
        server instanceof WebSocketServer && server.options.noServer === true,
    );
    const accepted = [...ingress!.clients][0]!;
    const closed = once(first.socket, "close");

    accepted.emit("error", new Error("Connection reset"));
    await closed;
    await vi.waitFor(() => expect(remoteSessions.list()).toHaveLength(0));
    const next = await dial(ssh);
    cleanups.push(() => next.socket.terminate());
    expect(next.environmentId).toBe("env-host");
  });

  it("revokes a resource session that finishes opening after the client disconnects", async () => {
    const localSessions = sessions();
    const issuing = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const createServer = vi.spyOn(http, "createServer");
    const revoke = vi.fn(localSessions.revoke);
    await setup({
      localSessions: {
        ...localSessions,
        issue: (input) =>
          Effect.promise(async () => {
            issuing.resolve();
            await finish.promise;
          }).pipe(Effect.andThen(localSessions.issue(input))),
        revoke,
      },
    });
    const closed = Promise.withResolvers<void>();
    const ingress: http.Server = createServer.mock.results.at(-1)!.value;
    ingress.once("request", (_request, response) => response.once("close", closed.resolve));
    const reference = JSON.stringify({
      environmentId: "env-host",
      resource: { kind: "project-favicon", cwd: "/tmp" },
    });
    const abort = new AbortController();
    const request = fetch(
      `http://127.0.0.1:${forward.port}${REMOTE_RESOURCE_PATH}?${new URLSearchParams({ reference })}`,
      {
        signal: abort.signal,
        headers: { authorization: sshCapabilityHeader(forward.capability) },
      },
    );

    try {
      await issuing.promise;
      abort.abort();
      await expect(request).rejects.toThrow();
      await closed.promise;
    } finally {
      finish.resolve();
    }
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledExactlyOnceWith("session-1"));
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
