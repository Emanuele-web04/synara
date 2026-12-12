import { CommandId, ProjectId, ThreadId, type ClientOrchestrationCommand } from "@synara/contracts";
import { expect, it } from "vitest";

import {
  isUnavailableParallelRunCommand,
  parallelRunAttemptCommandId,
  parallelRunAttemptThreadId,
} from "./parallelRunIdentity";

const runId = "5400c2ed-3c70-4309-abd4-502616e47a71";

it("reserves the attempt thread and command identities", () => {
  expect(parallelRunAttemptThreadId(runId, 0)).toBe(`parallel-${runId}-0`);
  for (const phase of ["create", "attach", "start"] as const) {
    expect(parallelRunAttemptCommandId(runId, phase, 2)).toBe(`parallel:${runId}:${phase}:2`);
  }
});

it("refuses client parallel-run commands until the runtime exists", () => {
  const create = {
    type: "thread.create",
    commandId: CommandId.makeUnsafe("create-1"),
    threadId: ThreadId.makeUnsafe("thread-1"),
    projectId: ProjectId.makeUnsafe("project-1"),
  } as unknown as ClientOrchestrationCommand;
  const keep = {
    type: "thread.parallel-run.keep",
    commandId: CommandId.makeUnsafe("keep-1"),
    threadId: ThreadId.makeUnsafe("thread-1"),
    runId,
  } as unknown as ClientOrchestrationCommand;
  const attemptCreate = {
    ...create,
    parallelRun: { runId, index: 0, count: 2, baseCommit: "abc", requestHash: "hash" },
  } as unknown as ClientOrchestrationCommand;

  expect(isUnavailableParallelRunCommand(create)).toBe(false);
  expect(isUnavailableParallelRunCommand(keep)).toBe(true);
  expect(isUnavailableParallelRunCommand(attemptCreate)).toBe(true);
});
