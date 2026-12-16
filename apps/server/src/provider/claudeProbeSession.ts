// FILE: claudeProbeSession.ts
// Purpose: Run one short Claude Agent SDK session that sends no message, for local reads
//   such as the startup account block and plan usage.
// Layer: Provider shared helper
// Exports: withClaudeProbeSession, ClaudeProbeQuery

import { existsSync } from "node:fs";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import { loadClaudeAgentSdk, type ClaudeAgentSdkModule } from "./claudeAgentSdk.ts";

export type ClaudeProbeQuery = ReturnType<ClaudeAgentSdkModule["query"]>;

function waitForAbortSignal(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/** managed-mcp.json already excludes other MCP config and forbids --strict-mcp-config. */
function hasClaudeManagedMcpConfig(platform: NodeJS.Platform = process.platform): boolean {
  return existsSync(
    platform === "darwin"
      ? "/Library/Application Support/ClaudeCode/managed-mcp.json"
      : platform === "win32"
        ? "C:\\Program Files\\ClaudeCode\\managed-mcp.json"
        : "/etc/claude-code/managed-mcp.json",
  );
}

/**
 * How long a finished probe session is left running before it is stopped.
 *
 * The CLI starts its own authenticated startup requests (policy limits, remote
 * settings) only after it has answered initialization, and renews an expired
 * login as part of them. Stopping the process at that moment could interrupt a
 * renewal after Anthropic issued the new single-use refresh token but before
 * the CLI stored it, which leaves the saved login dead. The result is returned
 * immediately; only the process lingers.
 */
export const CLAUDE_PROBE_SESSION_SETTLE_MS = 10_000;

/**
 * Starts a session whose prompt never yields, so no user message reaches the
 * Anthropic API, hands it to `use`, then stops the subprocess once its startup
 * work has had time to settle. The session runs without the account's hooks
 * or MCP servers because probes repeat often.
 */
export async function withClaudeProbeSession<T>(
  input: {
    readonly binaryPath?: string | undefined;
    readonly env: NodeJS.ProcessEnv;
    /** Stops the session at once (caller timeout or cancellation). */
    readonly signal?: AbortSignal | undefined;
    /** Test seam for the settle delay. */
    readonly settleMs?: number | undefined;
  },
  use: (query: ClaudeProbeQuery) => Promise<T>,
): Promise<T> {
  const abort = new AbortController();
  const stop = () => {
    if (!abort.signal.aborted) abort.abort();
  };
  if (input.signal?.aborted) stop();
  input.signal?.addEventListener("abort", stop, { once: true });
  try {
    const { query: claudeQuery } = await loadClaudeAgentSdk();
    const query = claudeQuery({
      // oxlint-disable-next-line require-yield
      prompt: (async function* (): AsyncGenerator<SDKUserMessage> {
        await waitForAbortSignal(abort.signal);
      })(),
      options: {
        persistSession: false,
        abortController: abort,
        pathToClaudeCodeExecutable: input.binaryPath?.trim() || "claude",
        settingSources: ["user", "project", "local"],
        settings: { disableAllHooks: true },
        allowedTools: [],
        mcpServers: {},
        ...(hasClaudeManagedMcpConfig() ? {} : { strictMcpConfig: true }),
        env: { ...input.env, ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
        stderr: () => {},
      },
    });
    return await use(query);
  } finally {
    if (input.signal?.aborted) {
      stop();
    } else {
      // Keep honoring the caller's cancellation while the session settles.
      const settle = setTimeout(() => {
        input.signal?.removeEventListener("abort", stop);
        stop();
      }, input.settleMs ?? CLAUDE_PROBE_SESSION_SETTLE_MS);
      // Never keep the server alive solely for a settling probe.
      settle.unref?.();
    }
  }
}
