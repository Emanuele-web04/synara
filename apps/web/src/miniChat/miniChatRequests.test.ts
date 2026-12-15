import type { ThreadId } from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";

import { onMiniChatPopOutRequest, popOutThreadInMiniChat } from "./miniChatRequests";

describe("popOutThreadInMiniChat", () => {
  it("hands the chat to the listener until it unsubscribes", () => {
    const listener = vi.fn();
    const unsubscribe = onMiniChatPopOutRequest(listener);

    popOutThreadInMiniChat("thread-1" as ThreadId);
    expect(listener).toHaveBeenCalledExactlyOnceWith("thread-1");

    unsubscribe();
    popOutThreadInMiniChat("thread-2" as ThreadId);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does nothing when no mini chat host is mounted", () => {
    expect(() => popOutThreadInMiniChat("thread-1" as ThreadId)).not.toThrow();
  });
});
