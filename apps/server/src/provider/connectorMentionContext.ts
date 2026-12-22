import type { ProviderMentionReference } from "@synara/contracts";
import {
  isMcpConnectorMentionPath,
  serverNameFromMcpConnectorMentionPath,
} from "@synara/shared/mcpConnectors";

const MAX_CONNECTOR_MENTIONS = 20;
const MAX_CONNECTOR_NAME_CHARS = 60;

export interface ConnectorMentionProjection {
  readonly otherMentions: ReadonlyArray<ProviderMentionReference> | undefined;
  readonly contextBlocks: readonly string[];
}

function sanitizeConnectorName(name: string): string {
  return name
    .replace(/[\r\n<>]+/gu, " ")
    .trim()
    .slice(0, MAX_CONNECTOR_NAME_CHARS);
}

export function projectConnectorMentions(input: {
  readonly mentions: ReadonlyArray<ProviderMentionReference> | undefined;
  readonly enabled: boolean;
}): ConnectorMentionProjection {
  const mentions = input.mentions ?? [];
  const otherMentions = mentions.filter((mention) => !isMcpConnectorMentionPath(mention.path));
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const mention of mentions) {
    const serverName = serverNameFromMcpConnectorMentionPath(mention.path);
    if (!serverName || seen.has(serverName) || seen.size >= MAX_CONNECTOR_MENTIONS) continue;
    seen.add(serverName);
    lines.push(`- @${sanitizeConnectorName(mention.name)}: MCP server "${serverName}"`);
  }
  return {
    otherMentions: otherMentions.length > 0 ? otherMentions : undefined,
    contextBlocks:
      input.enabled && lines.length > 0
        ? [
            [
              "<mentioned_connectors>",
              "The user mentioned these connected services. Use the tools of the matching MCP server:",
              ...lines,
              "If a server is not available in this session, do not guess its results: tell the user to start a new chat, or to reconnect it in Settings → Connectors.",
              "</mentioned_connectors>",
            ].join("\n"),
          ]
        : [],
  };
}
