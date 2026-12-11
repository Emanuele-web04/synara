import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WS_COMPATIBILITY_QUERY,
  WS_METHODS,
  type RemoteAccessRequest,
  type RemoteAccessResult,
  type RemotePairingStatus,
} from "@synara/contracts";
import {
  computeExternalMcpRuntimeProof,
  EXTERNAL_MCP_RUNTIME_CHALLENGE_HEADER,
} from "../externalMcp/runtimeProof";
import { controllerProtocol } from "../hostConnections/dialer";
import { requestLocalRemoteAccess, runRemotePairingCode, terminalSafeLabel } from "./cli";

it.each([true, false])(
  "negotiates with a separately identified owner process only after its runtime proof (valid=%s)",
  async (validProof) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-remote-cli-test-"));
    const secret = "isolated-runtime-secret-12345678901234567890";
    const peerInstance = "separate-server-process-instance";
    let upgraded = false;
    let received: unknown;
    const server = http.createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.url?.startsWith("/api/mcp/external/runtime-challenge")) {
        response.end(
          JSON.stringify({
            proof: computeExternalMcpRuntimeProof(
              validProof ? secret : "wrong",
              String(request.headers[EXTERNAL_MCP_RUNTIME_CHALLENGE_HEADER]),
            ),
          }),
        );
      } else {
        response.end(
          JSON.stringify({
            protocolEpoch: controllerProtocol.protocolEpoch,
            negotiatedRevision: controllerProtocol.maxRevision,
            serverBuild: "0.9.2",
            serverInstanceId: peerInstance,
            capabilities: controllerProtocol.requiredCapabilities,
          }),
        );
      }
    });
    const sockets = new WebSocketServer({ noServer: true });
    server.on("upgrade", (request, socket, head) => {
      upgraded = true;
      const query = new URL(request.url!, "http://localhost").searchParams;
      if (query.get(WS_COMPATIBILITY_QUERY.serverInstanceId) !== peerInstance) {
        socket.end("HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      sockets.handleUpgrade(request, socket, head, (ws) => {
        ws.on("message", (data) => {
          received = JSON.parse(data.toString());
          ws.send(
            JSON.stringify({
              _tag: "Exit",
              requestId: "1",
              exit: {
                _tag: "Success",
                value: {
                  kind: "host-state",
                  invitations: [],
                  devices: [],
                  rootExpiresAt: null,
                  rootNeedsRepair: true,
                },
              },
            }),
          );
        });
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test port");
      const stateDir = path.join(directory, "userdata");
      await fs.mkdir(stateDir, { mode: 0o700 });
      await fs.writeFile(
        path.join(stateDir, "server-runtime.json"),
        JSON.stringify({
          version: 1,
          pid: process.pid,
          host: "127.0.0.1",
          port: address.port,
          origin: `http://127.0.0.1:${address.port}`,
          startedAt: new Date().toISOString(),
          externalMcpRuntimeSecret: secret,
        }),
        { mode: 0o600 },
      );
      const result = requestLocalRemoteAccess(directory, { operation: "list" });
      if (validProof) {
        await expect(result).resolves.toMatchObject({ kind: "host-state", rootNeedsRepair: true });
        expect(received).toMatchObject({
          tag: WS_METHODS.hostsRemoteAccess,
          payload: { request: { operation: "list" } },
        });
      } else {
        await expect(result).rejects.toThrow("did not prove");
        expect(upgraded).toBe(false);
      }
    } finally {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(directory, { recursive: true, force: true });
    }
  },
);

describe("runRemotePairingCode", () => {
  const code = {
    kind: "pairing-code",
    code: "ABCD-2345",
    inviteId: "invite-1",
    expiresAt: "2026-12-11T12:09:00.000Z",
    rootFingerprint: "f1e2d3c4a5b6c7d8e9f0",
    accountAuthority: "https://api.example.com/api/v1",
  } as const;
  const device = {
    deviceJkt: "device-jkt",
    label: "iOS 27 iPhone",
    publicKey: { kty: "OKP", crv: "Ed25519", x: "device-public-key" },
  } as const;
  const invitation = (overrides: Partial<RemotePairingStatus> = {}) =>
    ({
      inviteId: code.inviteId,
      expiresAt: code.expiresAt,
      pendingDevice: null,
      approved: false,
      revoked: false,
      ...overrides,
    }) as RemotePairingStatus;
  const hostState = (...invitations: RemotePairingStatus[]) =>
    ({
      kind: "host-state",
      invitations,
      devices: [],
      rootExpiresAt: null,
      rootNeedsRepair: false,
    }) as RemoteAccessResult;

  /** Answers `create-code` with the code above and each `list` with the next state. */
  const scriptedHost = (...states: RemoteAccessResult[]) => {
    const operations: string[] = [];
    const request = async (input: RemoteAccessRequest): Promise<RemoteAccessResult> => {
      operations.push(input.operation);
      if (input.operation === "create-code") return code;
      return states.length > 1 ? states.shift()! : states[0]!;
    };
    return { request, operations };
  };
  const run = (request: (input: RemoteAccessRequest) => Promise<RemoteAccessResult>) => {
    const output: string[] = [];
    const done = runRemotePairingCode({
      request,
      write: (text) => output.push(text),
      commandPrefix: "synara --home-dir '/srv/synara home'",
      qr: false,
      wait: true,
    });
    return { done, output };
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-12-11T12:00:00.000Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses to create a code that would withdraw a request still waiting for approval", async () => {
    const host = scriptedHost(hostState(invitation({ inviteId: "older", pendingDevice: device })));
    await expect(run(host.request).done).rejects.toThrow(
      "synara --home-dir '/srv/synara home' remote approve --invite-id older --device-jkt device-jkt",
    );
    expect(host.operations).toEqual(["list"]);
  });

  it("prints the code for the phone and waits through a pending approval until the device joins", async () => {
    const host = scriptedHost(
      hostState(),
      hostState(invitation()),
      hostState(invitation({ pendingDevice: device })),
      hostState(invitation({ pendingDevice: device, approved: true })),
    );
    const { done, output } = run(host.request);
    await vi.advanceTimersByTimeAsync(3 * 2_000);
    await done;
    const text = output.join("");
    expect(text).toContain("Pairing code   ABCD-2345\nFingerprint    f1e2d3c4 a5b6c7d8 e9f0\n");
    expect(text).toContain(
      "Link           synara://connect#v=1&account=https%3A%2F%2Fapi.example.com&code=ABCD-2345&fingerprint=f1e2d3c4a5b6c7d8e9f0&expires=2026-12-11T12%3A09%3A00.000Z\n",
    );
    expect(text).toContain(
      "  synara --home-dir '/srv/synara home' remote approve --invite-id invite-1 --device-jkt device-jkt\n",
    );
    expect(text.endsWith("\niOS 27 iPhone is now connected to this host.\n")).toBe(true);
    expect(host.operations).toEqual(["list", "create-code", "list", "list", "list"]);
  });

  it.each([
    ["expires unused", invitation(), "expired before a device used it"],
    ["is withdrawn", invitation({ revoked: true }), "was withdrawn"],
  ])("stops waiting when the code %s", async (_name, status, message) => {
    const { done } = run(scriptedHost(hostState(), hostState(status)).request);
    const settled = expect(done).rejects.toThrow(message);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await settled;
  });
});

describe("terminalSafeLabel", () => {
  it("strips terminal control sequences from a device-chosen label", () => {
    expect(terminalSafeLabel("Emma's iPhone")).toBe("Emma's iPhone");
    expect(terminalSafeLabel("\u001b[2K\u001b[1AiPhone\u0007")).toBe("[2K[1AiPhone");
    expect(terminalSafeLabel("\u001b]52;c;ZXZpbA==\u0007")).toBe("]52;c;ZXZpbA==");
    expect(terminalSafeLabel("\u009b\u0000\n")).toBe("A device");
  });
});
