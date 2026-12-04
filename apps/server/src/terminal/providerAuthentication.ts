// FILE: providerAuthentication.ts
// Purpose: Resolve authentication in the same account environment used by managed sessions.
// Layer: Provider/terminal runtime boundary

import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ServerSettings, ServerSettingsPatch } from "@synara/contracts";
import { PROVIDER_AUTHENTICATION } from "@synara/shared/providerCliProfiles";
import { deriveProviderInstances } from "@synara/shared/providerInstances";
import {
  buildProviderChildEnvironment,
  providerCredentialKeysFor,
} from "../providerChildEnvironment";
import { expandProviderAccountHomePath } from "../providerAccountHomePath";
import { providerHomeEnvironment } from "../provider/providerProcessEnv";
import { ensurePrivateDirectorySync } from "../privatePathPermissions";
import { runProcess } from "../processRunner";
import { buildProviderProfileProcessEnv } from "./managedTerminalWrappers";
import { deriveManagedTerminalProfiles } from "./providerTerminalProfiles";

export interface ProviderAuthenticationLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
}

// A login opens its sign-in page by running the platform's opener from PATH, and the browser it
// starts inherits the login's environment. On an account with its own HOME that browser cannot
// reach the user's keychain or profile: Chromium browsers then offer to reset their Safe Storage
// key, which deletes saved passwords. agy has no setting that stops it opening the page, so the
// login gets openers that put the server's own home environment back and hand the link on.
const BROWSER_OPENER_COMMANDS = [
  "open",
  "xdg-open",
  "x-www-browser",
  "www-browser",
  "sensible-browser",
] as const;
const ISOLATED_HOME_KEYS = [
  "HOME",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
] as const;
const OPENER_ENV_PREFIX = "SYNARA_BROWSER_OPENER_";

const BROWSER_OPENER_SCRIPT = [
  "#!/bin/sh",
  "# Synara: open a sign-in link with the user's own home, not the account's isolated one.",
  ...ISOLATED_HOME_KEYS.map(
    (key) =>
      `if [ -n "\${${OPENER_ENV_PREFIX}${key}+x}" ]; then ${key}=\$${OPENER_ENV_PREFIX}${key}; export ${key}; else unset ${key}; fi`,
  ),
  `PATH=\$${OPENER_ENV_PREFIX}PATH; export PATH`,
  `unset ${[...ISOLATED_HOME_KEYS, "PATH"].map((key) => `${OPENER_ENV_PREFIX}${key}`).join(" ")}`,
  'exec "${0##*/}" "$@"',
  "",
].join("\n");

async function writeBrowserOpeners(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  for (const command of BROWSER_OPENER_COMMANDS) {
    const target = path.join(directory, command);
    // Another login may be running one of these openers: replace them whole.
    const staged = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(staged, BROWSER_OPENER_SCRIPT, { mode: 0o700 });
    await chmod(staged, 0o700);
    await rename(staged, target);
  }
}

/**
 * Routes the login's browser openers through ones that restore the server's home environment.
 * Only a login whose HOME is not the server's own needs them; Windows openers are not on PATH.
 */
async function withUserHomeBrowserOpeners(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly stateDir: string;
}): Promise<NodeJS.ProcessEnv> {
  if (process.platform === "win32" || input.env.HOME === input.baseEnv.HOME) return input.env;
  const directory = path.join(input.stateDir, "provider-auth", "browser-openers");
  await writeBrowserOpeners(directory);
  const env: NodeJS.ProcessEnv = { ...input.env };
  for (const key of ISOLATED_HOME_KEYS) {
    const value = input.baseEnv[key];
    if (value === undefined) delete env[`${OPENER_ENV_PREFIX}${key}`];
    else env[`${OPENER_ENV_PREFIX}${key}`] = value;
  }
  env[`${OPENER_ENV_PREFIX}PATH`] = input.env.PATH ?? "";
  env.PATH = input.env.PATH ? `${directory}${path.delimiter}${input.env.PATH}` : directory;
  return env;
}

export function prepareProviderAuthenticationSettings(input: {
  readonly settings: ServerSettings;
  readonly instanceId: string;
  readonly homeDir: string;
  readonly stateDir: string;
}): ServerSettingsPatch | null {
  const instance = deriveProviderInstances(input.settings).find(
    (candidate) => candidate.instanceId === input.instanceId,
  );
  if (!instance?.enabled) throw new Error("This provider account is missing or disabled.");
  if (instance.driver === "opencode" && instance.config.serverUrl) {
    throw new Error(
      "This account uses an external OpenCode server. Authenticate on that server, then refresh status.",
    );
  }
  // These native adapters consume the configured environment directly. Save
  // their account roots before login so probes and later sessions read the same
  // credentials, rather than logging into a terminal-only synthetic home.
  if (
    (instance.isDefault && !instance.config.profileDir && instance.raw.environment === undefined) ||
    !["devin", "antigravity", "droid"].includes(instance.driver)
  ) {
    return null;
  }
  const profileDir =
    typeof instance.config.profileDir === "string" ? instance.config.profileDir.trim() : "";
  const directoryKind =
    instance.driver === "antigravity" ? "gemini" : instance.driver === "droid" ? "kilo" : "devin";
  const platform = process.platform;
  const normalizeName = (name: string) =>
    platform === "win32" ? name.trim().toUpperCase() : name.trim();
  const selectedEnvironment = Object.fromEntries(
    Object.entries(instance.environment).map(([name, value]) => [normalizeName(name), value]),
  );
  const home =
    profileDir ||
    selectedEnvironment.HOME ||
    selectedEnvironment.USERPROFILE ||
    path.join(
      input.stateDir,
      "provider-homes",
      directoryKind,
      `instance-${Buffer.from(input.instanceId).toString("hex")}`,
    );
  const nativeDriver =
    instance.driver === "devin" ? "devin" : instance.driver === "droid" ? "droid" : "antigravity";
  const defaults = {
    ...providerHomeEnvironment(expandProviderAccountHomePath(home, input.homeDir), platform),
    ...(instance.driver === "antigravity" ? { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "true" } : {}),
    // Block ambient API credentials in the native adapters as well as in the
    // terminal. Explicitly configured credentials continue to take precedence.
    ...Object.fromEntries(providerCredentialKeysFor(nativeDriver).map((name) => [name, ""])),
    ...(nativeDriver === "devin" && platform !== "win32" ? { windsurf_api_key: "" } : {}),
  };
  const configuredNames = new Set(
    (instance.raw.environment ?? []).map(({ name }) => normalizeName(name)),
  );
  const additions = Object.entries(defaults).flatMap(([name, value]) =>
    configuredNames.has(normalizeName(name)) || value === undefined
      ? []
      : [{ name, value, sensitive: false }],
  );
  if (additions.length === 0) return null;
  return {
    providerInstances: {
      ...input.settings.providerInstances,
      [input.instanceId]: {
        ...instance.raw,
        environment: [...additions, ...(instance.raw.environment ?? [])],
      },
    },
  };
}

export async function resolveProviderAuthenticationLaunch(input: {
  readonly settings: ServerSettings;
  readonly instanceId: string;
  readonly homeDir: string;
  readonly stateDir: string;
  readonly baseEnv: NodeJS.ProcessEnv;
}): Promise<ProviderAuthenticationLaunch> {
  const instance = deriveProviderInstances(input.settings).find(
    (candidate) => candidate.instanceId === input.instanceId,
  );
  if (!instance?.enabled) throw new Error("This provider account is missing or disabled.");
  const profile = (
    await deriveManagedTerminalProfiles({
      ...input,
      onlyInstanceId: input.instanceId,
      includeSensitiveEnvironment: true,
    })
  ).find((candidate) => candidate.instanceId === input.instanceId);
  if (!profile)
    throw new Error(
      "The provider CLI was not found. Install it or check its configured binary path.",
    );
  const cwd = path.join(
    input.stateDir,
    "provider-auth",
    Buffer.from(input.instanceId).toString("hex"),
  );
  ensurePrivateDirectorySync(cwd);
  const env = {
    ...buildProviderChildEnvironment({
      provider: instance.driver === "claudeAgent" ? "claude" : instance.driver,
      baseEnv: buildProviderProfileProcessEnv(profile, input.baseEnv),
    }),
    // Interactive agy starts a detached updater that can replace the executable mid-sign-in.
    ...(instance.driver === "antigravity" ? { AGY_CLI_DISABLE_AUTO_UPDATE: "true" } : {}),
  };
  let args: readonly string[] = PROVIDER_AUTHENTICATION[instance.driver].args;
  if (instance.driver === "antigravity") {
    // `agy login` prints the Google link on one line, so the terminal opens it whole. The
    // interactive start screen wraps it into separate rows, and a click opened only the first.
    const help = await runProcess(profile.targetPath, ["--help"], {
      env,
      cwd,
      timeoutMs: 5_000,
      maxBufferBytes: 64 * 1024,
      outputMode: "truncate",
      allowNonZeroExit: true,
    });
    if (
      help.timedOut ||
      help.signal ||
      !/^[ \t]+login(?:[ \t]|$)/m.test(`${help.stdout}\n${help.stderr}`)
    )
      args = [];
  }
  if (instance.driver === "opencode") {
    const help = await runProcess(profile.targetPath, [...args, "--help"], {
      env,
      cwd,
      timeoutMs: 5_000,
      maxBufferBytes: 64 * 1024,
      allowNonZeroExit: true,
    });
    if (help.timedOut || help.signal)
      throw new Error("Unable to check OpenCode's supported sign-in options. Retry signing in.");
    if (/^\s*--standalone(?:\s|$)/m.test(`${help.stdout}\n${help.stderr}`))
      args = [...args, "--standalone"];
  }
  return {
    command: profile.targetPath,
    args,
    env: await withUserHomeBrowserOpeners({
      env,
      baseEnv: input.baseEnv,
      stateDir: input.stateDir,
    }),
    cwd,
  };
}
