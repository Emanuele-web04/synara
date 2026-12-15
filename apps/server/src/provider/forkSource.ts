import { Effect } from "effect";

import { ProviderAdapterValidationError } from "./Errors.ts";

/**
 * Rejects a native fork while the source has a turn in flight: it would branch from incomplete
 * state. The caller then rebuilds the fork from Synara's retained transcript.
 */
export function requireIdleForkSource(input: {
  readonly provider: string;
  readonly displayName: string;
  readonly activeTurnId: string | undefined;
}): Effect.Effect<void, ProviderAdapterValidationError> {
  if (input.activeTurnId === undefined) return Effect.void;
  return Effect.fail(
    new ProviderAdapterValidationError({
      provider: input.provider,
      operation: "forkThread",
      issue: `The source ${input.displayName} session has a turn in flight; Synara will rebuild the fork from its retained transcript.`,
    }),
  );
}
