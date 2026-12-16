import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  claudeCompactionDue,
  makeClaudeBackgroundCompaction,
} from "./claudeBackgroundCompaction.ts";

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(path.join(os.tmpdir(), "synara-compaction-"));
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const cut = { sourceId: "source", assistantUuid: "cut", used: 192000, threshold: 200000 };

function harness() {
  const effective: { precomputeCompactionEnabled?: boolean } = {};
  const query = {
    getSettings: vi.fn(async () => ({ effective })),
    applyFlagSettings: vi.fn(async (value: { precomputeCompactionEnabled: false }) => {
      Object.assign(effective, value);
    }),
  };
  const store = {
    fork: vi.fn(async () => "copy"),
    verify: vi.fn(async () => true),
    discard: vi.fn(async () => {}),
  };
  const compact = vi.fn(async (_id: string, _controller: AbortController) => ({
    before: 192000,
    after: 4000,
  }));
  const reportFailure = vi.fn();
  const job = makeClaudeBackgroundCompaction({
    cwd,
    env: { CLAUDE_CONFIG_DIR: cwd },
    store,
    query,
    compact,
    reportFailure,
  });
  return { job, query, store, compact, reportFailure };
}

it("uses effective auto-compact pressure and accounts for retained tokens on later cycles", () => {
  expect(claudeCompactionDue(129999, 200000, 20000, 0)).toBe(false);
  expect(claudeCompactionDue(130000, 200000, 60000, 0)).toBe(true);
  expect(claudeCompactionDue(130000, 200000, 60000, 40000)).toBe(false);
  expect(claudeCompactionDue(185000, 200000, 184000, 0)).toBe(false);
  expect(claudeCompactionDue(190000, 200000, undefined, 0)).toBe(true);
  expect(claudeCompactionDue(158000, 167000, undefined, 0)).toBe(false);
});

it("claims one copy only for the same cut, then allows a new cycle", async () => {
  const { job, store, compact, query } = harness();
  for (let i = 1; i <= 3; i++) {
    job.observe(cut);
    job.observe(cut);
    await vi.waitFor(() => expect(store.verify).toHaveBeenCalledTimes(i * 2 - 1));
    expect(await job.claim("source", "other", () => true)).toBeUndefined();
    const copy = await job.claim("source", "cut", () => true);
    expect(copy?.copyId).toBe("copy");
    expect(await job.claim("source", "cut", () => true)).toBeUndefined();
    job.reset(copy?.after);
  }
  await job.stop();
  expect(compact).toHaveBeenCalledTimes(3);
  expect(query.applyFlagSettings).toHaveBeenCalledExactlyOnceWith({
    precomputeCompactionEnabled: false,
  });
  expect(store.discard).not.toHaveBeenCalled();
});

it("cancels a pending summary on new input and does not loop when near the same limit", async () => {
  const { job, compact, store } = harness();
  const deferred = Promise.withResolvers<{ before: number; after: number }>();
  compact.mockImplementationOnce(() => deferred.promise);
  job.observe(cut);
  await vi.waitFor(() => expect(compact).toHaveBeenCalledOnce());
  job.cancel();
  expect(compact.mock.calls[0]?.[1].signal.aborted).toBe(true);
  deferred.resolve({ before: 192000, after: 4000 });
  await job.stop();
  job.observe({ ...cut, used: 193000 });
  await job.stop();
  expect(compact).toHaveBeenCalledOnce();
  expect(store.discard).toHaveBeenCalledExactlyOnceWith("copy");
});

it("drops an externally changed copy and never substitutes an expired source", async () => {
  const { job, store } = harness();
  job.observe(cut);
  await vi.waitFor(() => expect(store.verify).toHaveBeenCalledOnce());
  store.verify.mockResolvedValue(false);
  expect(await job.claim("source", "cut", () => true)).toBeUndefined();
  await job.stop();
  expect(store.discard).toHaveBeenCalledOnce();
});

it("does not fork if native precompute cannot be disabled or its control channel hangs", async () => {
  const { job, query, store } = harness();
  query.applyFlagSettings.mockResolvedValue(undefined);
  job.observe(cut);
  await vi.waitFor(() => expect(query.getSettings).toHaveBeenCalledTimes(2));
  job.reset();
  query.getSettings.mockImplementation(() => new Promise(() => {}));
  job.observe(cut);
  await vi.waitFor(() => expect(query.getSettings).toHaveBeenCalledTimes(3));
  await job.stop();
  expect(store.fork).not.toHaveBeenCalled();
});

it("skips a copy when effective settings supply a credential helper", async () => {
  const { job, query, store } = harness();
  const { effective } = await query.getSettings();
  Object.assign(effective, { awsCredentialExport: "helper" });
  query.getSettings.mockClear();
  job.observe(cut);
  await vi.waitFor(() => expect(query.getSettings).toHaveBeenCalledOnce());
  await job.stop();
  expect(query.applyFlagSettings).not.toHaveBeenCalled();
  expect(store.fork).not.toHaveBeenCalled();
});
