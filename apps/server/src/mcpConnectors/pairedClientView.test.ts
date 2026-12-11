import {
  McpConnector,
  McpConnectorPairedProposal,
  type McpConnectorProposal,
} from "@synara/contracts";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  connectorsForPairedClient,
  PAIRED_CLIENT_HIDDEN_VALUE,
  proposalConnectorForPairedClient,
  proposalForPairedClient,
} from "./pairedClientView";

const connector = (url: string): McpConnector =>
  ({
    connectorId: "vercel",
    presetId: "vercel",
    name: "Vercel",
    url,
    serverName: "vercel_connector",
    authKind: "oauth",
    status: "connected",
    createdAt: "2026-10-16T10:00:00.000Z",
    updatedAt: "2026-10-16T10:00:00.000Z",
  }) as McpConnector;

describe("connectorsForPairedClient", () => {
  it("keeps only the origin of each connector URL", () => {
    const [view] = connectorsForPairedClient([
      connector("https://user:secret@mcp.example.com/sk-live-123/mcp?token=abc"),
    ]);
    expect(view && view.transport !== "stdio" ? view.url : null).toBe("https://mcp.example.com");
    expect(JSON.stringify(view)).not.toMatch(/secret|sk-live|token/);
    expect(view?.serverName).toBe("vercel_connector");
  });

  it("drops a connector whose URL has no origin", () => {
    expect(connectorsForPairedClient([connector("not a url"), connector("file:///etc")])).toEqual(
      [],
    );
  });
});

const stdioConnector = {
  connectorId: "proposal_local",
  presetId: null,
  name: "Local tools",
  serverName: "pending_connector",
  authKind: "none",
  status: "unreachable",
  createdAt: "2026-10-16T10:00:00.000Z",
  updatedAt: "2026-10-16T10:00:00.000Z",
  transport: "stdio",
  command: "/Users/ada/bin/secret-tool",
  args: ["--token", "sk-live-123"],
  cwd: "/Users/ada/private-project",
  envKeys: ["API_KEY"],
} satisfies McpConnector;

const proposal = (
  action: McpConnectorProposal["action"],
  connector: McpConnector,
): McpConnectorProposal => ({
  proposalId: "proposal-1",
  threadId: "thread-1",
  action,
  state: "pending",
  connector,
  source: "/Users/ada/private-project/.mcp.json",
});

describe("proposalForPairedClient", () => {
  it("keeps an HTTP connector's origin only and lets the device approve it", () => {
    const view = proposalForPairedClient(
      proposal("add", connector("https://user:secret@mcp.example.com/sk-live-123/mcp?token=abc")),
    );
    expect(view).toEqual({
      proposalId: "proposal-1",
      threadId: "thread-1",
      action: "add",
      state: "pending",
      name: "Vercel",
      presetId: "vercel",
      // Older hosts omit transport for remote HTTP connectors.
      transport: "remote-http",
      origin: "https://mcp.example.com",
      authKind: "oauth",
      pairedApprovable: true,
    });
    expect(Schema.decodeUnknownSync(McpConnectorPairedProposal)(view)).toEqual(view);
  });

  it("leaves adding a stdio connector to the owner and hides its process", () => {
    const add = proposalForPairedClient(proposal("add", stdioConnector));
    expect(add).toMatchObject({ transport: "stdio", origin: null, pairedApprovable: false });
    expect(JSON.stringify(add)).not.toMatch(/secret|sk-live|private|API_KEY|mcp\.json/);
    expect(proposalForPairedClient(proposal("remove", stdioConnector)).pairedApprovable).toBe(true);
  });
});

describe("proposalConnectorForPairedClient", () => {
  it("cuts an HTTP URL to its origin", () => {
    const view = proposalConnectorForPairedClient(
      connector("https://mcp.example.com/sk-live-123/mcp?token=abc"),
    );
    expect(view.transport !== "stdio" ? view.url : null).toBe("https://mcp.example.com");
  });

  it("keeps a stdio connector schema-valid with nothing of its process left", () => {
    const view = proposalConnectorForPairedClient(stdioConnector);
    const { cwd: _cwd, ...identity } = stdioConnector;
    expect(view).toStrictEqual({
      ...identity,
      command: PAIRED_CLIENT_HIDDEN_VALUE,
      args: [],
      envKeys: [],
    });
    expect(Schema.decodeUnknownSync(McpConnector)(view)).toEqual(view);
  });
});
