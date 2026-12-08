/**
 * Cold-start checks against the real Antigravity CLI.
 *
 * Skipped unless `agy` is installed. Every case uses a throwaway HOME, so it
 * exercises what a brand-new machine does: `agy` finds no account state and
 * reports that it needs a sign-in. These pin the two facts Synara's cold-start
 * fix relies on — the CLI's own words are an authoritative auth signal, and
 * `agy acp --login` is a terminal login that needs no TUI.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { readAntigravityAuthState, runAntigravityHelperProcess } from "../antigravityCli";

function installedAgy(): boolean {
  try {
    execFileSync("agy", ["--version"], { stdio: "ignore", timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

const coldHome = async () => {
  const home = await mkdtemp(join(tmpdir(), "synara-agy-cold-"));
  return {
    home,
    environment: {
      ...process.env,
      HOME: home,
      NO_BROWSER: "true",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    } as NodeJS.ProcessEnv,
    cleanup: () => rm(home, { recursive: true, force: true }),
  };
};

describe.skipIf(!installedAgy())("Antigravity cold start against the real CLI", () => {
  it("reports a fresh HOME as signed out from `agy models`", async () => {
    const cold = await coldHome();
    try {
      const models = await runAntigravityHelperProcess("agy", ["models"], {
        timeoutMs: 30_000,
        baseEnvironment: cold.environment,
        cwd: cold.home,
      });
      expect(models.code).not.toBe(0);
      expect(readAntigravityAuthState(models)).toBe("unauthenticated");
    } finally {
      await cold.cleanup();
    }
  }, 60_000);

  it("starts the sign-in from `agy acp --login` with a link and a code prompt", async () => {
    const cold = await coldHome();
    try {
      // With stdin closed the login gives up at once; a real user pastes a code.
      const login = await runAntigravityHelperProcess("agy", ["acp", "--login"], {
        timeoutMs: 30_000,
        baseEnvironment: cold.environment,
        cwd: cold.home,
      });
      expect(login.stdout).toMatch(/https:\/\/accounts\.google\.com\//u);
      expect(login.stdout).toMatch(/paste the authorization code/iu);
      // Moving the terminal into the code field is what a real sign-in does next.
      expect(login.stdout).toMatch(/login cancelled/iu);
    } finally {
      await cold.cleanup();
    }
  }, 60_000);
});
