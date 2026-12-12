import * as Effect from "effect/Effect";

import type { OrchestrationThreadShell } from "@synara/contracts";

import type { MindServiceShape } from "../mind/Services/MindService.ts";

/** Blank line between the gateway's own instructions and the memory digest. */
const MIND_CONTEXT_SEPARATOR = "\n\n";

/** Appends the digest after the existing instructions, or returns them unchanged. */
export const appendMindContext = (instructions: string, digest: string): string =>
  digest.length === 0 ? instructions : `${instructions}${MIND_CONTEXT_SEPARATOR}${digest}`;

/**
 * Project-memory digest for the MCP initialize result: the project's memories
 * and opted-in profile, for a caller whose project has project memory enabled.
 * Every other case — setting off, project unresolvable, any read failure —
 * yields "", so the initialize payload stays exactly what it was before this
 * feature existed. Computed per request: a re-initialize sees current data.
 */
export const mindContextInstructions = (input: {
  readonly callerThreadId: string;
  readonly requireThreadShell: (
    threadId: string,
  ) => Effect.Effect<OrchestrationThreadShell, unknown>;
  readonly mindService: Pick<MindServiceShape, "projectSettingsGet" | "contextDigest">;
}): Effect.Effect<string> =>
  input.requireThreadShell(input.callerThreadId).pipe(
    Effect.flatMap(({ projectId }) =>
      input.mindService
        .projectSettingsGet({ projectId })
        .pipe(
          Effect.flatMap((settings) =>
            settings.enabled ? input.mindService.contextDigest({ projectId }) : Effect.succeed(""),
          ),
        ),
    ),
    Effect.catch((error) =>
      Effect.logDebug("agent_gateway.mind_digest.skipped", {
        threadId: input.callerThreadId,
        error: String(error),
      }).pipe(Effect.as("")),
    ),
  );
