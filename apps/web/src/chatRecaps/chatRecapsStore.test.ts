import { ThreadId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useStore } from "../store";
import type { ThreadShell } from "../types";

const dispatchCommand = vi.fn();
let connected = true;
vi.mock("../nativeApi", () => ({
  readNativeApi: () => (connected ? { orchestration: { dispatchCommand } } : undefined),
}));

const { replyToChat } = await import("./chatRecapsStore");

const THREAD = ThreadId.makeUnsafe("thread-1");

describe("replyToChat", () => {
  beforeEach(() => {
    connected = true;
    dispatchCommand.mockReset();
    dispatchCommand.mockResolvedValue({ sequence: 1 });
  });
  afterEach(() => {
    useStore.setState(useStore.getInitialState(), true);
  });

  it("sends the text as the chat's next user turn, in the chat's own access and mode", async () => {
    useStore.setState({
      threadShellById: {
        [THREAD]: { runtimeMode: "full-access", interactionMode: "plan" } as ThreadShell,
      },
    });
    await replyToChat(THREAD, "Install it in the web app");
    expect(dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "thread.turn.start",
        threadId: THREAD,
        message: expect.objectContaining({
          role: "user",
          text: "Install it in the web app",
          attachments: [],
        }),
        runtimeMode: "full-access",
        interactionMode: "plan",
      }),
    );
  });

  it("asks for approvals when the chat is not loaded, and fails when disconnected", async () => {
    await replyToChat(THREAD, "Go on");
    expect(dispatchCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ runtimeMode: "approval-required", interactionMode: "default" }),
    );
    connected = false;
    await expect(replyToChat(THREAD, "Go on")).rejects.toThrow();
    expect(dispatchCommand).toHaveBeenCalledTimes(1);
  });
});
