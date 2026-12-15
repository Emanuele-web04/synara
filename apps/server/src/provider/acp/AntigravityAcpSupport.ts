import { Effect, Layer, Scope, ServiceMap } from "effect";
import type { UserInputQuestion } from "@synara/contracts";
import type * as Acp from "@agentclientprotocol/sdk";
import { ChildProcessSpawner } from "effect/unstable/process";
import { resolveExecutionWorkspacePath } from "@synara/shared/wslBridge";

import { buildProviderChildEnvironment } from "../../providerChildEnvironment.ts";
import * as AcpErrors from "./AcpErrors.ts";
import { parseAntigravityCliModelLabel, withAntigravityFileTokenStore } from "../antigravityCli.ts";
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

export interface AntigravityAcpModel {
  readonly modelId: string;
  readonly name: string;
}

export const antigravityModelConfig = (options: ReadonlyArray<Acp.SessionConfigOption>) =>
  findSelectConfig(options, { id: "model", category: "model" });

export const antigravityThoughtLevelConfig = (options: ReadonlyArray<Acp.SessionConfigOption>) =>
  findSelectConfig(options, { id: "thought_level", category: "thought_level" });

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
      ...additionalDirectories.flatMap((directory) => [
        "--add-dir",
        resolveExecutionWorkspacePath(directory, cwd),
      ]),
    ],
    cwd,
    env: withAntigravityFileTokenStore(
      buildProviderChildEnvironment({ provider: "antigravity", baseEnv }),
    ),
  };
}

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
      errorMessage: "Antigravity is not signed in.",
      data: {
        authMethods: [...authMethodIds],
        detail:
          "Run `agy` in a terminal (or `agy acp --login` over SSH) and sign in with Google, or set GEMINI_API_KEY.",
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

/** Antigravity names eager MCP tools mcp_<server>_<tool> (server names may contain _) and calls lazy ones via call_mcp_tool. */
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

// A plan may ask for one read. Never infer permission from a display title,
// an agent-provided safety flag, or a persistent approval option.
export function antigravityPlanRequest(
  call: Acp.RequestPermissionRequest["toolCall"],
  gateway: boolean,
) {
  const raw = isRecord(call.rawInput) ? call.rawInput : {};
  const name = stringField(raw, "_toolName");
  if (call.kind === "execute") {
    const command = raw.CommandLine ?? raw.command;
    if (
      raw.CommandLine !== undefined &&
      raw.command !== undefined &&
      raw.CommandLine !== raw.command
    )
      return;
    if (
      (!name || name === "run_command") &&
      typeof command === "string" &&
      /^(?:pwd|ls(?: +-[alh]+)?|git +status(?: +--short)?)$/u.test(command)
    )
      return "read";
    return;
  }
  if (call.kind && !["read", "search", "other"].includes(call.kind)) return;
  if (name === "exit_plan_mode") return "exit";
  if (
    name?.startsWith("mcp_") ||
    name?.startsWith("synara_") ||
    name === "call_mcp_tool" ||
    raw.ServerName !== undefined
  ) {
    if (
      gateway &&
      name &&
      /^(?:mcp__synara__)?synara_(?:context|capabilities|list_projects|list_threads|read_thread|read_kanban_board|read_kanban_card|list_todos|read_artifact)$/u.test(
        name,
      )
    )
      return "gateway";
    return;
  }
  if (call.kind === "read" || call.kind === "search") return "read";
}

export function normalizeAntigravityToolCallUpdate(
  message: unknown,
  serverNames: ReadonlyArray<string> = [],
): unknown {
  if (
    isRecord(message) &&
    message.method === "session/request_permission" &&
    isRecord(message.params) &&
    isRecord(message.params.toolCall)
  ) {
    // The ACP SDK strips the non-standard name field before dispatch.
    const call = message.params.toolCall;
    const raw = isRecord(call.rawInput) ? call.rawInput : {};
    const name =
      stringField(call, "name") ?? (raw.ServerName && raw.ToolName ? "call_mcp_tool" : undefined);
    if (!name) return message;
    return {
      ...message,
      params: {
        ...message.params,
        toolCall: {
          ...call,
          rawInput: { ...raw, _toolName: antigravityMcpToolName(name, raw, serverNames) ?? name },
        },
      },
    };
  }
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
    update.sessionUpdate === "tool_call_update" &&
    title &&
    /^File\s/u.test(title) &&
    Array.isArray(update.locations) &&
    update.locations.length > 0
  ) {
    title = undefined;
  }
  if (update.sessionUpdate === "tool_call" && !title?.trim()) title = mcpName ?? name;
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

export function withAntigravityToolSummary<T extends AcpToolCallState>(toolCall: T): T {
  const rawInput = toolCall.data.rawInput;
  const summary = isRecord(rawInput) ? stringField(rawInput, "toolSummary") : undefined;
  if (!summary || (toolCall.detail !== undefined && toolCall.detail !== toolCall.title)) {
    return toolCall;
  }
  return { ...toolCall, detail: summary };
}

function antigravityToolName(toolCall: AcpToolCallState): string | undefined {
  const rawInput = toolCall.data.rawInput;
  return isRecord(rawInput) ? stringField(rawInput, "_toolName") : undefined;
}

const COMMAND_EXIT_LINE = /^\s*Command exited with code (-?\d+)\b/u;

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

/** agy reports run_command as completed whatever the exit code and states the code only in the result text. */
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
  | { readonly kind: "model"; readonly modelId: string }
  | { readonly kind: "base"; readonly baseName: string }
  | { readonly kind: "unavailable" };

function baseModelName(label: string): string {
  return (parseAntigravityCliModelLabel(label)?.model ?? label).trim();
}

export function chooseAntigravityAcpModel(
  availableModels: ReadonlyArray<AntigravityAcpModel>,
  cliModelLabel: string,
  currentModelId: string | undefined,
): AntigravityAcpModelChoice {
  const exact = resolveAntigravityAcpModelId(availableModels, cliModelLabel);
  if (exact) return { kind: "model", modelId: exact };
  const base = baseModelName(cliModelLabel).toLowerCase();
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

export function setAntigravityAcpModel(
  runtime: Pick<AcpSessionRuntimeShape, "request">,
  sessionId: string,
  modelId: string,
): Effect.Effect<void, AcpErrors.AcpError> {
  return runtime.request("session/set_model", { sessionId, modelId }).pipe(Effect.asVoid);
}
