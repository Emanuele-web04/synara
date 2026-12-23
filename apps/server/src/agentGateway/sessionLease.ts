import type { ProviderKind, ThreadId } from "@synara/contracts";
import { Effect, Exit } from "effect";

import type {
  AgentGatewayCredentialsShape,
  AgentGatewayMcpConnection,
} from "./Services/AgentGatewayCredentials.ts";
import type { AgentGatewayCapability } from "./Services/AgentGatewaySessionRegistry.ts";
import { TURN_PLAN_CAPABILITY } from "./turnPlanTools.ts";

export interface AgentGatewaySessionLeaseOptions {
  readonly additionalCapabilities?: readonly AgentGatewayCapability[];
}

export interface AgentGatewayCapabilityInput {
  readonly enableComputerControl?: boolean | undefined;
}

export const AGENT_GATEWAY_NO_CAPABILITIES: AgentGatewayCapabilityInput = {};

export function agentGatewayCapabilitiesFor(
  input: AgentGatewayCapabilityInput,
): readonly AgentGatewayCapability[] {
  const capabilities: AgentGatewayCapability[] = [];
  if (input.enableComputerControl === true) capabilities.push("computer:control");
  return capabilities;
}

export function agentGatewayProviderCapabilitiesFor(
  provider: ProviderKind,
): readonly AgentGatewayCapability[] {
  return provider === "claudeAgent" ? [TURN_PLAN_CAPABILITY] : [];
}

export function agentGatewaySessionLeaseOptionsFor(
  input: AgentGatewayCapabilityInput,
  provider?: ProviderKind,
): AgentGatewaySessionLeaseOptions | undefined {
  const additionalCapabilities = [
    ...agentGatewayCapabilitiesFor(input),
    ...(provider === undefined ? [] : agentGatewayProviderCapabilitiesFor(provider)),
  ];
  return additionalCapabilities.length === 0 ? undefined : { additionalCapabilities };
}

export function captureAgentGatewayCapabilityInput(
  input: AgentGatewayCapabilityInput,
): AgentGatewayCapabilityInput {
  return { enableComputerControl: input.enableComputerControl === true };
}

type AgentGatewaySessionLeaseCredentials = Pick<
  AgentGatewayCredentialsShape,
  "connectionForThread" | "revokeSessionToken"
> &
  Partial<
    Pick<
      AgentGatewayCredentialsShape,
      "cancelSessionTurnRequests" | "issueStdioBootstrapToken" | "retireSessionTurn"
    >
  >;

export const AGENT_GATEWAY_CREDENTIAL_ROTATION_REQUIRED = "agentGatewayCredentialRotationRequired";
export const AGENT_GATEWAY_TURN_AUTHORITY_RETIRED = "synaraGatewayTurnAuthorityRetired";

export interface AgentGatewaySessionLease {
  readonly connection: AgentGatewayMcpConnection;
  readonly issueStdioBootstrapToken?: () => string | null;
  readonly cancelTurn: (turnId: string) => Promise<void>;
  readonly retireTurn: (turnId: string) => Promise<void>;
  readonly release: () => void;
}

const AGENT_GATEWAY_TURN_CANCELLATION_TIMEOUT = "2 seconds";

function awaitAgentGatewayTurnCancellation(
  turnId: string,
  cancellation: Promise<void>,
): Effect.Effect<void> {
  return Effect.tryPromise({
    try: () => cancellation,
    catch: (cause) => cause,
  }).pipe(
    Effect.timeoutOrElse({
      duration: AGENT_GATEWAY_TURN_CANCELLATION_TIMEOUT,
      onTimeout: () =>
        Effect.logWarning("agent_gateway.turn_cancellation_timeout", {
          turnId,
          timeout: AGENT_GATEWAY_TURN_CANCELLATION_TIMEOUT,
        }),
    }),
    Effect.catchCause((cause) =>
      Effect.logWarning("agent_gateway.turn_cancellation_failed", { turnId, cause }),
    ),
    Effect.asVoid,
  );
}

function startAgentGatewayTurnCancellation(
  lease: AgentGatewaySessionLease,
  turnId: string,
): Effect.Effect<Promise<void>> {
  return Effect.try({
    try: () => lease.cancelTurn(turnId),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("agent_gateway.turn_cancellation_failed", { turnId, cause }).pipe(
        Effect.as(Promise.resolve()),
      ),
    ),
  );
}

export function cancelAgentGatewayTurn(
  lease: AgentGatewaySessionLease | undefined,
  turnId: string | undefined,
): Effect.Effect<void> {
  if (lease === undefined || turnId === undefined) return Effect.void;

  return startAgentGatewayTurnCancellation(lease, turnId).pipe(
    Effect.flatMap((cancellation) => awaitAgentGatewayTurnCancellation(turnId, cancellation)),
  );
}

export function withAgentGatewayTurnCancellation<A, E, R>(
  lease: AgentGatewaySessionLease | undefined,
  turnId: string | undefined,
  providerInterrupt: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  if (lease === undefined) return providerInterrupt;

  return Effect.gen(function* () {
    const cancellation =
      turnId === undefined ? undefined : yield* startAgentGatewayTurnCancellation(lease, turnId);
    // A session bearer cannot show which turn a late MCP call came from, so revoke it before the native interrupt.
    const releaseExit = yield* Effect.exit(Effect.sync(lease.release));
    const [providerExit] = yield* Effect.all(
      [
        Effect.exit(providerInterrupt),
        turnId === undefined || cancellation === undefined
          ? Effect.void
          : awaitAgentGatewayTurnCancellation(turnId, cancellation),
      ] as const,
      { concurrency: "unbounded" },
    );
    if (Exit.isFailure(providerExit)) {
      return yield* Effect.failCause(providerExit.cause);
    }
    if (Exit.isFailure(releaseExit)) {
      return yield* Effect.failCause(releaseExit.cause);
    }
    return providerExit.value;
  });
}

/** Required on purpose: a lease that forgets it fails silently (credential issued, tools missing), so the type checker refuses the omission. */
export function acquireAgentGatewaySessionLease(
  credentials: AgentGatewaySessionLeaseCredentials | undefined,
  threadId: ThreadId,
  provider: ProviderKind,
  capabilityInput: AgentGatewayCapabilityInput,
): AgentGatewaySessionLease | undefined {
  if (credentials === undefined) return undefined;

  const options = agentGatewaySessionLeaseOptionsFor(capabilityInput, provider);
  const connection =
    options === undefined
      ? credentials.connectionForThread(threadId, provider)
      : credentials.connectionForThread(threadId, provider, options);
  let released = false;

  return {
    connection,
    issueStdioBootstrapToken: () => {
      if (released) return null;
      return credentials.issueStdioBootstrapToken?.(connection.bearerToken) ?? null;
    },
    cancelTurn: (turnId) => {
      if (released) return Promise.resolve();
      return (
        credentials.cancelSessionTurnRequests?.(connection.bearerToken, turnId) ?? Promise.resolve()
      );
    },
    retireTurn: (turnId) => {
      if (released) return Promise.resolve();
      return (
        credentials.retireSessionTurn?.(connection.bearerToken, turnId) ??
        credentials.cancelSessionTurnRequests?.(connection.bearerToken, turnId) ??
        Promise.resolve()
      );
    },
    release: () => {
      if (released) return;
      released = true;
      credentials.revokeSessionToken(connection.bearerToken);
    },
  };
}

export function startAgentGatewaySessionLeaseExitWatcher(
  lease: AgentGatewaySessionLease | undefined,
  awaitProviderExit: Effect.Effect<void>,
): Effect.Effect<void> {
  if (lease === undefined) return Effect.void;
  return awaitProviderExit.pipe(
    Effect.andThen(Effect.sync(lease.release)),
    Effect.forkDetach,
    Effect.asVoid,
  );
}

export function releaseAgentGatewaySessionLeaseOnInterrupt<A, E, R>(
  lease: AgentGatewaySessionLease | undefined,
  startup: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  if (lease === undefined) return startup;
  return startup.pipe(Effect.onInterrupt(() => Effect.sync(lease.release)));
}
