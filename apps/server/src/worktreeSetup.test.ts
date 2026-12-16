import type { ProjectScript } from "@synara/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./processRunner.ts", () => ({
  runProcess: vi.fn(async () => ({
    stdout: "",
    stderr: "",
    code: 0,
    signal: null,
    timedOut: false,
  })),
}));

import { runProcess } from "./processRunner.ts";
import {
  findWorktreeSetupScript,
  makeWorktreeSetupRuns,
  runWorktreeSetupScript,
} from "./worktreeSetup.ts";

const scripts: ProjectScript[] = [
  {
    id: "test",
    name: "Test",
    command: "bun run test",
    icon: "test",
    runOnWorktreeCreate: false,
  },
  {
    id: "setup",
    name: "Setup",
    command: "bun install",
    icon: "configure",
    runOnWorktreeCreate: true,
  },
];

const setup = { scripts, projectRoot: "/repo", worktreePath: "/tmp/new-worktree" };

describe("worktree setup", () => {
  beforeEach(() => vi.mocked(runProcess).mockClear());

  it("selects and runs the configured setup script in the new worktree", async () => {
    expect(findWorktreeSetupScript(scripts)?.id).toBe("setup");

    await runWorktreeSetupScript(setup);

    expect(runProcess).toHaveBeenCalledOnce();
    const [shell, args, options] = vi.mocked(runProcess).mock.calls[0]!;
    expect(shell.length).toBeGreaterThan(0);
    expect(args).toContain("bun install");
    expect(options).toMatchObject({
      cwd: "/tmp/new-worktree",
      env: { SYNARA_PROJECT_ROOT: "/repo", SYNARA_WORKTREE_PATH: "/tmp/new-worktree" },
    });
  });

  it("forwards the abort signal so interruption can kill the setup process", async () => {
    const controller = new AbortController();

    await runWorktreeSetupScript(setup, controller.signal);

    const [, , options] = vi.mocked(runProcess).mock.calls[0]!;
    expect(options?.signal).toBe(controller.signal);
  });

  it("does nothing when no setup script is configured", async () => {
    await runWorktreeSetupScript({
      ...setup,
      scripts: scripts.filter((script) => !script.runOnWorktreeCreate),
    });
    expect(runProcess).not.toHaveBeenCalled();
  });

  it("keeps the server's own environment from the script", async () => {
    vi.stubEnv("SYNARA_AUTH_TOKEN", "secret");
    try {
      await runWorktreeSetupScript(setup);
    } finally {
      vi.unstubAllEnvs();
    }

    const [, , options] = vi.mocked(runProcess).mock.calls[0]!;
    expect(options?.env).not.toHaveProperty("SYNARA_AUTH_TOKEN");
  });
});

describe("worktree setup runs", () => {
  const finished = { stdout: "", stderr: "", code: 0, signal: null, timedOut: false };

  beforeEach(() => vi.mocked(runProcess).mockReset().mockResolvedValue(finished));

  it("lets a caller that lost its connection join the run, then get its result", async () => {
    let finish = () => {};
    vi.mocked(runProcess).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(finished);
        }),
    );
    const runs = makeWorktreeSetupRuns();

    const first = runs.run(setup);
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledOnce());
    const rejoined = runs.run(setup);
    finish();

    expect(await first).toEqual({ scriptName: "Setup", error: null });
    expect(await rejoined).toEqual({ scriptName: "Setup", error: null });
    expect(await runs.run(setup)).toEqual({ scriptName: "Setup", error: null });
    expect(runProcess).toHaveBeenCalledOnce();
  });

  it.each([
    [
      { code: 3, stderr: `${"x".repeat(2_000)} no lockfile\n` },
      /^Exited with code 3\. …x+ no lockfile$/u,
    ],
    [{ code: 1, stdout: "tests failed" }, /^Exited with code 1\. tests failed$/u],
    [{ code: null, signal: "SIGKILL" as const }, /^Stopped by SIGKILL\.$/u],
    [{ code: null, timedOut: true }, /^Timed out after 10 minutes\.$/u],
  ])("reports why a script failed, without its command", async (outcome, expected) => {
    vi.mocked(runProcess).mockResolvedValueOnce({ ...finished, ...outcome });

    const result = await makeWorktreeSetupRuns().run(setup);

    expect(result.scriptName).toBe("Setup");
    expect(result.error).toMatch(expected);
    expect(result.error!.length).toBeLessThan(700);
  });

  it("stops the script and waits for it before its worktree is removed", async () => {
    const log: string[] = [];
    vi.mocked(runProcess).mockImplementationOnce(
      (_command, _args, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            log.push("exited");
            reject(new Error("aborted"));
          });
        }),
    );
    const runs = makeWorktreeSetupRuns();
    const running = runs.run(setup);
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledOnce());

    await runs.stop(setup.worktreePath);
    log.push("stopped");

    expect(log).toEqual(["exited", "stopped"]);
    expect((await running).error).toContain("aborted");
    await runs.run(setup);
    expect(runProcess).toHaveBeenCalledTimes(2);
  });

  it("starts nothing when the project has no setup action", async () => {
    expect(await makeWorktreeSetupRuns().run({ ...setup, scripts: [] })).toEqual({
      scriptName: null,
      error: null,
    });
    expect(runProcess).not.toHaveBeenCalled();
  });
});
