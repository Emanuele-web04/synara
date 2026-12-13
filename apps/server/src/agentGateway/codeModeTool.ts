import { randomUUID } from "node:crypto";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@synara/contracts";
import { Effect } from "effect";

import { type McpToolCallResult, type McpToolDefinition, mcpToolResultError } from "./protocol.ts";
import { errorText } from "./toolInput.ts";

export const RUN_CODE_TOOL_NAME = "synara_run_code";
const MAX_PROGRAM_BYTES = 16 * 1024;
const MAX_TOOL_RESULT_BYTES = 128 * 1024;
const MAX_REPLY_BYTES = 8 * 1024;
const MAX_TOOL_CALLS = 64;

export const RUN_CODE_TOOL_DEFINITION: McpToolDefinition = {
  name: RUN_CODE_TOOL_NAME,
  description:
    "Run JavaScript with Synara permissions. await tools.find(query, field?) searches by purpose, exact name for schema, or field for one argument. await tools.call(name, args) runs a tool. Inspect {ok, value, error?, images?}. Return compact JSON. To share screenshots, return the call result or its images metadata. Max 64 searches and calls combined, 8 KiB text output. For long computer sequences, set include_screenshot:false on supported actions and verify with fresh state. A failed call returns ok:false and the program keeps running, so check ok before acting on a result. After a failed computer, browser or device input, or a declined approval, later mutations are refused while reads still run. Console output is omitted.",
  _meta: { "anthropic/alwaysLoad": true },
  inputSchema: {
    type: "object",
    properties: { code: { type: "string" } },
    required: ["code"],
    additionalProperties: false,
  },
};

export const CODE_MODE_TOOL_DEFINITIONS: ReadonlyArray<McpToolDefinition> = [
  RUN_CODE_TOOL_DEFINITION,
];

type ToolImage = Extract<McpToolCallResult["content"][number], { type: "image" }>;
interface ProgramImages {
  readonly byId: Map<string, ToolImage>;
  bytes: number;
}

export function compactCodeModeReply(
  value: Record<string, unknown>,
  images?: ReadonlyMap<string, ToolImage>,
): McpToolCallResult {
  // Attach only images the program explicitly returns, in result order and once each.
  // The VM holds opaque per-run references, never the image bytes.
  const selected = new Set<ToolImage>();
  const text = images?.size
    ? JSON.stringify(value, (_key, item: unknown) => {
        if (
          typeof item === "object" &&
          item !== null &&
          "imageId" in item &&
          typeof item.imageId === "string"
        ) {
          const image = images.get(item.imageId);
          if (image) selected.add(image);
        }
        return item;
      })
    : JSON.stringify(value);
  if (Buffer.byteLength(text, "utf8") > MAX_REPLY_BYTES) {
    return mcpToolResultError("Result exceeded 8 KiB. Return only the fields needed.");
  }
  return { content: [{ type: "text", text }, ...selected] };
}

function decodeToolText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export function toolResultValue(result: McpToolCallResult): unknown {
  if (result.structuredContent != null) return result.structuredContent;
  const content = result.content.flatMap((entry) =>
    entry.type === "text" ? [decodeToolText(entry.text)] : [],
  );
  return content.length === 1 ? content[0] : content;
}

function prepareToolValue(result: McpToolCallResult, images: ProgramImages) {
  const references = [];
  let bytes = images.bytes;
  for (const entry of result.content) {
    if (entry.type !== "image" || result.isError) continue;
    const byteLength = Buffer.byteLength(entry.data, "base64");
    bytes += byteLength;
    if (
      bytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES ||
      images.byId.size + references.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      return { ok: false, error: "Program image budget exceeded. The call already ran." };
    }
    if (
      !/^image\/(png|jpeg|webp|gif)$/u.test(entry.mimeType) ||
      !byteLength ||
      entry.data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(entry.data)
    ) {
      return { ok: false, error: "Invalid image result. The call already ran." };
    }
    references.push({
      entry,
      metadata: { imageId: randomUUID(), mimeType: entry.mimeType, byteLength },
    });
  }
  const value = {
    ok: result.isError !== true,
    value: toolResultValue(result),
    ...(references.length ? { images: references.map(({ metadata }) => metadata) } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_TOOL_RESULT_BYTES) {
    return {
      ok: false,
      error: "Tool returned more than 128 KiB. Request a smaller page. The call already ran.",
    };
  }
  for (const { entry, metadata } of references) {
    images.byId.set(metadata.imageId, {
      type: "image",
      mimeType: entry.mimeType,
      data: entry.data,
    });
  }
  images.bytes = bytes;
  return value;
}

export function executeGatewayCode(input: {
  readonly code: unknown;
  readonly find: (query: string, field?: string) => Effect.Effect<McpToolCallResult, unknown>;
  readonly onResultLost?: (name: string) => void;
  readonly ordered?: (name: string) => boolean;
  readonly invoke: (
    name: string,
    args: Record<string, unknown>,
    sequence: number,
    onApprovalWait: (decision: Promise<unknown>) => void,
  ) => Effect.Effect<McpToolCallResult, unknown>;
}): Effect.Effect<McpToolCallResult> {
  const code = input.code;
  if (typeof code !== "string" || code.trim() === "") {
    return Effect.succeed(mcpToolResultError("Provide a JavaScript program in code."));
  }
  if (Buffer.byteLength(code, "utf8") > MAX_PROGRAM_BYTES) {
    return Effect.succeed(mcpToolResultError("Program exceeded 16 KiB."));
  }

  const runProgram = (pendingCalls: Set<Promise<McpToolCallResult>>, cleanup: AbortController) =>
    Effect.tryPromise({
      try: async (signal) => {
        const { Host, Runtime } = await import("psychoscript");
        signal.throwIfAborted();
        const programSignal = AbortSignal.any([signal, cleanup.signal]);
        let calls = 0;
        // Serialize side effects even under Promise.all. Reads can overlap.
        // Only the active call counts as in flight while the VM is parked.
        let previousCall = Promise.resolve();
        // A suspension saves only the VM. Each in-flight tool keeps its original
        // promise and cancellation scope, even when the VM resumes several times.
        const results = new Map<string, Promise<unknown>>();
        const approvals = new Set<Promise<void>>();
        let active: ReturnType<ReturnType<typeof Runtime.make>["program"]>;
        let pauseScheduled = false;
        const parkIfWaiting = () => {
          if (pauseScheduled || approvals.size === 0) return;
          pauseScheduled = true;
          // Let already-granted decisions and other completed calls settle first.
          setImmediate(() => {
            pauseScheduled = false;
            if (
              programSignal.aborted ||
              approvals.size === 0 ||
              approvals.size !== pendingCalls.size
            )
              return;
            // Oversized or unsavable programs retain the ordinary deadline.
            void active.suspend({ maxBytes: 4 * 1024 * 1024 }).catch(() => undefined);
          });
        };
        const onApprovalWait = (decision: Promise<unknown>) => {
          const finish = () => {
            approvals.delete(done);
          };
          const done = decision.then(finish, finish);
          approvals.add(done);
          parkIfWaiting();
        };
        const images: ProgramImages = { byId: new Map(), bytes: 0 };
        const dispatch = (
          hostSignal: AbortSignal | undefined,
          request: (sequence: number) => Effect.Effect<McpToolCallResult, unknown>,
          name?: string,
        ) => {
          if (calls >= MAX_TOOL_CALLS) {
            throw Host.fail(
              "ToolCallLimit",
              "A program can make at most 64 searches and calls.",
              [],
            );
          }
          const callSignal = hostSignal
            ? AbortSignal.any([programSignal, hostSignal])
            : programSignal;
          callSignal.throwIfAborted();
          const sequence = ++calls;
          const invoke = async () => {
            callSignal.throwIfAborted();
            const pending = Effect.runPromise(request(sequence), { signal: callSignal });
            pendingCalls.add(pending);
            try {
              const result = await pending;
              const value = prepareToolValue(result, images);
              // The action ran, but the program could not observe its outcome.
              if (name && !result.isError && !value.ok) input.onResultLost?.(name);
              return value;
            } finally {
              pendingCalls.delete(pending);
              parkIfWaiting();
            }
          };
          if (!name || !input.ordered?.(name)) return invoke();
          const result = previousCall.then(invoke);
          previousCall = result.then(
            () => undefined,
            () => cleanup.abort(),
          );
          return result;
        };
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
              find: Host.fn(
                async ([query, field], call) => {
                  if (
                    typeof query !== "string" ||
                    (field !== undefined && typeof field !== "string")
                  ) {
                    throw Host.fail("BadArguments", "Use tools.find(query, field?).", []);
                  }
                  return dispatch(call.signal, () => input.find(query, field));
                },
                { type: "async", idempotent: false },
              ),
              call: Host.durableFn<string>({
                start: ([name, args], call) => {
                  if (
                    typeof name !== "string" ||
                    !name ||
                    args === null ||
                    typeof args !== "object" ||
                    Array.isArray(args)
                  ) {
                    throw Host.fail("BadArguments", "Use tools.call(name, { ...arguments }).", []);
                  }
                  const result = dispatch(
                    undefined,
                    (sequence) =>
                      input.invoke(name, args as Record<string, unknown>, sequence, onApprovalWait),
                    name,
                  );
                  results.set(call.key, result);
                  return call.key;
                },
                wait: (key) => results.get(key),
                cancel: () => cleanup.abort(),
              }),
            },
          }),
        });
        const program = runtime.compile(code);
        if (!program.ok) return mcpToolResultError(program.error.message.slice(0, 1024));

        active = runtime.program(program.value);
        let outcome = await active.run({ signal });
        while (outcome.ok === "suspended") {
          // The snapshot carries the elapsed part of the original 60s budget.
          if (approvals.size > 0 && approvals.size === pendingCalls.size) {
            const stopped = Promise.withResolvers<void>();
            const wake = () => stopped.resolve();
            programSignal.addEventListener("abort", wake, { once: true });
            try {
              programSignal.throwIfAborted();
              await Promise.race([...approvals, stopped.promise]);
            } finally {
              programSignal.removeEventListener("abort", wake);
            }
          }
          programSignal.throwIfAborted();
          active = runtime.resume(outcome.state);
          outcome = await active.run({ signal });
        }
        if (outcome.ok === true) {
          return compactCodeModeReply({ value: outcome.value ?? null }, images.byId);
        }
        const error = outcome.error.message;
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
    return runProgram(pendingCalls, cleanup).pipe(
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
