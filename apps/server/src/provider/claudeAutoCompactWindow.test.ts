import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CLAUDE_LOWER_AUTO_COMPACT_WINDOW_TOKENS,
  readClaudeAutoCompactWindow,
  resolveClaudeAutoCompactWindow,
} from "./claudeAutoCompactWindow";

function resolve(overrides: {
  model?: string;
  cliVersion?: string | null;
  settings?: ReadonlyArray<unknown>;
  envAutoCompactWindow?: string;
}) {
  return resolveClaudeAutoCompactWindow({
    model: overrides.model ?? "claude-fable-5-1",
    cliVersion: overrides.cliVersion === undefined ? "2.1.335" : overrides.cliVersion,
    settings: overrides.settings ?? [],
    envAutoCompactWindow: overrides.envAutoCompactWindow,
  });
}

describe("resolveClaudeAutoCompactWindow", () => {
  it("pins the documented 400k Auto on 1M models from 2.1.334", () => {
    expect(resolve({})).toBe(CLAUDE_LOWER_AUTO_COMPACT_WINDOW_TOKENS);
    expect(resolve({ model: "claude-fable-5-1[1m]" })).toBe(400_000);
    expect(resolve({ cliVersion: "2.1.334" })).toBe(400_000);
  });

  it("leaves Auto alone on older or unknown CLI versions", () => {
    expect(resolve({ cliVersion: "2.1.333" })).toBeUndefined();
    expect(resolve({ cliVersion: null })).toBeUndefined();
  });

  it("leaves 200k-base models alone", () => {
    expect(resolve({ model: "claude-opus-4-6" })).toBeUndefined();
    expect(resolve({ model: "claude-sonnet-4-6[1m]" })).toBeUndefined();
  });

  it("defers to a saved window, including Keep 1M, and the env override", () => {
    expect(resolve({ settings: [{ autoCompactWindow: 1_000_000 }] })).toBeUndefined();
    expect(
      resolve({
        settings: [
          undefined,
          { modelSettings: { "claude-fable-5-1": { autoCompactWindow: 1e6 } } },
        ],
      }),
    ).toBeUndefined();
    expect(resolve({ envAutoCompactWindow: "1m" })).toBeUndefined();
  });

  it("still pins 400k for a saved auto or another model's window", () => {
    expect(
      resolve({
        settings: [{ modelSettings: { "claude-fable-5-1": { autoCompactWindow: "auto" } } }],
      }),
    ).toBe(400_000);
    expect(
      resolve({ settings: [{ modelSettings: { "claude-opus-5": { autoCompactWindow: 1e6 } } }] }),
    ).toBe(400_000);
  });
});

describe("readClaudeAutoCompactWindow", () => {
  let tempDir: string | undefined;

  afterEach(() => {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  function writeJson(file: string, value: unknown) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
  }

  it("reads the session's config dir and project settings", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "claude-acw-"));
    const configDir = path.join(tempDir, "config");
    const cwd = path.join(tempDir, "project");
    const readCliVersion = vi.fn(async () => "2.1.335");
    const read = () =>
      readClaudeAutoCompactWindow({
        model: "claude-fable-5-1",
        env: { CLAUDE_CONFIG_DIR: configDir },
        cwd,
        readCliVersion,
      });

    expect(await read()).toBe(400_000);

    writeJson(path.join(cwd, ".claude", "settings.local.json"), { autoCompactWindow: 1_000_000 });
    expect(await read()).toBeUndefined();
    // Settings that keep the window skip the version probe.
    expect(readCliVersion).toHaveBeenCalledTimes(1);

    rmSync(cwd, { recursive: true, force: true });
    writeJson(path.join(configDir, "settings.json"), {
      modelSettings: { "claude-fable-5-1": { autoCompactWindow: 1_000_000 } },
    });
    expect(await read()).toBeUndefined();
  });

  it("treats a failed version probe as unknown", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "claude-acw-"));
    expect(
      await readClaudeAutoCompactWindow({
        model: "claude-fable-5-1",
        env: { CLAUDE_CONFIG_DIR: tempDir },
        readCliVersion: async () => {
          throw new Error("no claude");
        },
      }),
    ).toBeUndefined();
  });
});
