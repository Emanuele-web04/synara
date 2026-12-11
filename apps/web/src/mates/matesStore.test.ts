import { DEFAULT_MATE_SETTINGS, type Mate, type MatesSnapshot } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  mates: {
    list: vi.fn<() => Promise<MatesSnapshot>>(),
    ensureMain: vi.fn<() => Promise<Mate>>(),
    onEvent: vi.fn(() => () => undefined),
  },
}));

vi.mock("../betaFeatures", () => ({ MATES_ON: true }));
vi.mock("../nativeApi", () => ({ readNativeApi: () => api }));

import {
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
    await vi.waitFor(() => expect(useMatesStore.getState().data.mates).toEqual([main]));
    expect(useMatesStore.getState().status).toBe("ready");
    expect(api.mates.list).toHaveBeenCalledTimes(2);
    expect(api.mates.ensureMain).toHaveBeenCalledTimes(1);
  });

  it("says SynMate needs Alto when the server asks for a subscription", async () => {
    api.mates.list.mockRejectedValue(
      Object.assign(new Error("SynMate requires Synara Alto"), { code: "SUBSCRIPTION_REQUIRED" }),
    );
    stop = startMatesLiveSync();
    await vi.waitFor(() => expect(useMatesStore.getState().status).toBe("subscription_required"));
  });
});
