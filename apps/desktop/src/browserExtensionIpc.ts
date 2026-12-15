import type { DesktopBrowserExtensionSettings } from "@synara/contracts";
import type { IpcMain } from "electron";
import type { BrowserExtensionHost } from "./browserExtension/host";
import { validProfileId } from "./browserExtension/wire";
import type { DesktopBrowserManager } from "./browserManager";
import { BROWSER_IPC_CHANNELS } from "./ipcChannels";

export function registerBrowserExtensionIpc(
  ipcMain: Pick<IpcMain, "handle" | "removeHandler">,
  manager: Pick<DesktopBrowserManager, "isTrustedRenderer">,
  host: Pick<
    BrowserExtensionHost,
    | "getPairingStatus"
    | "pair"
    | "revoke"
    | "updateSettings"
    | "clearPermissions"
    | "connectFirefox"
  >,
  trustedRendererUrl: string,
  openFolder?: () => Promise<void>,
): void {
  const channels = BROWSER_IPC_CHANNELS.extension;
  // The scheme and host distinguish packaged Synara origins as well as dev-server origins.
  const appUrl = new URL(trustedRendererUrl);
  const handle = (channel: string, action: (input: unknown) => unknown) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, input: unknown) => {
      const frame = event.senderFrame;
      const frameUrl = frame && URL.parse(frame.url);
      if (
        !manager.isTrustedRenderer(event.sender.id) ||
        frame !== event.sender.mainFrame ||
        !frameUrl ||
        frameUrl.protocol !== appUrl.protocol ||
        frameUrl.host !== appUrl.host
      ) {
        throw new Error("Browser extension settings access denied.");
      }
      return await action(input);
    });
  };

  handle(channels.connectFirefox, (port) => {
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535)
      throw new Error("Choose a Firefox port between 1024 and 65535.");
    return host.connectFirefox(port);
  });
  handle(channels.openFolder, () => openFolder?.());
  handle(channels.clearPermissions, () => host.clearPermissions());
  handle(channels.getStatus, () => host.getPairingStatus());
  handle(channels.pair, () => host.pair());
  handle(channels.revoke, (profileId) => {
    if (!validProfileId(profileId)) throw new Error("Invalid browser profile.");
    return host.revoke(profileId);
  });
  handle(channels.updateSettings, (settings) => {
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
      throw new Error("Invalid browser extension settings.");
    }
    return host.updateSettings(settings as Partial<DesktopBrowserExtensionSettings>);
  });
}
