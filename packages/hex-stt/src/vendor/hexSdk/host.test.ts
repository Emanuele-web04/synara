import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

const { signalOwnedChildProcess, spawnProcess } = vi.hoisted(() => ({
  signalOwnedChildProcess: vi.fn(),
  spawnProcess: vi.fn(),
}));

vi.mock("@synara/shared/processRuntime", () => ({ signalOwnedChildProcess, spawnProcess }));

import { startHost } from "./host";

const HELPER_PID = 4242;

/** A helper that only reports the exit a test chooses to emit. */
class FakeHelper extends EventEmitter {
  readonly pid = HELPER_PID;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdout = Object.assign(new EventEmitter(), { resume: vi.fn() });
  readonly stderr = Object.assign(new EventEmitter(), { resume: vi.fn() });
  readonly stdin = Object.assign(new EventEmitter(), { end: vi.fn() });
  readonly kill = vi.fn();

  ready(): void {
    const handshake = JSON.stringify({
      type: "ready",
      apiVersion: "2",
      url: "http://127.0.0.1:51234",
      token: "helper-token",
      pid: HELPER_PID,
    });
    this.stdout.emit("data", Buffer.from(`${handshake}\n`));
  }

  exit(code = 0): void {
    this.exitCode = code;
    this.emit("exit", code, null);
  }
}

async function startTestHost(shutdownTimeoutMs = 5) {
  const child = new FakeHelper();
  spawnProcess.mockImplementation(() => {
    setImmediate(() => child.ready());
    return child;
  });
  const host = await startHost({
    command: ["/opt/hex", "service", "--embedded"],
    shutdownTimeoutMs,
  });
  return { child, host };
}

afterEach(() => {
  signalOwnedChildProcess.mockReset();
  spawnProcess.mockReset();
});

describe("HEX helper teardown", () => {
  it("preserves spawn errors when there is no child to reap", async () => {
    const child = new FakeHelper();
    Object.defineProperty(child, "pid", { value: undefined });
    spawnProcess.mockImplementationOnce(() => {
      queueMicrotask(() => child.emit("error", new Error("ENOENT")));
      return child;
    });
    await expect(startHost({ command: ["/missing/hex"] })).rejects.toMatchObject({
      code: "startup-failed",
    });
    expect(child.stdin.end).not.toHaveBeenCalled();
    expect(signalOwnedChildProcess).not.toHaveBeenCalled();
  });

  it("treats a broken control pipe as a lost service", async () => {
    const { child, host } = await startTestHost();
    child.stdin.emit("error", new Error("EPIPE"));
    child.exit();
    await host.close();
    expect(signalOwnedChildProcess).not.toHaveBeenCalled();
  });

  it("stops the owned helper through the shared boundary and waits for its exit", async () => {
    const { child, host } = await startTestHost();

    let settled = false;
    const closing = host.close().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(signalOwnedChildProcess).toHaveBeenCalledWith(child, "SIGTERM");
    expect(child.kill).not.toHaveBeenCalled();
    expect(settled).toBe(false);

    child.exit();
    await closing;
    expect(settled).toBe(true);
  });

  it("escalates to a tree kill when the helper ignores SIGTERM", async () => {
    const { child, host } = await startTestHost();
    signalOwnedChildProcess.mockImplementation((_child, signal: NodeJS.Signals) => {
      if (signal === "SIGKILL") setImmediate(() => child.exit(137));
    });

    await host.close();

    expect(signalOwnedChildProcess.mock.calls.map(([, signal]) => signal)).toEqual([
      "SIGTERM",
      "SIGKILL",
    ]);
    expect(child.kill).not.toHaveBeenCalled();
  });
});
