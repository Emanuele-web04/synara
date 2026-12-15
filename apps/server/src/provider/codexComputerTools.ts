/** Codex app-server projection of the gateway's most common desktop tools. */
import { listAgentGatewayMcpTools, SYNARA_MCP_SERVER_NAME } from "../agentGateway/mcpInjection.ts";
import type { AgentGatewayMcpConnection } from "../agentGateway/Services/AgentGatewayCredentials.ts";

// Only a small core is eager. The gateway still owns the rest of the catalog.
const eagerComputerTools = new Set([
  "computer_get_state",
  "computer_launch_app",
  "computer_run",
  "computer_scroll",
  "computer_type_text",
]);

export function isCodexEagerComputerTool(name: string): boolean {
  return eagerComputerTools.has(name);
}

export const CODEX_COMPUTER_RECEIPT_FORMAT =
  'Code Mode returns a string. For a result r, use: const [receipt, ...frames] = r.split("\\ndata:image/"); text(receipt); for (const frame of frames) image("data:image/" + frame); Parse only receipt as JSON.';

/** Use the leased catalog so native and MCP declarations share the same schemas. */
export async function listCodexEagerComputerTools(connection: AgentGatewayMcpConnection) {
  const tools = (await listAgentGatewayMcpTools({ connection, signal: AbortSignal.timeout(2_000) }))
    .filter(({ name }) => isCodexEagerComputerTool(name))
    .map((tool) => ({
      ...tool,
      ...(tool.name === "computer_launch_app"
        ? {}
        : { description: `${tool.description} ${CODEX_COMPUTER_RECEIPT_FORMAT}` }),
      type: "function" as const,
      deferLoading: false as const,
    }));
  if (tools.length !== eagerComputerTools.size) return undefined;
  return [
    {
      type: "namespace" as const,
      name: SYNARA_MCP_SERVER_NAME,
      description: "Synara native computer use. Uses the desktop's task and foreground approvals.",
      tools,
    },
  ];
}

type CodexToolContent =
  | { type: "inputText"; text: string }
  | { type: "inputImage"; imageUrl: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Preserve the gateway's refusal and image receipts on the app-server transport. */
export function codexComputerToolResult(result: unknown) {
  const contentItems =
    isRecord(result) && Array.isArray(result.content)
      ? result.content.flatMap((item): CodexToolContent[] => {
          if (!isRecord(item)) return [];
          if (item.type === "text" && typeof item.text === "string")
            return [{ type: "inputText", text: item.text }];
          if (
            item.type === "image" &&
            typeof item.data === "string" &&
            typeof item.mimeType === "string" &&
            /^image\/(png|jpeg|webp|gif)$/.test(item.mimeType)
          )
            return [{ type: "inputImage", imageUrl: `data:${item.mimeType};base64,${item.data}` }];
          return [];
        })
      : [];
  return contentItems.length > 0
    ? { contentItems, success: isRecord(result) && result.isError !== true }
    : codexComputerToolFailure(
        "The gateway did not return a usable receipt. Inspect before taking another action.",
      );
}

export function codexComputerToolFailure(text: string) {
  return { contentItems: [{ type: "inputText" as const, text }], success: false };
}
