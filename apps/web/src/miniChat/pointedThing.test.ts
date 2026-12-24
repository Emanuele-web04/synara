import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DesktopPointedThing, ThreadId } from "@synara/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import { pointedThingText } from "./pointedThing";
import { QuickChatPicks } from "./quickChatPicks";

const insertAppSnapCaptureIntoDraft = vi.hoisted(() => vi.fn());
vi.mock("../appSnapIntake", () => ({ insertAppSnapCaptureIntoDraft }));

const threadId = "thread-pointing" as ThreadId;

function thing(overrides: Partial<DesktopPointedThing> = {}): DesktopPointedThing {
  return {
    id: "pick-1",
    capturedAt: "2026-12-23T20:00:00.000Z",
    adds: false,
    image: { name: "pick.png", bytes: new Uint8Array([1]) },
    imageFailure: null,
    appName: "Slack",
    bundleIdentifier: "com.tinyspeck.slackmacgap",
    appIconDataUrl: null,
    windowTitle: "website",
    text: "Can someone look at #412?",
    pageUrl: "https://app.slack.com/client/T1/C2",
    linkUrl: "https://acme.slack.com/archives/C2/p1",
    ...overrides,
  };
}

const draftTexts = () =>
  useComposerDraftStore.getState().draftsByThreadId[threadId]?.pastedTexts.map(({ id }) => id) ??
  [];

describe("pointedThing", () => {
  beforeEach(() => {
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
    insertAppSnapCaptureIntoDraft.mockReset().mockResolvedValue("persisted");
  });
  afterEach(() => {
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  });

  it("names the place first, then the words and the thing's own link", () => {
    expect(pointedThingText(thing())).toBe(
      [
        "Slack · website",
        "Pointing at: Can someone look at #412?",
        "Link: https://acme.slack.com/archives/C2/p1",
        "Page: https://app.slack.com/client/T1/C2",
      ].join("\n"),
    );
    const wordless = { text: null, pageUrl: null, linkUrl: null };
    expect(pointedThingText(thing(wordless))).toBeNull();
    expect(pointedThingText(thing({ ...wordless, image: null }))).toBe("Slack · website");
  });

  it("replaces the last pick on a plain click and adds to it with ⌘", async () => {
    const picks = new QuickChatPicks(threadId);
    await picks.add(thing({ id: "a" }));
    await picks.add(thing({ id: "b" }));
    expect(draftTexts()).toEqual(["b"]);
    await picks.add(thing({ id: "c", adds: true }));
    expect(draftTexts()).toEqual(["b", "c"]);
  });

  it("takes the picks along to the mate, and leaves the mate's own unsent words alone", async () => {
    const mateThreadId = "thread-mate" as ThreadId;
    useComposerDraftStore.getState().setPrompt(mateThreadId, "half a thought");
    const picks = new QuickChatPicks(threadId);
    void picks.add(thing({ id: "a" }));
    await picks.moveTo(new QuickChatPicks(mateThreadId));
    const drafts = useComposerDraftStore.getState().draftsByThreadId;
    expect(draftTexts()).toEqual([]);
    expect(drafts[mateThreadId]?.pastedTexts.map(({ id }) => id)).toEqual(["a"]);
    expect(drafts[mateThreadId]?.prompt).toBe("half a thought");
  });

  it("does not bring back what the user took out of the draft", async () => {
    const mateThreadId = "thread-mate" as ThreadId;
    const picks = new QuickChatPicks(threadId);
    await picks.add(thing({ id: "a" }));
    await picks.add(thing({ id: "b", adds: true }));
    useComposerDraftStore.getState().removePastedText(threadId, "a");
    insertAppSnapCaptureIntoDraft.mockClear();
    await picks.moveTo(new QuickChatPicks(mateThreadId));
    const moved = useComposerDraftStore.getState().draftsByThreadId[mateThreadId];
    expect(moved?.pastedTexts.map(({ id }) => id)).toEqual(["b"]);
    expect(insertAppSnapCaptureIntoDraft).not.toHaveBeenCalled();
  });

  it("still hands over the words and the link when there is no picture", async () => {
    await new QuickChatPicks(threadId).add(thing({ image: null }));
    expect(insertAppSnapCaptureIntoDraft).not.toHaveBeenCalled();
    expect(draftTexts()).toEqual(["pick-1"]);
  });
});
