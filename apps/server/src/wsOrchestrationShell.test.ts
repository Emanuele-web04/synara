import {
  OrchestrationShellSnapshot,
  OrchestrationShellStreamItem,
  OrchestrationThreadShell,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@synara/contracts";
import { Schema } from "effect";
import { expect, it } from "vitest";

import { MAX_RELAY_RESPONSE_BYTES } from "./relaySocket";
import { toWireShellSnapshot, toWireThreadShell } from "./wsOrchestrationShell";

const snapshotDate = "2026-10-11T17:00:00.000Z";
const model = { provider: "codex", model: "gpt-5" };
const prompt = "語".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
const decodeThread = Schema.decodeUnknownSync(OrchestrationThreadShell);
const encodeSnapshot = Schema.encodeSync(OrchestrationShellSnapshot);
const encodeStreamItem = Schema.encodeSync(OrchestrationShellStreamItem);

function attemptThread(batchIndex: number, index: number) {
  const runId = `11111111-1111-4111-8111-${String(batchIndex).padStart(12, "0")}`;
  return decodeThread({
    id: `parallel-${runId}-${index}`,
    projectId: "project",
    title: "Attempt",
    modelSelection: model,
    runtimeMode: "approval-required",
    interactionMode: "default",
    envMode: "worktree",
    branch: `synara/parallel/${runId}/${index + 1}`,
    worktreePath: `/attempts/${runId}/${index + 1}`,
    archivedAt: null,
    session: null,
    latestTurn: null,
    createdAt: snapshotDate,
    updatedAt: snapshotDate,
    parallelRun: {
      runId,
      index,
      count: 3,
      baseCommit: "a".repeat(40),
      requestHash: "b".repeat(64),
      request: {
        runId,
        createdAt: snapshotDate,
        sourceThreadId: "source",
        prompt,
        attempts: [model, model, model],
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
    },
  });
}

it("keeps direct and subscribed shell snapshots under the relay ceiling with full-sized launches", () => {
  const threads = Array.from({ length: 32 }, (_, batchIndex) =>
    [0, 1, 2].map((index) => attemptThread(batchIndex, index)),
  ).flat();
  const snapshot = {
    snapshotSequence: 5,
    updatedAt: snapshotDate,
    spaces: [],
    projects: [],
    threads,
  };
  const internalBytes = Buffer.byteLength(JSON.stringify(encodeSnapshot(snapshot)));
  expect(internalBytes).toBeGreaterThan(MAX_RELAY_RESPONSE_BYTES);

  const wireSnapshot = toWireShellSnapshot(snapshot);
  const direct = JSON.stringify(encodeSnapshot(wireSnapshot));
  const initial = JSON.stringify(encodeStreamItem({ kind: "snapshot", snapshot: wireSnapshot }));
  expect(Buffer.byteLength(direct)).toBeLessThan(256 * 1024);
  expect(Buffer.byteLength(initial)).toBeLessThan(256 * 1024);
  expect(direct).not.toContain(prompt);
  expect(initial).not.toContain(prompt);
  expect(wireSnapshot.threads).toHaveLength(threads.length);
  expect(wireSnapshot.threads[0]?.parallelRun).toMatchObject({
    runId: threads[0]?.parallelRun?.runId,
    count: 3,
    index: 0,
  });
  expect(threads[0]?.parallelRun?.request?.prompt).toBe(prompt);
});

it("keeps the saved launch request out of ordinary thread shell upserts", () => {
  const thread = attemptThread(1, 2);
  const upsert = encodeStreamItem({
    kind: "thread-upserted",
    sequence: 8,
    thread: toWireThreadShell(thread),
  });
  const wire = JSON.stringify(upsert);
  expect(wire).not.toContain(prompt);
  expect(wire).toContain(thread.id);
  expect(upsert.kind === "thread-upserted" && upsert.thread.parallelRun?.request).toBeUndefined();
});
