import { Effect } from "effect";
import { Host, Runtime } from "psychoscript";

import { type McpToolCallResult, type McpToolDefinition, mcpToolResultError } from "./protocol.ts";
import { errorText } from "./toolInput.ts";
import { FIND_TOOLS_TOOL_NAME, TOOL_FALLBACK_DEFINITIONS } from "./toolFallback.ts";

export const RUN_CODE_TOOL_NAME = "synara_run_code";
const MAX_PROGRAM_BYTES = 16 * 1024;
const MAX_TOOL_RESULT_BYTES = 128 * 1024;
const MAX_REPLY_BYTES = 8 * 1024;
const MAX_TOOL_CALLS = 24;

export const RUN_CODE_TOOL_DEFINITION: McpToolDefinition = {
  name: RUN_CODE_TOOL_NAME,
  description:
    "Run a JavaScript program using await tools.call(name, args). Each call uses your Synara permissions. Return a compact JSON result; console output is omitted. Use synara_find_tools for names and input schemas, and synara_call_tool for image results or a direct call.",
  inputSchema: {
    type: "object",
    properties: { code: { type: "string" } },
    required: ["code"],
    additionalProperties: false,
  },
};

export const CODE_MODE_TOOL_DEFINITIONS: ReadonlyArray<McpToolDefinition> = [
  RUN_CODE_TOOL_DEFINITION,
  ...TOOL_FALLBACK_DEFINITIONS.map((definition) =>
    definition.name === FIND_TOOLS_TOOL_NAME
      ? {
          ...definition,
          description:
            "Search Synara tools by task or request an exact tool name for its input schema. Specify field to inspect one argument of a large schema.",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" }, field: { type: "string" } },
            required: ["query"],
            additionalProperties: false,
          },
        }
      : {
          ...definition,
          description: "Call one Synara tool directly, including image or long-running results.",
        },
  ),
].map((definition) => ({
  ...definition,
  _meta: { "anthropic/alwaysLoad": true },
}));

export function compactCodeModeReply(value: Record<string, unknown>): McpToolCallResult {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text, "utf8") > MAX_REPLY_BYTES) {
    return mcpToolResultError("Result exceeded 8 KiB. Return only the fields needed.");
  }
  return { content: [{ type: "text", text }] };
}

function decodeToolText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function prepareToolValue(result: McpToolCallResult): unknown {
  const content = result.content.flatMap((entry) =>
    entry.type === "text" ? [decodeToolText(entry.text)] : [],
  );
  const value = {
    ok: result.isError !== true,
    value: result.structuredContent ?? (content.length === 1 ? content[0] : content),
    ...(result.content.some((entry) => entry.type === "image")
      ? { imageAvailableViaDirectCall: true }
      : {}),
  };
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_TOOL_RESULT_BYTES) {
    return {
      ok: false,
      error: "Tool returned more than 128 KiB. Request a smaller page. The call already ran.",
    };
  }
  return value;
}

export function executeGatewayCode(input: {
  readonly code: unknown;
  readonly invoke: (
    name: string,
    args: Record<string, unknown>,
    sequence: number,
  ) => Effect.Effect<McpToolCallResult, unknown>;
}): Effect.Effect<McpToolCallResult> {
  const code = input.code;
  if (typeof code !== "string" || code.trim() === "") {
    return Effect.succeed(mcpToolResultError("Provide a JavaScript program in code."));
  }
  if (Buffer.byteLength(code, "utf8") > MAX_PROGRAM_BYTES) {
    return Effect.succeed(mcpToolResultError("Program exceeded 16 KiB."));
  }

  const runProgram = (pendingCalls: Set<Promise<McpToolCallResult>>, cleanupSignal: AbortSignal) =>
    Effect.tryPromise({
      try: async (signal) => {
        let calls = 0;
        const ignoreConsole = Host.fn(() => null);
        const runtime = Runtime.make({
          limits: { timeoutMs: 60_000, maxOutputBytes: MAX_REPLY_BYTES },
          translate: { functions: "drop", promises: "await" },
          globals: () => ({
            console: {
              log: ignoreConsole,
              info: ignoreConsole,
              warn: ignoreConsole,
              error: ignoreConsole,
              debug: ignoreConsole,
            },
            tools: {
              call: Host.fn(
                async ([name, args], call) => {
                  if (
                    typeof name !== "string" ||
                    !name ||
                    args === null ||
                    typeof args !== "object" ||
                    Array.isArray(args)
                  ) {
                    throw Host.fail("BadArguments", "Use tools.call(name, { ...arguments }).", []);
                  }
                  if (calls >= MAX_TOOL_CALLS) {
                    throw Host.fail("ToolCallLimit", "A program can call at most 24 tools.", []);
                  }
                  const callSignal = AbortSignal.any([signal, call.signal, cleanupSignal]);
                  callSignal.throwIfAborted();
                  const pending = Effect.runPromise(
                    input.invoke(name, args as Record<string, unknown>, ++calls),
                    { signal: callSignal },
                  );
                  pendingCalls.add(pending);
                  try {
                    return prepareToolValue(await pending);
                  } finally {
                    pendingCalls.delete(pending);
                  }
                },
                { type: "async", idempotent: false },
              ),
            },
          }),
        });
        const program = runtime.compile(code);
        if (!program.ok) return mcpToolResultError(program.error.message.slice(0, 1024));

        const outcome = await runtime.program(program.value).run({ signal });
        if (outcome.ok === true) {
          return compactCodeModeReply({ value: outcome.value ?? null });
        }
        const error = outcome.ok === "suspended" ? "Program interrupted." : outcome.error.message;
        return mcpToolResultError(
          error.slice(0, 1024) +
            (calls > 0
              ? " Earlier calls may have completed. Check their state before retrying."
              : ""),
        );
      },
      catch: (error) => error,
    });
  return Effect.suspend(() => {
    const pendingCalls = new Set<Promise<McpToolCallResult>>();
    const cleanup = new AbortController();
    return runProgram(pendingCalls, cleanup.signal).pipe(
      // The interpreter is promise-based. Keep the gateway's turn-drain
      // barrier open until the Effect fibers behind those promises settle.
      Effect.ensuring(
        Effect.promise(async () => {
          cleanup.abort();
          await Promise.allSettled(pendingCalls);
        }),
      ),
    );
  }).pipe(
    Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error).slice(0, 1024)))),
  );
}
