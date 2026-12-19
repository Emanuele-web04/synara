import { beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => {
  const state = {
    connectCalls: 0,
    transportCloses: 0,
    clientCloses: 0,
    notifications: [] as string[],
    clients: [] as Array<{ onclose?: (() => void) | undefined }>,
    releaseTransportClose: undefined as (() => void) | undefined,
    pendingConnect: undefined as Promise<void> | undefined,
    resolveConnect: undefined as (() => void) | undefined,
  };
  class FakeTransport {
    close() {
      state.transportCloses += 1;
      if (state.releaseTransportClose) {
        return new Promise<void>((resolve) => {
          state.releaseTransportClose = resolve;
        });
      }
      return Promise.resolve();
    }
  }
  class FakeClient {
    onclose: (() => void) | undefined;
    constructor() {
      state.clients.push(this);
    }
    async connect() {
      state.connectCalls += 1;
      if (state.pendingConnect) await state.pendingConnect;
    }
    async close() {
      state.clientCloses += 1;
    }
    async notification(input: { method: string }) {
      state.notifications.push(input.method);
    }
    async request(input: { method: string }) {
      return { method: input.method, clientIndex: state.clients.indexOf(this) };
    }
    getServerCapabilities() {
      return {};
    }
    getServerVersion() {
      return { name: "fake", version: "1.0.0" };
    }
  }
  return { state, FakeTransport, FakeClient };
});

vi.mock("../platform/mcpStdioTransport.ts", () => ({ McpStdioTransport: fakes.FakeTransport }));
vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({ Client: fakes.FakeClient }));

import { StdioConnectorSessions } from "./stdio.ts";

const config = { transport: "stdio", command: "fake-mcp", args: [], env: {} } as never;

async function openSession(
  sessions: StdioConnectorSessions,
  ownerToken = "owner",
  cfg: unknown = config,
  signal?: AbortSignal,
): Promise<string> {
  const result = await sessions.forward("connector-1", cfg as never, {
    ownerToken,
    method: "POST",
    body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    ...(signal ? { signal } : {}),
  });
  expect(result.status).toBe(200);
  return result.sessionId!;
}

describe("StdioConnectorSessions", () => {
  beforeEach(() => {
    fakes.state.connectCalls = 0;
    fakes.state.transportCloses = 0;
    fakes.state.clientCloses = 0;
    fakes.state.notifications = [];
    fakes.state.clients = [];
    fakes.state.releaseTransportClose = undefined;
    fakes.state.pendingConnect = undefined;
    fakes.state.resolveConnect = undefined;
  });

  it("treats a stopping session as expired and shares one teardown across closes", async () => {
    fakes.state.releaseTransportClose = () => undefined;
    let ownerActive = true;
    const sessions = new StdioConnectorSessions(
      () => true,
      async () => undefined,
    );
    const sessionId = await openSession(sessions);

    ownerActive = false;
    const sweep = sessions.sweep(() => ownerActive);
    expect(fakes.state.transportCloses).toBe(1);

    const notification = await sessions.forward("connector-1", config, {
      ownerToken: "owner",
      method: "POST",
      sessionId,
      body: { jsonrpc: "2.0", method: "notifications/progress", params: {} },
    });
    expect(notification.status).toBe(404);
    expect(fakes.state.notifications).toEqual([]);

    const request = await sessions.forward("connector-1", config, {
      ownerToken: "owner",
      method: "POST",
      sessionId,
      body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    });
    expect(request.body).toMatchObject({
      kind: "json",
      value: { id: 2, error: { message: expect.stringContaining("session expired") } },
    });

    const deletion = sessions.forward("connector-1", config, {
      ownerToken: "owner",
      method: "DELETE",
      sessionId,
    });
    const secondSweep = sessions.sweep(() => ownerActive);
    await Promise.resolve();
    expect(fakes.state.transportCloses).toBe(1);

    fakes.state.releaseTransportClose?.();
    await Promise.all([sweep, secondSweep]);
    expect((await deletion).status).toBe(204);
    expect(fakes.state.transportCloses).toBe(1);
    expect(fakes.state.clientCloses).toBe(1);

    const late = await sessions.forward("connector-1", config, {
      ownerToken: "owner",
      method: "DELETE",
      sessionId,
    });
    expect(late.status).toBe(404);
  });

  it("deduplicates concurrent initialize calls and keeps upstream alive until last session closes", async () => {
    const statusEvents: boolean[] = [];
    const sessions = new StdioConnectorSessions(
      () => true,
      async (_id, available) => {
        statusEvents.push(available);
      },
    );
    fakes.state.pendingConnect = new Promise<void>((resolve) => {
      fakes.state.resolveConnect = resolve;
    });

    const pA = openSession(sessions, "owner-a");
    const pB = openSession(sessions, "owner-b");
    await Promise.resolve();
    await Promise.resolve();
    expect(fakes.state.connectCalls).toBe(1);

    fakes.state.resolveConnect?.();
    const [sessionA, sessionB] = await Promise.all([pA, pB]);
    expect(sessionA).not.toBe(sessionB);
    expect(statusEvents).toEqual([true]);

    const stolenDelete = await sessions.forward("connector-1", config, {
      ownerToken: "owner-a",
      method: "DELETE",
      sessionId: sessionB,
    });
    expect(stolenDelete.status).toBe(404);

    const closeA = await sessions.forward("connector-1", config, {
      ownerToken: "owner-a",
      method: "DELETE",
      sessionId: sessionA,
    });
    expect(closeA.status).toBe(204);
    expect(fakes.state.transportCloses).toBe(0);
    expect(fakes.state.clientCloses).toBe(0);

    const callB = await sessions.forward("connector-1", config, {
      ownerToken: "owner-b",
      method: "POST",
      sessionId: sessionB,
      body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    });
    expect(callB.status).toBe(200);

    const closeB = await sessions.forward("connector-1", config, {
      ownerToken: "owner-b",
      method: "DELETE",
      sessionId: sessionB,
    });
    expect(closeB.status).toBe(204);
    expect(fakes.state.transportCloses).toBe(1);
    expect(fakes.state.clientCloses).toBe(1);
  });

  it("keeps shared upstream alive when one concurrent initializer aborts, and closes it when the sole initializer aborts", async () => {
    const sessions = new StdioConnectorSessions(
      () => true,
      async () => undefined,
    );
    fakes.state.pendingConnect = new Promise<void>((resolve) => {
      fakes.state.resolveConnect = resolve;
    });

    const acA = new AbortController();
    const initA = sessions.forward("connector-1", config, {
      ownerToken: "owner-a",
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      signal: acA.signal,
    });
    const initB = sessions.forward("connector-1", config, {
      ownerToken: "owner-b",
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    });
    acA.abort();
    fakes.state.resolveConnect?.();
    const [resA, resB] = await Promise.all([initA, initB]);
    expect(resA.body).toMatchObject({ kind: "json", value: { error: expect.any(Object) } });
    expect(resB.status).toBe(200);
    expect(fakes.state.transportCloses).toBe(0);

    await sessions.forward("connector-1", config, {
      ownerToken: "owner-b",
      method: "DELETE",
      sessionId: resB.sessionId!,
    });
    expect(fakes.state.transportCloses).toBe(1);

    fakes.state.pendingConnect = new Promise<void>((resolve) => {
      fakes.state.resolveConnect = resolve;
    });
    const acSolo = new AbortController();
    const initSolo = sessions.forward("connector-1", config, {
      ownerToken: "owner-c",
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      signal: acSolo.signal,
    });
    acSolo.abort();
    fakes.state.resolveConnect?.();
    const resSolo = await initSolo;
    expect(resSolo.body).toMatchObject({ kind: "json", value: { error: expect.any(Object) } });
    expect(fakes.state.transportCloses).toBe(2);
    expect(fakes.state.clientCloses).toBe(2);
  });

  it("restarts the upstream and expires prior sessions when config changes", async () => {
    const sessions = new StdioConnectorSessions(
      () => true,
      async () => undefined,
    );
    const configV1 = {
      transport: "stdio",
      command: "fake-mcp",
      args: [],
      env: { K: "1" },
    } as never;
    const configV2 = {
      transport: "stdio",
      command: "fake-mcp",
      args: [],
      env: { K: "2" },
    } as never;

    const sessionA = await openSession(sessions, "owner-a", configV1);
    const sessionB = await openSession(sessions, "owner-b", configV2);

    expect(fakes.state.connectCalls).toBe(2);
    expect(fakes.state.transportCloses).toBe(1);

    const stale = await sessions.forward("connector-1", configV1, {
      ownerToken: "owner-a",
      method: "POST",
      sessionId: sessionA,
      body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    });
    expect(stale.body).toMatchObject({
      kind: "json",
      value: { id: 2, error: { message: expect.stringContaining("session expired") } },
    });

    const fresh = await sessions.forward("connector-1", configV2, {
      ownerToken: "owner-b",
      method: "POST",
      sessionId: sessionB,
      body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    });
    expect(fresh.status).toBe(200);
    expect(fresh.body).toMatchObject({ kind: "json", value: { result: { clientIndex: 1 } } });

    await sessions.dispose();
    expect(fakes.state.transportCloses).toBe(2);
  });

  it("expires all attached sessions on unexpected upstream close and recovers on next initialize", async () => {
    const statusEvents: boolean[] = [];
    const sessions = new StdioConnectorSessions(
      () => true,
      async (_id, available) => {
        statusEvents.push(available);
      },
    );
    const sessionA = await openSession(sessions, "owner-a");
    const sessionB = await openSession(sessions, "owner-b");
    expect(fakes.state.connectCalls).toBe(1);

    fakes.state.clients[0]?.onclose?.();
    expect(statusEvents).toEqual([true, false]);

    const afterCrashA = await sessions.forward("connector-1", config, {
      ownerToken: "owner-a",
      method: "POST",
      sessionId: sessionA,
      body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    });
    const afterCrashB = await sessions.forward("connector-1", config, {
      ownerToken: "owner-b",
      method: "POST",
      sessionId: sessionB,
      body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    });
    expect(afterCrashA.body).toMatchObject({
      kind: "json",
      value: { id: 2, error: { message: expect.stringContaining("session expired") } },
    });
    expect(afterCrashB.body).toMatchObject({
      kind: "json",
      value: { id: 2, error: { message: expect.stringContaining("session expired") } },
    });

    await openSession(sessions, "owner-a");
    expect(fakes.state.connectCalls).toBe(2);
    expect(statusEvents).toEqual([true, false, true]);
    await sessions.dispose();
  });

  it("waits for an in-flight teardown during dispose without double-closing", async () => {
    fakes.state.releaseTransportClose = () => undefined;
    const sessions = new StdioConnectorSessions(
      () => true,
      async () => undefined,
    );
    const sessionId = await openSession(sessions, "owner-a");

    const deletion = sessions.forward("connector-1", config, {
      ownerToken: "owner-a",
      method: "DELETE",
      sessionId,
    });
    await Promise.resolve();
    const disposing = sessions.dispose();
    await Promise.resolve();
    expect(fakes.state.transportCloses).toBe(1);

    fakes.state.releaseTransportClose?.();
    await Promise.all([deletion, disposing]);
    expect(fakes.state.transportCloses).toBe(1);
    expect(fakes.state.clientCloses).toBe(1);
  });
});
