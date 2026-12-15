import { ThreadId, TurnId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { resolveFollowUpDispatchMode } from "./followUpDispatchPolicy.ts";

const target = (provider: string, status: "running" | "ready", negotiated?: boolean) => ({
  modelSelection: { provider },
  session: {
    threadId: ThreadId.makeUnsafe("thread-target"),
    status,
    providerName: provider,
    activeTurnId: status === "running" ? TurnId.makeUnsafe("turn-live") : null,
    ...(negotiated === undefined ? {} : { supportsNativeTurnSteering: negotiated }),
  },
});

describe("follow-up dispatch mode", () => {
  it.each([
    // Auto reaches a live turn early only where that cannot stop it.
    { name: "live native turn", target: target("codex", "running"), mode: "steer" },
    {
      name: "live turn without native steering",
      target: target("cursor", "running"),
      mode: "queue",
    },
    {
      name: "negotiated steering absent",
      target: target("antigravity", "running"),
      mode: "queue",
    },
    {
      name: "negotiated steering present",
      target: target("antigravity", "running", true),
      mode: "steer",
    },
    { name: "settled turn", target: target("codex", "ready"), mode: "queue" },
    {
      name: "never started",
      target: { modelSelection: { provider: "codex" }, session: null },
      mode: "queue",
    },
    // A mate or Hub coordinator adding context to its running task rides the live turn
    // (the worker keeps its slot), and waits for it where steering would interrupt.
    { name: "follow-up to a live task", target: target("codex", "running"), mode: "steer" },
    {
      name: "follow-up to a live Claude task",
      target: target("claudeAgent", "running"),
      mode: "steer",
    },
    { name: "follow-up to a live Cursor task", target: target("cursor", "running"), mode: "queue" },
    // A thread messaging itself schedules its next turn; it must not land in the live one.
    {
      name: "message a live thread sends itself",
      target: target("codex", "running"),
      self: true,
      mode: "queue",
    },
  ])("auto resolves a $name to $mode", ({ target, self, mode }) => {
    expect(
      resolveFollowUpDispatchMode({
        requested: "auto",
        target,
        selfSend: self === true,
      }),
    ).toBe(mode);
  });

  it("leaves explicit modes to the reactor's live-state check", () => {
    const idle = target("cursor", "ready");
    expect(
      resolveFollowUpDispatchMode({
        requested: "steer",
        target: idle,
        selfSend: false,
      }),
    ).toBe("steer");
    expect(
      resolveFollowUpDispatchMode({
        requested: "queue",
        target: target("codex", "running"),
        selfSend: false,
      }),
    ).toBe("queue");
  });
});
