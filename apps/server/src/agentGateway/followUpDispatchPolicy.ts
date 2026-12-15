/**
 * Declared follow-up dispatch policy for `synara_send_message`.
 *
 * The gateway resolves `auto` to a concrete mode, passes explicit modes through
 * unchanged, and the runtime decides delivery (see the `thread.turn.start`
 * handling in `ProviderCommandReactor`). This module is the one place that
 * declares what each mode means in the tool descriptions agents read:
 *
 * - `auto` (default) never interrupts. It steers a live turn only where the
 *   provider rides it natively, and otherwise behaves like `queue`.
 * - `queue` never interrupts. The message runs after the live turn finishes.
 * - `steer` is an urgent redirect and is allowed to interrupt. Providers with
 *   native turn steering ride the live turn; everywhere else Synara queues the
 *   message at the head and asks the running turn to stop so the follow-up runs
 *   next. With no live turn, `steer` simply starts normally.
 *
 * @module agentGateway/followUpDispatchPolicy
 */
import type { OrchestrationSession, TurnDispatchMode } from "@synara/contracts";
import { providerSupportsNativeTurnSteering } from "@synara/shared/providerMetadata";

export const FOLLOW_UP_MODES = ["auto", "queue", "steer"] as const;
export type FollowUpMode = (typeof FOLLOW_UP_MODES)[number];
export const DEFAULT_FOLLOW_UP_MODE: FollowUpMode = "auto";

export const isFollowUpMode = (value: string): value is FollowUpMode =>
  (FOLLOW_UP_MODES as ReadonlyArray<string>).includes(value);

/**
 * Resolve the requested mode to what the runtime dispatches. `auto` picks
 * `steer` only for a projected live turn on a provider that steers natively,
 * so it can never take the interrupt-and-restart path: when the projection
 * lags a settled turn, the reactor already runs that steer as a normal turn.
 * Hub (and mate) follow-ups to a live worker ride its turn the same way: the
 * worker's slot is already held and the admission settles with the steered
 * turn (see `hubWorkLifecycle`), so adding context never takes another slot or
 * restarts the task. A message a thread sends itself is meant for its next
 * turn, so `auto` queues it.
 */
export function resolveFollowUpDispatchMode(input: {
  readonly requested: FollowUpMode;
  readonly target: {
    readonly session: Pick<
      OrchestrationSession,
      "status" | "activeTurnId" | "providerName" | "supportsNativeTurnSteering"
    > | null;
    readonly modelSelection: { readonly provider: string };
  };
  readonly selfSend: boolean;
}): TurnDispatchMode {
  if (input.requested !== "auto") return input.requested;
  const session = input.target.session;
  if (input.selfSend || session?.status !== "running" || session.activeTurnId == null) {
    return "queue";
  }
  return providerSupportsNativeTurnSteering(
    session.providerName ?? input.target.modelSelection.provider,
    session.supportsNativeTurnSteering,
  )
    ? "steer"
    : "queue";
}

/** Catalog description for the `mode` argument. */
export const FOLLOW_UP_MODE_DESCRIPTION =
  'Dispatch mode: "auto" (default) never interrupts — it steers a live turn where the provider supports that natively and otherwise runs after it; "queue" always runs after the live turn; "steer" interrupts — natively where the provider supports it, otherwise Synara queues the message first and stops the running turn so it runs next. Use "steer" only when the change must land before the current turn finishes even at the cost of stopping it.';

/** Catalog description for `synara_send_message`. */
export const FOLLOW_UP_DISPATCH_DESCRIPTION = `Send a Synara follow-up message to an existing thread. Mode "auto" (default) delivers as early as it can without interrupting: it starts an idle thread, steers a live turn where the provider supports that natively, and otherwise waits for the current turn. Use mode "queue" when the follow-up must wait for the current turn. Use mode "steer" when it must take effect immediately — it steers the live turn where the provider supports that natively, and otherwise queues the message at the head and interrupts the running turn. With no live turn all modes start normally. The result's "dispatched" is the mode Synara resolved; a turn that settled in the meantime simply starts normally.`;
