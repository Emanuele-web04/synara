import { assert, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { DEFAULT_PROJECT_AGENT_LIMITS, ProjectAgentConfigureInput } from "./projectAgent";

const decode = <S extends Schema.Top>(schema: S, input: unknown) =>
  Schema.decodeUnknownEffect(schema as never)(input) as Effect.Effect<
    Schema.Schema.Type<S>,
    Schema.SchemaError,
    never
  >;

it.effect("defaults coordinator limits and capture", () =>
  Effect.gen(function* () {
    const parsed = yield* decode(ProjectAgentConfigureInput, {
      requestId: "req-1",
      projectId: "project-1",
      coordinatorModelSelection: { provider: "codex", model: "gpt-5-codex" },
    });
    assert.deepStrictEqual(parsed.limits, { ...DEFAULT_PROJECT_AGENT_LIMITS });
    assert.strictEqual(parsed.captureEnabled, true);
  }),
);
