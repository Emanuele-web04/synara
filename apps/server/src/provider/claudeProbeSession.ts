import { access } from "node:fs/promises";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import { createLogger } from "../logger.ts";
import {
  teardownChildProcessTree,
  teardownProviderProcessTree,
} from "../platform/supervisedProcessTeardown.ts";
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

// The CLI can renew an expired login just after it answers initialization. Stopping it before it stores
// the new single-use refresh token would leave the saved login dead.
export const CLAUDE_PROBE_SESSION_SETTLE_MS = 10_000;

/** The prompt never yields, so a probe session sends no message to the Anthropic API. */
export async function withClaudeProbeSession<T>(
  input: {
    readonly binaryPath?: string | undefined;
    readonly env: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal | undefined;
    readonly settleMs?: number | undefined;
  },
  use: (query: ClaudeProbeQuery) => Promise<T>,
): Promise<T> {
  const abort = new AbortController();
  let child: ClaudeOwnedProcess | undefined;
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      const owned = child;
      try {
        if (!owned) return;
        await teardownChildProcessTree(owned, (tree) =>
          teardownProviderProcessTree({
            ...tree,
            requestExit: () => {
              abort.abort();
              return waitForExit(owned, GRACEFUL_EXIT_MS);
            },
          }),
        );
      } catch (cause) {
        log.warn("claude probe session may still be running", {
          pid: owned?.pid,
          message: cause instanceof Error ? cause.message : String(cause),
        });
      } finally {
        abort.abort();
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
      const settle = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        void stop();
      }, input.settleMs ?? CLAUDE_PROBE_SESSION_SETTLE_MS);
      settle.unref?.();
    }
  }
}
