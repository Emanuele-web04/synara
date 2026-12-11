import { ThreadId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useStore } from "../store";
import type { ThreadShell } from "../types";

const dispatchCommand = vi.fn();
const listRecaps = vi.fn();
let connected = true;
vi.mock("../nativeApi", () => ({
  readNativeApi: () =>
    connected
      ? {
          orchestration: { dispatchCommand },
          inboxRecaps: { list: listRecaps, onEvent: () => () => undefined },
        }
      : undefined,
}));

const { inboxChatOpens, replyToChat, startChatRecapsLiveSync, useChatRecapsStore } =
  await import("./chatRecapsStore");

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

describe("chat recaps on a host that asks for Synara Alto", () => {
  beforeEach(() => {
    connected = true;
    listRecaps.mockReset();
  });
  afterEach(() => {
    useChatRecapsStore.setState(useChatRecapsStore.getInitialState(), true);
  });

  it("locks the Inbox chat when the host refuses for a subscription", async () => {
    listRecaps.mockRejectedValue(
      Object.assign(new Error("Chat recaps require Alto."), { code: "SUBSCRIPTION_REQUIRED" }),
    );
    expect(inboxChatOpens()).toBe(true);
    const stop = startChatRecapsLiveSync();
    await vi.waitFor(() =>
      expect(useChatRecapsStore.getState().status).toBe("subscription_required"),
    );
    expect(inboxChatOpens()).toBe(false);
    stop();
  });
});
