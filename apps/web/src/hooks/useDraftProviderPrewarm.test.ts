// FILE: useDraftProviderPrewarm.test.ts
// Purpose: The draft prewarm policy asks once per typed draft, renews only on
//          keystrokes, releases only an abandoned draft, and idles without a timer.
// Layer: Web hook tests

import { ProjectId, ThreadId, type ModelSelection } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  DRAFT_PREWARM_DELAY_MS,
  DRAFT_PREWARM_RENEW_MS,
  createDraftProviderPrewarmer,
} from "./useDraftProviderPrewarm";

const DRAFT = ThreadId.makeUnsafe("draft-1");
const OTHER = ThreadId.makeUnsafe("thread-2");
const PROJECT = ProjectId.makeUnsafe("project-1");
const MODEL = { provider: "claudeAgent", model: "claude-opus-5-5" } as ModelSelection;

function makeHarness() {
  let now = 0;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const requests: Array<{ threadId: string; draft: unknown }> = [];
  const prewarmer = createDraftProviderPrewarmer({
    request: (threadId, draft) => requests.push({ threadId, draft }),
    now: () => now,
    setTimer: (run, delayMs) => {
      timers.set(nextTimer, { at: now + delayMs, run });
      return nextTimer++;
    },
    clearTimer: (timer) => void timers.delete(timer as number),
  });
  const state = (overrides: Partial<Parameters<typeof prewarmer.update>[0]> = {}) => ({
    threadId: DRAFT,
    enabled: true,
    projectId: PROJECT,
    modelSelection: MODEL,
    runtimeMode: "full-access" as const,
    prompt: "",
    ...overrides,
  });
  return {
    prewarmer,
    requests,
    state,
    pendingTimers: () => timers.size,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of Array.from(timers)) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.run();
      }
    },
  };
}

describe("createDraftProviderPrewarmer", () => {
  it("asks once, shortly after the first typed character, however long the prompt grows", () => {
    const h = makeHarness();
    h.prewarmer.update(h.state());
    expect(h.pendingTimers()).toBe(0);

    h.prewarmer.update(h.state({ prompt: "h" }));
    h.advance(DRAFT_PREWARM_DELAY_MS - 1);
    h.prewarmer.update(h.state({ prompt: "hi" }));
    expect(h.requests).toEqual([]);
    h.advance(1);

    expect(h.requests).toEqual([
      {
        threadId: DRAFT,
        draft: { projectId: PROJECT, modelSelection: MODEL, runtimeMode: "full-access" },
      },
    ]);
    h.prewarmer.update(h.state({ prompt: "hi there" }));
    h.advance(1_000);
    expect(h.requests).toHaveLength(1);
    expect(h.pendingTimers()).toBe(0);
  });

  it("launches nothing for a keypress that is deleted at once", () => {
    const h = makeHarness();
    h.prewarmer.update(h.state({ prompt: "x" }));
    h.prewarmer.update(h.state({ prompt: "" }));
    h.advance(1_000);
    expect(h.requests).toEqual([]);
    expect(h.pendingTimers()).toBe(0);
  });

  it.each([
    ["a thread that is not a local draft", { enabled: false }],
    ["a draft without a project", { projectId: undefined }],
    ["whitespace", { prompt: "   " }],
  ])("stays silent for %s", (_name, overrides) => {
    const h = makeHarness();
    h.prewarmer.update(h.state({ prompt: "hi", ...overrides }));
    h.advance(1_000);
    expect(h.requests).toEqual([]);
    expect(h.pendingTimers()).toBe(0);
  });

  it("asks again when the draft's model or runtime mode changes", () => {
    const h = makeHarness();
    h.prewarmer.update(h.state({ prompt: "hi" }));
    h.advance(DRAFT_PREWARM_DELAY_MS);
    h.prewarmer.update(h.state({ prompt: "hi", runtimeMode: "approval-required" }));
    h.advance(DRAFT_PREWARM_DELAY_MS);
    expect(
      h.requests.map((request) => (request.draft as { runtimeMode: string }).runtimeMode),
    ).toEqual(["full-access", "approval-required"]);
  });

  it("renews on a keystroke past the renewal window and never on its own", () => {
    const h = makeHarness();
    h.prewarmer.update(h.state({ prompt: "hi" }));
    h.advance(DRAFT_PREWARM_DELAY_MS);

    h.advance(DRAFT_PREWARM_RENEW_MS * 4);
    expect(h.requests).toHaveLength(1);
    expect(h.pendingTimers()).toBe(0);

    h.prewarmer.update(h.state({ prompt: "hi!" }));
    expect(h.requests).toHaveLength(2);
    h.prewarmer.update(h.state({ prompt: "hi!!" }));
    expect(h.requests).toHaveLength(2);
  });

  it("releases a draft that is left unsent", () => {
    const h = makeHarness();
    h.prewarmer.update(h.state({ prompt: "hi" }));
    h.advance(DRAFT_PREWARM_DELAY_MS);

    h.prewarmer.update(h.state({ threadId: OTHER, enabled: false }));

    expect(h.requests.at(-1)).toEqual({ threadId: DRAFT, draft: null });
    expect(h.requests).toHaveLength(2);
  });

  it("releases on unmount, and only once", () => {
    const h = makeHarness();
    h.prewarmer.update(h.state({ prompt: "hi" }));
    h.advance(DRAFT_PREWARM_DELAY_MS);
    h.prewarmer.dispose();
    h.prewarmer.dispose();
    expect(h.requests.filter((request) => request.draft === null)).toHaveLength(1);
  });

  it("does not release after a send or for a draft that never asked", () => {
    const h = makeHarness();
    h.prewarmer.update(h.state({ prompt: "hi" }));
    h.advance(DRAFT_PREWARM_DELAY_MS);
    // The send empties the composer, then the draft becomes a server thread.
    h.prewarmer.update(h.state({ prompt: "" }));
    h.prewarmer.update(h.state({ prompt: "", enabled: false }));
    h.prewarmer.update(h.state({ threadId: OTHER, enabled: true, prompt: "y" }));
    // Left before its own delay elapsed: nothing was asked, so nothing to release.
    h.prewarmer.update(h.state({ threadId: DRAFT, enabled: false }));
    h.advance(1_000);

    expect(h.requests).toHaveLength(1);
    expect(h.pendingTimers()).toBe(0);
  });
});
