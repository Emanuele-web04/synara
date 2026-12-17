import type { ProviderKind, ThreadId } from "@synara/contracts";
import { ServiceMap } from "effect";

export type AgentGatewayCapability =
  | "thread:read"
  | "thread:write"
  | "automation:write"
  | "diagnostics:read"
  | "browser:control"
  | "device:control"
  | "computer:control"
  | "turn:plan";

export interface AgentGatewaySessionIdentity {
  readonly sessionKey: string;
  readonly threadId: ThreadId;
  readonly provider: ProviderKind;
  readonly issuedAt: number;
  readonly capabilities: ReadonlySet<AgentGatewayCapability>;
}

export interface AgentGatewayIssuedSession extends AgentGatewaySessionIdentity {
  readonly token: string;
}

/** Write authority is pinned to the turn seen at ingress and must never be rebound to a later `latestTurn`. */
export interface AgentGatewayWriteAuthority {
  readonly sessionKey: string;
  readonly threadId: ThreadId;
  readonly provider: ProviderKind;
  readonly turnId: string;
}

export interface AgentGatewayRetiredWriteAuthority {
  readonly sessionKey: string;
  readonly provider: ProviderKind;
  readonly retiredTurnId: string;
  readonly issuedAt: number;
}

export interface AgentGatewaySessionRegistryShape {
  readonly issue: (
    threadId: ThreadId,
    provider: ProviderKind,
    options?: { readonly additionalCapabilities?: readonly AgentGatewayCapability[] },
  ) => AgentGatewayIssuedSession;
  readonly verify: (token: string) => AgentGatewaySessionIdentity | null;
  readonly bindWriteAuthority: (token: string, turnId: string) => AgentGatewayWriteAuthority | null;
  readonly verifyWriteAuthority: (authority: AgentGatewayWriteAuthority) => boolean;
  readonly retireWriteAuthority: (token: string, turnId: string) => boolean;
  readonly revoke: (token: string) => void;
  readonly listRetiredWriteAuthorities: (
    threadId: string,
  ) => ReadonlyArray<AgentGatewayRetiredWriteAuthority>;
  readonly setComputerControlEnabled?: (threadId: string, enabled: boolean) => void;
  readonly computerControlProvisioned?: (threadId: string, provider: ProviderKind) => boolean;
}

export class AgentGatewaySessionRegistry extends ServiceMap.Service<
  AgentGatewaySessionRegistry,
  AgentGatewaySessionRegistryShape
>()("synara/agentGateway/Services/AgentGatewaySessionRegistry") {}
