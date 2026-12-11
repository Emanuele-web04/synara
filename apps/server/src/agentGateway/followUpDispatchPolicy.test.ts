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
    { name: "live native turn", target: target("codex", "running"), hub: false, mode: "steer" },
    {
      name: "live turn without native steering",
      target: target("cursor", "running"),
      hub: false,
      mode: "queue",
    },
    {
      name: "negotiated steering absent",
      target: target("antigravity", "running"),
      hub: false,
      mode: "queue",
    },
    {
      name: "negotiated steering present",
      target: target("antigravity", "running", true),
      hub: false,
      mode: "steer",
    },
    { name: "settled turn", target: target("codex", "ready"), hub: false, mode: "queue" },
    {
      name: "never started",
      target: { modelSelection: { provider: "codex" }, session: null },
      hub: false,
      mode: "queue",
    },
    // Hub follow-ups are tracked by the turn they start, so they never ride a live one.
    {
      name: "Hub follow-up to a live native turn",
      target: target("codex", "running"),
      hub: true,
      mode: "queue",
    },
    // A thread messaging itself schedules its next turn; it must not land in the live one.
    {
      name: "message a live thread sends itself",
      target: target("codex", "running"),
      hub: false,
      self: true,
      mode: "queue",
    },
  ])("auto resolves a $name to $mode", ({ target, hub, self, mode }) => {
    expect(
      resolveFollowUpDispatchMode({
        requested: "auto",
        target,
        hubFollowUp: hub,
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
        hubFollowUp: true,
        selfSend: false,
      }),
    ).toBe("steer");
    expect(
      resolveFollowUpDispatchMode({
        requested: "queue",
        target: target("codex", "running"),
        hubFollowUp: false,
        selfSend: false,
      }),
    ).toBe("queue");
  });
});
