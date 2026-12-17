import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { positiveInteger } from "./tokenUsage.ts";

type CopyQuery = AsyncIterable<SDKMessage> & { close(): void };

async function* compactPrompt(): AsyncIterable<SDKUserMessage> {
  yield {
    type: "user",
    parent_tool_use_id: null,
    message: { role: "user", content: "/compact" },
  };
}

export async function compactClaudeCopy(input: {
  sessionId: string;
  cwd: string;
  model: string;
  env: NodeJS.ProcessEnv;
  binaryPath: string;
  controller: AbortController;
  spawnClaudeCodeProcess: NonNullable<Options["spawnClaudeCodeProcess"]>;
  createQuery: (input: {
    prompt: AsyncIterable<SDKUserMessage>;
    options: Options;
  }) => CopyQuery | Promise<CopyQuery>;
}): Promise<{ before: number; after: number }> {
  const { signal } = input.controller;
  signal.throwIfAborted();
  let query: CopyQuery | undefined;
  const run = async () => {
    const opened = await input.createQuery({
      prompt: compactPrompt(),
      options: {
        resume: input.sessionId,
        cwd: input.cwd,
        model: input.model,
        env: input.env,
        pathToClaudeCodeExecutable: input.binaryPath,
        abortController: input.controller,
        spawnClaudeCodeProcess: input.spawnClaudeCodeProcess,
        settingSources: [],
        tools: [],
        permissionMode: "dontAsk",
        strictMcpConfig: true,
        promptSuggestions: false,
        settings: { disableAllHooks: true, precomputeCompactionEnabled: false },
      },
    });
    if (signal.aborted) {
      opened.close();
      signal.throwIfAborted();
    }
    query = opened;

    let counts: { before: number; after: number } | undefined;
    for await (const message of opened) {
      signal.throwIfAborted();
      if (message.type === "system" && message.subtype === "compact_boundary") {
        const metadata = message.compact_metadata;
        const before = positiveInteger(metadata.pre_tokens);
        const after = positiveInteger(metadata.post_tokens);
        if (
          counts ||
          message.session_id !== input.sessionId ||
          metadata.trigger !== "manual" ||
          before === undefined ||
          after === undefined
        ) {
          break;
        }
        counts = { before, after };
      }
      if (message.type === "result") {
        // Even a failed /compact can return success with is_error=false and no boundary.
        if (
          counts &&
          message.session_id === input.sessionId &&
          message.subtype === "success" &&
          message.is_error === false &&
          (message.local_command === undefined || message.local_command === "compact")
        ) {
          return counts;
        }
        break;
      }
    }
    throw new Error("Claude did not confirm compaction of the copy.");
  };

  // SDK initialization and iterator reads can stay pending after an abort.
  const cancelled = Promise.withResolvers<never>();
  const onAbort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([run(), cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    query?.close();
  }
}
