import { spawnProcess } from "@synara/shared/processRuntime";
import { describe, expect, it } from "vitest";

import { stopVoiceDiscoveryChild } from "./voiceTranscription";

const describePosix = process.platform === "win32" ? describe.skip : describe;

describePosix("voice discovery teardown against a real child", () => {
  it("returns only after the discovery child has actually exited", async () => {
    const child = spawnProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "pipe",
    });
    const pid = child.pid;
    expect(pid).toBeDefined();
    expect(() => process.kill(pid ?? 0, 0)).not.toThrow();

    await stopVoiceDiscoveryChild(child, process.platform);

    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(() => process.kill(pid ?? 0, 0)).toThrow();
  });
});
