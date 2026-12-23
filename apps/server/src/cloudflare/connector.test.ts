import { EventEmitter } from "node:events";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnParentBoundProcess } from "@synara/shared/parentBoundProcess";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reportReliabilityIssue } from "../reliability";
import { startCloudflareConnector } from "./connector";

vi.mock("../reliability", () => ({ reportReliabilityIssue: vi.fn() }));
vi.mock("@synara/shared/parentBoundProcess", async (importOriginal) => {
  const original = await importOriginal<typeof import("@synara/shared/parentBoundProcess")>();
  return { spawnParentBoundProcess: vi.fn(original.spawnParentBoundProcess) };
});

let home: string;
beforeEach(async () => {
  home = await fsp.mkdtemp(join(tmpdir(), "synara-connector-exit-"));
});
afterEach(async () => {
  vi.mocked(reportReliabilityIssue).mockClear();
  await fsp.rm(home, { recursive: true, force: true });
});

function start(executable: string, ready: (value: boolean) => void = () => {}) {
  return startCloudflareConnector({
    executable: async () => executable,
    home,
    configurationFile: join(home, "managed.yml"),
    token: async () => "fixture-only-token",
    ready,
    signal: new AbortController().signal,
  });
}

it("reports a connector that exits on its own", async () => {
  const connector = start(process.execPath);
  try {
    await vi.waitFor(
      () => expect(reportReliabilityIssue).toHaveBeenCalledWith("remote.connector_exited"),
      { timeout: 10_000, interval: 50 },
    );
  } finally {
    await connector.stop();
  }
});

it("retries an unconfirmed process teardown on the next stop", async () => {
  const stopProcess = vi
    .fn(async (): Promise<void> => {})
    .mockRejectedValueOnce(new Error("child exit not confirmed"));
  vi.mocked(spawnParentBoundProcess).mockClear();
  vi.mocked(spawnParentBoundProcess).mockImplementationOnce(() => ({
    child: new EventEmitter() as ReturnType<typeof spawnParentBoundProcess>["child"],
    stop: stopProcess,
  }));
  const connector = start("unused");
  await vi.waitFor(() => expect(spawnParentBoundProcess).toHaveBeenCalledOnce());

  await expect(connector.stop()).rejects.toThrow("child exit not confirmed");
  await connector.stop();
  expect(stopProcess).toHaveBeenCalledTimes(2);
  expect(spawnParentBoundProcess).toHaveBeenCalledOnce();
});

it.skipIf(process.platform === "win32")("does not report a connector this host stops", async () => {
  const executable = join(home, "connector.sh");
  await fsp.writeFile(executable, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
  let probes = 0;
  const connector = start(executable, () => probes++);
  await vi.waitFor(() => expect(probes).toBeGreaterThanOrEqual(2), {
    timeout: 10_000,
    interval: 50,
  });
  await connector.stop();
  expect(reportReliabilityIssue).not.toHaveBeenCalled();
});
