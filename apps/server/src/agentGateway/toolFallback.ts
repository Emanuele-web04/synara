/**
 * Find-and-call fallback for MCP clients that declare only part of the catalog.
 *
 * The Antigravity CLI sorts every attached MCP tool by size and declares the
 * smallest ones until a per-session budget is spent; the rest are reachable
 * only through its own `call_mcp_tool`, which models without deferred tool
 * loading never get. Large Synara schemas such as `synara_create_threads`
 * therefore never reach the model, however few connectors are attached.
 *
 * Two deliberately tiny tools close that gap: `synara_find_tools` returns the
 * schemas the client dropped, and `synara_call_tool` dispatches any catalog
 * tool by exact name through the ordinary `tools/call` path, so capability,
 * active-turn, availability, approval and audit rules apply unchanged.
 * Their definitions must stay small so they always sort into the budget.
 *
 * @module agentGateway/toolFallback
 */
import type { ProviderKind } from "@synara/contracts";

import type { McpToolDefinition } from "./protocol.ts";

export const FIND_TOOLS_TOOL_NAME = "synara_find_tools";
export const CALL_TOOL_TOOL_NAME = "synara_call_tool";

/** Providers verified to drop large MCP tools from what the model sees. */
const TOOL_BUDGET_PROVIDERS: ReadonlySet<ProviderKind> = new Set<ProviderKind>(["antigravity"]);

export const FIND_TOOLS_MAX_MATCHES = 5;

export function advertisesToolFallback(provider: ProviderKind): boolean {
  return TOOL_BUDGET_PROVIDERS.has(provider);
}

export function isToolFallbackName(name: string): boolean {
  return name === FIND_TOOLS_TOOL_NAME || name === CALL_TOOL_TOOL_NAME;
}

export const TOOL_FALLBACK_DEFINITIONS: ReadonlyArray<McpToolDefinition> = [
  {
    name: FIND_TOOLS_TOOL_NAME,
    description:
      "Find Synara tools missing from your tool list (e.g. synara_create_threads). No query lists every name; a query or exact name returns full schemas. Call them with synara_call_tool.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: CALL_TOOL_TOOL_NAME,
    description:
      "Call any Synara tool by exact name, including ones missing from your tool list. Get its schema from synara_find_tools first.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, arguments: { type: "object" } },
      required: ["name"],
      additionalProperties: false,
    },
  },
];

/**
 * Picks catalog tools for a query: an exact name wins alone; otherwise every
 * query word must appear in the tool's name or description, ranked by how
 * many words hit the name.
 */
export function matchToolsForQuery<T extends McpToolDefinition>(
  definitions: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const normalized = query.trim().toLowerCase();
  const exact = definitions.find((definition) => definition.name.toLowerCase() === normalized);
  if (exact) return [exact];
  const words = normalized.split(/[\s,]+/u).filter((word) => word.length > 0);
  if (words.length === 0) return [];
  return definitions
    .flatMap((definition) => {
      const name = definition.name.toLowerCase();
      const text = `${name} ${definition.description.toLowerCase()}`;
      if (!words.every((word) => text.includes(word))) return [];
      return [{ definition, score: words.filter((word) => name.includes(word)).length }];
    })
    .toSorted((left, right) => right.score - left.score)
    .slice(0, FIND_TOOLS_MAX_MATCHES)
    .map((entry) => entry.definition);
}
