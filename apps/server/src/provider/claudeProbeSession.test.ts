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

// Stands in for the CLI: ignores stdin closing and holds a child of its own.
function startStubbornCli(options: Options): Promise<{ cli: number; child: number }> {
  const cli = options.spawnClaudeCodeProcess!({
    command: "/bin/sh",
    args: ["-c", "sleep 60 & echo $!; wait"],
    env: process.env,
    signal: new AbortController().signal,
  }) as ReturnType<NonNullable<Options["spawnClaudeCodeProcess"]>> & { readonly pid: number };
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
    sdk.query.mockImplementation(({ options }: { options: Options }) => startStubbornCli(options));

    const pids = await withClaudeProbeSession(
      { env: process.env, settleMs: 200 },
      async (query) => await (query as unknown as ReturnType<typeof startStubbornCli>),
    );

    expect([pids.cli, pids.child].map(isRunning)).toEqual([true, true]);
    await vi.waitFor(() => expect([pids.cli, pids.child].map(isRunning)).toEqual([false, false]), {
      timeout: 10_000,
    });
  });

  it("ends the CLI and its children before a cancelled call settles", async () => {
    sdk.query.mockImplementation(({ options }: { options: Options }) => startStubbornCli(options));
    const caller = new AbortController();
    let pids = { cli: 0, child: 0 };

    await expect(
      withClaudeProbeSession({ env: process.env, signal: caller.signal }, async (query) => {
        pids = await (query as unknown as ReturnType<typeof startStubbornCli>);
        caller.abort();
        throw new Error("cancelled");
      }),
    ).rejects.toThrow("cancelled");

    expect([pids.cli, pids.child].map(isRunning)).toEqual([false, false]);
  });

  it("ends a settling session when the server shuts down", async () => {
    sdk.query.mockImplementation(({ options }: { options: Options }) => startStubbornCli(options));
    const pids = await withClaudeProbeSession(
      { env: process.env, settleMs: 60_000 },
      async (query) => await (query as unknown as ReturnType<typeof startStubbornCli>),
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
