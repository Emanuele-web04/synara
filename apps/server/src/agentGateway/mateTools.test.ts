import { assert, describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId, type MateDelegation } from "@synara/contracts";
import { Effect } from "effect";

import { MateServiceError, type MateServiceShape } from "../mates/Services/MateService.ts";
import { makeMateTools } from "./mateTools.ts";
import type { McpToolCallResult } from "./protocol.ts";
import type { ToolContext } from "./toolRuntime.ts";

const context = {
  callerThreadId: "thread-mate",
  callerTurnId: "turn-1",
  jsonRpcRequestId: 1,
} as unknown as ToolContext;

const toolsWith = (resolveCaller: MateServiceShape["resolveCaller"]) =>
  makeMateTools({ mates: { resolveCaller } as unknown as MateServiceShape });

const textOf = (result: McpToolCallResult) =>
  result.content.map((entry) => (entry.type === "text" ? entry.text : "")).join("");

describe("SynMate gateway tools", () => {
  it.effect("a mate chat locked by the Alto gate is told SUBSCRIPTION_REQUIRED", () =>
    Effect.gen(function* () {
      const tools = toolsWith(() =>
        Effect.fail(
          new MateServiceError({
            message: "Mates require an active Synara Alto (Pro) subscription.",
            code: "subscription-required",
          }),
        ),
      );
      for (const tool of tools) {
        const result = yield* tool.handler({}, context);
        expect(result.isError, tool.definition.name).toBe(true);
        expect(textOf(result), tool.definition.name).toContain("SUBSCRIPTION_REQUIRED");
        expect(yield* tool.advertisedTo!(context), tool.definition.name).toBe(false);
      }
    }),
  );

  it.effect("any other chat is told the tools are for mate chats only", () =>
    Effect.gen(function* () {
      const tools = toolsWith(() => Effect.succeed(null));
      for (const tool of tools) {
        const result = yield* tool.handler({}, context);
        expect(textOf(result), tool.definition.name).toBe("Only mate chats can use this tool.");
        expect(yield* tool.advertisedTo!(context), tool.definition.name).toBe(false);
      }
    }),
  );
});

it.effect(
  "requires an exact project ID and checks turn authority before returning workspace metadata",
  () =>
    Effect.gen(function* () {
      let activeChecks = 0;
      const calls: string[] = [];
      const mates = {
        resolveCaller: () => Effect.succeed({ mate: { id: "mate-main" } }),
        workspaceForCaller: ({ projectId }: { projectId: string }) =>
          Effect.sync(() => {
            calls.push(projectId);
            return { projectId, workspaceRoot: "/repos/example" };
          }),
      } as unknown as MateServiceShape;
      const tool = makeMateTools({ mates }).find(
        (entry) => entry.definition.name === "synara_mate_workspace",
      )!;
      const activeContext = {
        ...turnContext,
        assertCallerTurnActive: () =>
          Effect.sync(() => {
            activeChecks += 1;
          }),
      };
      const missing = yield* tool.handler({ path: "/repos/example" }, activeContext);
      assert.isTrue(missing.isError);
      assert.deepStrictEqual(calls, []);
      activeChecks = 0;
      const found = yield* tool.handler({ projectId: "proj-example" }, activeContext);
      assert.include(textOf(found), "/repos/example");
      assert.deepStrictEqual(calls, ["proj-example"]);
      assert.strictEqual(activeChecks, 2);
      assert.isTrue(tool.requiresActiveTurn);
      assert.strictEqual(tool.requiredCapability, "thread:read");
    }),
);

// ── synara_mate_delegate ──

const turnContext = {
  principal: {
    kind: "provider-session",
    sessionKey: "fixture",
    threadId: "thread-main",
    provider: "codex",
    turnId: "turn-1",
  },
  callerThreadId: "thread-main",
  callerThreadLabel: "SynMate",
  callerSessionKey: "fixture",
  callerProvider: "codex",
  callerCapabilities: new Set(["thread:read", "thread:write"]),
  callerTurnId: "turn-1",
  assertCallerTurnActive: () => Effect.void,
  jsonRpcRequestId: 1,
} as unknown as ToolContext;

const delegation = {
  id: "d1",
  requestId: "r",
  rootId: "d1",
  depth: 1,
  fromMateId: ProjectId.makeUnsafe("mate-main"),
  fromThreadId: ThreadId.makeUnsafe("thread-main"),
  toMateId: ProjectId.makeUnsafe("mate-frontend"),
  toThreadId: ThreadId.makeUnsafe("thread-frontend"),
  brief: "Fix it",
  state: "working" as const,
  humanRooted: true,
  resultSummary: null,
  taskIds: ["w1"],
  createdAt: "2026-12-10T00:00:00.000Z",
  startedAt: "2026-12-10T00:00:00.000Z",
  settledAt: null,
};

/** The delegate tool over a service that records what it was asked. */
function delegateTool(outcome: Partial<MateDelegation> = {}) {
  const calls: Array<Parameters<MateServiceShape["delegate"]>[0]> = [];
  const mates = {
    resolveCaller: () => Effect.succeed({ mate: { id: "mate-main" } }),
    delegate: (input: Parameters<MateServiceShape["delegate"]>[0]) =>
      Effect.sync(() => {
        calls.push(input);
        return { ...delegation, ...outcome };
      }),
  } as unknown as MateServiceShape;
  const tool = makeMateTools({ mates }).find(
    (entry) => entry.definition.name === "synara_mate_delegate",
  )!;
  return { tool, calls };
}

it("describes a hand-off as a message, routing by projectId, and makes mateId optional", () => {
  const { definition } = delegateTool().tool;
  assert.match(
    definition.description ?? "",
    /It receives your brief plus the user's original request as a message in its chat, works directly or starts tasks/u,
  );
  assert.notMatch(definition.description ?? "", /mode/u);
  assert.match(
    definition.description ?? "",
    /Without mateId, pass projectId \(and paths\) and Synara picks the mate that owns that work\./u,
  );
  const schema = definition.inputSchema as {
    readonly required: readonly string[];
    readonly properties: Record<string, unknown>;
  };
  assert.deepStrictEqual(schema.required, ["brief", "requestId"]);
  assert.notProperty(schema.properties, "mode");
  assert.containsAllKeys(schema.properties, ["mateId", "projectId", "baseRef", "paths"]);
});

it.effect("passes project, branch and paths through and says the mate is on it", () =>
  Effect.gen(function* () {
    const { tool, calls } = delegateTool();
    const result = yield* tool.handler(
      {
        brief: "Fix it",
        requestId: "fix",
        projectId: "proj-app",
        baseRef: " feature-x ",
        paths: ["apps/web/x.ts", " ", 3],
      },
      turnContext,
    );
    assert.isUndefined(result.isError);
    assert.strictEqual(calls[0]?.targetMateId, null);
    assert.strictEqual(calls[0]?.projectId, "proj-app");
    assert.strictEqual(calls[0]?.baseRef, "feature-x");
    assert.deepStrictEqual(calls[0]?.paths, ["apps/web/x.ts"]);
    assert.match(textOf(result), /Sent\. The result comes back as a Mates report/u);
    assert.match(textOf(result), /"mateId": "mate-frontend"/u);
  }),
);

it.effect("tells the model when the mate waits for the user's Start", () =>
  Effect.gen(function* () {
    const result = yield* delegateTool({ state: "awaiting-start" }).tool.handler(
      { mateId: "mate-frontend", brief: "Fix it", requestId: "fix" },
      turnContext,
    );
    assert.match(textOf(result), /This mate asks before starting/u);
  }),
);
