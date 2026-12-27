import { EventEmitter } from "node:events";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { spawnParentBoundProcess } from "@synara/shared/parentBoundProcess";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reportReliabilityIssue } from "../reliability";
import { startCloudflareConnector } from "./connector";

vi.mock("node:timers/promises", async (importOriginal) => {
  const timers = await importOriginal<typeof import("node:timers/promises")>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});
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
  vi.mocked(delay).mockReset();
  vi.mocked(spawnParentBoundProcess).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

function simulateConnector(
  probe: (attempt: number, sample: number) => boolean,
  active: (sample: number) => boolean,
  attempts: number,
  stop = vi.fn(async () => {}),
) {
  const controller = new AbortController();
  const backoffs: number[] = [];
  const samples: number[] = [];
  let elapsed = 0;
  let sample = 0;
  let attempt = 0;
  vi.spyOn(Date, "now").mockImplementation(() => elapsed);
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.mocked(delay).mockImplementation(async (ms = 0) => {
    elapsed += ms;
    if (ms !== 2_000) {
      backoffs.push(ms);
      if (attempt === 0 || attempt >= attempts) controller.abort();
    }
    if (sample >= 200) controller.abort();
  });
  vi.mocked(spawnParentBoundProcess).mockImplementation(() => {
    sample = 0;
    attempt++;
    return {
      child: new EventEmitter() as ReturnType<typeof spawnParentBoundProcess>["child"],
      stop: async () => {
        samples.push(sample);
        await stop();
      },
    };
  });
  vi.stubGlobal("fetch", async () => {
    sample++;
    if (sample === 10 && attempt === 1) elapsed += 60_000;
    return new Response(null, { status: probe(attempt, sample) ? 200 : 503 });
  });
  const connector = startCloudflareConnector({
    home,
    configurationFile: join(home, "managed.yml"),
    token: async () => "fixture-token",
    executable: async () => "unused",
    signal: controller.signal,
    ready: () => {},
    active: () => active(sample),
  });
  return { connector, samples, backoffs };
}

it("gives a fresh grace period after wake, a healthy probe and the last active session", async () => {
  const { connector, samples, backoffs } = simulateConnector(
    (_, sample) => sample === 24,
    (sample) => sample >= 39 && sample <= 60,
    1,
  );
  await connector.done;
  expect(samples).toEqual([76]);
  expect(backoffs).toEqual([900]);
  expect(spawnParentBoundProcess).toHaveBeenCalledOnce();
});

it("backs off repeated stalls until sustained health resets the retry delay", async () => {
  const { connector, samples, backoffs } = simulateConnector(
    (attempt, sample) => attempt === 9 && sample <= 16,
    () => false,
    9,
  );
  await connector.done;
  expect(samples).toEqual([25, 16, 16, 16, 16, 16, 16, 16, 32]);
  expect(backoffs).toEqual([900, 1_800, 3_600, 7_200, 14_400, 28_800, 54_000, 54_000, 900]);
});

it("never replaces a stalled connector without confirmation of shutdown", async () => {
  const stop = vi.fn(async () => {}).mockRejectedValueOnce(new Error("still running"));
  const { connector } = simulateConnector(
    () => false,
    () => false,
    2,
    stop,
  );
  await expect(connector.done).rejects.toThrow("still running");
  expect(spawnParentBoundProcess).toHaveBeenCalledOnce();
  await connector.stop();
  expect(stop).toHaveBeenCalledTimes(2);
});
