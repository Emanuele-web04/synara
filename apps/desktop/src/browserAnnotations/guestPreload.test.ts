import { afterEach, expect, it, vi } from "vitest";

import { BROWSER_ANNOTATION_GUEST_COMMAND_CHANNEL, BROWSER_IPC_CHANNELS } from "../ipcChannels";
import { GUEST_ANNOTATION_PROTOCOL_VERSION } from "./guestProtocol";

const ipcRenderer = vi.hoisted(() => ({ on: vi.fn(), send: vi.fn() }));
vi.mock("electron", () => ({ ipcRenderer }));
vi.mock("../browserWebMcp/guestBridge", () => ({}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.resetModules();
});

it("acknowledges empty marker projections before creating an overlay", async () => {
  const createElement = vi.fn();
  const requestFrame = vi.fn();
  vi.stubGlobal("document", {
    readyState: "complete",
    documentElement: {},
    title: "Test page",
    addEventListener: vi.fn(),
    createElement,
  });
  vi.stubGlobal("location", new URL("https://example.test/"));
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("requestAnimationFrame", requestFrame);
  await import("./guestPreload");
  const [channel, receive] = ipcRenderer.on.mock.calls[0]!;
  expect(channel).toBe(BROWSER_ANNOTATION_GUEST_COMMAND_CHANNEL);
  const { documentToken } = ipcRenderer.send.mock.calls[0]![1];

  for (const projectionVersion of [1, 2]) {
    const projection = {
      version: GUEST_ANNOTATION_PROTOCOL_VERSION,
      documentToken,
      projectionVersion,
    };
    receive({}, { ...projection, kind: "sync-markers", markers: [] });
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(
      BROWSER_IPC_CHANNELS.annotations.guestMessage,
      {
        ...projection,
        kind: "markers-projected",
        projectedMarkerIds: [],
      },
    );
  }
  expect(ipcRenderer.send).toHaveBeenCalledTimes(3);
  expect(createElement).not.toHaveBeenCalled();
  expect(requestFrame).not.toHaveBeenCalled();
});
