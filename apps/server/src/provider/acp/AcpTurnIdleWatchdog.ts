import type { TurnIdleTimeout } from "@synara/contracts";
import { Effect, Fiber, Scope } from "effect";

/** Mode/command/usage updates are not progress: they keep arriving while session/prompt hangs and would stop the watchdog from firing. */
export function isAcpTurnProgressEventTag(tag: string): boolean {
  switch (tag) {
    case "ContentDelta":
    case "ToolCallUpdated":
    case "PlanUpdated":
    case "AssistantItemStarted":
    case "AssistantItemCompleted":
      return true;
    default:
      return false;
  }
}

export interface TurnIdlePolicy {
  readonly readTurnIdleTimeout?: () => TurnIdleTimeout;
}

export function turnIdleBudgetMs(policy: TurnIdlePolicy | undefined, fallbackMs: number): number {
  const choice = policy?.readTurnIdleTimeout?.() ?? "default";
  if (choice === "off") return Infinity;
  return choice === "default" ? fallbackMs : Number(choice) * 60_000;
}

export interface AcpTurnIdleWatchdogParams {
  readonly idleTimeoutMs: number;
  readonly currentIdleTimeoutMs?: () => number;
  readonly checkIntervalMs: number;
  readonly scope: Scope.Closeable;
  readonly isTurnActive: () => boolean;
  readonly isAwaitingHuman: () => boolean;
  readonly lastActivityAt: () => number;
  readonly touchActivity: () => void;
  readonly onIdleTimeout: (idleMs: number) => Effect.Effect<void>;
}

export type AcpTurnIdleTickDecision = "stop" | "touch" | "timeout" | "continue";

export function evaluateAcpTurnIdleTick(input: {
  readonly isTurnActive: boolean;
  readonly isAwaitingHuman: boolean;
  readonly idleMs: number;
  readonly idleTimeoutMs: number;
}): AcpTurnIdleTickDecision {
  if (!input.isTurnActive) {
    return "stop";
  }
  if (input.isAwaitingHuman) {
    return "touch";
  }
  return input.idleMs >= input.idleTimeoutMs ? "timeout" : "continue";
}

export function resolveAcpTurnIdleTimeoutMs(input: {
  readonly envVar: string;
  readonly defaultMs: number;
  readonly env?: NodeJS.ProcessEnv;
}): number {
  const raw = (input.env ?? process.env)[input.envVar]?.trim();
  if (!raw) {
    return input.defaultMs;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : input.defaultMs;
}

export const forkAcpTurnIdleWatchdog = (
  params: AcpTurnIdleWatchdogParams,
): Effect.Effect<Fiber.Fiber<void>> =>
  Effect.gen(function* () {
    const loop = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(params.checkIntervalMs);
        const idleMs = Date.now() - params.lastActivityAt();
        const currentIdleTimeoutMs = params.currentIdleTimeoutMs?.() ?? params.idleTimeoutMs;
        const decision = evaluateAcpTurnIdleTick({
          isTurnActive: params.isTurnActive(),
          isAwaitingHuman: params.isAwaitingHuman(),
          idleMs,
          idleTimeoutMs: currentIdleTimeoutMs,
        });
        if (decision === "stop") {
          return;
        }
        if (decision === "touch") {
          params.touchActivity();
          continue;
        }
        if (decision === "timeout") {
          yield* params.onIdleTimeout(idleMs);
          return;
        }
      }
    });
    return yield* loop.pipe(Effect.forkIn(params.scope));
  });
