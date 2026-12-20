import type { UpdateCheckResult, UpdateInfo } from "electron-updater";

interface CheckUpdater {
  checkForUpdates(): Promise<UpdateCheckResult | null>;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export function makeDesktopUpdateChecks(
  updater: CheckUpdater,
  handlers: {
    available: (info: UpdateInfo) => void;
    unavailable: () => void;
    error: (error: Error) => void;
  },
) {
  let active: Promise<void> | null = null;
  let cancel: (() => void) | undefined;

  updater.on("error", (error) => {
    // electron-updater also emits errors from earlier downloads on this untagged channel.
    if (!cancel) handlers.error(error);
  });

  async function check(timeoutMs: number, failed: (message: string) => void) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve, reject) => {
      cancel = resolve;
      timer = setTimeout(
        () => reject(new Error("Timed out while checking for updates. Try again.")),
        timeoutMs,
      );
      timer.unref();
    });
    try {
      const result = await Promise.race([updater.checkForUpdates(), deadline]);
      // An inactive updater resolves null without reporting a check outcome.
      if (result === null) await deadline;
      else if (result?.isUpdateAvailable) handlers.available(result.updateInfo);
      else if (result) handlers.unavailable();
    } catch (error) {
      failed(error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
      cancel = undefined;
    }
  }

  return {
    get active() {
      return active;
    },
    run(timeoutMs: number, failed: (message: string) => void) {
      active ??= check(timeoutMs, failed).finally(() => {
        active = null;
      });
      return active;
    },
    dispose() {
      cancel?.();
    },
  };
}
