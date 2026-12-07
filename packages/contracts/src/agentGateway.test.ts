import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  SynaraCreateThreadsInput,
  SynaraCreatedThreadResult,
  SynaraWaitForThreadsInput,
} from "./agentGateway";

const decodeCreate = Schema.decodeUnknownSync(SynaraCreateThreadsInput);
const decodeWait = Schema.decodeUnknownSync(SynaraWaitForThreadsInput);

const thread = {
  prompt: "Explain this repository",
  target: {
    provider: "codex",
    model: "gpt-5.6-terra",
    options: { reasoningEffort: "low" },
  },
} as const;

describe("agent gateway contracts", () => {
  it("returns inherited Auto without accepting it as an explicit creation input", () => {
    assert.throws(() =>
      decodeCreate({ requestId: "auto-input", threads: [{ ...thread, runtimeMode: "auto" }] }),
    );
    assert.throws(() =>
      decodeCreate({
        requestId: "internal-input",
        threads: [{ ...thread, inheritedRuntimeMode: "auto" }],
      }),
    );
    const result = Schema.decodeUnknownSync(SynaraCreatedThreadResult)({
      index: 0,
      threadId: "auto-worker",
      projectId: "hub",
      title: "Task",
      target: thread.target,
      provider: "codex",
      model: thread.target.model,
      runtimeMode: "auto",
      environment: "local",
      branch: null,
      worktreePath: null,
      status: "task_dispatched",
    });
    assert.equal(result.runtimeMode, "auto");
  });

  it("accepts one through twenty exact creation entries", () => {
    assert.equal(decodeCreate({ requestId: "request-1", threads: [thread] }).threads.length, 1);
    assert.equal(
      decodeCreate({ requestId: "request-20", threads: Array.from({ length: 20 }, () => thread) })
        .threads.length,
      20,
    );
  });

  it("rejects empty and oversized creation plans", () => {
    assert.throws(() => decodeCreate({ requestId: "empty", threads: [] }));
    assert.throws(() =>
      decodeCreate({ requestId: "too-many", threads: Array.from({ length: 21 }, () => thread) }),
    );
  });

  it("requires a bounded request id", () => {
    assert.throws(() => decodeCreate({ requestId: "", threads: [thread] }));
    assert.throws(() => decodeCreate({ requestId: "x".repeat(257), threads: [thread] }));
  });

  it("decodes provider-specific model options without folding them into the slug", () => {
    const decoded = decodeCreate({ requestId: "terra-low", threads: [thread] });
    assert.deepEqual(decoded.threads[0]?.target, {
      ...thread.target,
      instanceId: "codex",
    });
    assert.throws(() =>
      decodeCreate({
        requestId: "cross-provider-options",
        threads: [
          {
            prompt: "invalid",
            target: {
              provider: "claudeAgent",
              model: "claude-sonnet-5",
              options: { reasoningEffort: "low" },
            },
          },
        ],
      }),
    );

    const instanceTarget = decodeCreate({
      requestId: "terra-work",
      threads: [
        {
          ...thread,
          target: { ...thread.target, instanceId: "codex_work" },
        },
      ],
    });
    assert.equal(instanceTarget.threads[0]?.target.instanceId, "codex_work");
  });

  it("bounds wait targets and timeout", () => {
    assert.equal(decodeWait({ threadIds: ["thread-1"], timeoutMs: 60_000 }).timeoutMs, 60_000);
    assert.throws(() => decodeWait({ threadIds: [] }));
    assert.throws(() => decodeWait({ threadIds: ["thread-1"], timeoutMs: 60_001 }));
  });
});
