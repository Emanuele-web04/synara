import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { deviceHelperCacheKey } from "@synara/shared/deviceHelperCache";

import type { ProcessRunResult } from "../processRunner.ts";
import { IosSimulatorBackend } from "./IosSimulatorBackend.ts";

const XCODEBUILD_OUTPUT = "Xcode 26.2\nBuild version 17C52";

function result(stdout: string, code = 0): ProcessRunResult {
  return { stdout, stderr: "", code, signal: null, timedOut: false };
}

describe("helper cache path agreement", () => {
  it("builds into the directory the shared key names", async () => {
    const commands: Array<{ command: string; args: readonly string[] }> = [];
    const backend = new IosSimulatorBackend({
      platform: "darwin",
      helperSourceDir: "/tmp/synara-helper-src",
      helperCacheRoot: "/tmp/synara-helper-cache",
      run: async (command, args) => {
        commands.push({ command, args });
        if (command === "xcodebuild") return result(XCODEBUILD_OUTPUT);
        return result("");
      },
    });

    await backend.compileHelperIfNeeded().catch(() => undefined);

    const build = commands.find((entry) => entry.command === "/bin/sh");
    const expectedKey = deviceHelperCacheKey(XCODEBUILD_OUTPUT)!;
    expect(build?.args[1]).toBe(join("/tmp/synara-helper-cache", expectedKey));
  });
});
