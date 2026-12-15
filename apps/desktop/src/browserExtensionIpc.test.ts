import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { expect, it, vi } from "vitest";
import { registerBrowserExtensionIpc } from "./browserExtensionIpc";
import { BrowserExtensionHost } from "./browserExtension/host";
import { decideSite } from "./browserExtension/settings";
import { BROWSER_IPC_CHANNELS } from "./ipcChannels";

function ipcHarness() {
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
  const mainFrame = { url: "synara://app/index.html#/settings" };
  const trusted = {
    sender: { id: 1, mainFrame },
    senderFrame: mainFrame,
  } as unknown as IpcMainInvokeEvent;
  return { handlers, ipc, manager, mainFrame, trusted };
}

it("allows only the Synara app's trusted main frame to manage extension pairings", async () => {
  const { handlers, ipc, manager, mainFrame, trusted } = ipcHarness();
  const host = {
    getPairingStatus: vi.fn(() => ({
      pairingPending: false,
      settings: { idleMinutes: 30, blockedHosts: [], allowedHosts: [] },
      browsers: [],
    })),
    pair: vi.fn(async () => ({ formatted: "ABCD-EFGH", expiresAt: "2030-01-01", port: 51002 })),
    clearPermissions: vi.fn(),
    connectFirefox: vi.fn(),
    revoke: vi.fn(() => true),
    updateSettings: vi.fn(() => ({ idleMinutes: 30, blockedHosts: [], allowedHosts: [] })),
  };
  registerBrowserExtensionIpc(ipc, manager, host, "synara://app/index.html");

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
  expect(host.updateSettings).not.toHaveBeenCalled();

  await expect(handlers.get(channels.getStatus)!(trusted)).resolves.toEqual({
    pairingPending: false,
    settings: { idleMinutes: 30, blockedHosts: [], allowedHosts: [] },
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
  for (const payload of [null, [], "blockedHosts="]) {
    await expect(handlers.get(channels.updateSettings)!(trusted, payload)).rejects.toThrow(
      "Invalid browser extension settings",
    );
  }
  expect(host.updateSettings).not.toHaveBeenCalled();
  await handlers.get(channels.updateSettings)!(trusted, { blockedHosts: ["example.com"] });
  expect(host.updateSettings).toHaveBeenCalledWith({ blockedHosts: ["example.com"] });
});

it("writes the site policy the relay enforces, and only from the trusted frame", async () => {
  const dataDir = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-extension-settings-"));
  try {
    const host = new BrowserExtensionHost({ dataDir });
    const { handlers, ipc, manager, mainFrame, trusted } = ipcHarness();
    registerBrowserExtensionIpc(ipc, manager, host, "synara://app/index.html");
    const channels = BROWSER_IPC_CHANNELS.extension;
    const update = handlers.get(channels.updateSettings)!;
    const settingsFile = host.paths.settings;

    await expect(
      update(
        { sender: { id: 2, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent,
        { idleMinutes: 1 },
      ),
    ).rejects.toThrow("denied");
    expect(FS.existsSync(settingsFile)).toBe(false);

    await expect(update(trusted, { blockedHosts: ["Example.COM", "bad host"] })).rejects.toThrow(
      "hostname",
    );
    expect(FS.existsSync(settingsFile)).toBe(false);
    const saved = await update(trusted, {
      blockedHosts: ["Example.COM", "*.ads.example"],
      idleMinutes: 5,
    });
    expect(saved).toEqual({
      idleMinutes: 5,
      blockedHosts: ["example.com", "*.ads.example"],
      allowedHosts: [],
    });
    expect(decideSite(saved, "https://example.com/login")).toMatchObject({ allowed: false });
    expect(decideSite(saved, "https://synara.dev/")).toEqual({ allowed: true });
    const status = await handlers.get(channels.getStatus)!(trusted);
    expect(status.settings).toEqual(saved);

    const written = FS.readFileSync(settingsFile);
    await expect(
      update(
        {
          sender: { id: 1, mainFrame: { url: "https://example.test/" } },
          senderFrame: { url: "https://example.test/" },
        } as unknown as IpcMainInvokeEvent,
        { idleMinutes: 0, blockedHosts: [] },
      ),
    ).rejects.toThrow("denied");
    expect(FS.readFileSync(settingsFile).equals(written)).toBe(true);

    await expect(
      update(trusted, { allowedHosts: ["docs.example"], idleMinutes: 720 }),
    ).resolves.toEqual({
      idleMinutes: 720,
      blockedHosts: ["example.com", "*.ads.example"],
      allowedHosts: ["docs.example"],
    });
  } finally {
    FS.rmSync(dataDir, { recursive: true, force: true });
  }
});
