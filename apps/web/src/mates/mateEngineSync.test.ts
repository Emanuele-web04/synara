import type { Mate, MatesUpdateInput, ModelSelection } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  mates: { update: vi.fn<(input: MatesUpdateInput) => Promise<Mate>>() },
}));

vi.mock("~/nativeApi", () => ({ readNativeApi: () => api }));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));

import { saveMateEngineNow } from "./mateEngineSync";
import { useMatesStore } from "./matesStore";
import { makeMate } from "./matesTestFixtures";

const mate = makeMate();
const claude = { provider: "claudeAgent", model: "claude-opus-4-8" } as ModelSelection;
const codex = { provider: "codex", model: "gpt-6-astra" } as ModelSelection;

beforeEach(() => {
  useMatesStore.setState(useMatesStore.getInitialState(), true);
  useMatesStore.setState({ data: { ...useMatesStore.getState().data, mates: [mate] } });
  api.mates.update.mockReset();
});

afterEach(() => {
  useMatesStore.setState(useMatesStore.getInitialState(), true);
});

describe("saveMateEngineNow", () => {
  it("saves a mate's picks one after another, the latest last", async () => {
    const order: string[] = [];
    let releaseFirst = () => {};
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    api.mates.update.mockImplementation(async (input) => {
      order.push(`start ${input.modelSelection?.provider}`);
      if (input.modelSelection?.provider === "claudeAgent") await firstHeld;
      order.push(`end ${input.modelSelection?.provider}`);
      return { ...mate, modelSelection: input.modelSelection! };
    });

    const first = saveMateEngineNow(mate.threadId, claude);
    const second = saveMateEngineNow(mate.threadId, codex);
    await vi.waitFor(() => expect(order).toEqual(["start claudeAgent"]));
    releaseFirst();
    await Promise.all([first, second]);

    expect(order).toEqual(["start claudeAgent", "end claudeAgent", "start codex", "end codex"]);
    expect(api.mates.update).toHaveBeenLastCalledWith({ id: mate.id, modelSelection: codex });
    expect(useMatesStore.getState().data.mates[0]?.modelSelection).toEqual(codex);
  });

  it("rejects when the server refuses, and the next save still runs", async () => {
    api.mates.update.mockRejectedValueOnce(new Error("Claude is not installed"));
    api.mates.update.mockResolvedValueOnce({ ...mate, modelSelection: codex });

    await expect(saveMateEngineNow(mate.threadId, claude)).rejects.toThrow(
      "Claude is not installed",
    );
    await expect(saveMateEngineNow(mate.threadId, codex)).resolves.toBeUndefined();
    expect(api.mates.update).toHaveBeenCalledTimes(2);
  });
});
