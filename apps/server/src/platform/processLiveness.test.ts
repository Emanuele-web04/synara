import type { ChildProcess, ExecFileException } from "node:child_process";
import * as processRuntime from "@synara/shared/processRuntime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { inspectProcessTree, isProcessRunning } from "./processTreeController";

function mockPosixObservation(stdout: string, error: ExecFileException | null = null, stderr = "") {
  return vi.spyOn(processRuntime, "execProcessFile").mockImplementation((...args) => {
    const callback = args[3];
    callback(error, stdout, stderr);
    return {} as ChildProcess;
  });
}

afterEach(() => vi.restoreAllMocks());

describe("native process liveness", () => {
  it.each(["R", "S+", "D", "I", "T", "t", "U", "W"])(
    "recognizes a live POSIX process in state %s",
    async (state) => {
      mockPosixObservation(`${state}\n`);
      expect(await isProcessRunning(91, { platform: "linux" })).toBe(true);
    },
  );

  it.each(["Z", "Z+", "X", "", "?"])(
    "does not certify an exited or unknown POSIX process in state %s",
    async (state) => {
      mockPosixObservation(`${state}\n`);
      expect(await isProcessRunning(91, { platform: "darwin" })).toBe(false);
    },
  );

  it("treats absent PIDs, failed probes and unreadable process tables as unproven", async () => {
    mockPosixObservation("", Object.assign(new Error("absent"), { code: 1 }));
    expect(await isProcessRunning(91, { platform: "linux" })).toBe(false);
    mockPosixObservation("S", Object.assign(new Error("timeout"), { signal: "SIGTERM" as const }));
    expect(await isProcessRunning(91, { platform: "linux" })).toBe(false);
    vi.spyOn(processRuntime, "execProcessFile").mockImplementation(() => {
      throw new Error("ps unavailable");
    });
    expect(await isProcessRunning(91, { platform: "linux" })).toBe(false);
  });

  it("checks the Windows root itself, not a reparented descendant", async () => {
    const root = { pid: 91, command: "codex.exe", startedAt: "20260908090000" };
    expect(
      await isProcessRunning(91, {
        platform: "win32",
        captureWindowsChildren: async () => new Map([[1, [root]]]),
      }),
    ).toBe(true);
    expect(
      await isProcessRunning(91, {
        platform: "win32",
        captureWindowsChildren: async () => new Map([[1, [{ ...root, pid: 92 }]]]),
      }),
    ).toBe(false);
    expect(
      await isProcessRunning(91, {
        platform: "win32",
        captureWindowsChildren: async () => null,
      }),
    ).toBe(false);
  });
});

describe("asynchronous POSIX process inspection", () => {
  const descendant = { pid: 101, command: "worker", startedAt: "Sun Dec 6 12:00:00 2026" };
  const captured = { descendants: [descendant], captureComplete: true };

  it("keeps matching identities and ignores a PID reused by the same command", async () => {
    const scan = mockPosixObservation("101 1 Sun Dec 6 12:00:00 2026 worker");
    await expect(
      inspectProcessTree(captured, { platform: "darwin", posixInspectionTimeoutMs: 250 }),
    ).resolves.toEqual({ verified: true, survivors: [descendant] });
    expect(scan.mock.calls[0]?.[2].timeout).toBe(250);

    mockPosixObservation("101 1 Sun Dec 6 12:00:01 2026 worker");
    await expect(inspectProcessTree(captured, { platform: "darwin" })).resolves.toEqual({
      verified: true,
      survivors: [],
    });
  });

  it("distinguishes a missing identity from process-table errors", async () => {
    const returnedOne = Object.assign(new Error("ps exited 1"), { code: 1 });
    mockPosixObservation("", returnedOne);
    await expect(inspectProcessTree(captured, { platform: "darwin" })).resolves.toEqual({
      verified: true,
      survivors: [],
    });

    mockPosixObservation("", returnedOne, "ps: invalid PID list");
    await expect(inspectProcessTree(captured, { platform: "darwin" })).resolves.toEqual({
      verified: false,
      survivors: [descendant],
    });
  });
});
