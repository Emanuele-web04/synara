import { ThreadId } from "@synara/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useMatesStore } from "~/mates/matesStore";
import { useStore } from "~/store";

import { draftThreadConnection } from "./connectThreads";

const FROM = ThreadId.makeUnsafe("from");
const TO = ThreadId.makeUnsafe("to");

function seed(from: object, to: object) {
  const thread = (id: ThreadId, title: string, overrides: object) => ({
    id,
    title,
    projectId: "project-1",
    modelSelection: { provider: "codex", model: "gpt-5" },
    runtimeMode: "auto",
    envMode: "local",
    ...overrides,
  });
  const byId = { [FROM]: thread(FROM, "API", from), [TO]: thread(TO, "Web app", to) };
  useStore.setState({
    threadIds: [FROM, TO],
    threadShellById: byId as never,
    sidebarThreadSummaryById: byId as never,
  });
}

const draft = () => useComposerDraftStore.getState().draftsByThreadId[FROM];

beforeEach(() => {
  vi.restoreAllMocks();
  useStore.setState(useStore.getInitialState(), true);
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  useMatesStore.setState(useMatesStore.getInitialState(), true);
});

describe("draftThreadConnection", () => {
  it("adds the prompt and the mention after what is already written", () => {
    seed({}, {});
    useComposerDraftStore.getState().setPrompt(FROM, "Rename the endpoint.");
    expect(draftThreadConnection(FROM, TO)).toBe(true);
    expect(draft()?.prompt).toMatch(/^Rename the endpoint\. Work with @"Web app" on this\./);
    expect(draft()?.prompt).toContain("it can reply to you");
    expect(draft()?.mentions).toEqual([{ name: "Web app", path: "thread://to" }]);
  });

  it("says so when the other chat cannot message back", () => {
    seed({}, { envMode: "worktree" });
    expect(draftThreadConnection(FROM, TO)).toBe(true);
    expect(draft()?.prompt).toContain("it cannot message this chat back");
  });

  it("leaves a mate's reach to the server, which may grant it full control", () => {
    seed({ envMode: "worktree", projectId: "mate-1" }, {});
    useMatesStore.setState((state) => ({
      data: { ...state.data, mates: [{ id: "mate-1" }] as never },
    }));
    expect(draftThreadConnection(FROM, TO)).toBe(true);
    expect(draft()?.prompt).toContain("it can reply to you");
  });

  it.each([
    ["a chat with more access", {}, { runtimeMode: "full-access" }],
    ["the local checkout from a worktree", { envMode: "worktree" }, {}],
  ])("refuses to connect to %s", (_, from, to) => {
    const toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    seed(from, to);
    expect(draftThreadConnection(FROM, TO)).toBe(false);
    expect(draft()).toBeUndefined();
    expect(toast).toHaveBeenCalledOnce();
  });
});
