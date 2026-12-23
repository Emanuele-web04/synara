import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

import { prepareProcess } from "@synara/shared/platformProcess";
import { expect, it } from "vitest";

import { buildClaudeInstanceProcessEnv } from "./claudeEnvironment.ts";
import { commandExistsOnPath, withClaudeNativePath } from "./providerBinaryResolution.ts";

const profile = "C:\\Users\\Test User";
const bin = profile + "\\.local\\bin";
const base = { USERPROFILE: profile, PATH: "C:\\Windows\\System32" };

it("finds the native Windows CLI with a stale desktop PATH and keeps existing entries first", () => {
  const options = {
    platform: "win32" as const,
    isExecutable: (file: string) =>
      win32.normalize(file).toLowerCase() === (bin + "\\claude.exe").toLowerCase(),
    pathExists: (dir: string) => dir === bin,
  };
  expect(commandExistsOnPath("claude", { ...options, env: base })).toBe(false);
  const env = withClaudeNativePath(base, options);
  expect(commandExistsOnPath("claude", { ...options, env })).toBe(true);
  expect(env.PATH).toBe(base.PATH + ";" + bin);
  expect(withClaudeNativePath(env, options)).toBe(env);
  expect(withClaudeNativePath(base, { ...options, isExecutable: () => false })).toBe(base);
  expect(withClaudeNativePath(base, { ...options, platform: "linux" })).toBe(base);
});

it.runIf(process.platform === "win32")(
  "launches a native version probe from the host profile even for an isolated account",
  () => {
    const home = mkdtempSync(join(tmpdir(), "synara cli "));
    try {
      const dir = join(home, ".local", "bin");
      mkdirSync(dir, { recursive: true });
      const cli = join(dir, "claude.exe");
      copyFileSync(process.execPath, cli);
      const options = {
        baseEnvironment: { UserProfile: home, Path: "", SystemRoot: process.env.SystemRoot },
      };
      const isolated = join(home, "isolated");
      for (const account of [undefined, isolated]) {
        const env = buildClaudeInstanceProcessEnv(account, undefined, options);
        expect(env.USERPROFILE).toBe(account ?? home);
        const plan = prepareProcess("claude", ["--version"], { env, requireExecutable: true });
        expect(plan.command.toLowerCase()).toBe(cli.toLowerCase());
        expect(execFileSync(plan.command, [...plan.args], { env, encoding: "utf8" }).trim()).toBe(
          process.version,
        );
      }
      const custom = buildClaudeInstanceProcessEnv(isolated, { Path: "D:\\custom" }, options);
      expect(custom.PATH).toBe("D:\\custom");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
