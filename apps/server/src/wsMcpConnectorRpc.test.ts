// FILE: wsMcpConnectorRpc.test.ts
// Purpose: Who may read, resolve and manage connectors and relay a sign-in redirect:
//          the owner keeps full records on a loopback-only instance; a paired device gets
//          origins only, needs a loopback redirect URL, may approve, add, reconnect and
//          remove HTTP connectors and dismiss anything, and never adds or removes a stdio
//          connector.
import {
  type McpConnector,
  MCP_CONNECTOR_OWNER_APPROVAL_REQUIRED_ERROR_CODE,
  type McpConnectorProposal,
  WS_METHODS,
  WsRpcError,
} from "@synara/contracts";
import { Effect, Schema } from "effect";
import { describe, expect, it, vi } from "vitest";

import { makeAgentGatewayEndpoint } from "./agentGateway/Layers/AgentGatewayCredentials";
import { mcpConnectorRedirectUrl } from "./mcpConnectors/Layers/McpConnectors";
import type { McpConnectorsShape } from "./mcpConnectors/Services/McpConnectors";
import { CurrentWsSessionRole, type WsSessionRole } from "./wsConnectionSessions";
import { makeMcpConnectorRpcHandlers } from "./wsMcpConnectorRpc";

const common = {
  presetId: null,
  serverName: "pending_connector",
  authKind: "oauth",
  status: "unreachable",
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
} as const;

const httpConnector: McpConnector = {
  ...common,
  connectorId: "proposal_http",
  name: "Example",
  transport: "remote-http",
  url: "https://mcp.example.com/sk-live-123/mcp?token=abc",
};

const stdioConnector: McpConnector = {
  ...common,
  authKind: "none",
  connectorId: "proposal_stdio",
  name: "Local tools",
  transport: "stdio",
  command: "/Users/ada/bin/secret-tool",
  args: ["--token", "sk-live-456"],
  cwd: "/Users/ada/private-project",
  envKeys: ["API_KEY"],
};

const proposals: Record<string, McpConnectorProposal> = {
  "http-add": {
    proposalId: "http-add",
    threadId: "thread-1",
    action: "add",
    state: "pending",
    connector: httpConnector,
    source: "/Users/ada/private-project/.mcp.json",
  },
  "stdio-add": {
    proposalId: "stdio-add",
    threadId: "thread-1",
    action: "add",
    state: "pending",
    connector: stdioConnector,
  },
  "stdio-remove": {
    proposalId: "stdio-remove",
    threadId: "thread-1",
    action: "remove",
    state: "pending",
    connector: stdioConnector,
  },
};

const AUTHORIZATION_URL = "https://auth.example.com/authorize?state=abc";

const REDIRECT_NOT_LOOPBACK_MESSAGE =
  "Connector sign-in on this server returns to a network address, not loopback. Manage connectors on the computer running Synara.";

/** `bindHost` is the server's `--host`; the redirect URL follows the gateway endpoint. */
function setup(
  options: {
    readonly loopbackOnly?: boolean;
    readonly enabled?: boolean;
    readonly bindHost?: string | undefined;
  } = {},
) {
  const resolveProposal = vi.fn((input: { proposalId: string; resolution: string }) => {
    const proposal = proposals[input.proposalId]!;
    return Effect.succeed({
      proposal: { ...proposal, state: input.resolution as "accepted" | "dismissed" },
      authorizationUrl: input.resolution === "accepted" ? AUTHORIZATION_URL : null,
    });
  });
  const completeAuthorization = vi.fn(() => Effect.succeed({ ok: true as const, name: "Example" }));
  // An open server connects at once; a saved connector signs in again.
  const connect = vi.fn((_input: unknown, _options?: unknown) =>
    Effect.succeed({ authorizationUrl: null, connector: httpConnector }),
  );
  const reconnect = vi.fn((_connectorId: string, _options?: unknown) =>
    Effect.succeed({ authorizationUrl: AUTHORIZATION_URL, connector: null }),
  );
  const disconnect = vi.fn((_connectorId: string) => Effect.succeed(true));
  const connectors = {
    enabled: options.enabled ?? true,
    list: () => Effect.succeed([httpConnector, stdioConnector]),
    connect,
    reconnect,
    disconnect,
    listProposals: () => Effect.succeed(Object.values(proposals)),
    resolveProposal,
    completeAuthorization,
    setup: () =>
      Effect.succeed({
        redirectUrl: mcpConnectorRedirectUrl(makeAgentGatewayEndpoint(options.bindHost, 3773).url),
      }),
  } as unknown as McpConnectorsShape;
  const handlers = makeMcpConnectorRpcHandlers({
    connectors,
    loopbackOnly: options.loopbackOnly ?? true,
    toRpcError: (cause, fallbackMessage) =>
      Schema.is(WsRpcError)(cause) ? cause : new WsRpcError({ message: fallbackMessage }),
  });
  return { handlers, resolveProposal, completeAuthorization, connect, reconnect, disconnect };
}

const as = <A, E>(role: WsSessionRole, effect: Effect.Effect<A, E, never>) =>
  Effect.runPromise(effect.pipe(Effect.provideService(CurrentWsSessionRole, role)));
const failureAs = <A, E>(role: WsSessionRole, effect: Effect.Effect<A, E, never>) =>
  Effect.runPromise(effect.pipe(Effect.flip, Effect.provideService(CurrentWsSessionRole, role)));

describe("server.getMcpConnectorProposal", () => {
  it("gives any session the slim card with the URL origin only", async () => {
    const { handlers } = setup();
    for (const role of ["client", "owner"] as const) {
      const view = await as(
        role,
        handlers[WS_METHODS.serverGetMcpConnectorProposal]({ proposalId: "http-add" }),
      );
      expect(view).toEqual({
        proposalId: "http-add",
        threadId: "thread-1",
        action: "add",
        state: "pending",
        name: "Example",
        presetId: null,
        transport: "remote-http",
        origin: "https://mcp.example.com",
        authKind: "oauth",
        pairedApprovable: true,
      });
    }
    expect(
      await as(
        "client",
        handlers[WS_METHODS.serverGetMcpConnectorProposal]({ proposalId: "stdio-add" }),
      ),
    ).toMatchObject({ transport: "stdio", origin: null, pairedApprovable: false });
    expect(
      await as(
        "client",
        handlers[WS_METHODS.serverGetMcpConnectorProposal]({ proposalId: "unknown" }),
      ),
    ).toBeNull();
  });

  it("refuses when connectors are off", async () => {
    const { handlers } = setup({ enabled: false });
    const error = await failureAs(
      "client",
      handlers[WS_METHODS.serverGetMcpConnectorProposal]({ proposalId: "http-add" }),
    );
    expect(error.code).toBe("mcp-connectors-unavailable");
  });
});

describe("server.resolveMcpConnectorProposal", () => {
  it("returns the owner's full record unchanged", async () => {
    const { handlers, resolveProposal } = setup();
    const result = await as(
      "owner",
      handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
        proposalId: "stdio-add",
        resolution: "accepted",
      }),
    );
    expect(result).toEqual({
      proposal: { ...proposals["stdio-add"], state: "accepted" },
      authorizationUrl: AUTHORIZATION_URL,
    });
    expect(resolveProposal).toHaveBeenCalledTimes(1);
  });

  it("keeps the owner on a loopback-only instance", async () => {
    const { handlers, resolveProposal } = setup({ loopbackOnly: false, bindHost: "0.0.0.0" });
    const error = await failureAs(
      "owner",
      handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
        proposalId: "http-add",
        resolution: "accepted",
      }),
    );
    expect(error.message).toBe("Connectors can be managed only on the computer running Synara.");
    expect(resolveProposal).not.toHaveBeenCalled();
  });

  it("lets a paired device resolve whenever the sign-in redirect is loopback, whatever the bind", async () => {
    for (const bindHost of [undefined, "0.0.0.0", "::", "127.0.0.1", "::1", "localhost"]) {
      const { handlers, resolveProposal } = setup({ loopbackOnly: false, bindHost });
      const result = await as(
        "client",
        handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
          proposalId: "http-add",
          resolution: "accepted",
        }),
      );
      expect(result.authorizationUrl).toBe(AUTHORIZATION_URL);
      expect(resolveProposal).toHaveBeenCalledTimes(1);
    }
  });

  it("refuses a paired device when the sign-in redirect goes to a LAN host", async () => {
    const { handlers, resolveProposal } = setup({ loopbackOnly: false, bindHost: "192.168.1.50" });
    const error = await failureAs(
      "client",
      handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
        proposalId: "http-add",
        resolution: "accepted",
      }),
    );
    expect(error.message).toBe(REDIRECT_NOT_LOOPBACK_MESSAGE);
    expect(resolveProposal).not.toHaveBeenCalled();
  });

  it("lets a paired device approve an HTTP connector with its sign-in link and origin only", async () => {
    const { handlers } = setup();
    const result = await as(
      "client",
      handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
        proposalId: "http-add",
        resolution: "accepted",
      }),
    );
    expect(result.authorizationUrl).toBe(AUTHORIZATION_URL);
    expect(result.proposal).toEqual({
      proposalId: "http-add",
      threadId: "thread-1",
      action: "add",
      state: "accepted",
      connector: { ...httpConnector, url: "https://mcp.example.com" },
    });
  });

  it("refuses a paired device accepting a stdio connector before anything runs", async () => {
    const { handlers, resolveProposal } = setup();
    const error = await failureAs(
      "client",
      handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
        proposalId: "stdio-add",
        resolution: "accepted",
      }),
    );
    expect(error.code).toBe(MCP_CONNECTOR_OWNER_APPROVAL_REQUIRED_ERROR_CODE);
    expect(error.message).toBe(
      "Approve this connector on the computer running Synara: it runs a command there.",
    );
    expect(resolveProposal).not.toHaveBeenCalled();
  });

  it("lets a paired device dismiss a stdio connector without seeing its process", async () => {
    const { handlers, resolveProposal } = setup();
    const result = await as(
      "client",
      handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
        proposalId: "stdio-add",
        resolution: "dismissed",
      }),
    );
    expect(resolveProposal).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ proposal: { state: "dismissed" }, authorizationUrl: null });
    expect(JSON.stringify(result.proposal)).not.toMatch(/secret|sk-live|private|API_KEY/);
  });

  it("lets a paired device remove a stdio connector without seeing its process", async () => {
    const { handlers } = setup();
    const result = await as(
      "client",
      handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
        proposalId: "stdio-remove",
        resolution: "accepted",
      }),
    );
    expect(result.proposal.state).toBe("accepted");
    expect(JSON.stringify(result.proposal)).not.toMatch(/secret|sk-live|private|API_KEY/);
  });
});

describe("server.completeMcpConnectorAuthorization", () => {
  it("relays the redirect to the same single-use state check as the browser callback", async () => {
    const { handlers, completeAuthorization } = setup();
    const outcome = await as(
      "client",
      handlers[WS_METHODS.serverCompleteMcpConnectorAuthorization]({
        state: "state-1",
        code: "code-1",
      }),
    );
    expect(outcome).toEqual({ ok: true, name: "Example" });
    expect(completeAuthorization).toHaveBeenCalledWith({
      state: "state-1",
      code: "code-1",
      error: undefined,
      errorDescription: undefined,
    });
  });

  it("relays from a paired device on a wildcard bind, whose redirect stays loopback", async () => {
    const { handlers, completeAuthorization } = setup({ loopbackOnly: false, bindHost: "0.0.0.0" });
    expect(
      await as(
        "client",
        handlers[WS_METHODS.serverCompleteMcpConnectorAuthorization]({ state: "state-1" }),
      ),
    ).toEqual({ ok: true, name: "Example" });
    expect(completeAuthorization).toHaveBeenCalledTimes(1);
  });

  it("refuses a paired device when the redirect goes to a LAN host, and the owner off loopback-only", async () => {
    const { handlers, completeAuthorization } = setup({
      loopbackOnly: false,
      bindHost: "192.168.1.50",
    });
    const clientError = await failureAs(
      "client",
      handlers[WS_METHODS.serverCompleteMcpConnectorAuthorization]({ state: "state-1" }),
    );
    expect(clientError.message).toBe(REDIRECT_NOT_LOOPBACK_MESSAGE);
    const ownerError = await failureAs(
      "owner",
      handlers[WS_METHODS.serverCompleteMcpConnectorAuthorization]({ state: "state-1" }),
    );
    expect(ownerError.message).toBe(
      "Connectors can be managed only on the computer running Synara.",
    );
    expect(completeAuthorization).not.toHaveBeenCalled();
  });
});

it("keeps listing proposals for the owner", async () => {
  const { handlers } = setup();
  const error = await failureAs("client", handlers[WS_METHODS.serverListMcpConnectorProposals]());
  expect(error.message).toBe("Owner authorization is required for this operation.");
  expect(await as("owner", handlers[WS_METHODS.serverListMcpConnectorProposals]())).toEqual(
    Object.values(proposals),
  );
});

describe("connector management", () => {
  const MANAGE_ON_HOST_MESSAGE = "Connectors can be managed only on the computer running Synara.";

  it("lets a paired device add a URL it typed and see the new connector's origin only", async () => {
    const { handlers, connect } = setup();
    const input = { url: "https://mcp.example.com/sk-live-123/mcp?token=abc", name: "Example" };
    const result = await as("client", handlers[WS_METHODS.serverConnectMcpConnector](input));
    expect(connect).toHaveBeenCalledWith(input, { pairedDevice: true, urlFromPairedDevice: true });
    expect(result).toEqual({
      authorizationUrl: null,
      connector: { ...httpConnector, url: "https://mcp.example.com" },
    });
  });

  it("keeps a catalog connector's sign-in link checked like any host URL", async () => {
    const { handlers, connect } = setup();
    await as("client", handlers[WS_METHODS.serverConnectMcpConnector]({ presetId: "linear" }));
    expect(connect).toHaveBeenCalledWith(
      { presetId: "linear" },
      { pairedDevice: true, urlFromPairedDevice: false },
    );
  });

  it("reconnects a paired device by id, on the URL this computer saved", async () => {
    const { handlers, connect, reconnect } = setup();
    const result = await as(
      "client",
      handlers[WS_METHODS.serverConnectMcpConnector]({ connectorId: "proposal_http" }),
    );
    expect(reconnect).toHaveBeenCalledWith("proposal_http", { pairedDevice: true });
    expect(connect).not.toHaveBeenCalled();
    expect(result).toEqual({ authorizationUrl: AUTHORIZATION_URL, connector: null });
  });

  it("refuses a paired device adding a stdio connector before anything runs", async () => {
    const { handlers, connect } = setup();
    const error = await failureAs(
      "client",
      handlers[WS_METHODS.serverConnectMcpConnector]({
        name: "Local tools",
        command: "/usr/bin/env",
        args: ["node", "server.js"],
      }),
    );
    expect(error.code).toBe(MCP_CONNECTOR_OWNER_APPROVAL_REQUIRED_ERROR_CODE);
    expect(connect).not.toHaveBeenCalled();
  });

  it("lets a paired device remove an HTTP connector but not a stdio one", async () => {
    const { handlers, disconnect } = setup();
    expect(
      await as(
        "client",
        handlers[WS_METHODS.serverDisconnectMcpConnector]({ connectorId: "proposal_http" }),
      ),
    ).toEqual({ disconnected: true });
    const error = await failureAs(
      "client",
      handlers[WS_METHODS.serverDisconnectMcpConnector]({ connectorId: "proposal_stdio" }),
    );
    expect(error.code).toBe(MCP_CONNECTOR_OWNER_APPROVAL_REQUIRED_ERROR_CODE);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledWith("proposal_http");
  });

  it("answers a paired device whenever sign-in returns to loopback, whatever the bind", async () => {
    for (const bindHost of [undefined, "0.0.0.0"]) {
      const { handlers } = setup({ loopbackOnly: false, bindHost });
      const { redirectUrl } = await as("client", handlers[WS_METHODS.serverGetMcpConnectorSetup]());
      expect(new URL(redirectUrl).hostname).toBe("127.0.0.1");
    }
  });

  it("refuses a paired device every change when the sign-in redirect goes to a LAN host", async () => {
    const { handlers, connect, reconnect, disconnect } = setup({
      loopbackOnly: false,
      bindHost: "192.168.1.50",
    });
    const errors = await Promise.all([
      failureAs("client", handlers[WS_METHODS.serverGetMcpConnectorSetup]()),
      failureAs(
        "client",
        handlers[WS_METHODS.serverConnectMcpConnector]({ url: "https://mcp.example.com/" }),
      ),
      failureAs(
        "client",
        handlers[WS_METHODS.serverConnectMcpConnector]({ connectorId: "proposal_http" }),
      ),
      failureAs(
        "client",
        handlers[WS_METHODS.serverDisconnectMcpConnector]({ connectorId: "proposal_http" }),
      ),
    ]);
    expect(errors.map((error) => error.message)).toEqual(
      Array(4).fill(REDIRECT_NOT_LOOPBACK_MESSAGE),
    );
    expect(connect).not.toHaveBeenCalled();
    expect(reconnect).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("keeps the owner's full records on a loopback-only instance only", async () => {
    const { handlers, connect } = setup();
    const input = { url: "https://mcp.example.com/sk-live-123/mcp?token=abc" };
    expect(await as("owner", handlers[WS_METHODS.serverConnectMcpConnector](input))).toEqual({
      authorizationUrl: null,
      connector: httpConnector,
    });
    expect(connect).toHaveBeenCalledWith(input, {
      pairedDevice: false,
      urlFromPairedDevice: false,
    });

    const remote = setup({ loopbackOnly: false });
    const errors = await Promise.all([
      failureAs("owner", remote.handlers[WS_METHODS.serverConnectMcpConnector](input)),
      failureAs("owner", remote.handlers[WS_METHODS.serverGetMcpConnectorSetup]()),
      failureAs(
        "owner",
        remote.handlers[WS_METHODS.serverDisconnectMcpConnector]({ connectorId: "proposal_http" }),
      ),
    ]);
    expect(errors.map((error) => error.message)).toEqual(Array(3).fill(MANAGE_ON_HOST_MESSAGE));
    expect(remote.connect).not.toHaveBeenCalled();
    expect(remote.disconnect).not.toHaveBeenCalled();
  });
});
