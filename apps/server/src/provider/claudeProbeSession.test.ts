import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resumeProviderUsageReads, stopProviderUsageReads } from "../providerUsage/http.ts";
import { withClaudeProbeSession } from "./claudeProbeSession.ts";

const sdk = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./claudeAgentSdk.ts", () => ({ loadClaudeAgentSdk: async () => sdk }));

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const STAYS_OPEN = "wait";
const EXITS_WHEN_STDIN_CLOSES = "cat > /dev/null";

// Stands in for the CLI and holds a child of its own. The SDK closes stdin on abort.
function startCli(options: Options, end: string): Promise<{ cli: number; child: number }> {
  const cli = options.spawnClaudeCodeProcess!({
    command: "/bin/sh",
    args: ["-c", `sleep 60 & echo $!; ${end}`],
    env: process.env,
    signal: new AbortController().signal,
  }) as ReturnType<NonNullable<Options["spawnClaudeCodeProcess"]>> & { readonly pid: number };
  options.abortController!.signal.addEventListener("abort", () => cli.stdin.end());
  return new Promise((resolve) => {
    cli.stdout.once("data", (chunk) => resolve({ cli: cli.pid, child: Number(String(chunk)) }));
  });
}

describe.skipIf(process.platform === "win32")("withClaudeProbeSession", () => {
  afterEach(() => {
    sdk.query.mockReset();
    resumeProviderUsageReads();
  });

  it("returns at once and ends the CLI and its children after the settle delay", async () => {
    sdk.query.mockImplementation(({ options }: { options: Options }) =>
      startCli(options, STAYS_OPEN),
    );

    const pids = await withClaudeProbeSession(
      { env: process.env, settleMs: 200 },
      async (query) => await (query as unknown as ReturnType<typeof startCli>),
    );

    expect([pids.cli, pids.child].map(isRunning)).toEqual([true, true]);
    await vi.waitFor(() => expect([pids.cli, pids.child].map(isRunning)).toEqual([false, false]), {
      timeout: 10_000,
    });
  });

  it("ends the CLI and its children before a cancelled call settles", async () => {
    sdk.query.mockImplementation(({ options }: { options: Options }) =>
      startCli(options, STAYS_OPEN),
    );
    const caller = new AbortController();
    let pids = { cli: 0, child: 0 };

    await expect(
      withClaudeProbeSession({ env: process.env, signal: caller.signal }, async (query) => {
        pids = await (query as unknown as ReturnType<typeof startCli>);
        caller.abort();
        throw new Error("cancelled");
      }),
    ).rejects.toThrow("cancelled");

    expect([pids.cli, pids.child].map(isRunning)).toEqual([false, false]);
  });

  it("ends a child the CLI leaves behind when it exits by itself", async () => {
    sdk.query.mockImplementation(({ options }: { options: Options }) =>
      startCli(options, EXITS_WHEN_STDIN_CLOSES),
    );

    const pids = await withClaudeProbeSession(
      { env: process.env, settleMs: 200 },
      async (query) => await (query as unknown as ReturnType<typeof startCli>),
    );

    await vi.waitFor(() => expect([pids.cli, pids.child].map(isRunning)).toEqual([false, false]), {
      timeout: 10_000,
    });
  });

  it("ends a settling session when the server shuts down", async () => {
    sdk.query.mockImplementation(({ options }: { options: Options }) =>
      startCli(options, STAYS_OPEN),
    );
    const pids = await withClaudeProbeSession(
      { env: process.env, settleMs: 60_000 },
      async (query) => await (query as unknown as ReturnType<typeof startCli>),
    );

    stopProviderUsageReads();

    await vi.waitFor(() => expect([pids.cli, pids.child].map(isRunning)).toEqual([false, false]), {
      timeout: 10_000,
    });
  });

  it("starts no CLI when the caller cancelled while the SDK was loading", async () => {
    const caller = new AbortController();
    const running = withClaudeProbeSession(
      { env: process.env, signal: caller.signal },
      async () => "unreachable",
    );
    caller.abort();

    await expect(running).rejects.toThrow();
    expect(sdk.query).not.toHaveBeenCalled();
  });
});
