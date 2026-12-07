import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { observeControllerAccount } from "./accountObserver";
import { HostConnectionRegistry } from "./registry";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-account-observer-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("observeControllerAccount", () => {
  it("uses a 60s safety-net poll while fs.watch is healthy and falls back to 5s on watcher error", async () => {
    vi.useFakeTimers();
    const baseDir = makeTempDir();
    const registry = new HostConnectionRegistry();
    const invalidateSpy = vi.spyOn(registry, "invalidateAccount");

    const fakeWatcher = Object.assign(new EventEmitter(), {
      close: vi.fn(),
    }) as unknown as fs.FSWatcher & EventEmitter;
    vi.spyOn(fs, "watch").mockReturnValue(fakeWatcher);

    const stop = observeControllerAccount(registry, baseDir);
    try {
      // Initial startup check (real async fs.promises read resolves on I/O tick)
      await vi.waitFor(() => expect(invalidateSpy).toHaveBeenCalledTimes(1));

      // No 5s poll while fs.watch is healthy
      await vi.advanceTimersByTimeAsync(55_000);
      expect(invalidateSpy).toHaveBeenCalledTimes(1);

      // Safety-net poll fires at 60s
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(invalidateSpy).toHaveBeenCalledTimes(2));

      // Watcher error switches immediately to 5s fallback polling
      fakeWatcher.emit("error", new Error("EMFILE"));
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(invalidateSpy).toHaveBeenCalledTimes(3));
    } finally {
      stop();
    }
  });
});
