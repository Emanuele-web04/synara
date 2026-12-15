// FILE: claudeSessionStore.ts
// Purpose: Reads and copies Claude sessions inside one account's session store.
// Layer: Provider runtime utility
// Exports: account environments, store paths, and SDK store queries that never
//          touch the server's own process.env.

import { promises as fsPromises } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";

import type { SDKSessionInfo, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ProviderInstanceId, ProviderStartOptions } from "@synara/contracts";
import { execProcessFile } from "@synara/shared/processRuntime";

import { loadClaudeAgentSdk } from "./claudeAgentSdk.ts";
import { buildClaudeInstanceProcessEnv } from "./claudeEnvironment.ts";
import { selectClaudeHistoryPage, type ClaudeHistoryPage } from "./claudeHistoryPage.ts";

// The Claude agent SDK resolves its config dir from the process environment
// (HOME/CLAUDE_CONFIG_DIR). Another account's store must not be reached by
// mutating the server's process.env — concurrent health checks, text generation,
// or session startups would observe the wrong Claude account — so store queries
// run in a short-lived child process that gets the account's environment.
const CLAUDE_SESSION_QUERY_SCRIPT = `const [moduleUrl, method, sessionId, optionsJson] = process.argv.slice(2);
const sdk = await import(moduleUrl);
const options = JSON.parse(optionsJson);
const selectPage = ${selectClaudeHistoryPage.toString()};
const result =
  method === "listSessions"
    ? await sdk.listSessions(options ?? undefined)
    : method === "getSessionMessagePage"
      ? selectPage(await sdk.getSessionMessages(sessionId, options?.dir ? { dir: options.dir } : undefined), options?.before)
    : await sdk[method](sessionId, options ?? undefined);
process.stdout.write(JSON.stringify(result ?? null));
`;

type ClaudeSessionQueryMethod =
  | "getSessionInfo"
  | "getSessionMessages"
  | "listSessions"
  | "getSessionMessagePage"
  | "forkSession";

interface ClaudeSessionQueryOptions {
  readonly dir?: string;
  readonly before?: string;
  readonly upToMessageId?: string;
  readonly limit?: number;
}

/** Claude's config dir for an account environment, as the SDK and CLI resolve it. */
export function claudeConfigDirForEnvironment(environment: NodeJS.ProcessEnv): string {
  return nodePath.resolve(
    environment.CLAUDE_CONFIG_DIR?.trim() ||
      nodePath.join(environment.HOME?.trim() || homedir(), ".claude"),
  );
}

/** The config dir the server process's own SDK calls read. */
export function ambientClaudeConfigDir(): string {
  return claudeConfigDirForEnvironment(process.env);
}

/** Check filenames only: a transcript can exist before the SDK can read its metadata. */
export async function hasClaudeResumeTranscript(
  sessionId: string,
  configDir: string,
): Promise<boolean> {
  const projects = nodePath.join(configDir, "projects");
  try {
    for (const entry of await fsPromises.readdir(projects, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      try {
        await fsPromises.access(nodePath.join(projects, entry.name, sessionId + ".jsonl"));
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      }
    }
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function claudeHistoricalSessionChildEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  // Provider environments strip native capabilities. This trusted helper runs
  // our script through process.execPath, which is Electron in packaged apps.
  return process.env.ELECTRON_RUN_AS_NODE === "1"
    ? { ...environment, ELECTRON_RUN_AS_NODE: "1" }
    : environment;
}

async function runClaudeSessionQueryInChildProcess<T>(input: {
  readonly method: ClaudeSessionQueryMethod;
  readonly sessionId: string;
  readonly options: ClaudeSessionQueryOptions;
  readonly environment: NodeJS.ProcessEnv;
}): Promise<T> {
  const moduleUrl = pathToFileURL(
    createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk"),
  ).href;
  const scriptDir = await fsPromises.mkdtemp(nodePath.join(tmpdir(), "synara-claude-import-"));
  const scriptPath = nodePath.join(scriptDir, "claudeSessionQuery.mjs");
  try {
    await fsPromises.writeFile(scriptPath, CLAUDE_SESSION_QUERY_SCRIPT, "utf8");
    const stdout = await new Promise<string>((resolve, reject) => {
      execProcessFile(
        process.execPath,
        [scriptPath, moduleUrl, input.method, input.sessionId, JSON.stringify(input.options)],
        {
          encoding: "utf8",
          env: claudeHistoricalSessionChildEnvironment(input.environment),
          maxBuffer: 64 * 1024 * 1024,
          ...(input.method === "forkSession" ? { timeout: 45_000 } : {}),
        },
        (error, childStdout, childStderr) => {
          if (error) {
            const detail = childStderr.toString().trim();
            reject(detail.length > 0 ? new Error(detail) : error);
            return;
          }
          resolve(childStdout.toString());
        },
      );
    });
    return JSON.parse(stdout) as T;
  } finally {
    await fsPromises.rm(scriptDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function queryClaudeSessionStore<T>(input: {
  readonly method: ClaudeSessionQueryMethod;
  readonly sessionId: string;
  readonly options: ClaudeSessionQueryOptions;
  readonly environment: NodeJS.ProcessEnv | undefined;
}): Promise<T> {
  if (input.environment && Object.keys(input.environment).length > 0) {
    return runClaudeSessionQueryInChildProcess<T>({
      method: input.method,
      sessionId: input.sessionId,
      options: input.options,
      environment: input.environment,
    });
  }
  const dirOptions = input.options.dir ? { dir: input.options.dir } : undefined;
  const sdk = await loadClaudeAgentSdk();
  switch (input.method) {
    case "listSessions":
      return sdk.listSessions({
        ...dirOptions,
        ...(input.options.limit !== undefined ? { limit: input.options.limit } : {}),
      }) as Promise<T>;
    case "getSessionInfo":
      return sdk.getSessionInfo(input.sessionId, dirOptions) as Promise<T>;
    case "getSessionMessagePage":
      return sdk
        .getSessionMessages(input.sessionId, dirOptions)
        .then((messages) => selectClaudeHistoryPage(messages, input.options.before)) as Promise<T>;
    case "forkSession":
      return sdk.forkSession(input.sessionId, {
        ...dirOptions,
        ...(input.options.upToMessageId ? { upToMessageId: input.options.upToMessageId } : {}),
      }) as Promise<T>;
    case "getSessionMessages":
      return sdk.getSessionMessages(input.sessionId, dirOptions) as Promise<T>;
  }
}

export function readClaudeSessionMessagePageInEnvironment(input: {
  readonly sessionId: string;
  readonly dir: string | undefined;
  readonly environment: NodeJS.ProcessEnv | undefined;
  readonly before?: string;
}): Promise<ClaudeHistoryPage> {
  return queryClaudeSessionStore<ClaudeHistoryPage>({
    method: "getSessionMessagePage",
    sessionId: input.sessionId,
    options: {
      ...(input.dir ? { dir: input.dir } : {}),
      ...(input.before ? { before: input.before } : {}),
    },
    environment: input.environment,
  });
}

/** Lists one Claude account's sessions, newest first, without touching process.env. */
export function listClaudeSessionsInEnvironment(
  environment: NodeJS.ProcessEnv,
  options: { readonly limit?: number } = {},
): Promise<ReadonlyArray<SDKSessionInfo>> {
  return runClaudeSessionQueryInChildProcess<ReadonlyArray<SDKSessionInfo>>({
    method: "listSessions",
    sessionId: "",
    options: options.limit !== undefined ? { limit: options.limit } : {},
    environment,
  });
}

/** One session's SDK metadata from an account's store, in a child process when needed. */
export function readClaudeSessionInfoInEnvironment(input: {
  readonly sessionId: string;
  readonly environment: NodeJS.ProcessEnv | undefined;
}): Promise<SDKSessionInfo | null | undefined> {
  return queryClaudeSessionStore<SDKSessionInfo | null | undefined>({
    method: "getSessionInfo",
    sessionId: input.sessionId,
    options: {},
    environment: input.environment,
  });
}

/** Reads one Claude account's session messages, in a child process when needed. */
export function readClaudeSessionMessagesInEnvironment(input: {
  readonly sessionId: string;
  readonly dir: string | undefined;
  readonly environment: NodeJS.ProcessEnv | undefined;
}): Promise<ReadonlyArray<SessionMessage>> {
  return queryClaudeSessionStore<ReadonlyArray<SessionMessage>>({
    method: "getSessionMessages",
    sessionId: input.sessionId,
    options: input.dir ? { dir: input.dir } : {},
    environment: input.environment,
  });
}

/**
 * Copies a stopped session into a new session of the same account's store. The
 * SDK fork only reads the source transcript; the original is never resumed.
 */
export function forkClaudeSessionInEnvironment(input: {
  readonly sessionId: string;
  readonly dir: string | undefined;
  readonly upToMessageId: string | undefined;
  readonly environment: NodeJS.ProcessEnv | undefined;
}): Promise<{ readonly sessionId: string }> {
  return queryClaudeSessionStore<{ readonly sessionId: string }>({
    method: "forkSession",
    sessionId: input.sessionId,
    options: {
      ...(input.dir ? { dir: input.dir } : {}),
      ...(input.upToMessageId ? { upToMessageId: input.upToMessageId } : {}),
    },
    environment: input.environment,
  });
}

export function claudeHistoricalSessionEnvironment(
  providerOptions: ProviderStartOptions | undefined,
  input?: {
    readonly homeDir?: string;
    readonly isolationRootDir?: string;
    readonly providerInstanceId?: ProviderInstanceId;
  },
): NodeJS.ProcessEnv | undefined {
  const claudeOptions = providerOptions?.claudeAgent;
  if (!claudeOptions && !input?.homeDir && !input?.isolationRootDir && !input?.providerInstanceId) {
    return undefined;
  }
  return buildClaudeInstanceProcessEnv(claudeOptions?.homePath, claudeOptions?.environment, {
    ...(input?.homeDir ? { homeDir: input.homeDir } : {}),
    ...(input?.isolationRootDir ? { isolationRootDir: input.isolationRootDir } : {}),
    ...(input?.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
  });
}

/**
 * The store an account environment reads. `environment` is set only when it
 * differs from the server process's own store and must be reached through a
 * child process.
 */
export function claudeAccountSessionStore(environment: NodeJS.ProcessEnv): {
  readonly configDir: string;
  readonly environment: NodeJS.ProcessEnv | undefined;
} {
  const configDir = claudeConfigDirForEnvironment(environment);
  return {
    configDir,
    environment: configDir === ambientClaudeConfigDir() ? undefined : environment,
  };
}
