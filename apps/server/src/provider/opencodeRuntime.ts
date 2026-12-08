// FILE: opencodeRuntime.ts
// Purpose: Starts OpenCode-compatible local servers and adapts their SDK/CLI data.
// Layer: Provider runtime utility
// Exports: OpenCodeRuntime, OpenCodeRuntimeLive, model/auth parsers, SDK helpers

import { createHash } from "node:crypto";
import { resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";

import type {
  ChatAttachment,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  RuntimeMode,
} from "@synara/contracts";
import { reasoningValueSemantics } from "@synara/shared/model";
import type {
  ConsoleState,
  Agent,
  FilePartInput,
  OpencodeClient,
  PermissionRuleset,
  ProviderListResponse,
  QuestionAnswer,
  QuestionRequest,
} from "@opencode-ai/sdk/v2";
import {
  Cause,
  Clock,
  Data,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate as P,
  Ref,
  Result,
  ServiceMap,
  Scope,
  Stream,
} from "effect";
import * as Semaphore from "effect/Semaphore";
import { ChildProcessSpawner } from "effect/unstable/process";
import {
  makeEffectProcessCommand,
  spawnProviderProcess,
} from "../platform/effectProcessRuntime.ts";

import { NetService, type NetServiceShape } from "@synara/shared/Net";
import { expandHomePath } from "@synara/shared/synaraHome";
import { buildOpenCodeServerProcessEnv as buildOpenCodeServerLaunchEnv } from "./providerBinaryResolution.ts";
import { buildProviderProcessEnv } from "./providerProcessEnv.ts";
import { readOpenCodeAuthFileUtf8 } from "./openCodeAuthPaths.ts";
import {
  teardownEffectProcessTree,
  prepareProviderProcessTeardown,
  type ProviderProcessTeardownPreparationOptions,
} from "./supervisedProcessTeardown.ts";
import { isWindowsShellCommandMissingResult } from "../shell-command-detection.ts";
import {
  inferOpenCodeDefaultReasoningEffort,
  parseOpenCodeReasoningOptions,
  readOpenCodeEffortSetting,
} from "./openCodeReasoningOptions.ts";
import { detectOpenCodeProtocol } from "./openCodeProtocol.ts";
import { isOpenCodeV2Client, withOpenCodeV2Client } from "./openCodeV2Client.ts";

const DEFAULT_OPENCODE_SERVER_TIMEOUT_MS = 20_000;
const DEFAULT_HOSTNAME = "127.0.0.1";
export const OPENCODE_LOCAL_SERVER_IDLE_TTL_MS = 5 * 60_000;
const OPENCODE_STARTUP_OUTPUT_MAX_CHARS = 4_000;
const REDACTED_STARTUP_SECRET = "[redacted]";
const STARTUP_OUTPUT_AUTHORIZATION_PATTERN =
  /(["']?)(authorization)\1(\s*[:=]\s*)(["']?)(bearer\s+)?[^"'\s,;}]+\4/gi;
const STARTUP_OUTPUT_SECRET_ASSIGNMENT_PATTERN =
  /(["']?)([A-Za-z0-9_-]*(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|bearer[_-]?token|token|secret|password)[A-Za-z0-9_-]*)\1(\s*[:=]\s*)(["']?)[^"'\s,;}]+\4/gi;

export interface OpenCodeCompatibleCliSpec {
  readonly defaultBinaryPath: string;
  readonly displayName: string;
  readonly serverReadyPrefix: string;
  readonly configContentEnvVar: string;
  readonly dataDirectoryName: string;
  readonly serverAuthUsername: string;
}

export const OPENCODE_CLI_SPEC: OpenCodeCompatibleCliSpec = {
  defaultBinaryPath: "opencode",
  displayName: "OpenCode",
  // Accept both the newer CLI handler's marker and the legacy prefixed marker.
  serverReadyPrefix: "server listening",
  configContentEnvVar: "OPENCODE_CONFIG_CONTENT",
  dataDirectoryName: "opencode",
  serverAuthUsername: "opencode",
};

export const KILO_CLI_SPEC: OpenCodeCompatibleCliSpec = {
  defaultBinaryPath: "kilo",
  displayName: "Kilo",
  serverReadyPrefix: "kilo server listening",
  configContentEnvVar: "KILO_CONFIG_CONTENT",
  dataDirectoryName: "kilo",
  serverAuthUsername: "kilo",
};

export interface OpenCodeServerProcess {
  readonly url: string;
  readonly exitCode: Effect.Effect<number, never>;
  /** Password assigned to a managed OpenCode server, when HTTP auth is enabled. */
  readonly serverPassword?: string;
  /**
   * After teardown: whether the descendant snapshot completed while the root
   * was still running. Absent or false means reparented descendants may have
   * escaped the snapshot.
   */
  readonly teardownCapturedBeforeRootExit?: () => boolean;
}

/**
 * Lifecycle of the pool entry behind a managed connection.
 * - `stopped`: the scope closed and the whole process tree, captured while the
 *   server root still ran, was proven to exit.
 * - `root-stopped`: the scope closed and the server root, with every
 *   descendant the snapshot found, exited. The root had exited before the
 *   snapshot, so descendants reparented earlier (a long tool command, an MCP
 *   server) may survive. Native sessions inside the server are gone.
 * - `stop-unproven`: the entry was retired without exit proof.
 */
export type OpenCodePoolEntryState = "serving" | "stopped" | "root-stopped" | "stop-unproven";

export interface OpenCodeServerConnection {
  readonly url: string;
  readonly exitCode: Effect.Effect<number, never> | null;
  readonly external: boolean;
  /** Password assigned to a managed OpenCode server, when HTTP auth is enabled. */
  readonly serverPassword?: string;
  /** Managed servers only. Reads the pool entry's state without waiting. */
  readonly poolEntryState?: Effect.Effect<OpenCodePoolEntryState>;
}

interface PooledOpenCodeServer {
  readonly key: string;
  readonly server: OpenCodeServerProcess;
  readonly scope: Scope.Closeable;
  readonly closeOnRelease: boolean;
  refCount: number;
  state: OpenCodePoolEntryState;
  teardownFailure: Cause.Cause<never> | null;
  idleCloseFiber: Fiber.Fiber<void, never> | null;
  exitWatchFiber: Fiber.Fiber<void, never> | null;
}

const OPENCODE_RUNTIME_ERROR_TAG = "OpenCodeRuntimeError";
export class OpenCodeRuntimeError extends Data.TaggedError(OPENCODE_RUNTIME_ERROR_TAG)<{
  readonly operation: string;
  readonly cause?: unknown;
  readonly detail: string;
}> {
  static readonly is = (u: unknown): u is OpenCodeRuntimeError =>
    P.isTagged(u, OPENCODE_RUNTIME_ERROR_TAG);
}

export function openCodeRuntimeErrorDetail(cause: unknown): string {
  if (OpenCodeRuntimeError.is(cause)) return cause.detail;
  if (cause instanceof Error) {
    const message = typeof cause.message === "string" ? cause.message.trim() : "";
    if (message) return message;
    const tag = (cause as { _tag?: unknown })._tag;
    const name = typeof tag === "string" && tag ? tag : cause.name;
    if (name === "TimeoutError" || name === "TimeoutException") {
      return "the provider did not respond before the request timed out";
    }
    if (!("response" in cause || "error" in cause || "data" in cause || "body" in cause)) {
      return name && name !== "Error"
        ? name
        : "the provider request failed without an error message";
    }
  }
  if (cause && typeof cause === "object") {
    const anyCause = cause as Record<string, unknown>;
    const status = (anyCause.response as { status?: number } | undefined)?.status;
    const body = anyCause.error ?? anyCause.data ?? anyCause.body;
    try {
      return `status=${status ?? "?"} body=${JSON.stringify(body ?? cause)}`;
    } catch {
      // ignore stringify failure
    }
  }
  return String(cause);
}

function missingCliHint(cliSpec: OpenCodeCompatibleCliSpec, detail: string): string {
  return /ENOENT|EACCES/i.test(detail)
    ? ` The ${cliSpec.displayName} CLI was not found or was not executable on PATH or in the standard install locations; install it (https://opencode.ai) or set an explicit binary path in provider settings.`
    : "";
}

export const runOpenCodeSdk = <A>(
  operation: string,
  fn: (signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, OpenCodeRuntimeError> =>
  Effect.tryPromise({
    try: fn,
    catch: (cause) =>
      new OpenCodeRuntimeError({ operation, detail: openCodeRuntimeErrorDetail(cause), cause }),
  }).pipe(Effect.withSpan(`opencode.${operation}`));

export interface OpenCodeCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

export interface OpenCodeInventory {
  readonly providerList: ProviderListResponse & { readonly modelCatalogUnsettled?: true };
  readonly agents: ReadonlyArray<Agent>;
  readonly consoleState: ConsoleState | null;
}

export interface ParsedOpenCodeModelSlug {
  readonly providerID: string;
  readonly modelID: string;
}

export interface OpenCodeCliModelDescriptor {
  readonly slug: string;
  readonly providerID: string;
  readonly modelID: string;
  readonly name: string;
  readonly variants: ReadonlyArray<string>;
  readonly supportedReasoningEfforts: ReadonlyArray<{
    readonly value: string;
    readonly label?: string;
    readonly description?: string;
    readonly kind?: "level" | "mode" | "preset";
    readonly rank?: number;
    readonly effort?: string;
  }>;
  readonly defaultReasoningEffort?: string;
  readonly contextWindowOptions?: ReadonlyArray<{
    readonly value: string;
    readonly label: string;
    readonly isDefault?: true;
  }>;
  readonly defaultContextWindow?: string;
}

export interface OpenCodePathInfo {
  readonly home: string;
  readonly state: string;
  readonly config: string;
  readonly worktree: string;
  readonly directory: string;
}

export interface OpenCodeRuntimeShape {
  readonly startOpenCodeServerProcess: (input: {
    readonly binaryPath: string;
    readonly cliSpec?: OpenCodeCompatibleCliSpec;
    readonly cwd?: string;
    readonly port?: number;
    readonly hostname?: string;
    readonly timeoutMs?: number;
    readonly experimentalWebSockets?: boolean;
    readonly environment?: Readonly<Record<string, string>>;
    readonly instanceId?: string;
    readonly homeDir?: string;
    readonly isolationRootDir?: string;
  }) => Effect.Effect<OpenCodeServerProcess, OpenCodeRuntimeError, Scope.Scope>;
  readonly connectToOpenCodeServer: (input: {
    readonly binaryPath: string;
    readonly cliSpec?: OpenCodeCompatibleCliSpec;
    readonly cwd?: string;
    readonly serverUrl?: string | null;
    readonly port?: number;
    readonly hostname?: string;
    readonly timeoutMs?: number;
    readonly experimentalWebSockets?: boolean;
    readonly environment?: Readonly<Record<string, string>>;
    readonly instanceId?: string;
    readonly homeDir?: string;
    readonly isolationRootDir?: string;
    /**
     * Makes a managed server private to one owner and closes it immediately
     * when that owner's scope ends. Required before installing per-thread MCP
     * credentials into process-scoped configuration.
     */
    readonly poolIsolationKey?: string;
  }) => Effect.Effect<OpenCodeServerConnection, OpenCodeRuntimeError, Scope.Scope>;
  readonly runOpenCodeCommand: (input: {
    readonly binaryPath: string;
    readonly cliSpec?: OpenCodeCompatibleCliSpec;
    readonly args: ReadonlyArray<string>;
    readonly cwd?: string;
    readonly environment?: Readonly<Record<string, string>>;
    readonly instanceId?: string;
    readonly homeDir?: string;
    readonly isolationRootDir?: string;
  }) => Effect.Effect<OpenCodeCommandResult, OpenCodeRuntimeError>;
  readonly createOpenCodeSdkClient: (input: {
    readonly baseUrl: string;
    readonly directory: string;
    readonly external?: boolean;
    readonly cliSpec?: OpenCodeCompatibleCliSpec;
    readonly serverPassword?: string;
  }) => OpencodeClient;
  readonly loadOpenCodeInventory: (
    client: OpencodeClient,
  ) => Effect.Effect<OpenCodeInventory, OpenCodeRuntimeError>;
  readonly listOpenCodeCliModels: (input: {
    readonly binaryPath: string;
    readonly cliSpec?: OpenCodeCompatibleCliSpec;
    readonly cwd?: string;
    readonly environment?: Readonly<Record<string, string>>;
    readonly instanceId?: string;
    readonly homeDir?: string;
    readonly isolationRootDir?: string;
  }) => Effect.Effect<ReadonlyArray<OpenCodeCliModelDescriptor>, OpenCodeRuntimeError>;
  readonly loadOpenCodeCredentialProviderIDs: (
    client: OpencodeClient,
    providerList: ProviderListResponse,
    cliSpec?: OpenCodeCompatibleCliSpec,
  ) => Effect.Effect<ReadonlyArray<string>, never>;
}

function parseServerUrlFromOutput(output: string, readyPrefix: string): string | null {
  for (const line of output.split("\n")) {
    const isReadyLine =
      line.startsWith(readyPrefix) ||
      (readyPrefix === OPENCODE_CLI_SPEC.serverReadyPrefix &&
        line.startsWith("opencode server listening"));
    if (!isReadyLine) {
      continue;
    }
    const match = line.match(/on\s+(https?:\/\/[^\s]+)/);
    return match?.[1] ?? null;
  }
  return null;
}

function formatCommandPart(value: string): string {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(value) ? value : JSON.stringify(value);
}

// Startup output is user-visible on failures, so keep diagnostics while masking likely secrets.
function redactStartupOutput(value: string): string {
  return value
    .replace(
      STARTUP_OUTPUT_AUTHORIZATION_PATTERN,
      (_match, keyQuote, key, separator, valueQuote, scheme = "") =>
        `${keyQuote}${key}${keyQuote}${separator}${valueQuote}${scheme}${REDACTED_STARTUP_SECRET}${valueQuote}`,
    )
    .replace(
      STARTUP_OUTPUT_SECRET_ASSIGNMENT_PATTERN,
      (_match, keyQuote, key, separator, valueQuote) =>
        `${keyQuote}${key}${keyQuote}${separator}${valueQuote}${REDACTED_STARTUP_SECRET}${valueQuote}`,
    );
}

function truncateStartupOutput(value: string): string | null {
  const trimmed = redactStartupOutput(value).trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length <= OPENCODE_STARTUP_OUTPUT_MAX_CHARS) {
    return trimmed;
  }
  const remainingChars = trimmed.length - OPENCODE_STARTUP_OUTPUT_MAX_CHARS;
  return `${trimmed.slice(0, OPENCODE_STARTUP_OUTPUT_MAX_CHARS)}\n\n[truncated ${remainingChars} chars]`;
}

function formatOpenCodeServerStartupDetail(input: {
  readonly displayName: string;
  readonly summary: string;
  readonly binaryPath: string;
  readonly args: ReadonlyArray<string>;
  readonly readyPrefix: string;
  readonly stdout: string;
  readonly stderr: string;
}): string {
  const stdout = truncateStartupOutput(input.stdout);
  const stderr = truncateStartupOutput(input.stderr);
  const command = [input.binaryPath, ...input.args].map(formatCommandPart).join(" ");

  return [
    input.summary,
    `command: ${command}`,
    `${input.displayName} ready prefix: ${JSON.stringify(input.readyPrefix)}`,
    stdout ? `stdout:\n${stdout}` : "stdout: <empty>",
    stderr ? `stderr:\n${stderr}` : "stderr: <empty>",
  ].join("\n\n");
}

function pooledOpenCodeServerKey(input: {
  readonly binaryPath: string;
  readonly cwd?: string;
  readonly port?: number;
  readonly hostname?: string;
  readonly experimentalWebSockets?: boolean;
  readonly poolIsolationKey?: string;
  readonly environment?: Readonly<Record<string, string>>;
  readonly instanceId?: string;
  readonly homeDir?: string;
  readonly isolationRootDir?: string;
}): string {
  return JSON.stringify({
    binaryPath: input.binaryPath,
    cwd: input.cwd ?? null,
    hostname: input.hostname ?? DEFAULT_HOSTNAME,
    port: input.port ?? null,
    experimentalWebSockets: input.experimentalWebSockets === true,
    poolIsolationKey: input.poolIsolationKey ?? null,
    instanceId: input.instanceId ?? null,
    homeDir: input.homeDir ?? null,
    isolationRootDir: input.isolationRootDir ?? null,
    environment: environmentFingerprint(input.environment),
  });
}

function environmentFingerprint(
  environment: Readonly<Record<string, string>> | undefined,
): Record<string, string> | null {
  if (environment === undefined) {
    return null;
  }
  return Object.fromEntries(
    Object.entries(environment)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => [name, hashCacheComponent(value)]),
  );
}

function hashCacheComponent(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function parseOpenCodeModelSlug(
  slug: string | null | undefined,
): ParsedOpenCodeModelSlug | null {
  if (typeof slug !== "string") {
    return null;
  }

  const trimmed = slug.trim();
  const separator = trimmed.indexOf("/");
  if (separator <= 0 || separator === trimmed.length - 1) {
    return null;
  }

  return {
    providerID: trimmed.slice(0, separator),
    modelID: trimmed.slice(separator + 1),
  };
}

function trimToNull(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function fallbackOpenCodeModelName(slug: string, parsedSlug: ParsedOpenCodeModelSlug): string {
  return trimToNull(parsedSlug.modelID) ?? slug;
}

function numberToContextWindowValue(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}m`;
  if (value >= 1_000 && value % 1_000 === 0) return `${value / 1_000}k`;
  return String(value);
}

function contextWindowLabel(value: string): string {
  return value.toUpperCase();
}

function parseOpenCodeContextWindowOptions(object: Record<string, unknown>):
  | {
      readonly contextWindowOptions: ReadonlyArray<{
        readonly value: string;
        readonly label: string;
        readonly isDefault?: true;
      }>;
      readonly defaultContextWindow: string;
    }
  | undefined {
  const limit =
    object.limit && typeof object.limit === "object"
      ? (object.limit as Record<string, unknown>)
      : null;
  const context =
    typeof limit?.context === "number"
      ? numberToContextWindowValue(limit.context)
      : trimToNull(limit?.context);
  if (!context) return undefined;
  return {
    contextWindowOptions: [{ value: context, label: contextWindowLabel(context), isDefault: true }],
    defaultContextWindow: context,
  };
}

function readOpenCodeVariantEffort(
  variantKey: string,
  variantObject: Record<string, unknown>,
): string | null {
  const effort = readOpenCodeEffortSetting(variantObject);
  if (effort) {
    return effort;
  }

  if (
    "thinking" in variantObject ||
    "thinkingConfig" in variantObject ||
    "thinking_config" in variantObject ||
    "reasoning" in variantObject ||
    "reasoningConfig" in variantObject ||
    "reasoning_config" in variantObject ||
    Object.keys(variantObject).length === 0
  ) {
    return trimToNull(variantKey);
  }
  return null;
}

export function parseOpenCodeCredentialProviderIDs(content: string): ReadonlyArray<string> {
  const parsed = JSON.parse(content) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return [];
  }

  return Object.entries(parsed as Record<string, unknown>)
    .flatMap(([providerID, value]) =>
      value && typeof value === "object" && !Array.isArray(value) ? [providerID.trim()] : [],
    )
    .filter((providerID) => providerID.length > 0)
    .toSorted((left, right) => left.localeCompare(right));
}

function readJsonObjectBlock(
  source: string,
  startIndex: number,
): { readonly json: string; readonly nextIndex: number } | null {
  if (source[startIndex] !== "{") {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaping = false;

  for (let index = startIndex; index < source.length; index += 1) {
    const char = source[index];
    if (!char) {
      break;
    }

    if (inString) {
      if (escaping) {
        escaping = false;
        continue;
      }
      if (char === "\\") {
        escaping = true;
        continue;
      }
      if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") {
      depth += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return {
          json: source.slice(startIndex, index + 1),
          nextIndex: index + 1,
        };
      }
    }
  }

  return null;
}

function parseOpenCodeCliModelJson(
  value: unknown,
  slug: string,
  parsedSlug: ParsedOpenCodeModelSlug,
): OpenCodeCliModelDescriptor {
  const object = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const providerID = trimToNull(object.providerID) ?? parsedSlug.providerID;
  const modelID = trimToNull(object.id) ?? parsedSlug.modelID;
  const name = trimToNull(object.name) ?? fallbackOpenCodeModelName(slug, parsedSlug);
  const hasNormalizedVariants =
    object.variants !== null &&
    typeof object.variants === "object" &&
    !Array.isArray(object.variants);
  const variantsObject = hasNormalizedVariants ? (object.variants as Record<string, unknown>) : {};
  const variants = Object.keys(variantsObject)
    .map((variant) => variant.trim())
    .filter((variant) => variant.length > 0)
    .toSorted((left, right) => left.localeCompare(right));
  const rawReasoningOptions =
    object.reasoning_options !== undefined
      ? object.reasoning_options
      : object.reasoningOptions !== undefined
        ? object.reasoningOptions
        : object.options && typeof object.options === "object" && !Array.isArray(object.options)
          ? (object.options as Record<string, unknown>).reasoning_options !== undefined
            ? (object.options as Record<string, unknown>).reasoning_options
            : (object.options as Record<string, unknown>).reasoningOptions
          : undefined;
  const variantReasoningEfforts = Object.entries(variantsObject).flatMap(
    ([variantKey, variant]) => {
      const variantObject =
        variant && typeof variant === "object" && !Array.isArray(variant)
          ? (variant as Record<string, unknown>)
          : null;
      if (!variantObject) {
        return [];
      }

      const reasoningValue = readOpenCodeVariantEffort(variantKey, variantObject);
      if (!reasoningValue) {
        return [];
      }

      const label = trimToNull(variantObject.label) ?? undefined;
      const description = trimToNull(variantObject.description) ?? undefined;
      return [
        {
          value: variantKey,
          effort: reasoningValue,
          ...(label ? { label } : {}),
          ...(description ? { description } : {}),
          ...reasoningValueSemantics(reasoningValue),
        },
      ];
    },
  );
  const supportedReasoningEfforts = hasNormalizedVariants
    ? Array.from(new Map(variantReasoningEfforts.map((effort) => [effort.value, effort])).values())
    : parseOpenCodeReasoningOptions(rawReasoningOptions);
  const rawDefaultReasoningEffort =
    trimToNull(object.defaultReasoningEffort) ??
    trimToNull(object.default_reasoning_effort) ??
    (object.options && typeof object.options === "object" && !Array.isArray(object.options)
      ? (trimToNull((object.options as Record<string, unknown>).reasoningEffort) ??
        trimToNull((object.options as Record<string, unknown>).reasoning_effort) ??
        trimToNull((object.options as Record<string, unknown>).effort))
      : null) ??
    undefined;
  const hasAliasedEffort = supportedReasoningEfforts.some(
    (effort) => effort.effort !== undefined && effort.effort !== effort.value,
  );
  const defaultReasoningEffort =
    rawDefaultReasoningEffort === undefined
      ? hasAliasedEffort
        ? inferOpenCodeDefaultReasoningEffort(providerID, supportedReasoningEfforts)
        : undefined
      : (supportedReasoningEfforts.find(
          (effort) => effort.kind !== "preset" && effort.value === rawDefaultReasoningEffort,
        )?.value ??
        supportedReasoningEfforts.find((effort) => effort.effort === rawDefaultReasoningEffort)
          ?.value ??
        // A preset has no inner effort, but its key is still a valid default.
        supportedReasoningEfforts.find((effort) => effort.value === rawDefaultReasoningEffort)
          ?.value ??
        inferOpenCodeDefaultReasoningEffort(providerID, supportedReasoningEfforts));
  const contextWindowOptions = parseOpenCodeContextWindowOptions(object);

  return {
    slug,
    providerID,
    modelID,
    name,
    variants,
    supportedReasoningEfforts: supportedReasoningEfforts
      .map((effort) => ({
        value: effort.value,
        ...(effort.label ? { label: effort.label } : {}),
        ...(effort.description ? { description: effort.description } : {}),
        ...(effort.kind ? { kind: effort.kind } : {}),
        ...(effort.rank !== undefined ? { rank: effort.rank } : {}),
        // The effort a variant runs at; read back when a saved value predates
        // dispatching the variant key.
        ...(effort.kind === "level" && effort.effort && effort.effort !== effort.value
          ? { apiEffortValue: effort.effort }
          : {}),
      }))
      .toSorted(
        (left, right) =>
          (left.rank ?? Number.MAX_SAFE_INTEGER) - (right.rank ?? Number.MAX_SAFE_INTEGER),
      ),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    ...(contextWindowOptions ?? {}),
  };
}

export function parseOpenCodeCliModelsOutput(
  output: string,
): ReadonlyArray<OpenCodeCliModelDescriptor> {
  const models = new Map<string, OpenCodeCliModelDescriptor>();
  let index = 0;

  while (index < output.length) {
    while (index < output.length && /\s/u.test(output[index]!)) {
      index += 1;
    }
    if (index >= output.length) {
      break;
    }

    const lineEnd = output.indexOf("\n", index);
    const nextLineIndex = lineEnd === -1 ? output.length : lineEnd + 1;
    const candidate = output.slice(index, lineEnd === -1 ? output.length : lineEnd).trim();
    index = nextLineIndex;

    const parsedSlug = parseOpenCodeModelSlug(candidate);
    if (!parsedSlug) {
      continue;
    }

    let descriptor: OpenCodeCliModelDescriptor = {
      slug: candidate,
      providerID: parsedSlug.providerID,
      modelID: parsedSlug.modelID,
      name: fallbackOpenCodeModelName(candidate, parsedSlug),
      variants: [],
      supportedReasoningEfforts: [],
    };

    while (index < output.length && /\s/u.test(output[index]!)) {
      index += 1;
    }

    if (output[index] === "{") {
      const block = readJsonObjectBlock(output, index);
      if (block) {
        try {
          descriptor = parseOpenCodeCliModelJson(JSON.parse(block.json), candidate, parsedSlug);
        } catch {
          // Keep the slug-derived fallback descriptor when the JSON block cannot be parsed.
        }
        index = block.nextIndex;
      }
    }

    models.set(descriptor.slug, descriptor);
  }

  return [...models.values()].toSorted(
    (left, right) => left.name.localeCompare(right.name) || left.slug.localeCompare(right.slug),
  );
}

function toListModelsCommandError(input: {
  readonly binaryPath: string;
  readonly args: ReadonlyArray<string>;
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}): OpenCodeRuntimeError {
  return new OpenCodeRuntimeError({
    operation: "listOpenCodeCliModels",
    detail: [
      `Failed to execute '${input.binaryPath} ${input.args.join(" ")}' (exit code ${String(input.code)}).`,
      input.stdout.trim().length > 0 ? `stdout:\n${input.stdout.trim()}` : null,
      input.stderr.trim().length > 0 ? `stderr:\n${input.stderr.trim()}` : null,
    ]
      .filter(Boolean)
      .join("\n\n"),
    cause: {
      code: input.code,
      stdout: input.stdout,
      stderr: input.stderr,
    },
  });
}

export function supportsVerboseModelsCommandFailure(stdout: string, stderr: string): boolean {
  const combined = `${stdout}\n${stderr}`.toLowerCase();
  return (
    combined.includes("unknown argument: verbose") ||
    combined.includes("unknown option: verbose") ||
    combined.includes("unknown flag: --verbose") ||
    combined.includes("unknown option: --verbose") ||
    combined.includes("unrecognized flag: --verbose") ||
    combined.includes("unrecognized option: --verbose")
  );
}

export function openCodeQuestionId(
  index: number,
  question: QuestionRequest["questions"][number],
): string {
  const header = question.header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-");
  return header.length > 0 ? `question-${index}-${header}` : `question-${index}`;
}

// OpenCode file parts reject many document MIME types; keep native parts to images.
export function toOpenCodeFileParts(input: {
  readonly attachments: ReadonlyArray<ChatAttachment> | undefined;
  readonly resolveAttachmentPath: (attachment: ChatAttachment) => string | null;
}): Array<FilePartInput> {
  const parts: Array<FilePartInput> = [];

  for (const attachment of input.attachments ?? []) {
    if (attachment.type !== "image") {
      continue;
    }

    const attachmentPath = input.resolveAttachmentPath(attachment);
    if (!attachmentPath) {
      continue;
    }

    parts.push({
      type: "file",
      mime: attachment.mimeType,
      filename: attachment.name,
      url: pathToFileURL(attachmentPath).href,
    });
  }

  return parts;
}

export function buildOpenCodePermissionRules(
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode = "default",
): PermissionRuleset {
  if (interactionMode === "plan") {
    // OpenCode evaluates the last matching rule. Start closed, then allow only
    // read-only planning tools. This also blocks custom/MCP tools and future
    // mutating tools that a short denylist would accidentally leave enabled.
    return [
      { permission: "*", pattern: "*", action: "deny" },
      { permission: "read", pattern: "*", action: "allow" },
      { permission: "glob", pattern: "*", action: "allow" },
      { permission: "grep", pattern: "*", action: "allow" },
      { permission: "list", pattern: "*", action: "allow" },
      { permission: "lsp", pattern: "*", action: "allow" },
      { permission: "webfetch", pattern: "*", action: "allow" },
      { permission: "websearch", pattern: "*", action: "allow" },
      { permission: "codesearch", pattern: "*", action: "allow" },
      { permission: "todoread", pattern: "*", action: "allow" },
      { permission: "todowrite", pattern: "*", action: "allow" },
      { permission: "question", pattern: "*", action: "allow" },
    ];
  }

  const runtimeRules: PermissionRuleset =
    runtimeMode === "full-access"
      ? [{ permission: "*", pattern: "*", action: "allow" }]
      : [
          { permission: "*", pattern: "*", action: "ask" },
          { permission: "bash", pattern: "*", action: "ask" },
          { permission: "edit", pattern: "*", action: "ask" },
          { permission: "webfetch", pattern: "*", action: "ask" },
          { permission: "websearch", pattern: "*", action: "ask" },
          { permission: "codesearch", pattern: "*", action: "ask" },
          { permission: "external_directory", pattern: "*", action: "ask" },
          { permission: "doom_loop", pattern: "*", action: "ask" },
          { permission: "question", pattern: "*", action: "allow" },
        ];

  return runtimeRules;
}

export function buildOpenCodeServerProcessEnv(input: {
  readonly cliSpec?: OpenCodeCompatibleCliSpec;
  readonly experimentalWebSockets?: boolean;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly environment?: Readonly<Record<string, string>>;
  readonly instanceId?: string;
  readonly homeDir?: string;
  readonly isolationRootDir?: string;
}): NodeJS.ProcessEnv {
  const cliSpec = input.cliSpec ?? OPENCODE_CLI_SPEC;
  const accountIsolatedEnv = buildProviderProcessEnv({
    driver: cliSpec.configContentEnvVar === KILO_CLI_SPEC.configContentEnvVar ? "kilo" : "opencode",
    ...(input.baseEnv !== undefined ? { env: input.baseEnv } : {}),
    ...(input.environment !== undefined ? { environment: input.environment } : {}),
    ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
    ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
    ...(input.isolationRootDir !== undefined ? { isolationRootDir: input.isolationRootDir } : {}),
  });
  return buildOpenCodeServerLaunchEnv({
    baseEnv: accountIsolatedEnv,
    ...(input.experimentalWebSockets !== undefined
      ? { experimentalWebSockets: input.experimentalWebSockets }
      : {}),
  });
}

export function toOpenCodePermissionReply(
  decision: ProviderApprovalDecision,
): "once" | "always" | "reject" {
  switch (decision) {
    case "accept":
      return "once";
    case "acceptForSession":
      return "always";
    case "decline":
    case "cancel":
    default:
      return "reject";
  }
}

export function toOpenCodeQuestionAnswers(
  request: QuestionRequest,
  answers: Record<string, unknown>,
): Array<QuestionAnswer> {
  return request.questions.map((question, index) => {
    const raw =
      answers[openCodeQuestionId(index, question)] ??
      answers[question.header] ??
      answers[question.question];
    if (Array.isArray(raw)) {
      return raw.filter((value): value is string => typeof value === "string");
    }
    if (typeof raw === "string") {
      return raw.trim().length > 0 ? [raw] : [];
    }
    return [];
  });
}

function ensureRuntimeError(
  operation: OpenCodeRuntimeError["operation"],
  detail: string,
  cause: unknown,
): OpenCodeRuntimeError {
  return OpenCodeRuntimeError.is(cause)
    ? cause
    : new OpenCodeRuntimeError({ operation, detail, cause });
}

const collectStreamAsString = <E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<string, E> =>
  Stream.runFold(
    stream,
    () => "",
    (acc, chunk) => acc + new TextDecoder().decode(chunk),
  );

export interface OpenCodeRuntimeLiveOptions extends ProviderProcessTeardownPreparationOptions {
  readonly netService?: NetServiceShape;
  readonly fetchImpl?: (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
}

const makeOpenCodeRuntime = (options?: OpenCodeRuntimeLiveOptions) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const netService = yield* NetService;
    const pooledServerScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
      Scope.close(scope, Exit.void),
    );
    const pooledServerMutex = yield* Semaphore.make(1);
    const pooledServers = new Map<string, PooledOpenCodeServer>();

    const runOpenCodeCommand: OpenCodeRuntimeShape["runOpenCodeCommand"] = (input) =>
      Effect.gen(function* () {
        const childEnv = yield* Effect.try({
          try: () =>
            buildOpenCodeServerProcessEnv({
              ...(input.cliSpec !== undefined ? { cliSpec: input.cliSpec } : {}),
              ...(input.environment !== undefined ? { environment: input.environment } : {}),
              ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
              ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
              ...(input.isolationRootDir !== undefined
                ? { isolationRootDir: input.isolationRootDir }
                : {}),
            }),
          catch: (cause) =>
            new OpenCodeRuntimeError({
              operation: "runOpenCodeCommand",
              detail: `Failed to prepare private account home: ${openCodeRuntimeErrorDetail(cause)}`,
              cause,
            }),
        });
        const child = yield* spawner.spawn(
          makeEffectProcessCommand(expandHomePath(input.binaryPath), input.args, {
            ...(input.cwd ? { cwd: expandHomePath(input.cwd) } : {}),
            env: childEnv,
          }),
        );
        const [stdout, stderr, code] = yield* Effect.all(
          [
            collectStreamAsString(child.stdout),
            collectStreamAsString(child.stderr),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        const exitCode = Number(code);
        if (isWindowsShellCommandMissingResult({ code: exitCode, stderr })) {
          return yield* new OpenCodeRuntimeError({
            operation: "runOpenCodeCommand",
            detail: `spawn ${input.binaryPath} ENOENT`,
          });
        }
        return {
          stdout,
          stderr,
          code: exitCode,
        } satisfies OpenCodeCommandResult;
      }).pipe(
        Effect.scoped,
        Effect.mapError((cause) => {
          const detail = openCodeRuntimeErrorDetail(cause);
          return ensureRuntimeError(
            "runOpenCodeCommand",
            `Failed to execute '${input.binaryPath} ${input.args.join(" ")}': ${detail}${missingCliHint(input.cliSpec ?? OPENCODE_CLI_SPEC, detail)}`,
            cause,
          );
        }),
      );

    const startOpenCodeServerProcess: OpenCodeRuntimeShape["startOpenCodeServerProcess"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const runtimeScope = yield* Scope.Scope;
        const cliSpec = input.cliSpec ?? OPENCODE_CLI_SPEC;

        const hostname = input.hostname ?? DEFAULT_HOSTNAME;
        const port =
          input.port ??
          (yield* netService.findAvailablePort(0).pipe(
            Effect.mapError(
              (cause) =>
                new OpenCodeRuntimeError({
                  operation: "startOpenCodeServerProcess",
                  detail: `Failed to find available port: ${openCodeRuntimeErrorDetail(cause)}`,
                  cause,
                }),
            ),
          ));
        const timeoutMs = input.timeoutMs ?? DEFAULT_OPENCODE_SERVER_TIMEOUT_MS;
        const args = ["serve", "--hostname", hostname, "--port", String(port)];
        // Protect managed servers that support the environment-based auth contract.
        // Keep the credential with the process so every SDK client can authenticate.
        const configuredServerPassword = process.env.OPENCODE_SERVER_PASSWORD;
        const serverPassword =
          configuredServerPassword && configuredServerPassword.length > 0
            ? configuredServerPassword
            : randomBytes(32).toString("base64url");
        const childEnv = yield* Effect.try({
          try: () =>
            buildOpenCodeServerProcessEnv({
              cliSpec,
              ...(input.environment !== undefined ? { environment: input.environment } : {}),
              ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
              ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
              ...(input.isolationRootDir !== undefined
                ? { isolationRootDir: input.isolationRootDir }
                : {}),
              ...(input.experimentalWebSockets !== undefined
                ? { experimentalWebSockets: input.experimentalWebSockets }
                : {}),
            }),
          catch: (cause) =>
            new OpenCodeRuntimeError({
              operation: "startOpenCodeServerProcess",
              detail: `Failed to prepare private account home: ${openCodeRuntimeErrorDetail(cause)}`,
              cause,
            }),
        });
        childEnv.OPENCODE_SERVER_USERNAME = cliSpec.serverAuthUsername;
        childEnv.OPENCODE_SERVER_PASSWORD = serverPassword;
        // V2 gives this name precedence over the legacy variable, including an
        // inherited value from another OpenCode instance.
        childEnv.OPENCODE_PASSWORD = serverPassword;
        const preparationStartedAt = yield* Clock.currentTimeMillis;
        let teardownCapturedBeforeRootExit = false;
        const preparedTeardown = yield* Effect.acquireRelease(
          Effect.sync(() => prepareProviderProcessTeardown(options, timeoutMs)),
          (prepared) => Effect.sync(() => prepared.dispose()),
        ).pipe(Effect.provideService(Scope.Scope, runtimeScope));
        const waitUntilReady = preparedTeardown.waitUntilReady;
        let remainingStartupTimeoutMs = timeoutMs;
        if (waitUntilReady) {
          // Finish a real initial process-table query before there is a provider
          // to own. This consumes startup time, never a teardown proof window.
          const ready = yield* Effect.tryPromise({
            try: () => waitUntilReady(),
            catch: (cause) =>
              new OpenCodeRuntimeError({
                operation: "startOpenCodeServerProcess",
                detail: `Failed to prepare the Windows process observer before spawning ${cliSpec.displayName}: ${openCodeRuntimeErrorDetail(cause)}`,
                cause,
              }),
          }).pipe(Effect.timeoutOption(timeoutMs));
          remainingStartupTimeoutMs =
            timeoutMs - ((yield* Clock.currentTimeMillis) - preparationStartedAt);
          if (Option.isNone(ready) || !ready.value || remainingStartupTimeoutMs <= 0) {
            return yield* new OpenCodeRuntimeError({
              operation: "startOpenCodeServerProcess",
              detail: `The Windows process observer did not become ready within the ${timeoutMs}ms startup budget; ${cliSpec.displayName} was not spawned.`,
            });
          }
        }
        const child = yield* spawnProviderProcess(
          {
            // Own the returned native handle before cancellation can resume.
            // Settings lookup and all provider readiness remain interruptible.
            spawn: (command) =>
              Effect.acquireRelease(spawner.spawn(command), (child) =>
                Effect.tryPromise({
                  try: async () => {
                    try {
                      const result = await teardownEffectProcessTree(
                        child,
                        preparedTeardown.teardownProcessTree,
                      );
                      teardownCapturedBeforeRootExit = result.capturedBeforeRootExit === true;
                      return result;
                    } finally {
                      preparedTeardown.dispose();
                    }
                  },
                  catch: (cause) =>
                    new OpenCodeRuntimeError({
                      operation: "stopOpenCodeServerProcess",
                      detail: `Failed to prove ${cliSpec.displayName} server process-tree exit: ${openCodeRuntimeErrorDetail(cause)}`,
                      cause,
                    }),
                }).pipe(Effect.asVoid, Effect.orDie),
              ),
          },
          expandHomePath(input.binaryPath),
          args,
          {
            env: childEnv,
            ...(input.cwd ? { cwd: expandHomePath(input.cwd) } : {}),
            detached: false,
            killSignal: "SIGKILL",
            forceKillAfter: "1500 millis",
          },
        ).pipe(
          Effect.provideService(Scope.Scope, runtimeScope),
          Effect.mapError((cause) => {
            const detail = openCodeRuntimeErrorDetail(cause);
            return new OpenCodeRuntimeError({
              operation: "startOpenCodeServerProcess",
              detail: `Failed to spawn OpenCode server process: ${detail}${missingCliHint(cliSpec, detail)}`,
              cause,
            });
          }),
        );

        const stdoutRef = yield* Ref.make("");
        const stderrRef = yield* Ref.make("");
        const readyDeferred = yield* Deferred.make<string, OpenCodeRuntimeError>();

        const setReadyFromStdoutChunk = (chunk: string) =>
          Ref.updateAndGet(stdoutRef, (stdout) => `${stdout}${chunk}`).pipe(
            Effect.flatMap((nextStdout) => {
              const parsed = parseServerUrlFromOutput(nextStdout, cliSpec.serverReadyPrefix);
              return parsed
                ? Deferred.succeed(readyDeferred, parsed).pipe(Effect.ignore)
                : Effect.void;
            }),
          );

        const stdoutFiber = yield* child.stdout.pipe(
          Stream.decodeText(),
          Stream.runForEach(setReadyFromStdoutChunk),
          Effect.ignore,
          Effect.forkIn(runtimeScope),
        );
        const stderrFiber = yield* child.stderr.pipe(
          Stream.decodeText(),
          Stream.runForEach((chunk) => Ref.update(stderrRef, (stderr) => `${stderr}${chunk}`)),
          Effect.ignore,
          Effect.forkIn(runtimeScope),
        );

        const exitFiber = yield* child.exitCode.pipe(
          Effect.flatMap((code) =>
            Effect.gen(function* () {
              const stdout = yield* Ref.get(stdoutRef);
              const stderr = yield* Ref.get(stderrRef);
              const redactedStdout = redactStartupOutput(stdout);
              const redactedStderr = redactStartupOutput(stderr);
              const exitCode = Number(code);
              yield* Deferred.fail(
                readyDeferred,
                new OpenCodeRuntimeError({
                  operation: "startOpenCodeServerProcess",
                  detail: formatOpenCodeServerStartupDetail({
                    displayName: cliSpec.displayName,
                    summary: `${cliSpec.displayName} server exited before startup completed (code: ${String(exitCode)}).`,
                    binaryPath: input.binaryPath,
                    args,
                    readyPrefix: cliSpec.serverReadyPrefix,
                    stdout: redactedStdout,
                    stderr: redactedStderr,
                  }),
                  cause: {
                    exitCode,
                    stdout: redactedStdout,
                    stderr: redactedStderr,
                    binaryPath: input.binaryPath,
                    args,
                    readyPrefix: cliSpec.serverReadyPrefix,
                  },
                }),
              ).pipe(Effect.ignore);
            }),
          ),
          Effect.ignore,
          Effect.forkIn(runtimeScope),
        );

        const readyExit = yield* Effect.exit(
          Deferred.await(readyDeferred).pipe(Effect.timeoutOption(remainingStartupTimeoutMs)),
        );

        yield* Fiber.interrupt(stdoutFiber).pipe(Effect.ignore);
        yield* Fiber.interrupt(stderrFiber).pipe(Effect.ignore);

        if (Exit.isFailure(readyExit)) {
          yield* Fiber.interrupt(exitFiber).pipe(Effect.ignore);
          const squashed = Cause.squash(readyExit.cause);
          return yield* ensureRuntimeError(
            "startOpenCodeServerProcess",
            [
              `Failed while waiting for ${cliSpec.displayName} server startup:`,
              openCodeRuntimeErrorDetail(squashed),
            ].join(" "),
            squashed,
          );
        }

        const readyOption = readyExit.value;
        if (Option.isNone(readyOption)) {
          yield* Fiber.interrupt(exitFiber).pipe(Effect.ignore);
          const stdout = yield* Ref.get(stdoutRef);
          const stderr = yield* Ref.get(stderrRef);
          const redactedStdout = redactStartupOutput(stdout);
          const redactedStderr = redactStartupOutput(stderr);
          return yield* new OpenCodeRuntimeError({
            operation: "startOpenCodeServerProcess",
            detail: formatOpenCodeServerStartupDetail({
              displayName: cliSpec.displayName,
              summary: `Timed out waiting for ${cliSpec.displayName} server start after ${timeoutMs}ms.`,
              binaryPath: input.binaryPath,
              args,
              readyPrefix: cliSpec.serverReadyPrefix,
              stdout: redactedStdout,
              stderr: redactedStderr,
            }),
            cause: {
              timeoutMs,
              stdout: redactedStdout,
              stderr: redactedStderr,
              binaryPath: input.binaryPath,
              args,
              readyPrefix: cliSpec.serverReadyPrefix,
            },
          });
        }

        // V2 readiness is /api/info. V1 serves HTML for unknown routes, so its
        // fallback must prove the provider API rather than accepting that shell.
        const probeUrl = `${readyOption.value.replace(/\/$/, "")}/provider`;
        const fetchImpl = options?.fetchImpl ?? fetch;
        const probeHeaders = {
          Authorization: `Basic ${Buffer.from(`${cliSpec.serverAuthUsername}:${serverPassword}`, "utf8").toString("base64")}`,
        };
        let probeStatus: number | null = null;
        let surfaceConfirmed = false;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (attempt > 0) yield* Effect.sleep(250);
          const protocolExit = yield* Effect.exit(
            Effect.tryPromise({
              try: (signal) =>
                detectOpenCodeProtocol({
                  baseUrl: readyOption.value,
                  headers: probeHeaders,
                  signal,
                  fetch: fetchImpl,
                }),
              catch: (cause) =>
                new OpenCodeRuntimeError({
                  operation: "startOpenCodeServerProcess",
                  detail: openCodeRuntimeErrorDetail(cause),
                  cause,
                }),
            }),
          );
          if (Exit.isFailure(protocolExit)) {
            if (attempt === 2) return yield* Effect.failCause(protocolExit.cause);
            continue;
          }
          if (protocolExit.value === "v2") {
            surfaceConfirmed = true;
            break;
          }
          const response = yield* Effect.promise(() =>
            fetchImpl(probeUrl, {
              headers: probeHeaders,
              signal: AbortSignal.timeout(5_000),
            }).then(
              (result) => result,
              () => null,
            ),
          );
          if (response?.ok && response.headers.get("content-type")?.includes("application/json")) {
            const body: unknown = yield* Effect.promise(() => response.json().catch(() => null));
            if (body && typeof body === "object" && "all" in body && Array.isArray(body.all)) {
              surfaceConfirmed = true;
              break;
            }
          }
          if (response !== null && (response.status === 404 || response.status === 405)) {
            return yield* new OpenCodeRuntimeError({
              operation: "startOpenCodeServerProcess",
              detail: `${cliSpec.displayName} server does not serve a supported V1 or V2 API (GET /provider → HTTP ${response.status}). Check the CLI binary path in provider settings.`,
            });
          }
          probeStatus = response === null ? null : response.status;
        }
        if (!surfaceConfirmed) {
          return yield* new OpenCodeRuntimeError({
            operation: "startOpenCodeServerProcess",
            detail: `${cliSpec.displayName} server did not pass the API readiness probe after 3 attempts (GET /provider → ${probeStatus === null ? "unreachable" : `HTTP ${probeStatus}`}).${probeStatus === 401 || probeStatus === 403 ? " The server rejected the credentials it was started with; report this as a bug." : ""}`,
          });
        }

        return {
          url: readyOption.value,
          serverPassword,
          exitCode: child.exitCode.pipe(
            Effect.map(Number),
            Effect.orElseSucceed(() => 0),
          ),
          teardownCapturedBeforeRootExit: () => teardownCapturedBeforeRootExit,
        } satisfies OpenCodeServerProcess;
      });

    const cancelPooledServerIdleClose = Effect.fn("cancelPooledServerIdleClose")(function* (
      pooledServer: PooledOpenCodeServer,
    ) {
      const idleCloseFiber = pooledServer.idleCloseFiber;
      pooledServer.idleCloseFiber = null;
      if (idleCloseFiber !== null) {
        yield* Fiber.interrupt(idleCloseFiber).pipe(Effect.ignore);
      }
    });

    const detachPooledServer = Effect.fn("detachPooledServer")(function* (
      pooledServer: PooledOpenCodeServer,
    ) {
      pooledServers.delete(pooledServer.key);
      pooledServer.refCount = 0;
      yield* cancelPooledServerIdleClose(pooledServer);
    });

    const closePooledServerScope = (pooledServer: PooledOpenCodeServer) =>
      Scope.close(pooledServer.scope, Exit.void).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            // A root that exited first (the exit watcher path) leaves a
            // snapshot that can miss reparented descendants.
            pooledServer.state =
              pooledServer.server.teardownCapturedBeforeRootExit?.() === true
                ? "stopped"
                : "root-stopped";
          }),
        ),
        Effect.tapCause((cause) =>
          Effect.gen(function* () {
            pooledServer.state = "stop-unproven";
            pooledServer.teardownFailure = cause;
            const failure = Cause.squash(cause);
            yield* Effect.logWarning(
              "OpenCode server pool entry closed without process-exit proof",
              {
                cause: OpenCodeRuntimeError.is(failure) ? failure.detail : Cause.pretty(cause),
              },
            );
          }),
        ),
        // A half-closed entry is never reusable. Retain its outcome on the
        // entry so the caller's later release still sees a failed exit proof.
        Effect.ensuring(detachPooledServer(pooledServer)),
      );

    const closePooledServer = Effect.fn("closePooledServer")(function* (
      pooledServer: PooledOpenCodeServer,
    ) {
      // Acquirers wait on the same mutex until this teardown attempt finishes.
      // The entry detaches on either outcome, retaining a failed proof for its owners.
      yield* cancelPooledServerIdleClose(pooledServer);

      const exitWatchFiber = pooledServer.exitWatchFiber;
      pooledServer.exitWatchFiber = null;
      if (exitWatchFiber !== null) {
        yield* Fiber.interrupt(exitWatchFiber).pipe(Effect.ignore);
      }

      yield* closePooledServerScope(pooledServer);
    });

    const schedulePooledServerIdleClose = Effect.fn("schedulePooledServerIdleClose")(function* (
      pooledServer: PooledOpenCodeServer,
    ) {
      yield* cancelPooledServerIdleClose(pooledServer);
      const idleCloseFiber = yield* Effect.sleep(OPENCODE_LOCAL_SERVER_IDLE_TTL_MS).pipe(
        Effect.andThen(
          pooledServerMutex.withPermit(
            Effect.gen(function* () {
              if (
                pooledServers.get(pooledServer.key) !== pooledServer ||
                pooledServer.refCount > 0
              ) {
                return;
              }
              pooledServer.idleCloseFiber = null;
              yield* closePooledServer(pooledServer);
            }),
          ),
        ),
        Effect.forkIn(pooledServerScope),
      );
      pooledServer.idleCloseFiber = idleCloseFiber;
    });

    const watchPooledServerExit = Effect.fn("watchPooledServerExit")(function* (
      pooledServer: PooledOpenCodeServer,
    ) {
      const exitWatchFiber = yield* pooledServer.server.exitCode.pipe(
        Effect.flatMap(() =>
          pooledServerMutex.withPermit(
            Effect.gen(function* () {
              if (pooledServers.get(pooledServer.key) !== pooledServer) {
                return;
              }
              pooledServer.exitWatchFiber = null;
              yield* closePooledServerScope(pooledServer);
            }),
          ),
        ),
        Effect.ignore,
        Effect.forkIn(pooledServerScope),
      );
      pooledServer.exitWatchFiber = exitWatchFiber;
    });

    const acquirePooledServer = (input: {
      readonly binaryPath: string;
      readonly cliSpec?: OpenCodeCompatibleCliSpec;
      readonly cwd?: string;
      readonly port?: number;
      readonly hostname?: string;
      readonly timeoutMs?: number;
      readonly experimentalWebSockets?: boolean;
      readonly poolIsolationKey?: string;
      readonly environment?: Readonly<Record<string, string>>;
      readonly instanceId?: string;
      readonly homeDir?: string;
      readonly isolationRootDir?: string;
    }) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const callerScope = yield* Scope.Scope;
          const permits = yield* restore(pooledServerMutex.take(1));
          const acquired = yield* Effect.gen(function* () {
            // Collapse ordinary aliases, but let the OS resolve parent traversal: resolving `..`
            // lexically can cross a symlink differently or hide a missing directory. Keep the same
            // spelling in both the pool key and spawn options, without adding filesystem work here.
            const hasParentTraversal = input.cwd?.split(/[\\/]/).includes("..");
            // node:path never expands `~` the way a shell would — a literal tilde
            // ENOENTs at spawn and would pool under the wrong key.
            const pooledInput = {
              ...input,
              binaryPath: expandHomePath(input.binaryPath),
              ...(input.cwd
                ? {
                    cwd: hasParentTraversal
                      ? expandHomePath(input.cwd)
                      : resolvePath(expandHomePath(input.cwd)),
                  }
                : {}),
            };
            const key = pooledOpenCodeServerKey(pooledInput);
            const existing = pooledServers.get(key);
            if (existing) {
              yield* cancelPooledServerIdleClose(existing);
              existing.refCount += 1;
              return existing;
            }

            // Start lazily on first real use, then keep warm only while recent sessions need it.
            const serverScope = yield* Scope.make();
            const startedExit = yield* Effect.exit(
              restore(
                startOpenCodeServerProcess(pooledInput).pipe(
                  Effect.provideService(Scope.Scope, serverScope),
                ),
              ),
            );

            if (Exit.isFailure(startedExit)) {
              const stopped = yield* Effect.exit(Scope.close(serverScope, Exit.void));
              return yield* Effect.failCause(
                Exit.isFailure(stopped)
                  ? Cause.combine(startedExit.cause, stopped.cause)
                  : startedExit.cause,
              );
            }

            const pooledServer: PooledOpenCodeServer = {
              key,
              server: startedExit.value,
              scope: serverScope,
              closeOnRelease: pooledInput.poolIsolationKey !== undefined,
              refCount: 1,
              state: "serving",
              teardownFailure: null,
              idleCloseFiber: null,
              exitWatchFiber: null,
            };
            pooledServers.set(key, pooledServer);
            yield* watchPooledServerExit(pooledServer);
            return pooledServer;
          }).pipe(Effect.ensuring(pooledServerMutex.release(permits)));

          // The SDK load can fail or be interrupted after this branch acquires its ref.
          // Register ownership before returning and outside the mutex: a closed scope
          // runs the release immediately, which takes the same permit.
          yield* Scope.addFinalizer(callerScope, releasePooledServer(acquired));
          return acquired;
        }),
      );

    const releasePooledServer = (pooledServer: PooledOpenCodeServer) =>
      pooledServerMutex.withPermit(
        Effect.gen(function* () {
          if (pooledServers.get(pooledServer.key) !== pooledServer) {
            if (pooledServer.teardownFailure !== null) {
              return yield* Effect.failCause(pooledServer.teardownFailure);
            }
            return;
          }
          pooledServer.refCount = Math.max(0, pooledServer.refCount - 1);
          if (pooledServer.refCount === 0) {
            if (pooledServer.closeOnRelease) {
              yield* closePooledServer(pooledServer);
            } else {
              yield* schedulePooledServerIdleClose(pooledServer);
            }
          }
        }),
      );

    yield* Effect.addFinalizer(() =>
      pooledServerMutex.withPermit(
        Effect.gen(function* () {
          const teardownFailures: Cause.Reason<never>[] = [];
          for (const pooledServer of Array.from(pooledServers.values())) {
            // Shutdown must keep retiring the remaining entries even when one
            // cannot prove its tree stopped.
            const stopped = yield* Effect.exit(closePooledServer(pooledServer));
            if (Exit.isFailure(stopped)) {
              teardownFailures.push(...stopped.cause.reasons);
            }
          }
          if (teardownFailures.length > 0) {
            return yield* Effect.failCause(Cause.fromReasons(teardownFailures));
          }
        }),
      ),
    );

    // Lazily load `@opencode-ai/sdk/v2` when an OpenCode server connection is requested
    // so servers without active OpenCode sessions skip ~29 ms of startup import cost.
    type CreateOpencodeClientFn = typeof import("@opencode-ai/sdk/v2").createOpencodeClient;
    let loadedCreateOpencodeClient: CreateOpencodeClientFn | null = null;
    let loadCreateOpencodeClientPromise: Promise<CreateOpencodeClientFn> | null = null;
    const ensureOpenCodeSdkLoaded = Effect.tryPromise({
      try: async () => {
        if (loadedCreateOpencodeClient) {
          return loadedCreateOpencodeClient;
        }
        loadCreateOpencodeClientPromise ??= import("@opencode-ai/sdk/v2").then((sdk) => {
          loadedCreateOpencodeClient = sdk.createOpencodeClient;
          return sdk.createOpencodeClient;
        });
        return await loadCreateOpencodeClientPromise;
      },
      catch: (cause) =>
        new OpenCodeRuntimeError({
          operation: "loadOpenCodeSdk",
          detail: cause instanceof Error ? cause.message : "Failed to load @opencode-ai/sdk/v2.",
          cause,
        }),
    });

    const connectToOpenCodeServer: OpenCodeRuntimeShape["connectToOpenCodeServer"] = (input) => {
      const serverUrl = input.serverUrl?.trim();
      if (serverUrl) {
        return ensureOpenCodeSdkLoaded.pipe(
          Effect.as({
            url: serverUrl,
            exitCode: null,
            external: true,
          }),
        );
      }

      return Effect.gen(function* () {
        const [, pooledServer] = yield* Effect.all(
          [
            ensureOpenCodeSdkLoaded,
            acquirePooledServer({
              binaryPath: input.binaryPath,
              ...(input.cliSpec !== undefined ? { cliSpec: input.cliSpec } : {}),
              ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
              ...(input.port !== undefined ? { port: input.port } : {}),
              ...(input.hostname !== undefined ? { hostname: input.hostname } : {}),
              ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
              ...(input.experimentalWebSockets !== undefined
                ? { experimentalWebSockets: input.experimentalWebSockets }
                : {}),
              ...(input.poolIsolationKey !== undefined
                ? { poolIsolationKey: input.poolIsolationKey }
                : {}),
              ...(input.environment !== undefined ? { environment: input.environment } : {}),
              ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
              ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
              ...(input.isolationRootDir !== undefined
                ? { isolationRootDir: input.isolationRootDir }
                : {}),
            }),
          ],
          { concurrency: "unbounded" },
        );
        return {
          url: pooledServer.server.url,
          exitCode: pooledServer.server.exitCode,
          external: false,
          poolEntryState: Effect.sync(() => pooledServer.state),
          ...(pooledServer.server.serverPassword
            ? { serverPassword: pooledServer.server.serverPassword }
            : {}),
        };
      });
    };

    const createOpenCodeSdkClient: OpenCodeRuntimeShape["createOpenCodeSdkClient"] = (input) => {
      if (!loadedCreateOpencodeClient) {
        throw new Error(
          "OpenCode SDK client was requested before connectToOpenCodeServer loaded @opencode-ai/sdk/v2.",
        );
      }
      const headers = input.serverPassword
        ? {
            Authorization: `Basic ${Buffer.from(`${(input.cliSpec ?? OPENCODE_CLI_SPEC).serverAuthUsername}:${input.serverPassword}`, "utf8").toString("base64")}`,
          }
        : undefined;
      const client = loadedCreateOpencodeClient({
        baseUrl: input.baseUrl,
        directory: input.directory,
        ...(input.serverPassword
          ? {
              headers: {
                Authorization: `Basic ${Buffer.from(`${(input.cliSpec ?? OPENCODE_CLI_SPEC).serverAuthUsername}:${input.serverPassword}`, "utf8").toString("base64")}`,
              },
            }
          : {}),
        throwOnError: true,
      });
      return withOpenCodeV2Client(client, {
        baseUrl: input.baseUrl,
        directory: input.directory,
        ...(input.external === undefined ? {} : { external: input.external }),
        headers,
      });
    };

    const loadProviders = (client: OpencodeClient) =>
      runOpenCodeSdk("provider.list", (signal) => client.provider.list(undefined, { signal })).pipe(
        Effect.filterMapOrFail(
          (list) =>
            list.data
              ? Result.succeed(list.data)
              : Result.fail(
                  new OpenCodeRuntimeError({
                    operation: "provider.list",
                    detail: "OpenCode provider list was empty.",
                  }),
                ),
          (result) => result,
        ),
      );

    const loadAgents = (client: OpencodeClient) =>
      runOpenCodeSdk("app.agents", (signal) => client.app.agents(undefined, { signal })).pipe(
        Effect.map((result) => result.data ?? []),
      );

    const loadOptionalAgents = (client: OpencodeClient) =>
      loadAgents(client).pipe(
        Effect.timeoutOption("2 seconds"),
        Effect.map(Option.getOrElse((): ReadonlyArray<Agent> => [])),
        Effect.catch((cause) =>
          Effect.logDebug("OpenCode agent discovery skipped", {
            reason: openCodeRuntimeErrorDetail(cause),
          }).pipe(Effect.as([] as ReadonlyArray<Agent>)),
        ),
      );

    const loadConsoleState = (client: OpencodeClient) =>
      runOpenCodeSdk("experimental.console.get", (signal) =>
        client.experimental.console.get(undefined, { signal }),
      ).pipe(
        Effect.map((result) => result.data ?? null),
        // Console metadata is optional and should not block model discovery.
        Effect.timeoutOption("2 seconds"),
        Effect.map(Option.getOrElse(() => null)),
        Effect.catch(() => Effect.succeed(null)),
      );

    const loadOpenCodeInventory: OpenCodeRuntimeShape["loadOpenCodeInventory"] = (client) =>
      Effect.all([loadProviders(client), loadOptionalAgents(client), loadConsoleState(client)], {
        concurrency: "unbounded",
      }).pipe(
        Effect.map(([providerList, agents, consoleState]) => ({
          providerList,
          agents,
          consoleState,
        })),
      );

    const loadOpenCodePaths = (client: OpencodeClient) =>
      runOpenCodeSdk("path.get", () => client.path.get()).pipe(
        Effect.filterMapOrFail(
          (response) =>
            response.data
              ? Result.succeed(response.data as OpenCodePathInfo)
              : Result.fail(
                  new OpenCodeRuntimeError({
                    operation: "path.get",
                    detail: "OpenCode path.get returned no path payload.",
                  }),
                ),
          (result) => result,
        ),
      );

    const listOpenCodeCliModelsFromArgs = (input: {
      readonly binaryPath: string;
      readonly cliSpec?: OpenCodeCompatibleCliSpec;
      readonly cwd?: string;
      readonly args: ReadonlyArray<string>;
      readonly environment?: Readonly<Record<string, string>>;
      readonly instanceId?: string;
      readonly homeDir?: string;
      readonly isolationRootDir?: string;
    }) =>
      runOpenCodeCommand({
        binaryPath: input.binaryPath,
        ...(input.cliSpec !== undefined ? { cliSpec: input.cliSpec } : {}),
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        ...(input.environment !== undefined ? { environment: input.environment } : {}),
        ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
        ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
        ...(input.isolationRootDir !== undefined
          ? { isolationRootDir: input.isolationRootDir }
          : {}),
        args: input.args,
      }).pipe(
        Effect.flatMap((result) =>
          result.code === 0
            ? Effect.succeed(parseOpenCodeCliModelsOutput(result.stdout))
            : Effect.fail(
                toListModelsCommandError({
                  binaryPath: input.binaryPath,
                  args: input.args,
                  stdout: result.stdout,
                  stderr: result.stderr,
                  code: result.code,
                }),
              ),
        ),
      );

    const listOpenCodeCliModels: OpenCodeRuntimeShape["listOpenCodeCliModels"] = (input) =>
      listOpenCodeCliModelsFromArgs({
        binaryPath: input.binaryPath,
        ...(input.cliSpec !== undefined ? { cliSpec: input.cliSpec } : {}),
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        ...(input.environment !== undefined ? { environment: input.environment } : {}),
        ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
        ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
        ...(input.isolationRootDir !== undefined
          ? { isolationRootDir: input.isolationRootDir }
          : {}),
        args: ["models", "--verbose"],
      }).pipe(
        Effect.catch((error) => {
          if (!OpenCodeRuntimeError.is(error)) {
            return Effect.fail(error);
          }

          const cause = error.cause as
            | {
                readonly stdout?: string;
                readonly stderr?: string;
              }
            | undefined;
          if (
            !supportsVerboseModelsCommandFailure(cause?.stdout ?? "", cause?.stderr ?? "") &&
            !supportsVerboseModelsCommandFailure("", error.detail)
          ) {
            return Effect.fail(error);
          }

          // V2's background service has a shared default port across account homes.
          const supportsStandalone = /^\s*--standalone(?:\s|$)/m.test(
            `${cause?.stdout ?? ""}\n${cause?.stderr ?? ""}`,
          );
          return listOpenCodeCliModelsFromArgs({
            binaryPath: input.binaryPath,
            ...(input.cliSpec !== undefined ? { cliSpec: input.cliSpec } : {}),
            ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
            ...(input.environment !== undefined ? { environment: input.environment } : {}),
            ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
            ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
            ...(input.isolationRootDir !== undefined
              ? { isolationRootDir: input.isolationRootDir }
              : {}),
            args: supportsStandalone ? ["models", "--standalone"] : ["models"],
          });
        }),
      );

    const loadOpenCodeCredentialProviderIDs: OpenCodeRuntimeShape["loadOpenCodeCredentialProviderIDs"] =
      (client, providerList, cliSpec = OPENCODE_CLI_SPEC) => {
        // V2 derives these IDs from the catalog's enabled models. Reuse that
        // snapshot so selection cannot mix two different startup waves.
        if (isOpenCodeV2Client(client)) return Effect.succeed(providerList.connected);
        return Effect.gen(function* () {
          const pathInfo = yield* loadOpenCodePaths(client);
          const content = yield* Effect.tryPromise({
            try: () =>
              readOpenCodeAuthFileUtf8({
                homeDir: pathInfo.home,
                env: process.env,
                platform: process.platform,
                dataDirectoryName: cliSpec.dataDirectoryName,
              }),
            catch: (cause) =>
              new OpenCodeRuntimeError({
                operation: "readOpenCodeCredentialProviderIDs",
                detail: openCodeRuntimeErrorDetail(cause),
                cause,
              }),
          });
          return parseOpenCodeCredentialProviderIDs(content);
        }).pipe(
          // Credential metadata is optional; remote V2 discovery never reads a
          // local auth file on behalf of another machine or provider account.
          Effect.catch(() => Effect.succeed([])),
        );
      };

    return {
      startOpenCodeServerProcess,
      connectToOpenCodeServer,
      runOpenCodeCommand,
      createOpenCodeSdkClient,
      loadOpenCodeInventory,
      listOpenCodeCliModels,
      loadOpenCodeCredentialProviderIDs,
    } satisfies OpenCodeRuntimeShape;
  });

export class OpenCodeRuntime extends ServiceMap.Service<OpenCodeRuntime, OpenCodeRuntimeShape>()(
  "synara/provider/opencodeRuntime",
) {}

export const makeOpenCodeRuntimeLive = (options?: OpenCodeRuntimeLiveOptions) =>
  Layer.effect(OpenCodeRuntime, makeOpenCodeRuntime(options)).pipe(
    Layer.provide(
      options?.netService ? Layer.succeed(NetService, options.netService) : NetService.layer,
    ),
  );

export const OpenCodeRuntimeLive = makeOpenCodeRuntimeLive();
