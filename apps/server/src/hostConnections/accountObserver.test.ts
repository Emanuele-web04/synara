import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { accountCredentialsPath } from "../accountAuth";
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
  it("invalidates old credentials promptly when the watcher misses a sign-out", async () => {
    vi.useFakeTimers();
    const baseDir = makeTempDir();
    const registry = new HostConnectionRegistry();
    const credentialsPath = accountCredentialsPath(baseDir);
    fs.writeFileSync(
      credentialsPath,
      JSON.stringify({
        accountUrl: "https://accounts.example.test",
        workosClientId: "client_fixture",
        workosApiUrl: "https://api.workos.example.test",
        userId: "user_old",
        organizationId: "org_old",
        accessToken: "fixture-access",
        refreshToken: "fixture-refresh",
      }),
    );
    // A watcher can lose an event without failing or closing.
    const fakeWatcher = Object.assign(new EventEmitter(), {
      close: vi.fn(),
    }) as unknown as fs.FSWatcher & EventEmitter;
    vi.spyOn(fs, "watch").mockReturnValue(fakeWatcher);

    const stop = observeControllerAccount(registry, baseDir);
    try {
      await vi.waitFor(() => expect(registry.lifecycleGeneration).toBe(1));

      fs.rmSync(credentialsPath);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(registry.lifecycleGeneration).toBe(2));
    } finally {
      stop();
    }
  });
});
