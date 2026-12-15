import type { OrchestrationSession, TurnDispatchMode } from "@synara/contracts";
import { providerSupportsNativeTurnSteering } from "@synara/shared/providerMetadata";

export const FOLLOW_UP_MODES = ["auto", "queue", "steer"] as const;
export type FollowUpMode = (typeof FOLLOW_UP_MODES)[number];
export const DEFAULT_FOLLOW_UP_MODE: FollowUpMode = "auto";

export const isFollowUpMode = (value: string): value is FollowUpMode =>
  (FOLLOW_UP_MODES as ReadonlyArray<string>).includes(value);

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

export const FOLLOW_UP_MODE_DESCRIPTION =
  'Dispatch mode: "auto" (default) never interrupts — it steers a live turn where the provider supports that natively and otherwise runs after it; "queue" always runs after the live turn; "steer" interrupts — natively where the provider supports it, otherwise Synara queues the message first and stops the running turn so it runs next. Use "steer" only when the change must land before the current turn finishes even at the cost of stopping it.';

export const FOLLOW_UP_DISPATCH_DESCRIPTION = `Send a Synara follow-up message to an existing thread. Mode "auto" (default) delivers as early as it can without interrupting: it starts an idle thread, steers a live turn where the provider supports that natively, and otherwise waits for the current turn. Use mode "queue" when the follow-up must wait for the current turn. Use mode "steer" when it must take effect immediately — it steers the live turn where the provider supports that natively, and otherwise queues the message at the head and interrupts the running turn. With no live turn all modes start normally. The result's "dispatched" is the mode Synara resolved; a turn that settled in the meantime simply starts normally.`;
