import { assert, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { ProjectId, type OrchestrationThreadShell } from "@synara/contracts";

import type { MindServiceShape } from "../mind/Services/MindService.ts";

import { appendMindContext, mindContextInstructions } from "./mindContextDigest.ts";

const PROJECT_ID = ProjectId.makeUnsafe("project-mind-context");

const threadShell = (threadId: string) =>
  Schema.decodeUnknownSync(
    Schema.Struct({ id: Schema.String, projectId: Schema.String, title: Schema.String }),
  )({
    id: threadId,
    projectId: PROJECT_ID,
    title: "Thread",
  }) as unknown as OrchestrationThreadShell;

const requireThreadShell = (threadId: string) => Effect.succeed(threadShell(threadId));

// Test doubles: the failures here stand in for a storage outage, which the real
// service reports through its own error types.
const mindService = (overrides: {
  readonly settings?: () => Effect.Effect<{ readonly enabled: boolean }, unknown>;
  readonly digest?: () => Effect.Effect<string, unknown>;
}) =>
  ({
    projectSettingsGet: overrides.settings ?? (() => Effect.succeed({ enabled: true })),
    contextDigest: overrides.digest ?? (() => Effect.succeed("MEMORY DIGEST")),
  }) as unknown as Pick<MindServiceShape, "projectSettingsGet" | "contextDigest">;

const USER_AND_APPROVAL_TEXT =
  "Synara tools are thread-scoped. Use browser_* only for Synara's shared in-app browser runtime; " +
  "follow the provider-delivered <synara_host_context> for full policy.";

it.effect("appends nothing at all when project memory is off", () =>
  Effect.gen(function* () {
    const instructions = yield* mindContextInstructions({
      callerThreadId: "thread-a",
      requireThreadShell,
      mindService: mindService({ settings: () => Effect.succeed({ enabled: false }) }),
    });
    assert.strictEqual(instructions, "");
    assert.strictEqual(
      appendMindContext(USER_AND_APPROVAL_TEXT, instructions),
      USER_AND_APPROVAL_TEXT,
    );
  }),
);

it.effect("appends the digest after the instructions when project memory is on", () =>
  Effect.gen(function* () {
    const instructions = yield* mindContextInstructions({
      callerThreadId: "thread-a",
      requireThreadShell,
      mindService: mindService({}),
    });
    assert.strictEqual(instructions, "MEMORY DIGEST");
    assert.strictEqual(
      appendMindContext(USER_AND_APPROVAL_TEXT, instructions),
      `${USER_AND_APPROVAL_TEXT}\n\nMEMORY DIGEST`,
    );
  }),
);

it.effect("fails closed to unchanged instructions when the settings read fails", () =>
  Effect.gen(function* () {
    const instructions = yield* mindContextInstructions({
      callerThreadId: "thread-a",
      requireThreadShell,
      mindService: mindService({ settings: () => Effect.fail(new Error("settings unavailable")) }),
    });
    assert.strictEqual(instructions, "");
    assert.strictEqual(
      appendMindContext(USER_AND_APPROVAL_TEXT, instructions),
      USER_AND_APPROVAL_TEXT,
    );
  }),
);

it.effect("fails closed to unchanged instructions when the memory read fails", () =>
  Effect.gen(function* () {
    const instructions = yield* mindContextInstructions({
      callerThreadId: "thread-a",
      requireThreadShell,
      mindService: mindService({ digest: () => Effect.fail(new Error("memory unavailable")) }),
    });
    assert.strictEqual(instructions, "");
    assert.strictEqual(
      appendMindContext(USER_AND_APPROVAL_TEXT, instructions),
      USER_AND_APPROVAL_TEXT,
    );
  }),
);

it.effect("fails closed when the caller's project cannot be resolved", () =>
  Effect.gen(function* () {
    const instructions = yield* mindContextInstructions({
      callerThreadId: "thread-missing",
      requireThreadShell: () => Effect.fail(new Error("thread not found")),
      mindService: mindService({ digest: () => Effect.succeed("NEVER APPENDED") }),
    });
    assert.strictEqual(instructions, "");
  }),
);

it.effect("recomputes on every initialize instead of capturing the first digest", () =>
  Effect.gen(function* () {
    let digest = "FIRST";
    const service = mindService({ digest: () => Effect.succeed(digest) });
    const first = yield* mindContextInstructions({
      callerThreadId: "thread-a",
      requireThreadShell,
      mindService: service,
    });
    digest = "SECOND";
    const second = yield* mindContextInstructions({
      callerThreadId: "thread-a",
      requireThreadShell,
      mindService: service,
    });
    assert.strictEqual(first, "FIRST");
    assert.strictEqual(second, "SECOND");
  }),
);
