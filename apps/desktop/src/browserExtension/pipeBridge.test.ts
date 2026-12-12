// FILE: browserExtension/pipeBridge.test.ts
// Purpose: The desktop end of the `synara_browser_*` path: a tool call crosses the
//          private host pipe and reaches the extension relay once, with the caller's
//          thread, and a refused call comes back with a code the host can act on.
// Layer: Desktop browser extension relay

import * as Crypto from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { BrowserHostPipeServer } from "../browserUsePipeServer.ts";
import { BrowserExtensionError } from "./controller.ts";
import type { BrowserExtensionExecuteInput } from "./host.ts";

const CAPABILITY = Crypto.randomBytes(32).toString("base64");

interface ExecuteCall extends BrowserExtensionExecuteInput {}

function fakeHost(calls: ExecuteCall[]) {
  return {
    execute: async (input: ExecuteCall) => {
      calls.push(input);
      if (input.name === "synara_browser_read" && input.arguments.tabId === 99) {
        throw new BrowserExtensionError("TabNotOwned", "Tab 99 is not an agent tab.", 99);
      }
      return { tabId: 5, url: "https://example.test/", title: "Example" };
    },
    status: () => ({ connected: true }),
    pair: async () => ({ code: "ABCDEFGH", formatted: "ABCD-EFGH", expiresAt: "soon" }),
    revoke: () => true,
    updateSettings: (patch: unknown) => ({ patch }),
  };
}

const sockets: Array<{ destroy: () => void }> = [];
const servers: BrowserHostPipeServer[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) await server.dispose();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

/** Minimal framed JSON-RPC client over the private pipe. */
async function rpc(
  pipePath: string,
  calls: Array<{ method: string; params: Record<string, unknown> }>,
): Promise<Array<Record<string, unknown>>> {
  const { createConnection } = await import("node:net");
  const socket = createConnection(pipePath);
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  const answers: Array<Record<string, unknown>> = [];
  let buffer = Buffer.alloc(0);
  const waiters: Array<(value: Record<string, unknown>) => void> = [];
  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.byteLength >= 4) {
      const length = buffer.readUInt32LE(0);
      if (buffer.byteLength < 4 + length) return;
      const payload = buffer.subarray(4, 4 + length).toString("utf8");
      buffer = buffer.subarray(4 + length);
      const waiter = waiters.shift();
      if (waiter) waiter(JSON.parse(payload) as Record<string, unknown>);
      else answers.push(JSON.parse(payload) as Record<string, unknown>);
    }
  });
  for (const [index, call] of calls.entries()) {
    const reply = new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve));
    const frame = Buffer.from(
      JSON.stringify({ jsonrpc: "2.0", id: index + 1, method: call.method, params: call.params }),
      "utf8",
    );
    const header = Buffer.allocUnsafe(4);
    header.writeUInt32LE(frame.byteLength, 0);
    socket.write(Buffer.concat([header, frame]));
    answers.push(await reply);
  }
  socket.destroy();
  return answers;
}

async function startServer(extensionHost: unknown): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "synara-extension-pipe-"));
  directories.push(directory);
  const pipePath = join(directory, "browser.sock");
  const server = new BrowserHostPipeServer({} as never, {
    pipePath,
    capability: CAPABILITY,
    extensionHost: extensionHost as never,
  });
  await server.start();
  servers.push(server);
  return pipePath;
}

describe("extension tool calls over the host pipe", () => {
  it("routes a call to the relay once, with the caller's thread", async () => {
    const calls: ExecuteCall[] = [];
    const pipePath = await startServer(fakeHost(calls));
    const [info, reply] = await rpc(pipePath, [
      { method: "getInfo", params: { session_id: "session-a", capability: CAPABILITY } },
      {
        method: "executeExtensionTool",
        params: {
          session_id: "session-a",
          thread_id: "thread-1",
          name: "synara_browser_open",
          arguments: { url: "https://example.test/" },
          timeout_ms: 30_000,
        },
      },
    ]);
    expect(info?.result).toBeDefined();
    expect(reply?.error).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.name).toBe("synara_browser_open");
    expect(calls[0]?.threadId).toBe("thread-1");
    expect(calls[0]?.arguments).toEqual({ url: "https://example.test/" });
  });

  it("refuses a tool outside the family before it reaches the relay", async () => {
    const calls: ExecuteCall[] = [];
    const pipePath = await startServer(fakeHost(calls));
    const [, reply] = await rpc(pipePath, [
      { method: "getInfo", params: { session_id: "session-a", capability: CAPABILITY } },
      {
        method: "executeExtensionTool",
        params: {
          session_id: "session-a",
          thread_id: "thread-1",
          name: "browser_run",
          arguments: {},
        },
      },
    ]);
    expect(reply?.error).toBeDefined();
    expect(calls).toHaveLength(0);
  });

  it("refuses a call from a second thread on a bound connection", async () => {
    const calls: ExecuteCall[] = [];
    const pipePath = await startServer(fakeHost(calls));
    const [, , reply] = await rpc(pipePath, [
      { method: "getInfo", params: { session_id: "session-a", capability: CAPABILITY } },
      {
        method: "executeExtensionTool",
        params: {
          session_id: "session-a",
          thread_id: "thread-1",
          name: "synara_browser_open",
          arguments: {},
        },
      },
      {
        method: "executeExtensionTool",
        params: {
          session_id: "session-a",
          thread_id: "thread-2",
          name: "synara_browser_open",
          arguments: {},
        },
      },
    ]);
    expect(reply?.error).toMatchObject({ data: { error: { code: "BrowserTabScopeViolation" } } });
    expect(calls).toHaveLength(1);
  });

  it("carries a relay refusal's code back to the host", async () => {
    const calls: ExecuteCall[] = [];
    const pipePath = await startServer(fakeHost(calls));
    const [, reply] = await rpc(pipePath, [
      { method: "getInfo", params: { session_id: "session-a", capability: CAPABILITY } },
      {
        method: "executeExtensionTool",
        params: {
          session_id: "session-a",
          thread_id: "thread-1",
          name: "synara_browser_read",
          arguments: { tabId: 99 },
        },
      },
    ]);
    expect(reply?.error).toMatchObject({
      message: "Tab 99 is not an agent tab.",
      data: { code: "TabNotOwned" },
    });
  });

  it("has no method that lets an agent rewrite the site policy", async () => {
    const pipePath = await startServer(fakeHost([]));
    const [info, settings] = await rpc(pipePath, [
      { method: "getInfo", params: { session_id: "session-a", capability: CAPABILITY } },
      {
        method: "extensionSettings",
        params: { session_id: "session-a", settings: { blockedHosts: [], allowedHosts: [] } },
      },
    ]);
    expect(info?.result).toBeDefined();
    // The guard the agent obeys must not be writable over the channel it drives.
    expect(settings).toBeDefined();
    expect(settings?.result).toBeUndefined();
    expect(JSON.stringify(settings?.error)).toContain(
      "No handler registered for method: extensionSettings",
    );
  });

  it("answers pairing requests on the same private pipe", async () => {
    const pipePath = await startServer(fakeHost([]));
    const [pairing, status] = await rpc(pipePath, [
      { method: "extensionPair", params: {} },
      { method: "extensionStatus", params: {} },
    ]);
    expect(pairing?.result).toMatchObject({ formatted: "ABCD-EFGH" });
    expect(status?.result).toMatchObject({ connected: true });
  });
});
