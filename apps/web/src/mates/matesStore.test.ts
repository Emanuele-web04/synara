import {
  DEFAULT_MATE_SETTINGS,
  type MateStreamEvent,
  type Mate,
  type MatesSnapshot,
} from "@synara/contracts";
import { deferred } from "../lib/pullRequestReactQuery.testUtils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  mates: {
    list: vi.fn<() => Promise<MatesSnapshot>>(),
    ensureMain: vi.fn<() => Promise<Mate>>(),
    onEvent:
      vi.fn<
        (apply: (event: MateStreamEvent) => void, fail: (error: unknown) => void) => () => void
      >(),
  },
}));

vi.mock("../betaFeatures", () => ({ MATES_ON: true }));
vi.mock("../nativeApi", () => ({ readNativeApi: () => api }));

import {
  ensureMatesMain,
  restartMatesLiveSync,
  retryMatesLoad,
  startMatesLiveSync,
  useMatesStore,
} from "./matesStore";

const SNAPSHOT: MatesSnapshot = {
  mates: [],
  settings: DEFAULT_MATE_SETTINGS,
  delegations: [],
  tasks: [],
};

let stop: (() => void) | null = null;

beforeEach(() => {
  useMatesStore.setState(useMatesStore.getInitialState(), true);
  api.mates.list.mockReset();
  api.mates.ensureMain.mockReset();
  api.mates.onEvent.mockReset();
  api.mates.onEvent.mockImplementation(() => () => undefined);
});

afterEach(() => {
  stop?.();
  vi.useRealTimers();
  stop = null;
  useMatesStore.setState(useMatesStore.getInitialState(), true);
});

describe("SynMate live sync", () => {
  it("loads the first snapshot", async () => {
    api.mates.list.mockResolvedValue(SNAPSHOT);
    stop = startMatesLiveSync();
    expect(useMatesStore.getState().status).toBe("loading");
    await vi.waitFor(() => expect(useMatesStore.getState().status).toBe("ready"));
  });

  it("leaves a failed load for Retry, which loads again", async () => {
    api.mates.list.mockRejectedValueOnce(new Error("socket closed"));
    stop = startMatesLiveSync();
    await vi.waitFor(() => expect(useMatesStore.getState().status).toBe("error"));
    expect(useMatesStore.getState().error).toBe("socket closed");

    api.mates.list.mockResolvedValue(SNAPSHOT);
    stop = restartMatesLiveSync();
    expect(useMatesStore.getState().status).toBe("loading");
    await vi.waitFor(() => expect(useMatesStore.getState().status).toBe("ready"));
    expect(useMatesStore.getState().error).toBeNull();
    expect(api.mates.list).toHaveBeenCalledTimes(2);
  });

  it("Retry loads again and makes sure SynMate exists", async () => {
    api.mates.list.mockRejectedValueOnce(new Error("socket closed"));
    stop = startMatesLiveSync();
    await vi.waitFor(() => expect(useMatesStore.getState().status).toBe("error"));

    const main = { id: "main", kind: "main", name: "SynMate" } as Mate;
    api.mates.list.mockResolvedValue(SNAPSHOT);
    api.mates.ensureMain.mockResolvedValue(main);
    retryMatesLoad();
    stop = startMatesLiveSync();
    await vi.waitFor(() => expect(useMatesStore.getState().status).toBe("ready"));
    await ensureMatesMain();
    expect(useMatesStore.getState().data.mates).toEqual([main]);
    expect(useMatesStore.getState().status).toBe("ready");
    expect(api.mates.list).toHaveBeenCalledTimes(2);
    expect(api.mates.ensureMain).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["BILLING_PENDING", "loading"],
    ["BILLING_UNAVAILABLE", "error"],
  ])("retries %s without offering plans or creating a mate", async (code, expected) => {
    vi.useFakeTimers();
    api.mates.list
      .mockRejectedValueOnce(Object.assign(new Error("Synara Alto"), { code }))
      .mockResolvedValue(SNAPSHOT);
    stop = startMatesLiveSync();
    await vi.advanceTimersByTimeAsync(0);
    expect(useMatesStore.getState().status).toBe(expected);
    await ensureMatesMain();
    expect(api.mates.ensureMain).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(useMatesStore.getState().status).toBe("ready");
    expect(api.mates.onEvent).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60000);
    expect(api.mates.list).toHaveBeenCalledTimes(2);
  });

  it("ignores an old list denial after a newer stream snapshot or restart", async () => {
    const old = deferred<MatesSnapshot>();
    const current = deferred<MatesSnapshot>();
    api.mates.list.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    startMatesLiveSync();
    stop = restartMatesLiveSync();
    api.mates.onEvent.mock.calls[1]![0]({ type: "snapshot", snapshot: SNAPSHOT });
    const denied = Object.assign(new Error("Alto"), { code: "SUBSCRIPTION_REQUIRED" });
    old.reject(denied);
    current.reject(denied);
    await Promise.allSettled([old.promise, current.promise]);
    expect(useMatesStore.getState().status).toBe("ready");
  });

  it("a stream refusal supersedes an old list and a restart cancels pending recovery", async () => {
    vi.useFakeTimers();
    api.mates.list.mockResolvedValue(SNAPSHOT);
    startMatesLiveSync();
    const previous = api.mates.onEvent.mock.calls[0]![1];
    const main = { id: "main", kind: "main", name: "SynMate" } as Mate;
    api.mates.onEvent.mock.calls[0]![0]({
      type: "snapshot",
      snapshot: { ...SNAPSHOT, mates: [main] },
    });
    expect(useMatesStore.getState().data.mates).toHaveLength(1);
    previous({ code: "BILLING_PENDING" });
    expect(useMatesStore.getState().data.mates).toHaveLength(0);
    stop = restartMatesLiveSync();
    api.mates.onEvent.mock.calls[1]![1]({ code: "SIGN_IN_REQUIRED" });
    previous({ code: "SUBSCRIPTION_REQUIRED" });
    await vi.advanceTimersByTimeAsync(60000);
    expect(useMatesStore.getState().status).toBe("sign_in_required");
    expect(api.mates.list).toHaveBeenCalledTimes(2);
  });

  it("says SynMate needs Alto when the server asks for a subscription", async () => {
    api.mates.list.mockRejectedValue(
      Object.assign(new Error("SynMate requires Synara Alto"), { code: "SUBSCRIPTION_REQUIRED" }),
    );
    stop = startMatesLiveSync();
    await vi.waitFor(() => expect(useMatesStore.getState().status).toBe("subscription_required"));
  });
});
