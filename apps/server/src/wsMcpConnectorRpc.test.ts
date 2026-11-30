// FILE: wsMcpConnectorRpc.test.ts
// Purpose: Who may read and resolve connector proposals and relay a sign-in redirect:
//          the owner keeps full records; a paired device gets origins only, may approve
//          HTTP connectors, and never approves adding a stdio connector.
import {
  type McpConnector,
  MCP_CONNECTOR_OWNER_APPROVAL_REQUIRED_ERROR_CODE,
  type McpConnectorProposal,
  WS_METHODS,
  WsRpcError,
} from "@synara/contracts";
import { Effect, Schema } from "effect";
import { describe, expect, it, vi } from "vitest";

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

function setup(options: { readonly loopbackOnly?: boolean; readonly enabled?: boolean } = {}) {
  const resolveProposal = vi.fn((input: { proposalId: string; resolution: string }) => {
    const proposal = proposals[input.proposalId]!;
    return Effect.succeed({
      proposal: { ...proposal, state: input.resolution as "accepted" | "dismissed" },
      authorizationUrl: input.resolution === "accepted" ? AUTHORIZATION_URL : null,
    });
  });
  const completeAuthorization = vi.fn(() => Effect.succeed({ ok: true as const, name: "Example" }));
  const connectors = {
    enabled: options.enabled ?? true,
    list: () => Effect.succeed([]),
    listProposals: () => Effect.succeed(Object.values(proposals)),
    resolveProposal,
    completeAuthorization,
  } as unknown as McpConnectorsShape;
  const handlers = makeMcpConnectorRpcHandlers({
    connectors,
    loopbackOnly: options.loopbackOnly ?? true,
    toRpcError: (cause, fallbackMessage) =>
      Schema.is(WsRpcError)(cause) ? cause : new WsRpcError({ message: fallbackMessage }),
  });
  return { handlers, resolveProposal, completeAuthorization };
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
    const { handlers, resolveProposal } = setup({ loopbackOnly: false });
    for (const role of ["owner", "client"] as const) {
      const error = await failureAs(
        role,
        handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
          proposalId: "http-add",
          resolution: "accepted",
        }),
      );
      expect(error.message).toBe("Connectors can be managed only on the computer running Synara.");
    }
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

  it("refuses a paired device adding a stdio connector before anything runs", async () => {
    const { handlers, resolveProposal } = setup();
    for (const resolution of ["accepted", "dismissed"] as const) {
      const error = await failureAs(
        "client",
        handlers[WS_METHODS.serverResolveMcpConnectorProposal]({
          proposalId: "stdio-add",
          resolution,
        }),
      );
      expect(error.code).toBe(MCP_CONNECTOR_OWNER_APPROVAL_REQUIRED_ERROR_CODE);
      expect(error.message).toBe(
        "Approve this connector on the computer running Synara: it runs a command there.",
      );
    }
    expect(resolveProposal).not.toHaveBeenCalled();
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

  it("refuses off a loopback-only instance", async () => {
    const { handlers, completeAuthorization } = setup({ loopbackOnly: false });
    await failureAs(
      "client",
      handlers[WS_METHODS.serverCompleteMcpConnectorAuthorization]({ state: "state-1" }),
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
