import { beforeEach, describe, expect, it, vi } from "vitest";

// Fakes for the MCP client and the stdio transport, so no subprocess is spawned.
const fakes = vi.hoisted(() => {
  const state = {
    transportCloses: 0,
    clientCloses: 0,
    notifications: [] as string[],
    releaseTransportClose: undefined as (() => void) | undefined,
  };
  class FakeTransport {
    close() {
      state.transportCloses += 1;
      return new Promise<void>((resolve) => {
        state.releaseTransportClose = resolve;
      });
    }
  }
  class FakeClient {
    onclose: (() => void) | undefined;
    async connect() {}
    async close() {
      state.clientCloses += 1;
    }
    async notification(input: { method: string }) {
      state.notifications.push(input.method);
    }
    async request() {
      return {};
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

async function openSession(sessions: StdioConnectorSessions): Promise<string> {
  const result = await sessions.forward("connector-1", config, {
    ownerToken: "owner",
    method: "POST",
    body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
  });
  expect(result.status).toBe(200);
  return result.sessionId!;
}

describe("StdioConnectorSessions", () => {
  beforeEach(() => {
    fakes.state.transportCloses = 0;
    fakes.state.clientCloses = 0;
    fakes.state.notifications = [];
    fakes.state.releaseTransportClose = undefined;
  });

  it("treats a stopping session as expired and shares one teardown across closes", async () => {
    let ownerActive = true;
    const sessions = new StdioConnectorSessions(
      () => true,
      async () => undefined,
    );
    const sessionId = await openSession(sessions);

    // The sweep starts closing the session; its transport close is still pending.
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
    // Requests with an id get the same expiry as a JSON-RPC error.
    expect(request.body).toMatchObject({
      kind: "json",
      value: { id: 2, error: { message: expect.stringContaining("session expired") } },
    });

    // A concurrent DELETE and a second sweep join the running teardown.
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

    // Once closed, the session is gone for DELETE as well.
    const late = await sessions.forward("connector-1", config, {
      ownerToken: "owner",
      method: "DELETE",
      sessionId,
    });
    expect(late.status).toBe(404);
  });
});
