import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { CODEMODE_PROGRAM_MAX_BYTES, CodeModeRunStatus, CodeModeStreamEvent } from "./codeMode";

const isStreamEvent = Schema.is(CodeModeStreamEvent);
const isStatus = Schema.is(CodeModeRunStatus);

const run = {
  id: "run_1",
  threadId: "thread_1",
  title: "Try it",
  code: "return 1",
  status: "waiting",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: null,
  value: null,
  error: null,
  logs: [{ seq: 0, level: "log", text: "hello", at: "2026-01-01T00:00:00.500Z" }],
  pendingHostCall: {
    key: "run_1:1",
    name: "files.write",
    args: { path: "a.txt" },
    startedAt: "2026-01-01T00:00:01.000Z",
  },
  approvals: [],
  resumable: true,
  interruptedHostCall: null,
};

describe("code-mode contracts", () => {
  it("carries a whole run on the stream, so a reconnect repairs from one frame", () => {
    expect(isStreamEvent({ type: "run-changed", run })).toBe(true);
    expect(
      isStreamEvent({
        type: "log",
        runId: "run_1",
        entry: { seq: 1, level: "warn", text: "careful", at: "2026-01-01T00:00:02.000Z" },
      }),
    ).toBe(true);
    expect(
      isStreamEvent({
        type: "host-call",
        runId: "run_1",
        call: {
          key: "run_1:1",
          name: "terminal.run",
          status: "running",
          args: { command: "ls" },
          at: "2026-01-01T00:00:01.000Z",
        },
      }),
    ).toBe(true);
  });

  it("refuses a host function name the server does not expose", () => {
    expect(
      isStreamEvent({
        type: "host-call",
        runId: "run_1",
        call: {
          key: "run_1:1",
          name: "process.exec",
          status: "running",
          args: {},
          at: "2026-01-01T00:00:01.000Z",
        },
      }),
    ).toBe(false);
  });

  it("keeps a bounded set of statuses and a bounded program", () => {
    expect(isStatus("interrupted")).toBe(true);
    expect(isStatus("parked")).toBe(false);
    expect(CODEMODE_PROGRAM_MAX_BYTES).toBe(200_000);
  });
});
