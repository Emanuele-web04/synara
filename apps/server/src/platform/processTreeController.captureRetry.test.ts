import { spawn } from "node:child_process";
import { once } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { captureProcessTree } from "./processTreeController";

// Routes the requested number of process-table scans to a missing executable,
// so the real async scan fails the way a timed-out or unspawnable `ps` does.
const scans = vi.hoisted(() => ({
  failuresRemaining: 0,
  timeouts: [] as Array<number | undefined>,
}));

vi.mock("@synara/shared/processRuntime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synara/shared/processRuntime")>();
  return {
    ...actual,
    execProcessFile: ((command, args, options, callback) => {
      if (command !== "ps") return actual.execProcessFile(command, args, options, callback);
      scans.timeouts.push(options.timeout);
      const fail = scans.failuresRemaining > 0;
      if (fail) scans.failuresRemaining -= 1;
      return actual.execProcessFile(
        fail ? "/nonexistent/synara-process-table-scan" : command,
        args,
        options,
        callback,
      );
    }) satisfies typeof actual.execProcessFile,
  };
});

describe.skipIf(process.platform === "win32")("POSIX process-tree capture retries", () => {
  let child: ReturnType<typeof spawn> | undefined;

  beforeEach(() => {
    scans.failuresRemaining = 0;
    scans.timeouts = [];
  });

  afterEach(async () => {
    if (!child) return;
    const running = child.exitCode === null && child.signalCode === null;
    child.kill("SIGKILL");
    if (running) await once(child, "exit");
    child = undefined;
  });

  async function spawnRoot(): Promise<number> {
    // The scan needs a live root; spawning sleep directly lets the test reap it.
    child = spawn("/bin/sleep", ["5"], { stdio: "ignore" });
    await once(child, "spawn");
    return child.pid as number;
  }

  it("retries a failed process-table scan instead of leaving descendants unproven", async () => {
    const rootPid = await spawnRoot();
    scans.failuresRemaining = 2;

    const tree = await captureProcessTree(rootPid, { platform: process.platform });

    expect(tree.captureComplete).toBe(true);
    expect(scans.timeouts).toHaveLength(3);
    expect(scans.timeouts[0]).toBe(2_000);
  });

  it("reports an incomplete capture once every bounded attempt fails", async () => {
    const rootPid = await spawnRoot();
    scans.failuresRemaining = Number.POSITIVE_INFINITY;

    const tree = await captureProcessTree(rootPid, { platform: process.platform });

    expect(tree).toEqual({
      descendants: [],
      captureComplete: false,
      captureError: "ps scan failed (ENOENT)",
    });
    expect(scans.timeouts).toHaveLength(3);
  });
});
