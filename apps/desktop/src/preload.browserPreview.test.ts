import { type DesktopBridge, ThreadId } from "@synara/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DESKTOP_IPC_CHANNELS as IPC } from "./ipcChannels";
import "./preload";

const { invoke, expose } = vi.hoisted(() => ({
  invoke: vi.fn(),
  expose: vi.fn<(_name: string, bridge: DesktopBridge) => void>(),
}));

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: expose },
  ipcRenderer: { invoke, on: vi.fn(), sendSync: vi.fn() },
  webFrame: {},
  webUtils: {},
}));

const browser = expose.mock.calls[0]![1].browser;
const input = { threadId: ThreadId.makeUnsafe("thread"), tabId: "tab" };
const frame = { kind: "frame", hash: "h", jpeg: new Uint8Array([1, 2]) };

beforeEach(() => {
  invoke.mockReset();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});

afterEach(async () => {
  await browser.hide({ threadId: input.threadId });
  vi.restoreAllMocks();
});

it("does not restore a revoked preview when an unchanged reply arrives after hide", async () => {
  invoke.mockResolvedValueOnce(frame).mockResolvedValueOnce({ kind: "unchanged" });
  expect(await browser.capturePreview(input)).toBe("blob:preview");
  const pending = browser.capturePreview(input);
  expect(invoke).toHaveBeenLastCalledWith(IPC.browser.capturePreview, { ...input, lastHash: "h" });
  await browser.hide({ threadId: input.threadId });
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:preview");
  expect(await pending).toBeNull();
  invoke.mockResolvedValueOnce(frame);
  await browser.capturePreview(input);
  expect(invoke).toHaveBeenLastCalledWith(IPC.browser.capturePreview, input);
});

it("revokes the preview of a forgotten thread", async () => {
  invoke.mockResolvedValueOnce(frame).mockResolvedValueOnce(undefined);
  await browser.capturePreview(input);
  await browser.forgetThread!({ threadId: input.threadId });
  expect(invoke).toHaveBeenLastCalledWith(IPC.browser.forgetThread, { threadId: input.threadId });
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:preview");
});

it("drops a first frame that arrives after the tab closes", async () => {
  invoke.mockResolvedValueOnce(frame);
  const pending = browser.capturePreview(input);
  await browser.closeTab(input);
  expect(await pending).toBeNull();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

it("keeps the newest preview when overlapping captures complete out of order", async () => {
  let finish!: (value: typeof frame) => void;
  invoke
    .mockReturnValueOnce(
      new Promise<typeof frame>((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ ...frame, hash: "new" })
    .mockResolvedValueOnce({ kind: "unchanged" });
  const slow = browser.capturePreview(input);
  expect(await browser.capturePreview(input)).toBe("blob:preview");
  finish(frame);
  expect(await slow).toBeNull();
  expect(await browser.capturePreview(input)).toBe("blob:preview");
  expect(invoke).toHaveBeenLastCalledWith(IPC.browser.capturePreview, {
    ...input,
    lastHash: "new",
  });
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
});
