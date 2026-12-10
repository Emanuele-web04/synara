import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { expect, it, vi } from "vitest";
import { registerBrowserExtensionIpc } from "./browserExtensionIpc";
import { BROWSER_IPC_CHANNELS } from "./ipcChannels";

it("allows only the Synara app's trusted main frame to manage extension pairings", async () => {
  const handlers = new Map<string, Parameters<IpcMain["handle"]>[1]>();
  const ipc = {
    handle: (channel: string, handler: Parameters<IpcMain["handle"]>[1]) => {
      handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel);
    },
  };
  const manager = { isTrustedRenderer: (id: number) => id === 1 };
  const host = {
    getPairingStatus: vi.fn(() => ({ pairingPending: false, browsers: [] })),
    pair: vi.fn(async () => ({ formatted: "ABCD-EFGH", expiresAt: "2030-01-01", port: 51002 })),
    revoke: vi.fn(() => true),
  };
  registerBrowserExtensionIpc(ipc, manager, host, "synara://app/index.html");
  const mainFrame = { url: "synara://app/index.html#/settings" };
  const trusted = {
    sender: { id: 1, mainFrame },
    senderFrame: mainFrame,
  } as unknown as IpcMainInvokeEvent;

  const channels = BROWSER_IPC_CHANNELS.extension;
  for (const channel of Object.values(channels)) {
    const handle = handlers.get(channel)!;
    await expect(
      handle({ ...trusted, senderFrame: { ...mainFrame } } as unknown as IpcMainInvokeEvent),
    ).rejects.toThrow("denied");
    await expect(
      handle({ ...trusted, sender: { id: 2, mainFrame } } as IpcMainInvokeEvent),
    ).rejects.toThrow("denied");
    for (const url of ["https://example.test/settings", "synara-remote://app/index.html"]) {
      const otherFrame = { url };
      await expect(
        handle({
          sender: { id: 1, mainFrame: otherFrame },
          senderFrame: otherFrame,
        } as unknown as IpcMainInvokeEvent),
      ).rejects.toThrow("denied");
    }
  }
  expect(host.getPairingStatus).not.toHaveBeenCalled();
  expect(host.pair).not.toHaveBeenCalled();
  expect(host.revoke).not.toHaveBeenCalled();

  await expect(handlers.get(channels.getStatus)!(trusted)).resolves.toEqual({
    pairingPending: false,
    browsers: [],
  });
  await expect(handlers.get(channels.pair)!(trusted)).resolves.toMatchObject({
    formatted: "ABCD-EFGH",
    port: 51002,
  });
  await expect(handlers.get(channels.revoke)!(trusted, {})).rejects.toThrow(
    "Invalid browser profile",
  );
  expect(host.revoke).not.toHaveBeenCalled();
  await expect(handlers.get(channels.revoke)!(trusted, "profile-1")).resolves.toBe(true);
  expect(host.revoke).toHaveBeenCalledWith("profile-1");
});
