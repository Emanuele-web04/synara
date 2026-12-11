import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { Effect, Exit, Logger, Scope } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeOnDemandFileLogger } from "./serverLogger.ts";

describe("makeOnDemandFileLogger", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("arms no timer while idle and disarms after flushing a batch", async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-server-logger-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "server.log");

    const scope = await Effect.runPromise(Scope.make());
    const fileLogger = await Effect.runPromise(
      makeOnDemandFileLogger(logPath, { batchWindowMs: 1_000 }).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provide(NodeFileSystem.layer),
      ),
    );
    const loggerLayer = Logger.layer([fileLogger], { mergeWithExisting: false });

    // Idle: no timer is armed at startup or across extended idle windows.
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(setTimeoutSpy).not.toHaveBeenCalled();

    // Writing multiple log lines arms a single one-shot flush timer.
    await Effect.runPromise(
      Effect.logInfo("first line").pipe(
        Effect.andThen(Effect.logWarning("second line")),
        Effect.provide(loggerLayer),
      ),
    );
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    // Once flushed, no further timer is scheduled while idle.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);

    // Buffered lines flush synchronously on scope close even before the batch window elapses.
    await Effect.runPromise(Effect.logError("final line").pipe(Effect.provide(loggerLayer)));
    expect(setTimeoutSpy).toHaveBeenCalledTimes(2);
    await Effect.runPromise(Scope.close(scope, Exit.void));

    const content = fs.readFileSync(logPath, "utf8");
    expect(content).toContain("first line");
    expect(content).toContain("second line");
    expect(content).toContain("final line");
  });
});
