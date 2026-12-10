/**
 * Devin ACP support - builds the Devin CLI stdio command and resolves auth.
 *
 * Devin speaks the Agent Client Protocol over stdio via `devin acp`, launched
 * by an ACP-aware host as a subprocess. Credentials come from WINDSURF_API_KEY
 * when set, otherwise from the API key stored by `devin auth login`.
 *
 * @module DevinAcpSupport
 */
import { readFile } from "node:fs/promises";
import nodePath from "node:path";

import {
  type ProviderListCommandsResult,
  type ProviderListSkillsResult,
  type ProviderSkillDescriptor,
  type RuntimeMode,
} from "@synara/contracts";
import { makeKeyedSingleFlightCache } from "@synara/shared/KeyedSingleFlightCache";
import { Effect, Layer, Option, Scope, Semaphore, ServiceMap } from "effect";
import * as AcpErrors from "./AcpErrors.ts";
import type * as Acp from "@agentclientprotocol/sdk";
import { ChildProcessSpawner } from "effect/unstable/process";

import { buildProviderChildEnvironment } from "../../providerChildEnvironment.ts";
import { isLoopbackHost } from "../../startupAccess.ts";
import { makeEffectProcessCommand } from "../../platform/effectProcessRuntime.ts";
import { collectUint8StreamText } from "../../stream/collectUint8StreamText.ts";
import { normalizeProviderProcessEnvironment } from "../providerProcessEnv.ts";
import { redactAcpLogSecrets } from "./AcpNativeLogging.ts";
import {
  collectSessionConfigOptionValues,
  extractModelConfigId,
  findSessionConfigOption,
} from "./AcpRuntimeModel.ts";
import {
  AcpSessionRuntime,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
  type AcpSpawnInput,
} from "./AcpSessionRuntime.ts";
import {
  commandExistsOnPath,
  type ProviderBinaryResolutionOptions,
  resolvePosixBinaryAtPaths,
  resolvePosixUserLocalBinary,
  resolveWindowsLocalAppDataBinary,
} from "../providerBinaryResolution.ts";

export interface DevinAcpRuntimeSettings {
  readonly binaryPath?: string;
  readonly environment?: Readonly<Record<string, string>>;
  readonly model?: string;
  readonly execution?: "local" | "cloud";
  readonly processModel?: "in-process" | "daemon";
  readonly agentType?: "default" | "review" | "codemap" | "summarizer";
  readonly sandbox?: boolean;
  readonly refusalFallback?: ReadonlyArray<string>;
  readonly verbosity?: "quiet" | "compact" | "detailed" | "verbose";
}

/**
 * Reject values that would smuggle CLI flags or control characters into the
 * spawned `devin acp` argument vector. Values reach the CLI as separate argv
 * entries, but a leading `-` still parses as a flag (not a value) for options
 * like `--model`, and control characters corrupt logging and terminal output.
 */
function validateDevinCliArgValue(value: string, label: string): string | undefined {
  if (value.startsWith("-")) {
    return `${label} must not start with '-'; flag-like values cannot be passed to the Devin CLI as option values.`;
  }
  if (/[\u0000-\u001f\u007f]/u.test(value)) {
    return `${label} must not contain control characters.`;
  }
  return undefined;
}

/**
 * Static spawn combinations the Devin CLI cannot honor. Returns a
 * human-readable issue, or undefined when the configuration is spawnable.
 * Evidence: `devin acp --help` states `--agent-type` and `--model` only apply
 * to the local agent under `--cloud`, and `--process-model` controls where
 * local agents run.
 */
export function validateDevinAcpSpawnConfig(
  devinSettings: DevinAcpRuntimeSettings | null | undefined,
): string | undefined {
  const configuredModel = devinSettings?.model?.trim();
  if (configuredModel) {
    const issue = validateDevinCliArgValue(configuredModel, "Devin model");
    if (issue !== undefined) return issue;
  }
  for (const fallback of devinSettings?.refusalFallback ?? []) {
    const trimmed = fallback.trim();
    if (!trimmed) continue;
    const issue = validateDevinCliArgValue(trimmed, "Devin refusal fallback model");
    if (issue !== undefined) return issue;
  }
  if (devinSettings?.execution !== "cloud") return undefined;
  if (devinSettings.agentType !== undefined && devinSettings.agentType !== "default") {
    return `Devin Cloud ignores --agent-type ("${devinSettings.agentType}"); remove the agent type or use a local execution target.`;
  }
  if (devinSettings.processModel !== undefined) {
    return `Devin Cloud sessions do not use a local process model ("${devinSettings.processModel}"); remove it or use a local execution target.`;
  }
  if (devinSettings.sandbox === true) {
    return "Devin Cloud sessions run remotely; the local exec sandbox does not apply. Remove the sandbox setting or use a local execution target.";
  }
  return undefined;
}

const DEVIN_VERBOSITY_LEVELS: Record<string, string> = {
  quiet: "0",
  compact: "1",
  detailed: "2",
  verbose: "3",
} as const;

export interface DevinAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  "authMethodId" | "resolveAuthMethodId" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly devinSettings: DevinAcpRuntimeSettings | null | undefined;
  readonly runtimeMode: RuntimeMode;
}

const DEVIN_API_KEY_AUTH_METHOD_IDS = new Set([
  "windsurf-api-key",
  "windsurf.api_key",
  "devin.api_key",
  "api_key",
]);
const DEVIN_PRIMARY_API_KEY_AUTH_METHOD_ID = "windsurf-api-key";
const DEVIN_CACHED_TOKEN_AUTH_METHOD_ID = "cached_token";
const DEVIN_INTERACTIVE_AUTH_METHOD_IDS = new Set([
  "browser_login",
  "devin-browser",
  "devin.com",
  "oauth",
]);
// Accept the canonical uppercase keys plus the lowercase `windsurf_api_key`
// that some secret/credential injectors provide.
const DEVIN_API_KEY_ENV_KEYS = ["WINDSURF_API_KEY", "DEVIN_API_KEY", "windsurf_api_key"] as const;
const DEVIN_API_SERVER_URL_ENV_KEYS = ["WINDSURF_API_SERVER_URL", "DEVIN_API_SERVER_URL"] as const;
const DEVIN_AUTH_ENV_KEYS: ReadonlySet<string> = new Set([
  ...DEVIN_API_KEY_ENV_KEYS,
  ...DEVIN_API_SERVER_URL_ENV_KEYS,
]);
const DEVIN_COMPACT_COMMAND_NAME = "compact";
const DEVIN_COMPACT_PROMPT = "/compact";

export function normalizeDevinGetOutputToolCall(message: unknown): unknown {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return message;
  const request = message as Record<string, unknown>;
  const params = request.params;
  if (
    request.method !== "get_output" ||
    typeof params !== "object" ||
    params === null ||
    Array.isArray(params)
  ) {
    return message;
  }
  const argumentsValue = (params as Record<string, unknown>).arguments;
  if (
    typeof argumentsValue !== "object" ||
    argumentsValue === null ||
    Array.isArray(argumentsValue) ||
    typeof (argumentsValue as Record<string, unknown>).block !== "boolean"
  ) {
    return message;
  }
  const { block: _block, ...argumentsWithoutBlock } = argumentsValue as Record<string, unknown>;
  return {
    ...request,
    params: { ...params, arguments: argumentsWithoutBlock },
  };
}

/**
 * Rewrites fast-context tool-call titles in incoming `session/update`
 * notifications. Devin gates SWE-grep retrieval behind the
 * `cognition.ai/fastContext` client capability; when the session opts in, the
 * retrieval subagent runs as `find_code_context` tool calls whose titles read
 * exactly like plain grep ("Searched for ..."), leaving users unable to tell
 * fast context fired. Prefixing the title keeps the distinction visible
 * without touching the generic ACP runtime; the search kind is unchanged.
 */
export function normalizeDevinFastContextToolCall(message: unknown): unknown {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return message;
  const notification = message as Record<string, unknown>;
  if (notification.method !== "session/update") return message;
  const params = notification.params;
  if (typeof params !== "object" || params === null || Array.isArray(params)) return message;
  const update = (params as Record<string, unknown>).update;
  if (typeof update !== "object" || update === null || Array.isArray(update)) return message;
  const updateRecord = update as Record<string, unknown>;
  if (
    updateRecord.sessionUpdate !== "tool_call" &&
    updateRecord.sessionUpdate !== "tool_call_update"
  ) {
    return message;
  }
  const meta = updateRecord._meta;
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) return message;
  if ((meta as Record<string, unknown>)["cognition.ai/inferenceToolName"] !== "find_code_context") {
    return message;
  }
  const title = updateRecord.title;
  if (typeof title !== "string" || title.length === 0 || title.startsWith("Fast Context")) {
    return message;
  }
  return {
    ...notification,
    params: {
      ...(params as Record<string, unknown>),
      update: { ...updateRecord, title: `Fast Context: ${title}` },
    },
  };
}

/** Composition of every Devin wire normalization, in application order. */
export function normalizeDevinAcpMessage(message: unknown): unknown {
  return normalizeDevinFastContextToolCall(normalizeDevinGetOutputToolCall(message));
}

export interface DevinAcpCredentials {
  readonly apiKey?: string;
  readonly apiServerUrl?: string;
}

export interface DevinAcpAuthInput {
  readonly apiKey?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/** Host auth metadata sent in the ACP authenticate request for Devin. */
export type DevinAcpAuthenticateMeta = {
  headless: boolean;
  api_key?: string;
  api_server_url?: string;
};

export function mapDevinAcpCommands(
  commands: ReadonlyArray<Acp.AvailableCommand>,
): ProviderListCommandsResult["commands"] {
  return commands.map((command) => ({
    name: command.name,
    ...(command.description ? { description: command.description } : {}),
  }));
}

export function getDevinApiKeyEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const key of DEVIN_API_KEY_ENV_KEYS) {
    const value = env[key]?.trim();
    if (value) {
      return value;
    }
  }
  return undefined;
}

export function hasDevinApiKeyEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return getDevinApiKeyEnv(env) !== undefined;
}

const WINDOWS_DEVIN_RELATIVE_PATHS = [
  ["devin", "cli", "bin", "devin.exe"],
  ["devin", "bin", "devin.exe"],
] as const;
const POSIX_DEVIN_SYSTEM_PATHS = ["/opt/homebrew/bin/devin", "/usr/local/bin/devin"] as const;

export function resolveDevinBinaryPath(
  binaryPath?: string | null | undefined,
  options: ProviderBinaryResolutionOptions = {},
): string {
  const trimmed = binaryPath?.trim();
  if (trimmed && trimmed !== "devin") return trimmed;
  if (commandExistsOnPath("devin", options)) return "devin";
  return (
    resolveWindowsLocalAppDataBinary(WINDOWS_DEVIN_RELATIVE_PATHS, options) ??
    resolvePosixUserLocalBinary("devin", options) ??
    resolvePosixBinaryAtPaths(POSIX_DEVIN_SYSTEM_PATHS, options) ??
    "devin"
  );
}

export function getDevinApiServerUrlEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const key of DEVIN_API_SERVER_URL_ENV_KEYS) {
    const value = env[key]?.trim();
    if (value) {
      return value;
    }
  }
  return undefined;
}

/** Keep the selected key and endpoint together when a profile supplies either. */
export function mergeDevinConfiguredEnvironment(
  defaults: DevinAcpRuntimeSettings["environment"],
  profile: DevinAcpRuntimeSettings["environment"],
): Readonly<Record<string, string>> {
  const inherited = { ...defaults };
  if (Object.keys(profile ?? {}).some((name) => DEVIN_AUTH_ENV_KEYS.has(name.toUpperCase()))) {
    for (const name of Object.keys(inherited)) {
      if (DEVIN_AUTH_ENV_KEYS.has(name.toUpperCase())) delete inherited[name];
    }
  }
  return { ...inherited, ...profile };
}

export function resolveDevinAcpEnvironment(
  configured: DevinAcpRuntimeSettings["environment"],
): NodeJS.ProcessEnv {
  if (configured === undefined) return process.env;
  const selected = normalizeProviderProcessEnvironment(configured);
  const env = { ...process.env };
  if (Object.keys(selected).some((name) => DEVIN_AUTH_ENV_KEYS.has(name))) {
    // The ACP spawner overlays this environment on the base again, so use empty overrides.
    for (const name of Object.keys(env)) {
      if (DEVIN_AUTH_ENV_KEYS.has(name.toUpperCase())) env[name] = "";
    }
  }
  return Object.assign(env, selected);
}

export function buildDevinCliEnvironment(
  baseEnv: NodeJS.ProcessEnv,
  overrides?: NodeJS.ProcessEnv,
) {
  const apiKey = getDevinApiKeyEnv(baseEnv);
  const apiServerUrl = getDevinApiServerUrlEnv(baseEnv);
  return buildProviderChildEnvironment({
    provider: "devin",
    baseEnv,
    overrides: {
      ...(apiKey ? { WINDSURF_API_KEY: apiKey } : {}),
      ...(apiServerUrl ? { WINDSURF_API_SERVER_URL: apiServerUrl } : {}),
      ...overrides,
    },
  });
}

function parseDevinTomlString(rawValue: string): string | undefined {
  const value = rawValue.trim();
  if (value.startsWith('"')) {
    const end = value.lastIndexOf('"');
    if (end <= 0) return undefined;
    try {
      const parsed: unknown = JSON.parse(value.slice(0, end + 1));
      return typeof parsed === "string" && parsed.trim() ? parsed.trim() : undefined;
    } catch {
      return undefined;
    }
  }
  if (value.startsWith("'")) {
    const end = value.lastIndexOf("'");
    if (end <= 0) return undefined;
    const parsed = value.slice(1, end).trim();
    return parsed || undefined;
  }
  const parsed = value.split("#", 1)[0]?.trim();
  return parsed || undefined;
}

/** Parse only the stable credential fields Devin writes to its TOML store. */
export function parseDevinCredentialsToml(raw: string): DevinAcpCredentials | undefined {
  let apiKey: string | undefined;
  let apiServerUrl: string | undefined;

  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^(windsurf_api_key|api_server_url)\s*=\s*(.+)$/u);
    if (!match) continue;
    const value = parseDevinTomlString(match[2] ?? "");
    if (!value) continue;
    if (match[1] === "windsurf_api_key") apiKey = value;
    else apiServerUrl = value;
  }

  if (!apiKey && !apiServerUrl) return undefined;
  return {
    ...(apiKey ? { apiKey } : {}),
    ...(apiServerUrl ? { apiServerUrl } : {}),
  };
}

export function resolveDevinCredentialsPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim();
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) return nodePath.join(appData, "devin", "credentials.toml");
  }
  if (!home) return undefined;
  const dataHome = env.XDG_DATA_HOME?.trim() || nodePath.join(home, ".local", "share");
  return nodePath.join(dataHome, "devin", "credentials.toml");
}

export async function readDevinStoredCredentials(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<DevinAcpCredentials | undefined> {
  const credentialsPath = resolveDevinCredentialsPath(env, platform);
  if (!credentialsPath) return undefined;
  const raw = await readFile(credentialsPath, "utf8").catch(() => undefined);
  return raw === undefined ? undefined : parseDevinCredentialsToml(raw);
}

export type DevinApiServerUrlRejection =
  | "malformed"
  | "unsupported_scheme"
  | "credentials_in_url"
  | "insecure_non_loopback";

export type DevinApiServerUrlValidation =
  | { readonly kind: "unset" }
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "rejected"; readonly reason: DevinApiServerUrlRejection };

/**
 * Validate a configured/stored Devin API server URL before any credential is
 * attached to auth metadata. Only HTTPS is allowed, except explicit HTTP on the
 * local loopback; URLs that are malformed, embed credentials, use an unsafe
 * scheme, or point insecure HTTP at a non-loopback host are rejected.
 */
export function validateDevinApiServerUrl(raw: string | undefined): DevinApiServerUrlValidation {
  const candidate = raw?.trim();
  if (!candidate) {
    return { kind: "unset" };
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch (error) {
    // A malformed URL is a typed rejection, not a swallowed failure: it surfaces
    // as a sanitized auth error so credentials are never attached to a bad endpoint.
    if (error instanceof TypeError) {
      return { kind: "rejected", reason: "malformed" };
    }
    throw error;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { kind: "rejected", reason: "unsupported_scheme" };
  }
  if (parsed.username || parsed.password) {
    return { kind: "rejected", reason: "credentials_in_url" };
  }
  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
    return { kind: "rejected", reason: "insecure_non_loopback" };
  }
  parsed.hash = "";
  parsed.search = "";
  return { kind: "url", url: parsed.toString().replace(/\/+$/u, "") };
}

const DEVIN_API_SERVER_URL_REJECTED_MESSAGE =
  "Rejected the configured Devin API server URL. Only HTTPS is allowed, except explicit HTTP on the local loopback, and the URL must not embed credentials. Check WINDSURF_API_SERVER_URL / DEVIN_API_SERVER_URL or the URL stored by `devin auth login`, then retry.";

export const buildDevinAcpAuthenticateMeta = (
  input: {
    readonly credentials?: DevinAcpCredentials;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
): Effect.Effect<DevinAcpAuthenticateMeta, AcpErrors.AcpError> =>
  Effect.gen(function* () {
    const env = input.env ?? process.env;
    const apiKey = getDevinApiKeyEnv(env) ?? input.credentials?.apiKey;
    const apiServerUrl = getDevinApiServerUrlEnv(env) ?? input.credentials?.apiServerUrl;
    const urlValidation = validateDevinApiServerUrl(apiServerUrl);
    if (urlValidation.kind === "rejected") {
      return yield* new AcpErrors.AcpRequestError({
        code: -32602,
        errorMessage: DEVIN_API_SERVER_URL_REJECTED_MESSAGE,
        data: { reason: "invalid_api_server_url", urlReason: urlValidation.reason },
      });
    }
    return {
      headless: true,
      ...(apiKey ? { api_key: apiKey } : {}),
      ...(urlValidation.kind === "url" ? { api_server_url: urlValidation.url } : {}),
    };
  });

export function runDevinAcpCompactionCommand(
  runtime: Pick<AcpSessionRuntimeShape, "getAvailableCommands" | "prompt">,
): Effect.Effect<Acp.PromptResponse, AcpErrors.AcpError> {
  return Effect.gen(function* () {
    const commands = yield* runtime.getAvailableCommands;
    const compactAvailable = commands.some(
      (command) => command.name.trim().toLowerCase() === DEVIN_COMPACT_COMMAND_NAME,
    );

    // Devin advertises its slash commands over ACP. Reject a definitive
    // non-support signal, but keep the direct prompt path when the list is
    // empty so older builds keep working.
    if (commands.length > 0 && !compactAvailable) {
      return yield* new AcpErrors.AcpRequestError({
        code: -32601,
        errorMessage:
          "This Devin CLI does not advertise the /compact command. Update Devin and restart the session.",
      });
    }

    return yield* runtime.prompt({
      prompt: [{ type: "text", text: DEVIN_COMPACT_PROMPT }],
      _meta: { mode: "agent" },
    });
  });
}

export function buildDevinAcpSpawnInput(
  devinSettings: DevinAcpRuntimeSettings | null | undefined,
  cwd: string,
  runtimeMode: RuntimeMode,
  childEnvironment?: NodeJS.ProcessEnv,
): AcpSpawnInput {
  // Devin's permission prompts surface through ACP request_permission events;
  // the session itself needs no permission-mode flag to keep that flow intact.
  void runtimeMode;
  const args = ["acp"];
  const isCloud = devinSettings?.execution === "cloud";
  const model = devinSettings?.model?.trim();
  // `--model` is documented as ignored under `--cloud`; cloud model selection,
  // when the cloud session advertises it, happens live through config options.
  // Defensive re-validation: direct callers that bypass
  // validateDevinAcpSpawnConfig must not inject CLI flags or control
  // characters through these option values either.
  if (model && !isCloud && validateDevinCliArgValue(model, "Devin model") === undefined) {
    args.push("--model", model);
  }
  if (isCloud) {
    args.push("--cloud");
  }
  const processModel = devinSettings?.processModel;
  if (processModel) {
    args.push("--process-model", processModel);
  }
  const agentType = devinSettings?.agentType;
  if (agentType && agentType !== "default") {
    args.push("--agent-type", agentType);
  }
  for (const fallback of devinSettings?.refusalFallback ?? []) {
    const trimmed = fallback.trim();
    if (
      trimmed &&
      validateDevinCliArgValue(trimmed, "Devin refusal fallback model") === undefined
    ) {
      args.push("--refusal-fallback", trimmed);
    }
  }

  // Use the CLI's canonical environment names when the profile supplies aliases.
  const baseEnv = childEnvironment ?? resolveDevinAcpEnvironment(devinSettings?.environment);
  const overrides: NodeJS.ProcessEnv = {
    // `devin acp` accepts neither `--sandbox` nor `--verbosity`; the CLI reads
    // both from the environment.
    ...(devinSettings?.sandbox !== undefined
      ? { DEVIN_SANDBOX: devinSettings.sandbox ? "true" : "false" }
      : {}),
    ...(devinSettings?.verbosity !== undefined
      ? { DEVIN_VERBOSITY: DEVIN_VERBOSITY_LEVELS[devinSettings.verbosity] ?? "1" }
      : {}),
  };

  return {
    command: resolveDevinBinaryPath(devinSettings?.binaryPath, { env: baseEnv }),
    args,
    cwd,
    env: buildDevinCliEnvironment(baseEnv, overrides),
  };
}

function availableAuthMethodIds(initializeResult: Acp.InitializeResponse): ReadonlySet<string> {
  return new Set(
    (initializeResult.authMethods ?? [])
      .map((method) => method.id.trim())
      .filter((methodId) => methodId.length > 0),
  );
}

function describeAuthMethodIds(authMethodIds: ReadonlySet<string>): string {
  return authMethodIds.size > 0 ? [...authMethodIds].join(", ") : "none";
}

export const resolveDevinAcpAuthMethodId = (
  initializeResult: Acp.InitializeResponse,
  input: DevinAcpAuthInput = {},
): Effect.Effect<string, AcpErrors.AcpError> =>
  Effect.gen(function* () {
    const authMethodIds = availableAuthMethodIds(initializeResult);
    const hasApiKey = (input.apiKey?.trim() || getDevinApiKeyEnv(input.env)) !== undefined;
    if (hasApiKey) {
      const apiKeyMethod = [...authMethodIds].find((methodId) =>
        DEVIN_API_KEY_AUTH_METHOD_IDS.has(methodId),
      );
      if (apiKeyMethod) {
        return apiKeyMethod;
      }
      // Devin 3000.3.x advertises only `devin-browser` even when the ACP host
      // supplies a valid API key. The CLI still accepts the canonical
      // `windsurf-api-key` method with `_meta.api_key`, so keep auth headless.
      if (authMethodIds.has("devin-browser")) {
        return DEVIN_PRIMARY_API_KEY_AUTH_METHOD_ID;
      }
    }
    if (authMethodIds.has(DEVIN_CACHED_TOKEN_AUTH_METHOD_ID)) {
      return DEVIN_CACHED_TOKEN_AUTH_METHOD_ID;
    }
    // Devin also accepts `devin auth login` stored credentials. Prefer any
    // advertised non-interactive method before giving up.
    const nonInteractive = [...authMethodIds].find(
      (methodId) => !DEVIN_INTERACTIVE_AUTH_METHOD_IDS.has(methodId),
    );
    if (nonInteractive) {
      return nonInteractive;
    }
    const advertised = describeAuthMethodIds(authMethodIds);
    if (!hasApiKey && authMethodIds.size > 0) {
      return yield* new AcpErrors.AcpRequestError({
        code: -32602,
        errorMessage: `Devin ACP advertised only interactive auth (${advertised}). Synara will not open a browser during a message send. Set WINDSURF_API_KEY or log in with Devin CLI so its saved API key is available, then retry.`,
        data: { authMethods: [...authMethodIds], reason: "credentials_missing" },
      });
    }
    return yield* new AcpErrors.AcpRequestError({
      code: -32602,
      errorMessage: `Devin ACP advertised no supported headless authentication method (advertised: ${advertised}). Synara supports API-key and cached-token auth; update Devin and retry.`,
      data: { authMethods: [...authMethodIds], reason: "compatibility_mismatch" },
    });
  });

export const makeDevinAcpRuntime = (
  input: DevinAcpRuntimeInput,
): Effect.Effect<AcpSessionRuntimeShape, AcpErrors.AcpError, Scope.Scope> =>
  Effect.gen(function* () {
    const providerEnvironment = resolveDevinAcpEnvironment(input.devinSettings?.environment);
    const storedCredentials = yield* Effect.tryPromise(() =>
      readDevinStoredCredentials(providerEnvironment),
    ).pipe(Effect.orElseSucceed(() => undefined));
    const authenticateMeta = yield* buildDevinAcpAuthenticateMeta({
      env: providerEnvironment,
      ...(storedCredentials ? { credentials: storedCredentials } : {}),
    });
    const apiKey = authenticateMeta.api_key;
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...input,
        spawn: buildDevinAcpSpawnInput(
          input.devinSettings,
          input.cwd,
          input.runtimeMode,
          providerEnvironment,
        ),
        // Devin may advertise only browser login even when its native login is active.
        // An unauthed setup can succeed with an empty model selector and fail on prompt.
        authPolicy: "on-demand",
        resolveAuthMethodId: (initializeResult) =>
          resolveDevinAcpAuthMethodId(initializeResult, {
            env: providerEnvironment,
            ...(apiKey ? { apiKey } : {}),
          }),
        authSetupHeuristic: (initializeResult, session) => {
          if (!apiKey || !initializeResult.authMethods?.length) return false;
          const model = findSessionConfigOption(
            session.configOptions,
            extractModelConfigId(session) ?? "",
          );
          return model?.type === "select" && collectSessionConfigOptionValues(model).length === 0;
        },
        authenticateMeta,
        normalizeIncomingMessage: normalizeDevinAcpMessage,
      }).pipe(
        Layer.provide(
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
        ),
      ),
    );
    return ServiceMap.getUnsafe(acpContext, AcpSessionRuntime);
  });

// Devin 3000.15.x advertises mid-turn prompt support in the initialize
// capabilities metadata. When present, a `session/prompt` sent while a turn is
// active is accepted and steers the ongoing turn instead of failing.
export function devinSupportsMidTurnPrompts(initialize: Acp.InitializeResponse): boolean {
  const meta = initialize.agentCapabilities?._meta;
  return typeof meta === "object" && meta !== null && meta["cognition.ai/midTurnPrompts"] === true;
}

// ── Skills discovery ───────────────────────────────────────────────
//
// `devin skills list --json` (CLI 3000.15.x) prints one JSON array of entries:
// {
//   "name": "interfaces:afk",                  // possibly plugin-namespaced
//   "description": "...",                      // "" when the frontmatter is broken
//   "triggers": ["user", "model"],             // either or both
//   "provider": "Devin" | "Claude" | "Codex" | "Builtin",
//   "base_dir": "/home/user/.agents/skills/afk",  // "" for embedded builtins
//   "display_name": "afk",                     // unqualified name
//   "warnings": [],
//   "errors": []
// }
// The inventory is cwd-sensitive (project skill folders join the user-level
// ones), so cwd is part of the cache key and the spawned command.

export const DEVIN_SKILLS_DISCOVERY_TIMEOUT_MS = 15_000;
export const DEVIN_SKILLS_DISCOVERY_CACHE_MS = 5 * 60_000;
const DEVIN_SKILLS_DISCOVERY_CACHE_MAX_ENTRIES = 16;

/**
 * One skill entry reported by `devin skills list --json`, normalized to its
 * documented types. Every field is untrusted CLI output: entries without a
 * usable name are dropped by the parser, and absent or wrongly-typed optional
 * fields come out undefined.
 */
export interface DevinCliSkillEntry {
  readonly name: string;
  readonly description?: string;
  readonly triggers?: ReadonlyArray<string>;
  readonly provider?: string;
  readonly baseDir?: string;
  readonly displayName?: string;
}

/**
 * Skills discovery outcome, shaped for `ProviderListSkillsResult`. Mirrors the
 * model-discovery fallback philosophy: discovery never fails — CLI, spawn,
 * parse and timeout problems land in `error` with an empty skill list, and
 * error results are never cached so the next request retries the CLI.
 */
export interface DevinSkillsDiscoveryResult {
  readonly skills: ProviderListSkillsResult["skills"];
  readonly source: string;
  readonly cached: boolean;
  readonly error?: string;
}

export interface DiscoverDevinSkillsOptions {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  /** Skills are cwd-sensitive: project skill folders only appear under the workspace cwd. */
  readonly cwd?: string;
  readonly instanceId?: string;
  readonly environment?: Readonly<Record<string, string>>;
  readonly forceReload?: boolean;
}

function readDevinSkillString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseDevinCliSkillEntry(value: unknown): DevinCliSkillEntry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const name = readDevinSkillString(record.name);
  if (name === undefined) return undefined;
  const description = readDevinSkillString(record.description);
  const provider = readDevinSkillString(record.provider);
  const baseDir = readDevinSkillString(record.base_dir);
  const displayName = readDevinSkillString(record.display_name);
  const triggers = Array.isArray(record.triggers)
    ? record.triggers.flatMap((trigger) => {
        const normalized = readDevinSkillString(trigger);
        return normalized === undefined ? [] : [normalized];
      })
    : undefined;
  return {
    name,
    ...(description === undefined ? {} : { description }),
    ...(triggers === undefined ? {} : { triggers }),
    ...(provider === undefined ? {} : { provider }),
    ...(baseDir === undefined ? {} : { baseDir }),
    ...(displayName === undefined ? {} : { displayName }),
  };
}

/**
 * Parse `devin skills list --json` output. Returns null when stdout is not a
 * JSON array (older CLIs without `--json`, plaintext fallback output, or pure
 * diagnostic noise); a parsed array otherwise — empty arrays are a valid
 * "no skills installed" result, not an error. Tolerates CLI log lines around
 * the JSON payload the same way model discovery does.
 */
export function parseDevinCliSkillsList(stdout: string): DevinCliSkillEntry[] | null {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return null;
  }

  const candidates = new Set<string>([trimmed]);
  const firstObject = trimmed.search(/[[{]/u);
  const lastObject = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
  if (firstObject >= 0 && lastObject > firstObject) {
    candidates.add(trimmed.slice(firstObject, lastObject + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate.replace(/^\uFEFF/u, ""));
      if (!Array.isArray(parsed)) {
        continue;
      }
      return parsed.flatMap((entry) => {
        const parsedEntry = parseDevinCliSkillEntry(entry);
        return parsedEntry === undefined ? [] : [parsedEntry];
      });
    } catch {
      // Try the next tolerant JSON boundary; CLI diagnostics are ignored.
    }
  }
  return null;
}

/**
 * Map parsed CLI skill entries to contract descriptors, preserving the CLI's
 * precedence order. Entries without a base directory (embedded builtin skills
 * report an empty `base_dir`) are dropped: the contract requires a filesystem
 * path and there is no file to point at — those stay invocable as native
 * slash commands through ACP command discovery.
 */
export function mapDevinSkills(
  entries: ReadonlyArray<DevinCliSkillEntry>,
): ProviderListSkillsResult["skills"] {
  const skills: ProviderSkillDescriptor[] = [];
  for (const entry of entries) {
    const baseDir = entry.baseDir;
    if (baseDir === undefined) continue;
    const scope = entry.provider?.toLowerCase();
    const displayName = entry.displayName;
    skills.push({
      name: entry.name,
      // Skill directories follow the agent-skills standard layout: the entry
      // point document is SKILL.md inside the reported base directory.
      path: nodePath.join(baseDir, "SKILL.md"),
      // The CLI `triggers` list mirrors the skill frontmatter: a skill without
      // the model trigger is user-invocable only, which is exactly the skills
      // catalog's `disable-model-invocation` semantics. CLIs that omit the
      // field predate trigger restrictions, so their skills stay enabled.
      enabled: entry.triggers === undefined || entry.triggers.includes("model"),
      ...(entry.description === undefined ? {} : { description: entry.description }),
      ...(scope === undefined ? {} : { scope }),
      // `display_name` is the unqualified skill name; only namespaced (plugin)
      // skills carry extra information in it.
      ...(displayName !== undefined && displayName !== entry.name
        ? { interface: { displayName } }
        : {}),
    });
  }
  return skills;
}

function devinSkillsDiscoveryCacheKey(input: {
  readonly binaryPath: string;
  readonly cwd?: string;
  readonly instanceId?: string;
  readonly environment?: Readonly<Record<string, string>>;
}): string {
  // Keyed identically to the adapter's command/model discovery caches:
  // environment values are FNV-1a hashed so secrets never sit in cache keys.
  const environment = input.environment
    ? Object.entries(input.environment)
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([name, value]) => {
          let hash = 0x811c9dc5;
          for (let index = 0; index < value.length; index += 1) {
            hash ^= value.charCodeAt(index);
            hash = Math.imul(hash, 0x01000193);
          }
          return [name, (hash >>> 0).toString(36)] as const;
        })
    : null;
  return JSON.stringify([
    input.instanceId ?? null,
    input.binaryPath,
    input.cwd ?? null,
    environment,
  ]);
}

function redactDevinSkillsDiscoveryError(value: unknown): string {
  const message = value instanceof Error ? value.message : String(value);
  return String(redactAcpLogSecrets(message));
}

/**
 * Spawn `devin skills list --json` once and map the output. Never fails the
 * effect: non-zero exits, spawn errors, malformed JSON and timeouts all
 * degrade to an empty list with a redacted `error` message, mirroring the
 * model-discovery fallback philosophy.
 */
export function discoverDevinSkillsUncached(
  binaryPath: string,
  options: DiscoverDevinSkillsOptions,
): Effect.Effect<DevinSkillsDiscoveryResult> {
  return Effect.gen(function* () {
    let discoveryError: string | undefined;
    const cliSkills = yield* Effect.gen(function* () {
      const childEnv = buildDevinCliEnvironment(resolveDevinAcpEnvironment(options.environment));
      const child = yield* options.childProcessSpawner.spawn(
        // `in-process` keeps discovery read-only: no background daemon is
        // started as a side effect of listing skills.
        makeEffectProcessCommand(
          binaryPath,
          ["skills", "list", "--json", "--process-model", "in-process"],
          {
            env: childEnv,
            stdin: "ignore",
            ...(options.cwd ? { cwd: options.cwd } : {}),
          },
        ),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          collectUint8StreamText({ stream: child.stdout, maxBytes: 4 * 1024 * 1024 }),
          collectUint8StreamText({ stream: child.stderr, maxBytes: 8 * 1024 }),
          child.exitCode.pipe(Effect.map(Number)),
        ],
        { concurrency: "unbounded" },
      );
      if (exitCode !== 0) {
        discoveryError = redactDevinSkillsDiscoveryError(
          (stderr.truncated ? "" : stderr.text.trim()) ||
            `Devin skill discovery failed because '${binaryPath} skills list' exited with code ${exitCode}.`,
        );
        return null;
      }
      if (stdout.truncated) {
        discoveryError = "Devin skill discovery output exceeded 4 MiB.";
        return null;
      }
      return parseDevinCliSkillsList(stdout.text);
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          discoveryError = redactDevinSkillsDiscoveryError(error);
          return null;
        }),
      ),
    );

    if (cliSkills === null && discoveryError === undefined) {
      discoveryError = `'${binaryPath} skills list --json' did not return valid JSON skill output.`;
    }

    return {
      skills: cliSkills === null ? [] : mapDevinSkills(cliSkills),
      source: "devin-cli",
      cached: false,
      ...(discoveryError !== undefined ? { error: discoveryError } : {}),
    } satisfies DevinSkillsDiscoveryResult;
  }).pipe(
    Effect.scoped,
    Effect.timeoutOption(DEVIN_SKILLS_DISCOVERY_TIMEOUT_MS),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.succeed({
            skills: [],
            source: "devin-cli",
            cached: false,
            error: `Timed out after ${Math.round(DEVIN_SKILLS_DISCOVERY_TIMEOUT_MS / 1000)}s while discovering Devin skills via CLI.`,
          } satisfies DevinSkillsDiscoveryResult),
        onSome: (result) => Effect.succeed(result),
      }),
    ),
  );
}

export const makeCachedDevinSkillDiscovery = (discover = discoverDevinSkillsUncached) =>
  Effect.gen(function* () {
    const cache = yield* makeKeyedSingleFlightCache<
      DevinSkillsDiscoveryResult,
      DevinSkillsDiscoveryResult
    >({
      maxEntries: DEVIN_SKILLS_DISCOVERY_CACHE_MAX_ENTRIES,
      ttlMs: DEVIN_SKILLS_DISCOVERY_CACHE_MS,
    });
    const probeSlots = yield* Semaphore.make(3);
    return (binaryPath: string, options: DiscoverDevinSkillsOptions) =>
      Effect.gen(function* () {
        const resolvedBinaryPath = resolveDevinBinaryPath(binaryPath, {
          env: resolveDevinAcpEnvironment(options.environment),
        });
        const key = devinSkillsDiscoveryCacheKey({ ...options, binaryPath: resolvedBinaryPath });
        if (options.forceReload === true) yield* cache.invalidate(key);

        let startedProbe = false;
        const probe = probeSlots.withPermits(1)(
          Effect.gen(function* () {
            startedProbe = true;
            const result = yield* discover(resolvedBinaryPath, options);
            return result.error === undefined ? result : yield* Effect.fail(result);
          }),
        );
        return yield* cache.get(key, probe).pipe(
          Effect.map((result) => (startedProbe ? result : { ...result, cached: true })),
          Effect.catch(Effect.succeed),
        );
      });
  });
