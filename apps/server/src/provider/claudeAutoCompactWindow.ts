// FILE: claudeAutoCompactWindow.ts
// Purpose: Resolve the window Synara's Auto pins, following Claude Code's documented Auto.
// Layer: Claude provider helper
// Exports: CLAUDE_LOWER_AUTO_COMPACT_WINDOW_TOKENS, MINIMUM_CLAUDE_LOWER_AUTO_CLI_VERSION,
//          resolveClaudeAutoCompactWindow, readClaudeAutoCompactWindow
//
// Per https://code.claude.com/docs/en/model-config, since Claude Code 2.1.334 `auto` is 400K
// on native-1M models, and answering "Keep" to the one-time 400k prompt saves 1M for the
// model in `modelSettings`. SDK sessions can still resolve Auto to 1M while that rolls out,
// so Synara pins the documented 400K itself. A window the user saved (settings files,
// CLAUDE_CODE_AUTO_COMPACT_WINDOW) stays with Claude Code: Synara's flag settings would
// otherwise override it.

import { readFile } from "node:fs/promises";
import * as OS from "node:os";
import * as nodePath from "node:path";

import {
  getModelCapabilities,
  hasAutoCompactWindowOption,
  stripClaudeContextWindowSuffix,
} from "@synara/shared/model";

import { compareSemverVersions } from "./providerMaintenance.ts";

export const CLAUDE_LOWER_AUTO_COMPACT_WINDOW_TOKENS = 400_000;
export const MINIMUM_CLAUDE_LOWER_AUTO_CLI_VERSION = "2.1.334";

// Opus/Sonnet 4.6 have a 200k base window; the documented 400K Auto only covers 1M models.
const CLAUDE_200K_BASE_MODEL_PATTERN = /^claude-(?:opus|sonnet)-4-6$/u;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function claudeModelSettingsKey(model: string): string {
  return stripClaudeContextWindowSuffix(model.trim()).toLowerCase();
}

// `"auto"` is the documented 400K, so only a saved size counts as the user's own window.
function isSavedWindow(value: unknown): boolean {
  return value !== undefined && value !== "auto";
}

function savesAutoCompactWindow(settings: unknown, modelKey: string): boolean {
  const record = asRecord(settings);
  if (!record) return false;
  if (isSavedWindow(record.autoCompactWindow)) return true;
  const modelSettings = asRecord(record.modelSettings);
  if (!modelSettings) return false;
  return Object.entries(modelSettings).some(
    ([key, value]) =>
      claudeModelSettingsKey(key) === modelKey && isSavedWindow(asRecord(value)?.autoCompactWindow),
  );
}

/** The window Auto pins for `model`, or undefined to leave Auto to Claude Code. */
export function resolveClaudeAutoCompactWindow(input: {
  readonly model: string;
  readonly cliVersion: string | null;
  readonly settings: ReadonlyArray<unknown>;
  readonly envAutoCompactWindow: string | undefined;
}): number | undefined {
  if (!supportsLowerAuto(input.cliVersion)) return undefined;
  return pinsLowerAuto(input) ? CLAUDE_LOWER_AUTO_COMPACT_WINDOW_TOKENS : undefined;
}

// Before 2.1.334 `auto` is documented as 1M; an unknown version is left alone.
function supportsLowerAuto(cliVersion: string | null): boolean {
  return (
    cliVersion !== null &&
    compareSemverVersions(cliVersion, MINIMUM_CLAUDE_LOWER_AUTO_CLI_VERSION) >= 0
  );
}

function pinsLowerAuto(input: {
  readonly model: string;
  readonly settings: ReadonlyArray<unknown>;
  readonly envAutoCompactWindow: string | undefined;
}): boolean {
  const modelKey = claudeModelSettingsKey(input.model);
  if (CLAUDE_200K_BASE_MODEL_PATTERN.test(modelKey)) return false;
  const caps = getModelCapabilities("claudeAgent", modelKey);
  if (caps.contextWindowTokens !== 1_000_000 || !hasAutoCompactWindowOption(caps, "400k")) {
    return false;
  }
  if (input.envAutoCompactWindow?.trim()) return false;
  return !input.settings.some((settings) => savesAutoCompactWindow(settings, modelKey));
}

async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Reads the session's user and project settings (an unreadable file counts as unset), then
 * the CLI version, which is only probed when the model and settings would pin 400K.
 */
export async function readClaudeAutoCompactWindow(input: {
  readonly model: string;
  readonly readCliVersion: () => Promise<string | null>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string | undefined;
}): Promise<number | undefined> {
  const claudeHome =
    input.env.CLAUDE_CONFIG_DIR?.trim() ||
    nodePath.join(input.env.HOME?.trim() || OS.homedir(), ".claude");
  const settingsPaths = [
    nodePath.join(claudeHome, "settings.json"),
    ...(input.cwd
      ? [
          nodePath.join(input.cwd, ".claude", "settings.json"),
          nodePath.join(input.cwd, ".claude", "settings.local.json"),
        ]
      : []),
  ];
  const pins = pinsLowerAuto({
    model: input.model,
    settings: await Promise.all(settingsPaths.map(readJsonFile)),
    envAutoCompactWindow: input.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW,
  });
  if (!pins) return undefined;
  const cliVersion = await input.readCliVersion().catch(() => null);
  return supportsLowerAuto(cliVersion) ? CLAUDE_LOWER_AUTO_COMPACT_WINDOW_TOKENS : undefined;
}
