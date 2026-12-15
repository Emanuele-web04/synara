import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  type AppendInboxUpdateActivityInput,
  INBOX_UPDATES_PER_TURN_LIMIT,
  makeAgentGatewayInboxUpdateTools,
} from "./inboxUpdateTools.ts";
import type { McpToolCallResult } from "./protocol.ts";
import type { ToolContext } from "./toolRuntime.ts";

const THREAD_ID = "thread-inbox-updates";

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    principal: {
      kind: "provider-session",
      sessionKey: "gateway-session:inbox",
      threadId: THREAD_ID,
      provider: "codex",
      turnId: "turn-1",
    },
    callerThreadId: THREAD_ID,
    callerThreadLabel: "Inbox updates",
    callerSessionKey: "gateway-session:inbox",
    callerProvider: "codex",
    callerCapabilities: new Set(["thread:read", "thread:write"]),
    callerTurnId: "turn-1",
    assertCallerTurnActive: () => Effect.void,
    jsonRpcRequestId: 1,
    ...overrides,
  };
}

const text = (result: McpToolCallResult) =>
  result.content[0]?.type === "text" ? result.content[0].text : "";

function makeTool() {
  const appended: AppendInboxUpdateActivityInput[] = [];
  const [tool] = makeAgentGatewayInboxUpdateTools({
    appendUpdateActivity: (input) => Effect.sync(() => void appended.push(input)),
  });
  return {
    appended,
    call: (args: Record<string, unknown>, context: ToolContext = makeContext()) =>
      tool!.handler(args, context),
  };
}

const REVIEW = {
  title: "PR #42 is green and ready for review",
  kind: "review",
  summary: "24 checks pass. The Beta label keeps Stable untouched.",
  blocks: [{ type: "stats", items: [{ label: "Checks", value: "24/24", tone: "success" }] }],
  attachments: [{ source: "/tmp/proof.png", label: "Settings at 1440" }],
  actions: [
    { label: "Merge it", message: "Merge the PR", primary: true },
    { label: "Hold", message: "Hold the merge until Emanuele reviews" },
  ],
};

describe("synara_inbox_update", () => {
  it.effect("records a valid update on the caller's turn, once per identical retry", () =>
    Effect.gen(function* () {
      const { appended, call } = makeTool();
      const first = yield* call(REVIEW);
      const retry = yield* call(REVIEW);

      assert.isFalse(first.isError ?? false, text(first));
      assert.isFalse(retry.isError ?? false, text(retry));
      assert.lengthOf(appended, 2);
      assert.strictEqual(appended[0]!.digest, appended[1]!.digest);
      assert.strictEqual(appended[0]!.turnId, "turn-1");
      assert.deepStrictEqual(appended[0]!.update.actions?.[0], REVIEW.actions[0]);
      assert.strictEqual(appended[0]!.update.blocks?.[0]?.type, "stats");
    }),
  );

  it.effect("says what to fix instead of recording a malformed update", () =>
    Effect.gen(function* () {
      const { appended, call } = makeTool();
      const badKind = yield* call({ ...REVIEW, kind: "progress" });
      const badBlock = yield* call({
        ...REVIEW,
        blocks: [{ type: "table", columns: [{ label: "A" }], rows: [["1", "2"]] }],
      });
      const twoPrimaries = yield* call({
        ...REVIEW,
        actions: REVIEW.actions.map((action) => ({ ...action, primary: true })),
      });
      const noTurn = yield* call(REVIEW, makeContext({ callerTurnId: null }));

      assert.isTrue(badKind.isError);
      assert.include(text(badKind), "Invalid update");
      assert.isTrue(badBlock.isError);
      assert.include(text(badBlock), "row 0 has 2 cells for 1 columns");
      assert.isTrue(twoPrimaries.isError);
      assert.include(text(twoPrimaries), "at most one action primary");
      assert.isTrue(noTurn.isError);
      assert.lengthOf(appended, 0);
    }),
  );

  it.effect("stops a turn that keeps posting different updates", () =>
    Effect.gen(function* () {
      const { appended, call } = makeTool();
      for (let index = 0; index < INBOX_UPDATES_PER_TURN_LIMIT; index += 1) {
        const result = yield* call({ ...REVIEW, title: `Update ${index}` });
        assert.isFalse(result.isError ?? false, text(result));
      }
      const extra = yield* call({ ...REVIEW, title: "One more" });

      assert.isTrue(extra.isError);
      assert.lengthOf(appended, INBOX_UPDATES_PER_TURN_LIMIT);
    }),
  );
});
