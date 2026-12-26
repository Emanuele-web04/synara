import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UpdateCheckResult } from "electron-updater";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeDesktopUpdateChecks } from "./desktopUpdateChecks";
import { importElectronUpdater } from "./electronUpdaterModule";

function fixture() {
  const checkForUpdates = vi.fn<() => Promise<UpdateCheckResult | null>>(
    () => new Promise(() => {}),
  );
  const updater = Object.assign(new EventEmitter(), { checkForUpdates });
  const handlers = { available: vi.fn(), unavailable: vi.fn(), error: vi.fn() };
  const failed = vi.fn();
  const checks = makeDesktopUpdateChecks(updater, handlers);
  return { updater, handlers, failed, checks, start: () => checks.run(45_000, failed) };
}

const info = { version: "1.1.0", files: [], path: "", sha512: "", releaseDate: "2026-03-01" };
const offer = { isUpdateAvailable: true, updateInfo: info, versionInfo: info };

describe("desktop update checks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("releases the initiator and recovery waiter together when the updater hangs", async () => {
    const { start, checks, failed } = fixture();
    const initiator = start();
    const recovery = checks.active;
    expect(recovery).toBe(initiator);
    await vi.advanceTimersByTimeAsync(45_000);
    await Promise.all([initiator, recovery]);
    expect(failed).toHaveBeenCalledExactlyOnceWith(
      "Timed out while checking for updates. Try again.",
    );
    expect(checks.active).toBeNull();
  });

  it("keeps a new check bounded after a previous download emits a late error", async () => {
    const { updater, start, checks, handlers, failed } = fixture();
    updater.checkForUpdates.mockResolvedValueOnce(offer);
    await start();
    expect(handlers.available).toHaveBeenCalledExactlyOnceWith(info);
    const retry = start();
    await vi.advanceTimersByTimeAsync(10_000);
    const error = new Error("prior download failed");
    updater.emit("error", error);
    expect(handlers.error).not.toHaveBeenCalled();
    expect(checks.active).toBe(retry);
    await vi.advanceTimersByTimeAsync(35_000);
    expect(failed).toHaveBeenCalledExactlyOnceWith(
      "Timed out while checking for updates. Try again.",
    );
    await retry;
    updater.emit("error", error);
    expect(handlers.error).toHaveBeenCalledExactlyOnceWith(error);
  });

  it.each(["resolved", "rejected"])("ignores an expired check that later %s", async (outcome) => {
    const { updater, start, checks, handlers, failed } = fixture();
    let settle!: () => void;
    updater.checkForUpdates.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          settle = () => (outcome === "resolved" ? resolve(offer) : reject(new Error("stale")));
        }),
    );
    const first = start();
    await vi.advanceTimersByTimeAsync(45_000);
    await first;
    const retry = start();
    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(handlers.available).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(checks.active).toBe(retry);
    checks.dispose();
    await retry;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores electron-updater's own failure once its check has timed out", async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), "synara-update-checks-"));
    try {
      let failRequest!: (error: Error) => void;
      const getLatestVersion = vi.fn(
        () => new Promise<never>((_resolve, reject) => (failRequest = reject)),
      );
      const { NsisUpdater } = await importElectronUpdater();
      const updater = new NsisUpdater(
        {
          provider: "custom",
          updateProvider: class {
            setRequestHeaders() {}
            getLatestVersion = getLatestVersion;
          },
        } as unknown as ConstructorParameters<typeof NsisUpdater>[0],
        {
          version: "1.0.0",
          name: "synara",
          isPackaged: true,
          appUpdateConfigPath: join(userDataPath, "app-update.yml"),
          userDataPath,
          baseCachePath: userDataPath,
          whenReady: async () => {},
          relaunch: () => {},
          quit: () => {},
          onQuit: () => {},
        },
      );
      updater.logger = null;
      const handlers = { available: vi.fn(), unavailable: vi.fn(), error: vi.fn() };
      const failed = vi.fn();
      const emitted = vi.fn();
      const checks = makeDesktopUpdateChecks(updater, handlers);
      updater.on("error", emitted);
      const expired = checks.run(45_000, failed);
      await vi.waitFor(() => expect(getLatestVersion).toHaveBeenCalledOnce());
      await vi.advanceTimersByTimeAsync(45_000);
      await expired;

      const late = new Error("net::ERR_TIMED_OUT");
      failRequest(late);
      await vi.waitFor(() => expect(emitted).toHaveBeenCalledOnce());
      expect(emitted.mock.calls[0]?.[0]).toBe(late);
      expect(failed).toHaveBeenCalledExactlyOnceWith(
        "Timed out while checking for updates. Try again.",
      );
      expect(handlers.error).not.toHaveBeenCalled();

      const downloadError = new Error("download failed");
      updater.emit("error", downloadError, String(downloadError.stack));
      expect(handlers.error).toHaveBeenCalledExactlyOnceWith(downloadError);
    } finally {
      await rm(userDataPath, { recursive: true, force: true });
    }
  });

  it("handles check rejection and a successful recheck without leaving timers", async () => {
    const { updater, handlers, failed, start } = fixture();
    updater.checkForUpdates
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockResolvedValueOnce({ ...offer, isUpdateAvailable: false });
    await start();
    await start();
    expect(failed).toHaveBeenCalledExactlyOnceWith("network unavailable");
    expect(handlers.unavailable).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
