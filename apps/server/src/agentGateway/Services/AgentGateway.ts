import type { RemoteAgentCall } from "@synara/contracts";
import type { McpToolCallResult } from "../protocol";
import { ServiceMap } from "effect";
import type { Effect } from "effect";

export interface AgentGatewayHttpResult {
  readonly status: number;
  readonly body?: unknown;
}

export interface AgentGatewayShape {
  readonly handleRemoteTool?: (
    call: RemoteAgentCall,
    peerOwnerId: string,
  ) => Effect.Effect<McpToolCallResult>;
  readonly handleMcpPost: (input: {
    readonly authorizationHeader: string | undefined;
    readonly body: unknown;
  }) => Effect.Effect<AgentGatewayHttpResult>;
}

export class AgentGateway extends ServiceMap.Service<AgentGateway, AgentGatewayShape>()(
  "synara/agentGateway/Services/AgentGateway",
) {}
