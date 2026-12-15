import type { ThreadId } from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";

import { onMiniChatRequest, openNewMiniChat, popOutThreadInMiniChat } from "./miniChatRequests";

describe("miniChatRequests", () => {
  it("hands a popped-out chat and a new chat to the listener until it unsubscribes", () => {
    const listener = vi.fn();
    const unsubscribe = onMiniChatRequest(listener);

    popOutThreadInMiniChat("thread-1" as ThreadId);
    openNewMiniChat();
    expect(listener.mock.calls).toEqual([
      [{ kind: "thread", threadId: "thread-1" }],
      [{ kind: "new" }],
    ]);

    unsubscribe();
    openNewMiniChat();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("does nothing when no mini chat host is mounted", () => {
    expect(() => popOutThreadInMiniChat("thread-1" as ThreadId)).not.toThrow();
  });
});
