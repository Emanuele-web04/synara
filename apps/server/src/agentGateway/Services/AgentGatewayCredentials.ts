import type { ProviderKind, ThreadId } from "@synara/contracts";
import { ServiceMap } from "effect";
import type {
  AgentGatewaySessionIdentity,
  AgentGatewayRetiredWriteAuthority,
  AgentGatewayWriteAuthority,
  AgentGatewayCapability,
} from "./AgentGatewaySessionRegistry.ts";
import type {
  AgentGatewayCancellation,
  AgentGatewayInFlightRequestRegistration,
  AgentGatewayInFlightRequestSelector,
} from "../inFlightRequestRegistry.ts";

export interface AgentGatewayMcpConnection {
  readonly url: string;
  readonly bearerToken: string;
  readonly connectors?: ReadonlyArray<AgentGatewayConnectorServer>;
}

export interface AgentGatewayConnectorServer {
  readonly name: string;
  readonly url: string;
}

export interface AgentGatewayConnectorRegistration {
  readonly name: string;
  readonly connectorId: string;
}

export interface AgentGatewayStdioProxySpawn {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export interface AgentGatewayCredentialsShape {
  readonly mcpEndpointUrl: string;
  readonly setListeningPort: (port: number) => void;
  readonly issueSessionToken: (
    threadId: ThreadId,
    provider: ProviderKind,
    options?: { readonly additionalCapabilities?: readonly AgentGatewayCapability[] },
  ) => string;
  readonly verifySessionToken: (token: string) => string | null;
  readonly verifySession: (token: string) => AgentGatewaySessionIdentity | null;
  /** One-shot credential a stdio proxy swaps for the bearer, so the provider process never sees the bearer. */
  readonly issueStdioBootstrapToken: (sessionToken: string) => string | null;
  readonly exchangeStdioBootstrapToken: (bootstrapToken: string) => string | null;
  readonly bindWriteAuthority: (token: string, turnId: string) => AgentGatewayWriteAuthority | null;
  readonly verifyWriteAuthority: (authority: AgentGatewayWriteAuthority) => boolean;
  readonly registerInFlightRequest: (
    registration: AgentGatewayInFlightRequestRegistration,
  ) => () => void;
  readonly cancelInFlightRequests: (
    selector: AgentGatewayInFlightRequestSelector,
  ) => AgentGatewayCancellation;
  readonly cancelSessionTurnRequests: (token: string, turnId: string) => Promise<void>;
  /** Authority retirement is synchronous; the promise covers only in-flight drainage. */
  readonly retireSessionTurn: (token: string, turnId: string) => Promise<void>;
  readonly listRetiredWriteAuthorities?: (
    threadId: string,
  ) => ReadonlyArray<AgentGatewayRetiredWriteAuthority>;
  readonly revokeSessionToken: (token: string) => void;
  readonly connectionForThread: (
    threadId: ThreadId,
    provider: ProviderKind,
    options?: { readonly additionalCapabilities?: readonly AgentGatewayCapability[] },
  ) => AgentGatewayMcpConnection;
  readonly stdioProxy: AgentGatewayStdioProxySpawn;
  /** Sessions keep the connector set they started with; the proxy refuses connectors removed since. */
  readonly setConnectorServers?: (
    registrations: ReadonlyArray<AgentGatewayConnectorRegistration>,
  ) => void;
  readonly canUseConnector?: (token: string, connectorId: string) => boolean;
}

export class AgentGatewayCredentials extends ServiceMap.Service<
  AgentGatewayCredentials,
  AgentGatewayCredentialsShape
>()("synara/agentGateway/Services/AgentGatewayCredentials") {}
