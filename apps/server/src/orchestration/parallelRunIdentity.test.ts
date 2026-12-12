import {
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
  type ClientOrchestrationCommand,
} from "@synara/contracts";
import { expect, it } from "vitest";

import {
  isServerOwnedParallelRunCommand,
  parallelRunAttemptCommandId,
  parallelRunAttemptPromptId,
  parallelRunAttemptThreadId,
} from "./parallelRunIdentity";

const runId = "5400c2ed-3c70-4309-abd4-502616e47a71";
const sourceCreate = {
  type: "thread.create",
  commandId: CommandId.makeUnsafe(`parallel:${runId}:source`),
  threadId: ThreadId.makeUnsafe("draft-source"),
  projectId: ProjectId.makeUnsafe("code-project"),
  title: "Source task",
  modelSelection: { provider: "codex", model: "fixture-model" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  envMode: "local",
  branch: null,
  worktreePath: null,
  createdAt: "2026-10-11T19:19:17.752Z",
} satisfies ClientOrchestrationCommand;

it("reserves attempt creation and durable staging command identities without blocking source promotion", () => {
  expect(isServerOwnedParallelRunCommand(sourceCreate)).toBe(false);
  expect(
    isServerOwnedParallelRunCommand({
      ...sourceCreate,
      threadId: parallelRunAttemptThreadId(runId, 0),
    }),
  ).toBe(true);

  for (const phase of ["create", "attach", "start"] as const) {
    for (const index of [0, 1, 2]) {
      expect(
        isServerOwnedParallelRunCommand({
          ...sourceCreate,
          commandId: parallelRunAttemptCommandId(runId, phase, index),
        }),
      ).toBe(true);
    }
  }
});

it("keeps stored batch provenance under the dedicated launch boundary", () => {
  expect(
    isServerOwnedParallelRunCommand({
      ...sourceCreate,
      parallelRun: { runId, index: 0, count: 2, baseCommit: "base", requestHash: "request" },
    }),
  ).toBe(true);
});

it("permits forking and handoff from an attempt while reserving the destination attempt IDs", () => {
  const transfer = {
    ...sourceCreate,
    commandId: CommandId.makeUnsafe("transfer-conversation"),
    threadId: ThreadId.makeUnsafe("new-conversation"),
    sourceThreadId: parallelRunAttemptThreadId(runId, 0),
    importedMessages: [],
  };
  const commands = [
    { ...transfer, type: "thread.handoff.create" },
    { ...transfer, type: "thread.fork.create", sidechatSourceThreadId: null },
  ] as const satisfies ReadonlyArray<ClientOrchestrationCommand>;

  for (const command of commands) {
    expect(isServerOwnedParallelRunCommand(command)).toBe(false);
    expect(
      isServerOwnedParallelRunCommand({
        ...command,
        threadId: parallelRunAttemptThreadId(runId, 1),
      }),
    ).toBe(true);
  }
});

it("reserves the original prompt marker and accepts ordinary turns in an attempt", () => {
  const send = {
    type: "thread.turn.start",
    commandId: CommandId.makeUnsafe("send-follow-up"),
    threadId: parallelRunAttemptThreadId(runId, 0),
    message: {
      messageId: MessageId.makeUnsafe("ordinary-message"),
      role: "user",
      text: "Follow-up",
      attachments: [],
    },
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdAt: sourceCreate.createdAt,
  } satisfies ClientOrchestrationCommand;

  expect(isServerOwnedParallelRunCommand(send)).toBe(false);
  expect(
    isServerOwnedParallelRunCommand({
      ...send,
      message: { ...send.message, messageId: parallelRunAttemptPromptId(runId, 0) },
    }),
  ).toBe(true);
});

it("reserves the attempt thread and command identities", () => {
  expect(parallelRunAttemptThreadId(runId, 0)).toBe(`parallel-${runId}-0`);
  for (const phase of ["create", "attach", "start"] as const) {
    expect(parallelRunAttemptCommandId(runId, phase, 2)).toBe(`parallel:${runId}:${phase}:2`);
  }
});
