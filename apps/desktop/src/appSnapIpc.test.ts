import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { describe, expect, it, vi } from "vitest";

import { registerAppSnapIpcHandlers, resolveAppSnapSettingsPaneUrl } from "./appSnapIpc";
import type { DesktopAppSnapManager } from "./appSnapManager";
import { APPSNAP_IPC_CHANNELS } from "./ipcChannels";

describe("resolveAppSnapSettingsPaneUrl", () => {
  it("opens the parent settings page rather than the old accessibility pane from 27.3", () => {
    expect(resolveAppSnapSettingsPaneUrl("accessibility", "27.3.1")).toBe(
      "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension",
    );
    expect(resolveAppSnapSettingsPaneUrl("accessibility", "27.2")).toContain(
      "?Privacy_Accessibility",
    );
  });

  it("keeps direct links for the other permissions", () => {
    expect(resolveAppSnapSettingsPaneUrl("input-monitoring", "27.3.1")).toContain(
      "?Privacy_ListenEvent",
    );
    expect(resolveAppSnapSettingsPaneUrl("screen-recording", "27.3.1")).toContain(
      "?Privacy_ScreenCapture",
    );
  });
});

describe("openPermissionSettings IPC", () => {
  it("dispatches only recognized panes and returns the native open result", async () => {
    type Handler = (event: IpcMainInvokeEvent, input: unknown) => Promise<unknown>;
    const handlers = new Map<string, Handler>();
    const ipc = {
      handle(channel: string, handler: Handler) {
        handlers.set(channel, handler);
      },
      removeHandler(channel: string) {
        handlers.delete(channel);
      },
    } as unknown as IpcMain;
    const openPermissionSettingsPane = vi
      .fn(async () => true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    registerAppSnapIpcHandlers(ipc, {} as DesktopAppSnapManager, {
      openPermissionSettingsPane,
      restartApp: vi.fn(),
    });
    const open = handlers.get(APPSNAP_IPC_CHANNELS.openPermissionSettings)!;
    const event = {} as IpcMainInvokeEvent;

    await expect(open(event, { pane: "accessibility" })).resolves.toBe(false);
    await expect(open(event, "x-apple.systempreferences:other")).resolves.toBe(false);
    expect(openPermissionSettingsPane).not.toHaveBeenCalled();

    await expect(open(event, "accessibility")).resolves.toBe(true);
    await expect(open(event, "screen-recording")).resolves.toBe(false);
    expect(openPermissionSettingsPane.mock.calls).toEqual([
      ["accessibility"],
      ["screen-recording"],
    ]);
  });
});
