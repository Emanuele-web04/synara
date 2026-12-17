import assert from "node:assert/strict";
import { homedir, tmpdir } from "node:os";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { ProviderInstanceId, ProviderStartOptions } from "@synara/contracts";
import { it, vi } from "vitest";

import { claudeIsolatedHomePath } from "./claudeEnvironment";
import {
  claudeAccountSessionStore,
  claudeConfigDirForEnvironment,
  hasClaudeResumeTranscript,
  claudeHistoricalSessionChildEnvironment,
  claudeHistoricalSessionEnvironment,
} from "./claudeSessionStore";

it("locates native transcripts across projects only in the selected account store", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "claude-resume-"));
  const sessionId = "91689a08-020b-47bc-9ebd-d821d7841a99";
  try {
    const project = path.join(dir, "projects", "other-worktree");
    assert.equal(await hasClaudeResumeTranscript(sessionId, dir), false);
    await mkdir(project, { recursive: true });
    assert.equal(await hasClaudeResumeTranscript(sessionId, dir), false);
    await writeFile(path.join(project, sessionId + ".jsonl"), "");
    assert.equal(await hasClaudeResumeTranscript(sessionId, dir), true);
    assert.equal(
      await hasClaudeResumeTranscript(sessionId, path.join(dir, "other-account")),
      false,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("expands instance Claude homes for historical-session imports", () => {
  const environment = claudeHistoricalSessionEnvironment({
    claudeAgent: {
      homePath: "~/claude-work",
      environment: { CLAUDE_IMPORT_TEST: "1" },
    },
  } satisfies ProviderStartOptions);

  assert.ok(environment);
  assert.equal(
    claudeConfigDirForEnvironment(environment),
    path.join(homedir(), "claude-work", ".claude"),
  );
  assert.equal(environment?.CLAUDE_IMPORT_TEST, "1");
});

it("expands instance Claude homes against the configured Synara home", () => {
  const environment = claudeHistoricalSessionEnvironment(
    {
      claudeAgent: {
        homePath: "~/claude-work",
        environment: { CLAUDE_IMPORT_TEST: "1" },
      },
    } satisfies ProviderStartOptions,
    { homeDir: "/synara/home" },
  );

  assert.ok(environment);
  assert.equal(
    claudeConfigDirForEnvironment(environment),
    path.resolve("/synara/home", "claude-work", ".claude"),
  );
  assert.equal(environment?.CLAUDE_IMPORT_TEST, "1");
});

it("scopes environment-only Claude imports to the selected provider instance", () => {
  const isolationRootDir = "/synara/userdata";
  const providerInstanceId = "claude_work" as ProviderInstanceId;
  const environment = claudeHistoricalSessionEnvironment(
    {
      claudeAgent: {
        environment: { ANTHROPIC_AUTH_TOKEN: "work-token" },
      },
    } satisfies ProviderStartOptions,
    {
      homeDir: "/synara/home",
      isolationRootDir,
      providerInstanceId,
    },
  );

  const accountHome = claudeIsolatedHomePath({ isolationRootDir, providerInstanceId });
  if (process.platform === "darwin") {
    assert.equal(environment?.HOME, "/synara/home");
    assert.equal(environment?.CLAUDE_CONFIG_DIR, path.join(accountHome, ".claude"));
    assert.equal(environment?.CLAUDE_SECURESTORAGE_CONFIG_DIR, environment?.CLAUDE_CONFIG_DIR);
  } else {
    assert.equal(environment?.HOME, accountHome);
  }
  assert.equal(environment?.ANTHROPIC_AUTH_TOKEN, "work-token");
});

it("does not remerge ambient credentials into Claude import child environments", () => {
  const original = process.env.ANTHROPIC_API_KEY;
  vi.stubEnv("ELECTRON_RUN_AS_NODE", undefined);
  process.env.ANTHROPIC_API_KEY = "ambient-key";
  try {
    const environment: NodeJS.ProcessEnv = claudeHistoricalSessionChildEnvironment({
      HOME: "/tmp/synara-claude-import",
    });

    assert.deepEqual(environment, { HOME: "/tmp/synara-claude-import" });
    assert.equal((environment as NodeJS.ProcessEnv)["ANTHROPIC_API_KEY"], undefined);
  } finally {
    vi.unstubAllEnvs();
    if (original === undefined) {
      delete process.env.ANTHROPIC_API_KEY;
    } else {
      process.env.ANTHROPIC_API_KEY = original;
    }
  }
});

it("restores Electron Node mode only for the trusted Claude metadata helper", () => {
  vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
  vi.stubEnv("ANTHROPIC_API_KEY", "ambient-key");
  vi.stubEnv("SYNARA_AUTH_TOKEN", "ambient-owner-token");
  vi.stubEnv("NODE_OPTIONS", "--require=/untrusted/ambient.cjs");
  try {
    const accountEnvironment = claudeHistoricalSessionEnvironment({
      claudeAgent: {
        homePath: "/synara/claude-import-account",
        environment: { ANTHROPIC_AUTH_TOKEN: "selected-account-token" },
      },
    });
    assert.ok(accountEnvironment);
    const before = { ...accountEnvironment };
    assert.equal(accountEnvironment.ELECTRON_RUN_AS_NODE, undefined);

    const childEnvironment = claudeHistoricalSessionChildEnvironment(accountEnvironment);

    assert.equal(childEnvironment.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(childEnvironment.ANTHROPIC_AUTH_TOKEN, "selected-account-token");
    assert.equal(childEnvironment.ANTHROPIC_API_KEY, undefined);
    assert.equal(childEnvironment.SYNARA_AUTH_TOKEN, undefined);
    assert.equal(childEnvironment.NODE_OPTIONS, undefined);
    assert.equal(childEnvironment.HOME, accountEnvironment.HOME);
    assert.deepEqual(accountEnvironment, before);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("reads the server's own store in process and another account's through a child", () => {
  vi.stubEnv("CLAUDE_CONFIG_DIR", "/synara/ambient/.claude");
  try {
    assert.deepEqual(claudeAccountSessionStore({ CLAUDE_CONFIG_DIR: "/synara/ambient/.claude" }), {
      configDir: path.resolve("/synara/ambient/.claude"),
      environment: undefined,
    });
    const work = { HOME: "/synara/work-home" };
    assert.deepEqual(claudeAccountSessionStore(work), {
      configDir: path.resolve("/synara/work-home/.claude"),
      environment: work,
    });
  } finally {
    vi.unstubAllEnvs();
  }
});
