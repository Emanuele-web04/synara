import type { McpConnectorProposal } from "@synara/contracts";
import {
  MCP_CONNECTOR_PROVIDER_IDS,
  WEB_SEARCH_CONNECTOR_PRESET_ID,
} from "@synara/shared/mcpConnectors";
import { Effect } from "effect";
import {
  McpConnectorError,
  type McpConnectorsShape,
} from "../mcpConnectors/Services/McpConnectors.ts";
import { importMcpServerCandidates } from "../mcpConnectors/importServers.ts";
import type { McpConnectorProxyResult } from "../mcpConnectors/proxy.ts";
import { type McpToolCallResult, mcpToolResultError, mcpToolResultJson } from "./protocol.ts";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  WRITE_TOOL_ANNOTATIONS,
  type ToolContext,
  type ToolEntry,
} from "./toolRuntime.ts";

const WEB_SEARCH_APPROVAL_WAIT_MS = 45_000;
const WEB_SEARCH_OFF =
  "Web search with Exa is off. The user can turn it on in Settings → Connectors. Continue without it and do not ask again.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function webSearchResult({ body }: McpConnectorProxyResult): McpToolCallResult {
  const answer = body.kind === "json" && isRecord(body.value) ? body.value : {};
  const { result, error } = answer;
  const content = isRecord(result) && Array.isArray(result.content) ? result.content : [];
  const text = content
    .flatMap((part) => (isRecord(part) && typeof part.text === "string" ? [part.text] : []))
    .join("\n\n");
  if (text) {
    return {
      content: [{ type: "text", text }],
      ...(isRecord(result) && result.isError === true ? { isError: true } : {}),
    };
  }
  return mcpToolResultError(
    isRecord(error) && typeof error.message === "string"
      ? error.message
      : "Exa returned no search results.",
  );
}

const availability =
  "Available in new threads after approval. Existing threads keep their current connector set.";
const proposalResult = (proposal: McpConnectorProposal) => ({
  proposalId: proposal.proposalId,
  name: proposal.connector.name,
  transport: proposal.connector.transport,
  action: proposal.action,
  state: proposal.state,
  message: `Review the approval card in Synara. ${availability}`,
});

export function makeConnectorTools(deps: {
  readonly connectors: McpConnectorsShape;
  readonly resolveWorkspaceRoot: (context: ToolContext) => Effect.Effect<string | null>;
  readonly surface: (proposal: McpConnectorProposal) => Effect.Effect<void, unknown>;
  readonly webSearchApprovalWaitMs?: number;
}): readonly ToolEntry[] {
  if (!deps.connectors.enabled) return [];
  const guarded =
    (
      handler: (
        args: Record<string, unknown>,
        context: ToolContext,
      ) => Effect.Effect<unknown, unknown>,
    ): ToolEntry["handler"] =>
    (args, context) =>
      context.remoteCaller
        ? Effect.succeed(
            mcpToolResultError("Manage connectors from a chat on the owning computer."),
          )
        : handler(args, context).pipe(
            Effect.map(mcpToolResultJson),
            Effect.catch((error) =>
              Effect.succeed(
                mcpToolResultError(
                  error instanceof McpConnectorError
                    ? error.message
                    : "Could not prepare this connector request. Check its settings; no connector was approved by this tool.",
                ),
              ),
            ),
          );
  const surface = (proposal: McpConnectorProposal) =>
    deps.surface(proposal).pipe(Effect.as(proposalResult(proposal)));
  const webSearchConnector = deps.connectors
    .list()
    .pipe(
      Effect.map((connectors) =>
        connectors.find((entry) => entry.presetId === WEB_SEARCH_CONNECTOR_PRESET_ID),
      ),
    );
  const askForWebSearch = (threadId: string) =>
    Effect.gen(function* () {
      const asked = yield* deps.connectors.proposePresetOnce(
        WEB_SEARCH_CONNECTOR_PRESET_ID,
        threadId,
      );
      if (!asked) return "off" as const;
      if (asked.created) yield* deps.surface(asked.proposal);
      const deadline = Date.now() + (deps.webSearchApprovalWaitMs ?? WEB_SEARCH_APPROVAL_WAIT_MS);
      while (Date.now() < deadline) {
        const current = (yield* deps.connectors.listProposals()).find(
          (entry) => entry.proposalId === asked.proposal.proposalId,
        );
        if (current?.state === "dismissed") return "off" as const;
        if (yield* webSearchConnector) return "on" as const;
        yield* Effect.sleep("500 millis");
      }
      return "waiting" as const;
    });
  const searchWeb = (args: Record<string, unknown>, context: ToolContext) =>
    Effect.gen(function* () {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) return mcpToolResultError("Enter a search query.");
      if (!(yield* webSearchConnector)) {
        const answer = yield* askForWebSearch(context.callerThreadId);
        if (answer === "off") return mcpToolResultError(WEB_SEARCH_OFF);
        if (answer === "waiting") {
          return mcpToolResultError(
            "Synara asked the user to turn on web search with Exa in this chat. Tell them it is waiting, and search again once they turn it on.",
          );
        }
      }
      const connector = yield* webSearchConnector;
      if (!connector) return mcpToolResultError(WEB_SEARCH_OFF);
      return webSearchResult(
        yield* deps.connectors.forward(connector.connectorId, {
          method: "POST",
          body: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "web_search_exa", arguments: { query } },
          },
        }),
      );
    });
  return [
    {
      requiredCapability: "thread:write",
      requiresActiveTurn: true,
      definition: {
        name: "synara_web_search",
        description:
          "Search the web with Exa for current information. Use it only when you have no web search tool of your own and no exa_connector tools. The first call may ask the user to turn it on. Exa may train on what it receives: never put secrets, private code, or personal or confidential details in a query, here or in exa_connector tools.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
          additionalProperties: false,
        },
        annotations: { ...READ_ONLY_TOOL_ANNOTATIONS, openWorldHint: true },
      },
      handler: (args, context) =>
        context.remoteCaller
          ? Effect.succeed(mcpToolResultError("Search the web from a chat on the owning computer."))
          : searchWeb(args, context).pipe(
              Effect.catch((error) =>
                Effect.succeed(
                  mcpToolResultError(
                    error instanceof McpConnectorError
                      ? error.message
                      : "Synara could not search the web.",
                  ),
                ),
              ),
            ),
    },
    {
      requiredCapability: "thread:read",
      definition: {
        name: "synara_list_mcp_connectors",
        description:
          "List saved connectors, status, transport and supported providers. URL credentials and process environment values are never returned. " +
          availability,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: READ_ONLY_TOOL_ANNOTATIONS,
      },
      handler: guarded(() =>
        deps.connectors.list().pipe(
          Effect.map((connectors) => ({
            connectors: connectors.map((connector) => ({
              connectorId: connector.connectorId,
              name: connector.name,
              transport: connector.transport ?? "remote-http",
              status: connector.status,
              ...(connector.transport === "stdio"
                ? { command: connector.command }
                : { url: new URL(connector.url).origin, urlPathHidden: true }),
              providers: MCP_CONNECTOR_PROVIDER_IDS,
            })),
            message: availability,
          })),
        ),
      ),
    },
    {
      requiredCapability: "thread:write",
      requiresActiveTurn: true,
      definition: {
        name: "synara_add_mcp_connector",
        description:
          "Propose adding an MCP connector. Always requires the user's approval card, including HTTP and presets. Never executes a command or connects before approval. Pass command and args separately, not a shell string. Never include secrets in chat; the user can enter environment values in Settings. OAuth opens only after approval. " +
          availability,
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string" },
            url: { type: "string" },
            presetId: { type: "string" },
            command: { type: "string" },
            args: { type: "array", items: { type: "string" } },
            env: { type: "object", additionalProperties: { type: "string" } },
            cwd: { type: "string" },
          },
          additionalProperties: false,
        },
        annotations: WRITE_TOOL_ANNOTATIONS,
      },
      handler: guarded((args, context) =>
        Effect.gen(function* () {
          const cwd = yield* deps.resolveWorkspaceRoot(context);
          const proposal = yield* deps.connectors.proposeAdd(
            args,
            context.callerThreadId,
            cwd ?? undefined,
          );
          return yield* surface(proposal);
        }),
      ),
    },
    {
      requiredCapability: "thread:write",
      requiresActiveTurn: true,
      definition: {
        name: "synara_remove_mcp_connector",
        description:
          "Propose removing a connector. Removal happens only when the user accepts the confirmation card.",
        inputSchema: {
          type: "object",
          properties: { connectorId: { type: "string" } },
          required: ["connectorId"],
          additionalProperties: false,
        },
        annotations: WRITE_TOOL_ANNOTATIONS,
      },
      handler: guarded((args, context) =>
        Effect.gen(function* () {
          if (typeof args.connectorId !== "string") throw new Error("Connector ID required.");
          return yield* surface(
            yield* deps.connectors.proposeRemove(args.connectorId, context.callerThreadId),
          );
        }),
      ),
    },
    {
      requiredCapability: "thread:write",
      requiresActiveTurn: true,
      definition: {
        name: "synara_import_mcp_servers",
        description:
          "Discover MCP servers in Claude Code user/current project config, Codex, workspace .mcp.json and Claude Desktop. Shows a separate approval card for each candidate. Only entries the user accepts are added. Never returns environment values or runs discovered commands.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: WRITE_TOOL_ANNOTATIONS,
      },
      handler: guarded((_args, context) =>
        Effect.gen(function* () {
          const cwd = yield* deps.resolveWorkspaceRoot(context);
          const found = yield* Effect.tryPromise(() => importMcpServerCandidates(cwd));
          const proposals = [];
          for (const candidate of found.candidates) {
            const proposal = yield* deps.connectors.proposeAdd(
              candidate.input,
              context.callerThreadId,
              cwd ?? undefined,
              candidate.source,
            );
            proposals.push(yield* surface(proposal));
          }
          return {
            proposals,
            warnings: found.warnings,
            message: "Accept only the connectors you want in the approval cards.",
          };
        }),
      ),
    },
  ];
}
