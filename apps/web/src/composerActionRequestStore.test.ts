import { ThreadId } from "@synara/contracts";
import { beforeEach, describe, expect, it } from "vitest";

import {
  requestComposerInterrupt,
  requestComposerSend,
  takeComposerActionRequest,
  useComposerActionRequestStore,
} from "./composerActionRequestStore";

const thread = ThreadId.makeUnsafe("thread-a");

describe("composerActionRequestStore", () => {
  beforeEach(() => {
    useComposerActionRequestStore.setState(useComposerActionRequestStore.getInitialState(), true);
  });

  it("keeps the newest request per thread, taken once", () => {
    requestComposerSend(thread, "first");
    const first = useComposerActionRequestStore.getState().requestsByThreadId[thread]!;
    requestComposerSend(thread, "second");
    expect(takeComposerActionRequest(thread, first.nonce)).toBe(false);
    const request = useComposerActionRequestStore.getState().requestsByThreadId[thread]!;
    expect(request.action).toEqual({ kind: "send", text: "second" });
    expect(takeComposerActionRequest(thread, request.nonce)).toBe(true);
    expect(useComposerActionRequestStore.getState().requestsByThreadId[thread]).toBeUndefined();
    expect(takeComposerActionRequest(thread, request.nonce)).toBe(false);
    requestComposerInterrupt(thread);
    const stop = useComposerActionRequestStore.getState().requestsByThreadId[thread]!;
    expect(stop.action).toEqual({ kind: "interrupt" });
    expect(takeComposerActionRequest(thread, stop.nonce)).toBe(true);
  });
});
