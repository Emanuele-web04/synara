/**
 * Antigravity ACP support - builds the `agy acp` stdio command, resolves auth,
 * applies model selection, and normalizes Antigravity's tool-call quirks.
 *
 * `agy acp` (Antigravity CLI 1.5.0+) accepts MCP servers per session, so
 * Synara's gateway and connector servers reach the agent without touching the
 * user's global or plugin MCP configuration.
 *
 * @module AntigravityAcpSupport
 */
import { Effect, Layer, Scope, ServiceMap } from "effect";
import type { UserInputQuestion } from "@synara/contracts";
import type * as Acp from "@agentclientprotocol/sdk";
import { ChildProcessSpawner } from "effect/unstable/process";
import { resolveExecutionWorkspacePath } from "@synara/shared/wslBridge";

import { buildProviderChildEnvironment } from "../../providerChildEnvironment.ts";
import * as AcpErrors from "./AcpErrors.ts";
import { parseAntigravityCliModelLabel } from "../antigravityCli.ts";
import {
  availableAuthMethodIds,
  findSelectConfig,
  flattenConfigOptions,
} from "./AcpConfigOptions.ts";
import type { AcpPlanUpdate, AcpToolCallState } from "./AcpRuntimeModel.ts";
import {
  AcpSessionRuntime,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
  type AcpSpawnInput,
} from "./AcpSessionRuntime.ts";

export interface AntigravityAcpRuntimeSettings {
  readonly binaryPath?: string;
  readonly baseEnvironment?: NodeJS.ProcessEnv;
}

export interface AntigravityAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  "authMethodId" | "resolveAuthMethodId" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly antigravitySettings: AntigravityAcpRuntimeSettings | null | undefined;
  readonly additionalDirectories?: ReadonlyArray<string>;
}

/** One entry of the model list `agy acp` returns from session setup. */
export interface AntigravityAcpModel {
  readonly modelId: string;
  readonly name: string;
}

export const antigravityModelConfig = (options: ReadonlyArray<Acp.SessionConfigOption>) =>
  findSelectConfig(options, { id: "model", category: "model" });

export const antigravityThoughtLevelConfig = (options: ReadonlyArray<Acp.SessionConfigOption>) =>
  findSelectConfig(options, { id: "thought_level", category: "thought_level" });

/** The config option is authoritative whenever the agent advertises it. */
export function readAntigravityConfigModels(
  config: NonNullable<ReturnType<typeof antigravityModelConfig>>,
) {
  return {
    currentModelId: config.currentValue,
    availableModels: flattenConfigOptions(config.options).map((option) => ({
      modelId: option.value,
      name: option.name,
    })),
  };
}

const ANTIGRAVITY_API_KEY_AUTH_METHOD_ID = "gemini-api-key";
const ANTIGRAVITY_API_KEY_ENV_KEYS = ["GEMINI_API_KEY"] as const;

/** 1.5.0 introduced live prompt injection. Unknown and prerelease versions use the fallback. */
export function antigravitySupportsTurnSteering(initialize: Acp.InitializeResponse): boolean {
  if (!/antigravity|\bagy\b/iu.test(initialize.agentInfo?.name ?? "")) return false;
  const version = initialize.agentInfo?.version?.match(/^v?(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/u);
  if (!version) return false;
  const major = Number(version[1]);
  return major > 1 || (major === 1 && Number(version[2]) >= 5);
}

export function buildAntigravityAcpSpawnInput(
  settings: AntigravityAcpRuntimeSettings | null | undefined,
  cwd: string,
  additionalDirectories: ReadonlyArray<string> = [],
): AcpSpawnInput {
  const baseEnv = settings?.baseEnvironment ?? process.env;
  return {
    command: settings?.binaryPath?.trim() || "agy",
    args: [
      "acp",
      // ACP workspace roots are process-scoped; the adapter supplies only project grants.
      ...additionalDirectories.flatMap((directory) => [
        "--add-dir",
        resolveExecutionWorkspacePath(directory, cwd),
      ]),
    ],
    cwd,
    env: buildProviderChildEnvironment({ provider: "antigravity", baseEnv }),
  };
}

/** Why Antigravity cannot authenticate over ACP; the sign-in must happen out of band. */
export const ANTIGRAVITY_AUTH_REQUIRED_REASON = "credentials_missing" as const;

/**
 * Picks the ACP auth method, or fails with the one actionable remedy.
 *
 * Only a configured key can be authenticated over ACP. Antigravity's OAuth
 * methods must never be selected here: `authenticate` with `oauth-personal`
 * neither answers nor prints a sign-in link (measured against `agy` 1.5.25),
 * so it would hold a session start open until its budget ran out. The Google
 * sign-in Synara can complete is the CLI's own terminal login
 * (`agy acp --login`), which prints a URL and reads the code back.
 */
export const resolveAntigravityAcpAuthMethodId = (
  initializeResult: Acp.InitializeResponse,
  environment: NodeJS.ProcessEnv = process.env,
): Effect.Effect<string, AcpErrors.AcpError> =>
  Effect.gen(function* () {
    const authMethodIds = availableAuthMethodIds(initializeResult);
    const hasApiKey = ANTIGRAVITY_API_KEY_ENV_KEYS.some((key) => environment[key]?.trim());
    if (hasApiKey && authMethodIds.has(ANTIGRAVITY_API_KEY_AUTH_METHOD_ID)) {
      return ANTIGRAVITY_API_KEY_AUTH_METHOD_ID;
    }
    return yield* new AcpErrors.AcpRequestError({
      code: -32602,
      errorMessage:
        "Antigravity is not signed in. Sign in from the Antigravity account in Synara (or run `agy acp --login`), or set GEMINI_API_KEY.",
      data: {
        reason: ANTIGRAVITY_AUTH_REQUIRED_REASON,
        provider: "antigravity",
        authMethods: [...authMethodIds],
        detail:
          "Synara signs Antigravity in through `agy acp --login`, which prints a Google link and accepts the authorization code.",
      },
    });
  });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Agy sends native questions through request_permission even in full-access mode. */
export function antigravityInteractionQuestion(
  request: Acp.RequestPermissionRequest,
): UserInputQuestion | undefined {
  const ids = new Set(request.options.map((option) => option.optionId));
  if (ids.size !== request.options.length || ids.size === 0 || [...ids].some((id) => !id.trim())) {
    return undefined;
  }
  return {
    id: request.toolCall.toolCallId,
    header: "Question",
    question: request.toolCall.title?.trim().slice(0, 4_000) || "Choose an option.",
    multiSelect: false,
    allowCustomAnswer: false,
    options: request.options.map((option) => {
      const label = (option.name.trim() || option.optionId.trim()).slice(0, 512);
      return { value: option.optionId, label, description: label };
    }),
  };
}

/**
 * Native identifier for an Antigravity MCP call in the `mcp__<server>__<tool>`
 * form Claude uses, which the timeline splits into "Server: Tool". Antigravity
 * names eager MCP tools `mcp_<server>_<tool>` (server names may contain `_`,
 * so the session's own server names find the boundary) and calls lazy ones
 * through `call_mcp_tool` with `ServerName` and `ToolName`.
 */
function antigravityMcpToolName(
  name: string,
  rawInput: Record<string, unknown>,
  serverNames: ReadonlyArray<string>,
): string | undefined {
  if (name === "call_mcp_tool") {
    const server = stringField(rawInput, "ServerName");
    const tool = stringField(rawInput, "ToolName");
    return server && tool ? `mcp__${server}__${tool}` : undefined;
  }
  if (!name.startsWith("mcp_")) return undefined;
  const rest = name.slice("mcp_".length);
  const server = serverNames
    .filter((candidate) => rest.startsWith(`${candidate}_`))
    .toSorted((left, right) => right.length - left.length)[0];
  return server ? `mcp__${server}__${rest.slice(server.length + 1)}` : undefined;
}

/**
 * Rewrites Antigravity's tool-call quirks into the shapes the shared ACP model
 * and timeline already present for Claude, Codex, and other ACP agents:
 * - the non-standard `name` becomes `rawInput._toolName`, where native names
 *   are read (image generation, Computer tools, subagents);
 * - MCP calls are named `mcp__<server>__<tool>` instead of "Run mcp_...";
 * - `run_command` exposes its `CommandLine` as `command` ("Ran `ls -la`");
 * - "File <name>" titles on located read/edit calls are dropped so the row
 *   reads "Read"/"Edited" with the path, like other providers.
 */
export function normalizeAntigravityToolCallUpdate(
  message: unknown,
  serverNames: ReadonlyArray<string> = [],
): unknown {
  if (!isRecord(message) || message.method !== "session/update" || !isRecord(message.params)) {
    return message;
  }
  const update = message.params.update;
  if (
    !isRecord(update) ||
    (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")
  ) {
    return message;
  }
  const name = stringField(update, "name");
  if (!name) return message;
  const rawInput = isRecord(update.rawInput) ? update.rawInput : {};
  const mcpName = antigravityMcpToolName(name, rawInput, serverNames);
  const { title: originalTitle, ...updateWithoutTitle } = update;
  let title = typeof originalTitle === "string" ? originalTitle : undefined;
  if (title?.trim() === `Run ${name}` || (mcpName && name === "call_mcp_tool")) {
    title = mcpName ?? name;
  }
  if (
    title &&
    /^File\s/u.test(title) &&
    Array.isArray(update.locations) &&
    update.locations.length > 0
  ) {
    title = undefined;
  }
  const commandLine = stringField(rawInput, "CommandLine");
  return {
    ...message,
    params: {
      ...message.params,
      update: {
        ...updateWithoutTitle,
        ...(title !== undefined ? { title } : {}),
        rawInput: {
          ...rawInput,
          ...(commandLine && rawInput.command === undefined ? { command: commandLine } : {}),
          _toolName: mcpName ?? name,
        },
      },
    },
  };
}

/**
 * Antigravity's own one-line description of a call (`toolSummary`), used as
 * the row preview when the shared model has nothing better than the title.
 */
export function withAntigravityToolSummary<T extends AcpToolCallState>(toolCall: T): T {
  const rawInput = toolCall.data.rawInput;
  const summary = isRecord(rawInput) ? stringField(rawInput, "toolSummary") : undefined;
  if (!summary || (toolCall.detail !== undefined && toolCall.detail !== toolCall.title)) {
    return toolCall;
  }
  return { ...toolCall, detail: summary };
}

/** The native tool name `normalizeAntigravityToolCallUpdate` keeps in `rawInput._toolName`. */
function antigravityToolName(toolCall: AcpToolCallState): string | undefined {
  const rawInput = toolCall.data.rawInput;
  return isRecord(rawInput) ? stringField(rawInput, "_toolName") : undefined;
}

const COMMAND_EXIT_LINE = /^\s*Command exited with code (-?\d+)\b/u;

/** The exit code of a finished `run_command`, from its result text or a structured field. */
function antigravityCommandExitCode(rawOutput: unknown): number | undefined {
  if (!isRecord(rawOutput)) return undefined;
  for (const key of ["exitCode", "exit_code"]) {
    const value = rawOutput[key];
    if (typeof value === "number" && Number.isInteger(value)) return value;
  }
  const match =
    typeof rawOutput.output === "string" ? COMMAND_EXIT_LINE.exec(rawOutput.output) : null;
  return match ? Number(match[1]) : undefined;
}

/**
 * agy reports `run_command` as completed whatever the shell's exit code, and only states the
 * code in the result ("Command exited with code 1."). Such a command shows as failed. Only the
 * row changes: the turn's own outcome still reads the status agy sent.
 */
function withAntigravityCommandOutcome<T extends AcpToolCallState>(toolCall: T): T {
  const toolName = antigravityToolName(toolCall);
  const isCommand =
    toolName === "run_command" || (toolName === undefined && toolCall.kind === "execute");
  if (!isCommand || toolCall.status !== "completed") return toolCall;
  const exitCode = antigravityCommandExitCode(toolCall.data.rawOutput);
  return exitCode === undefined || exitCode === 0 ? toolCall : { ...toolCall, status: "failed" };
}

const BACKGROUND_TASK_TITLES: Readonly<Record<string, readonly [running: string, done: string]>> = {
  status: ["Checking background task", "Checked background task"],
  list: ["Listing background tasks", "Listed background tasks"],
  kill: ["Stopping background task", "Stopped background task"],
};
const OTHER_BACKGROUND_TASK_TITLES = [
  "Managing background task",
  "Managed background task",
] as const;

/**
 * agy checks, lists, and stops its background commands with `manage_task`, which otherwise
 * shows as a bare "manage_task" row each time it polls.
 */
function withAntigravityBackgroundTaskTitle<T extends AcpToolCallState>(toolCall: T): T {
  const toolName = antigravityToolName(toolCall) ?? toolCall.title;
  if (toolName !== "manage_task") return toolCall;
  const rawInput = toolCall.data.rawInput;
  const action = isRecord(rawInput) ? stringField(rawInput, "Action")?.toLowerCase() : undefined;
  const [running, done] =
    (action && Object.hasOwn(BACKGROUND_TASK_TITLES, action)
      ? BACKGROUND_TASK_TITLES[action]
      : undefined) ?? OTHER_BACKGROUND_TASK_TITLES;
  const settled = toolCall.status === "completed" || toolCall.status === "failed";
  const { detail, ...rest } = toolCall;
  return {
    ...rest,
    title: settled ? done : running,
    ...(detail !== undefined && detail !== "manage_task" ? { detail } : {}),
  } as T;
}

/** Presents an Antigravity tool call in the transcript; the runtime keeps the call as agy sent it. */
export function presentAntigravityToolCall<T extends AcpToolCallState>(toolCall: T): T {
  return withAntigravityToolSummary(
    withAntigravityCommandOutcome(withAntigravityBackgroundTaskTitle(toolCall)),
  );
}

/** agy tracks its checklist with `update_steps` tool calls and never sends ACP `plan` updates. */
export function isAntigravityUpdateStepsCall(toolCall: AcpToolCallState): boolean {
  return antigravityToolName(toolCall) === "update_steps";
}

function recordField(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined) return record[key];
  }
  return undefined;
}

/**
 * The plan an `update_steps` call carries. Each call sends the whole list. Steps agy marks
 * "skipped" or "failed" are no longer open, so they count as finished and say why.
 */
export function antigravityUpdateStepsPlan(toolCall: AcpToolCallState): AcpPlanUpdate | undefined {
  const rawInput = toolCall.data.rawInput;
  const steps = isRecord(rawInput) ? recordField(rawInput, "steps", "Steps") : undefined;
  if (!Array.isArray(steps)) return undefined;
  const plan = steps.flatMap((entry): AcpPlanUpdate["plan"][number][] => {
    if (!isRecord(entry)) return [];
    const title = recordField(entry, "title", "Title");
    if (typeof title !== "string" || !title.trim()) return [];
    const rawStatus = recordField(entry, "status", "Status");
    const status = typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "";
    switch (status) {
      case "done":
      case "completed":
        return [{ step: title.trim(), status: "completed" }];
      case "in_progress":
        return [{ step: title.trim(), status: "inProgress" }];
      case "skipped":
      case "failed":
        return [{ step: `${title.trim()} (${status})`, status: "completed" }];
      default:
        return [{ step: title.trim(), status: "pending" }];
    }
  });
  return plan.length > 0 ? { plan } : undefined;
}

export const makeAntigravityAcpRuntime = (
  input: AntigravityAcpRuntimeInput,
): Effect.Effect<AcpSessionRuntimeShape, AcpErrors.AcpError, Scope.Scope> =>
  Effect.gen(function* () {
    const spawn = yield* Effect.try({
      try: () =>
        buildAntigravityAcpSpawnInput(
          input.antigravitySettings,
          input.cwd,
          input.additionalDirectories,
        ),
      catch: (cause) =>
        new AcpErrors.AcpRequestError({
          code: -32602,
          errorMessage:
            cause instanceof Error ? cause.message : "Invalid Antigravity folder access.",
        }),
    });
    // The normalizer needs this session's MCP server names to split
    // `mcp_<server>_<tool>`; they are known once session setup builds them.
    const serverNames: string[] = [];
    const buildMcpServers = input.buildMcpServers;
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...input,
        ...(buildMcpServers
          ? {
              buildMcpServers: (initializeResult: Acp.InitializeResponse) => {
                const servers = buildMcpServers(initializeResult);
                serverNames.splice(0, serverNames.length, ...servers.map((server) => server.name));
                return servers;
              },
            }
          : {}),
        spawn,
        authPolicy: "on-demand",
        resolveAuthMethodId: (initializeResult) =>
          resolveAntigravityAcpAuthMethodId(
            initializeResult,
            input.antigravitySettings?.baseEnvironment ?? process.env,
          ),
        normalizeIncomingMessage: (message) =>
          normalizeAntigravityToolCallUpdate(message, serverNames),
      }).pipe(
        Layer.provide(
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
        ),
      ),
    );
    return ServiceMap.getUnsafe(acpContext, AcpSessionRuntime);
  });

/** Reads the `models` block `agy acp` attaches to session/new, load, and resume. */
export function readAntigravityAcpModels(setupResult: unknown): {
  readonly currentModelId?: string;
  readonly availableModels: ReadonlyArray<AntigravityAcpModel>;
} {
  const models = isRecord(setupResult) && isRecord(setupResult.models) ? setupResult.models : {};
  const availableModels = Array.isArray(models.availableModels)
    ? models.availableModels.flatMap((entry): AntigravityAcpModel[] =>
        isRecord(entry) && typeof entry.modelId === "string" && typeof entry.name === "string"
          ? [{ modelId: entry.modelId, name: entry.name }]
          : [],
      )
    : [];
  return {
    ...(typeof models.currentModelId === "string" ? { currentModelId: models.currentModelId } : {}),
    availableModels,
  };
}

/**
 * Finds the ACP model id for a Synara selection. Selections use the CLI
 * display label ("Gemini 4 Neon (High)"), which `agy acp` reports verbatim as
 * each model's name; a raw model id is accepted as well.
 */
export function resolveAntigravityAcpModelId(
  availableModels: ReadonlyArray<AntigravityAcpModel>,
  cliModelLabel: string,
): string | undefined {
  const wanted = cliModelLabel.trim().toLowerCase();
  const exactId = availableModels.find((model) => model.modelId === cliModelLabel);
  if (exactId) return exactId.modelId;
  const matching = availableModels.filter(
    (model) => model.name.trim().toLowerCase() === wanted || model.modelId.toLowerCase() === wanted,
  );
  return matching.length === 1 ? matching[0]?.modelId : undefined;
}

export type AntigravityAcpModelChoice =
  /** An exact model (model + thinking level), applied with `session/set_model`. */
  | { readonly kind: "model"; readonly modelId: string }
  /** Only the base model is known; agy applies its default thinking level. */
  | { readonly kind: "base"; readonly baseName: string }
  | { readonly kind: "unavailable" };

function baseModelName(label: string): string {
  return (parseAntigravityCliModelLabel(label)?.model ?? label).trim();
}

/**
 * Picks the ACP model for a Synara selection. A selection without a usable
 * thinking level (a resumed thread before model discovery ran, or a level the
 * model no longer offers) keeps the session's current level of the same base
 * model, or lets agy choose its default, instead of failing or substituting
 * another model.
 */
export function chooseAntigravityAcpModel(
  availableModels: ReadonlyArray<AntigravityAcpModel>,
  cliModelLabel: string,
  currentModelId: string | undefined,
): AntigravityAcpModelChoice {
  const exact = resolveAntigravityAcpModelId(availableModels, cliModelLabel);
  if (exact) return { kind: "model", modelId: exact };
  const base = baseModelName(cliModelLabel).toLowerCase();
  // Orchestrator's parenthesized name identifies the planner, not a thinking level.
  if (base === "orchestrator" && cliModelLabel.trim().toLowerCase() !== base) {
    return { kind: "unavailable" };
  }
  const sameBase = availableModels.filter(
    (model) => baseModelName(model.name).toLowerCase() === base,
  );
  if (sameBase.length === 0) return { kind: "unavailable" };
  if (base === "orchestrator" && sameBase.length === 1) {
    return { kind: "model", modelId: sameBase[0]!.modelId };
  }
  if (currentModelId && sameBase.some((model) => model.modelId === currentModelId)) {
    return { kind: "model", modelId: currentModelId };
  }
  return { kind: "base", baseName: baseModelName(sameBase[0]!.name) };
}

/** Switches the session model with ACP's `session/set_model`, which `agy acp` implements. */
export function setAntigravityAcpModel(
  runtime: Pick<AcpSessionRuntimeShape, "request">,
  sessionId: string,
  modelId: string,
): Effect.Effect<void, AcpErrors.AcpError> {
  return runtime.request("session/set_model", { sessionId, modelId }).pipe(Effect.asVoid);
}
