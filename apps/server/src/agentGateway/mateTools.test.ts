import { describe, expect, it } from "@effect/vitest";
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
