import type { ServerLocalVoiceStatus } from "@synara/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetLocalVoiceStatusForTest, useLocalVoiceStatusStore } from "./localVoiceStatusStore";

const statusCall = vi.hoisted(() => vi.fn<() => Promise<ServerLocalVoiceStatus>>());
vi.mock("~/nativeApi", () => ({
  readNativeApi: () => ({ server: { getLocalVoiceStatus: statusCall } }),
}));

beforeEach(() => {
  statusCall.mockReset();
});
afterEach(() => {
  resetLocalVoiceStatusForTest();
  useLocalVoiceStatusStore.setState(useLocalVoiceStatusStore.getInitialState(), true);
});

it("ignores stale model polls without detaching a newer request", async () => {
  const previous = { selected: { model: "old" } } as ServerLocalVoiceStatus;
  const current = { selected: { model: "new" } } as ServerLocalVoiceStatus;
  let resolvePrior!: (value: ServerLocalVoiceStatus) => void;
  let resolveCurrent!: (value: ServerLocalVoiceStatus) => void;
  statusCall
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePrior = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCurrent = resolve;
      }),
    );
  const { refresh, clear } = useLocalVoiceStatusStore.getState();
  const first = refresh();
  clear();
  const second = refresh();
  resolvePrior(previous);
  expect(await first).toBeNull();
  expect(useLocalVoiceStatusStore.getState().status).toBeNull();
  const third = refresh();
  expect(statusCall).toHaveBeenCalledTimes(2);
  resolveCurrent(current);
  expect(await Promise.all([second, third])).toEqual([current, current]);
  expect(useLocalVoiceStatusStore.getState().status).toEqual(current);
});
