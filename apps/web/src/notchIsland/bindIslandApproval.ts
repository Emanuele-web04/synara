import type { DesktopNotchIslandChatCommand } from "@synara/contracts";

import { randomUUID } from "../lib/utils";
import type { PendingApproval } from "../session-logic";

// The helper can still show the previous card while an update is throttled.
// Never resolve its click against a newer generation of the same provider ID.
export function bindIslandApproval(
  threadId: string,
  requestId: PendingApproval["requestId"] | undefined,
  lifecycleGeneration: string | undefined,
  requestKind: PendingApproval["requestKind"] | undefined,
  responseAttemptKey: string | undefined,
) {
  if (!requestId || !requestKind) return null;
  const token = randomUUID();
  return {
    token,
    resolve(command: Extract<DesktopNotchIslandChatCommand, { type: "approval" }>) {
      return command.threadId === threadId && command.requestId === token
        ? { requestId, lifecycleGeneration, requestKind, responseAttemptKey }
        : null;
    },
  };
}
