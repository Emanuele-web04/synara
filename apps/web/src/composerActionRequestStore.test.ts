import { ThreadId } from "@synara/contracts";
import { afterEach, describe, expect, it } from "vitest";

import {
  requestComposerAction,
  takeComposerActionRequest,
  useComposerActionRequestStore,
} from "./composerActionRequestStore";

const thread = ThreadId.makeUnsafe("thread-a");

describe("composerActionRequestStore", () => {
  afterEach(() => {
    useComposerActionRequestStore.setState(useComposerActionRequestStore.getInitialState(), true);
  });

  it("keeps the newest request per thread, taken once", () => {
    const send = {
      threadId: thread,
      paneScopeId: "pane",
      action: { kind: "send", text: "first" },
    } as const;
    const stop = { ...send, action: { kind: "interrupt" } } as const;
    requestComposerAction(send);
    expect(takeComposerActionRequest(send, "single")).toBe(false);
    requestComposerAction(stop);
    expect(takeComposerActionRequest(send, "pane")).toBe(false);
    expect(takeComposerActionRequest(stop, "single")).toBe(false);
    expect(takeComposerActionRequest(stop, "pane")).toBe(true);
    expect(takeComposerActionRequest(stop, "pane")).toBe(false);
    expect(useComposerActionRequestStore.getState().requestsByThreadId[thread]).toBeUndefined();
  });
});
