import { access } from "node:fs/promises";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import { createLogger } from "../logger.ts";
import { teardownChildProcessTree } from "../platform/supervisedProcessTeardown.ts";
import { providerUsageReadSignal } from "../providerUsage/http.ts";
import { loadClaudeAgentSdk, type ClaudeAgentSdkModule } from "./claudeAgentSdk.ts";
import { spawnOwnedClaudeCodeProcess, type ClaudeOwnedProcess } from "./claudeOwnedProcess.ts";

const log = createLogger("claude-probe-session");

export type ClaudeProbeQuery = ReturnType<ClaudeAgentSdkModule["query"]>;

function waitForAbortSignal(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

// On abort the SDK closes stdin and kills only the CLI about 2 s later; end its whole tree before that.
const GRACEFUL_EXIT_MS = 1_500;

function waitForExit(child: ClaudeOwnedProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      child.removeListener("exit", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    child.once("exit", finish);
  });
}

/** managed-mcp.json already excludes other MCP config and forbids --strict-mcp-config. */
function hasClaudeManagedMcpConfig(platform: NodeJS.Platform = process.platform): Promise<boolean> {
  return access(
    platform === "darwin"
      ? "/Library/Application Support/ClaudeCode/managed-mcp.json"
      : platform === "win32"
        ? "C:\\Program Files\\ClaudeCode\\managed-mcp.json"
        : "/etc/claude-code/managed-mcp.json",
  ).then(
    () => true,
    () => false,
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
  let child: ClaudeOwnedProcess | undefined;
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      abort.abort();
      if (!child) return;
      try {
        await waitForExit(child, GRACEFUL_EXIT_MS);
        await teardownChildProcessTree(child);
      } catch (cause) {
        log.warn("claude probe session may still be running", {
          pid: child.pid,
          message: cause instanceof Error ? cause.message : String(cause),
        });
      }
    })());
  // Server shutdown aborts the usage signal; a session still settling would otherwise hold the process open.
  const signal = AbortSignal.any([
    providerUsageReadSignal(),
    ...(input.signal ? [input.signal] : []),
  ]);
  const onAbort = () => void stop();
  if (signal.aborted) onAbort();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const [{ query: claudeQuery }, hasManagedMcpConfig] = await Promise.all([
      loadClaudeAgentSdk(),
      hasClaudeManagedMcpConfig(),
    ]);
    signal.throwIfAborted();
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
        ...(hasManagedMcpConfig ? {} : { strictMcpConfig: true }),
        env: { ...input.env, ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
        spawnClaudeCodeProcess: (options) => {
          if (stopping) throw new Error("The Claude probe session was stopped before it started.");
          child = spawnOwnedClaudeCodeProcess(options, { stderr: "ignore" });
          return child;
        },
      },
    });
    return await use(query);
  } finally {
    if (signal.aborted) {
      await stop();
    } else {
      // Keep honoring cancellation while the session settles.
      const settle = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        void stop();
      }, input.settleMs ?? CLAUDE_PROBE_SESSION_SETTLE_MS);
      // Never keep the server alive solely for a settling probe.
      settle.unref?.();
    }
  }
}
