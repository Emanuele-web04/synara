import { providerProcessPriorityEnabled } from "../../providerProcessPriority";
import { registerPiNativeCatalog } from "../piNativeCatalog.ts";
import { refreshPiOpenCodeCatalog } from "../piOpenCodeCatalog";
import crypto from "node:crypto";
import path from "node:path";
import type { ChildProcess } from "node:child_process";

import type {
  BashOperations,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  AgentSession as PiAgentSession,
  AgentSessionEvent,
  CreateAgentSessionRuntimeFactory,
  ExtensionUIContext,
  InlineExtension,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { AgentToolResult, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, ImageContent, Model, TextContent } from "@earendil-works/pi-ai";
import {
  ApprovalRequestId,
  type ChatAttachment,
  EventId,
  type PiModelSelection,
  type ProviderComposerCapabilities,
  type ProviderListCommandsResult,
  type ProviderListModelsResult,
  type ProviderListSkillsResult,
  ProviderItemId,
  type ProviderRuntimeEvent,
  type ProviderSession,
  type ProviderUserInputAnswers,
  RuntimeItemId,
  RuntimeRequestId,
  ThreadId,
  type ThreadTokenUsageSnapshot,
  TurnId,
  type UserInputQuestion,
} from "@synara/contracts";
import {
  execShellCommandSync,
  spawnProcess as spawnPlatformProcess,
  type RuntimeSpawnOptions,
} from "@synara/shared/processRuntime";
import { stripTerminalControlSequences } from "@synara/shared/text";
import { Effect, FileSystem, Layer, Option, Queue, Stream } from "effect";

import {
  type SynaraHarnessPolicyDeliveryState,
  takeSynaraHarnessPolicyForProviderSession,
} from "../../agentGateway/harnessPolicy.ts";
import { RUN_CODE_TOOL_NAME } from "../../agentGateway/codeModeTool.ts";
import {
  callAgentGatewayMcpTool,
  listAgentGatewayMcpTools,
  type AgentGatewayMcpFetch,
} from "../../agentGateway/mcpInjection.ts";
import {
  AgentGatewayCredentials,
  type AgentGatewayMcpConnection,
} from "../../agentGateway/Services/AgentGatewayCredentials.ts";
import { SYNARA_COMPUTER_TOOL_NAMES } from "../../agentGateway/computerToolPermission.ts";
import { FIND_TOOLS_TOOL_NAME } from "../../agentGateway/toolFallback.ts";
import {
  acquireAgentGatewaySessionLease,
  cancelAgentGatewayTurn,
  captureAgentGatewayCapabilityInput,
  releaseAgentGatewaySessionLeaseOnInterrupt,
  type AgentGatewayCapabilityInput,
  type AgentGatewaySessionLease,
  withAgentGatewayTurnCancellation,
} from "../../agentGateway/sessionLease.ts";
import { resolveProviderAttachmentPath } from "../providerAttachmentPaths.ts";
import { ServerConfig } from "../../config.ts";
import { resolvePiInstallation, type PiPackageImporter } from "../piSdkImports.ts";
import { buildProviderChildEnvironment } from "../../providerChildEnvironment.ts";
import {
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../Errors.ts";
import { PiAdapter, type PiAdapterShape } from "../Services/PiAdapter.ts";
import {
  PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY,
  resolveProviderSessionInstanceId,
  type ProviderThreadSnapshot,
} from "../Services/ProviderAdapter.ts";
import { appendFileAttachmentsPromptBlock } from "../attachmentProjection.ts";
import { makeBoundedCallbackIngress } from "../boundedCallbackIngress.ts";
import { makeKeyedLock } from "../keyedLock.ts";
import { settleConcurrentTeardowns } from "../settleConcurrentTeardowns.ts";
import { classifyPiTurnFailure } from "../piTurnFailure.ts";
import { fetchOpenRouterModels, OPENROUTER_BASE_URL } from "../OpenRouterDiscovery.ts";
import {
  buildProviderProcessEnv,
  MODEL_PROVIDER_API_KEY_ENV_MAPPINGS,
} from "../providerProcessEnv.ts";
import { makePiStoragePaths } from "../piStoragePaths.ts";
import {
  compactProviderRuntimeEventForIngress,
  isTerminalProviderRuntimeEvent,
  PROVIDER_RUNTIME_CALLBACK_BUFFER_MAX_BYTES,
  PROVIDER_RUNTIME_CALLBACK_TERMINAL_RESERVE,
  type SizedProviderRuntimeEvent,
} from "../providerRuntimeEventIngress.ts";
import { clampUsagePercent, nonNegativeFiniteNumber, positiveFiniteNumber } from "../tokenUsage.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "./EventNdjsonLogger.ts";
import {
  teardownChildProcessTree,
  teardownProviderProcessTree,
} from "../supervisedProcessTeardown.ts";

const PROVIDER = "pi" as const;

export function buildPiTurnPrompt(
  state: SynaraHarnessPolicyDeliveryState,
  input: { readonly text: string; readonly gatewayControlAvailable: boolean },
): string {
  const harnessPolicy = takeSynaraHarnessPolicyForProviderSession(state, {
    provider: PROVIDER,
    scopedGatewayConnectionAvailable: input.gatewayControlAvailable,
  });
  return [harnessPolicy, input.text].filter(Boolean).join("\n\n");
}

export const resolvePiStartInstanceId = resolveProviderSessionInstanceId;

const DEFAULT_PI_THINKING_LEVEL: ThinkingLevel = "medium";
const PI_THINKING_OPTIONS: ReadonlyArray<{
  readonly value: ThinkingLevel;
  readonly label: string;
  readonly description: string;
  readonly isDefault?: true;
}> = [
  { value: "off", label: "Off", description: "No extra reasoning" },
  { value: "minimal", label: "Minimal", description: "Light reasoning" },
  { value: "low", label: "Low", description: "Faster reasoning" },
  { value: "medium", label: "Medium", description: "Balanced reasoning", isDefault: true },
  { value: "high", label: "High", description: "Deeper reasoning" },
  { value: "xhigh", label: "Extra High", description: "Extra-high reasoning" },
  { value: "max", label: "Max", description: "Maximum reasoning" },
];
const PI_DEFAULT_SUPPORTED_THINKING_LEVELS = new Set<ThinkingLevel>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
]);
const PI_ANTHROPIC_ENSURED_MODEL_IDS = [
  "claude-fable-5-1",
  "claude-fable-5",
  "claude-opus-4-8",
] as const;
type PiAnthropicEnsuredModelId = (typeof PI_ANTHROPIC_ENSURED_MODEL_IDS)[number];

/**
 * Metadata used when an OAuth/extension Anthropic catalog replaced Pi's built-ins
 * and omitted Fable 5.1 / Fable 5 / Opus 4.8. Values mirror `@earendil-works/pi-ai`
 * Anthropic models; Fable 5.1 follows Anthropic's published pricing until pi-ai ships it.
 */
const PI_ANTHROPIC_ENSURED_MODEL_TEMPLATES: Record<
  PiAnthropicEnsuredModelId,
  {
    readonly id: PiAnthropicEnsuredModelId;
    readonly name: string;
    readonly reasoning: true;
    readonly thinkingLevelMap: NonNullable<Model<Api>["thinkingLevelMap"]>;
    readonly compat: NonNullable<Model<Api>["compat"]>;
    readonly input: Array<"text" | "image">;
    readonly cost: Model<Api>["cost"];
    readonly contextWindow: number;
    readonly maxTokens: number;
  }
> = {
  "claude-fable-5-1": {
    id: "claude-fable-5-1",
    name: "Claude Fable 5.1",
    reasoning: true,
    thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" },
    compat: { forceAdaptiveThinking: true },
    input: ["text", "image"],
    cost: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
    contextWindow: 1_000_000,
    maxTokens: 128_000,
  },
  "claude-fable-5": {
    id: "claude-fable-5",
    name: "Claude Fable 5",
    reasoning: true,
    thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" },
    compat: { forceAdaptiveThinking: true },
    input: ["text", "image"],
    cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
    contextWindow: 1_000_000,
    maxTokens: 128_000,
  },
  "claude-opus-4-8": {
    id: "claude-opus-4-8",
    name: "Claude Opus 4.8",
    reasoning: true,
    thinkingLevelMap: { xhigh: "xhigh", max: "max" },
    compat: { forceAdaptiveThinking: true, supportsTemperature: false },
    input: ["text", "image"],
    cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    contextWindow: 1_000_000,
    maxTokens: 128_000,
  },
};

type PiModelRegistry = Pick<ModelRegistry, "find" | "getAll">;
type PiCodingAgentModule = typeof import("@earendil-works/pi-coding-agent");
type PiAgentRuntime = Awaited<ReturnType<PiCodingAgentModule["createAgentSessionRuntime"]>>;
type PiShellConfig = Omit<ReturnType<PiCodingAgentModule["getShellConfig"]>, "commandTransport"> & {
  readonly commandTransport?: "argv" | "stdin" | "env";
};

/**
 * The Pi CLI supplies these as built-in extensions. SDK hosts must supply them
 * explicitly; wrapping them as built-ins preserves `noExtensions` and
 * `-builtin:<name>` disabling instead of making them unconditional inline extensions.
 */
export function makePiBuiltInExtensionFactories(
  sdk: Pick<
    PiCodingAgentModule,
    "createCodemodeExtension" | "createToolSearchExtension" | "createMcpExtension"
  >,
): InlineExtension[] {
  return [
    {
      name: "codemode",
      factory: sdk.createCodemodeExtension(),
      replaceable: true,
      builtin: true,
    },
    {
      name: "tool-search",
      factory: sdk.createToolSearchExtension(),
      replaceable: true,
      builtin: true,
    },
    {
      name: "mcp",
      factory: sdk.createMcpExtension(),
      replaceable: true,
      builtin: true,
    },
  ];
}

interface PiActiveProcess {
  readonly child: ChildProcess;
  teardown: Promise<void> | undefined;
  teardownRequested: boolean;
  teardownProven: boolean;
}

export interface PiBashProcessSupervisor {
  readonly operations: BashOperations;
  readonly setShellPath: (shellPath: string | undefined) => void;
  readonly teardownAll: () => Promise<void>;
}

export interface PiBashProcessSupervisorOptions {
  readonly lowerPriority?: boolean;
  readonly getShellConfig: (shellPath?: string) => PiShellConfig;
  readonly environment?: Readonly<Record<string, string>>;
  readonly instanceId?: string;
  readonly homeDir?: string;
  readonly isolationRootDir?: string;
  readonly spawnProcess?: (
    command: string,
    args: ReadonlyArray<string>,
    options: RuntimeSpawnOptions,
  ) => ChildProcess;
  readonly teardownProcessTree?: typeof teardownProviderProcessTree;
}

export function makePiBashProcessSupervisor(
  options: PiBashProcessSupervisorOptions,
): PiBashProcessSupervisor {
  const spawnProcess =
    options.spawnProcess ??
    ((command: string, args: ReadonlyArray<string>, spawnOptions: RuntimeSpawnOptions) =>
      spawnPlatformProcess(command, args, {
        ...spawnOptions,
        requireExecutable: true,
        ownProcessGroup: true,
      }));
  const teardownProcessTree = options.teardownProcessTree ?? teardownProviderProcessTree;
  const activeProcesses = new Set<PiActiveProcess>();
  let configuredShellPath: string | undefined;

  const startTeardown = (active: PiActiveProcess): Promise<void> => {
    active.teardownRequested = true;
    active.teardown ??= teardownChildProcessTree(active.child, teardownProcessTree).then(
      () => {
        active.teardownProven = true;
      },
      (cause) => {
        active.teardown = undefined;
        throw cause;
      },
    );
    return active.teardown;
  };

  const operations: BashOperations = {
    exec: async (command, cwd, execution) => {
      if (execution.signal?.aborted) {
        throw new Error("aborted");
      }
      const timeoutMs = execution.timeout === undefined ? undefined : execution.timeout * 1_000;
      if (
        execution.timeout !== undefined &&
        (!Number.isFinite(execution.timeout) || execution.timeout <= 0)
      ) {
        throw new Error("Invalid timeout: must be a finite number of seconds");
      }
      if (timeoutMs !== undefined && timeoutMs > 2_147_483_647) {
        throw new Error(`Invalid timeout: maximum is ${String(2_147_483_647 / 1_000)} seconds`);
      }
      const shell = options.getShellConfig(configuredShellPath);
      const commandTransport = shell.commandTransport ?? "argv";
      const commandFromStdin = commandTransport === "stdin";
      const child = spawnProcess(
        shell.shell,
        commandTransport === "argv" ? [...shell.args, command] : shell.args,
        {
          cwd,
          lowerPriority: options.lowerPriority ?? true,
          env: buildProviderChildEnvironment({
            provider: "pi",
            baseEnv: buildProviderProcessEnv({
              driver: PROVIDER,
              env: execution.env ?? process.env,
              overlay: commandTransport === "env" ? { PI_BASH_COMMAND: command } : undefined,
              ...(options.environment !== undefined ? { environment: options.environment } : {}),
              ...(options.instanceId !== undefined ? { instanceId: options.instanceId } : {}),
              ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
              ...(options.isolationRootDir !== undefined
                ? { isolationRootDir: options.isolationRootDir }
                : {}),
            }),
          }),
          stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
        },
      );
      const active: PiActiveProcess = {
        child,
        teardown: undefined,
        teardownRequested: false,
        teardownProven: false,
      };
      activeProcesses.add(active);

      if (commandFromStdin) {
        child.stdin?.on("error", () => undefined);
        child.stdin?.end(command);
      }
      child.stdout?.on("data", (chunk: Buffer | string) =>
        execution.onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
      );
      child.stderr?.on("data", (chunk: Buffer | string) =>
        execution.onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
      );

      let timedOut = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const requestTeardown = () => {
        void startTeardown(active).catch(() => undefined);
      };
      if (timeoutMs !== undefined) {
        timeout = setTimeout(() => {
          timedOut = true;
          requestTeardown();
        }, timeoutMs);
      }
      execution.signal?.addEventListener("abort", requestTeardown, { once: true });

      try {
        const exitCode = await new Promise<number | null>((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", (code) => resolve(code));
        });
        if (active.teardown) {
          await active.teardown;
        }
        if (execution.signal?.aborted) {
          throw new Error("aborted");
        }
        if (timedOut) {
          throw new Error(`timeout:${String(execution.timeout)}`);
        }
        return { exitCode };
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
        execution.signal?.removeEventListener("abort", requestTeardown);
        if (!active.teardownRequested || active.teardownProven) {
          activeProcesses.delete(active);
        }
      }
    },
  };

  return {
    operations,
    setShellPath: (shellPath) => {
      configuredShellPath = shellPath;
    },
    teardownAll: async () => {
      const results = await Promise.allSettled(
        Array.from(activeProcesses, (active) => startTeardown(active)),
      );
      const failures = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (failures.length > 0) {
        throw new AggregateError(failures, "Failed to prove all Pi subprocess trees exited.");
      }
      for (const active of Array.from(activeProcesses)) {
        if (active.teardownProven) activeProcesses.delete(active);
      }
    },
  };
}

interface PiSessionContext {
  harnessPolicyDelivered?: boolean;
  readonly enableComputerControl?: boolean;
  /**
   * Whether the CURRENT gateway rotation exposes Synara control. Recomputed on
   * every credential rotation, never inherited blindly from session start.
   */
  gatewayControlAvailable: boolean;
  /**
   * Pi rotates its gateway credential when a turn completes, long after the
   * start input is gone. Keep the shared capability projection so the re-lease
   * derives from the same facts as the original lease. Refreshed from the
   * session fact on every dispatched turn; rotation consumes this stashed
   * value, not the start snapshot and not a fresh derivation.
   */
  gatewayCapabilityInput: AgentGatewayCapabilityInput;
  gatewaySessionLease?: AgentGatewaySessionLease;
  gatewayConnection?: AgentGatewayMcpConnection;
  /**
   * Installed Synara gateway tool definitions. Rotation rebuilds these in
   * place (the Pi SDK exposes no post-construction registration API), so the
   * array elements are the exact objects handed to the SDK at session start.
   */
  gatewayTools: ToolDefinition[];
  /** Wraps rebuilt gateway tools exactly like session start does. */
  readonly gatewayDefineTool: (tool: ToolDefinition) => ToolDefinition;
  readonly lifecycleGeneration?: string;
  runtime: PiAgentRuntime;
  readonly processSupervisor: PiBashProcessSupervisor;
  modelRegistry: PiModelRegistry;
  session: ProviderSession;
  turns: PiStoredTurn[];
  activeTurnId: TurnId | undefined;
  // The turn whose prompt() has been dispatched but has not committed a run
  // yet — the SDK's isStreaming flag only flips deep inside prompt()'s async
  // preflight, so a concurrent send must treat this as still-live rather than
  // settled.
  promptCommitting: TurnId | undefined;
  promptCommit: Promise<void> | undefined;
  // Set when an interrupt lands while the turn's prompt() is still in async
  // preflight — nothing exists for abort() to reach yet. Fired on the next
  // agent_start once the run commits; cleared when the turn completes.
  pendingAbortTurnId: TurnId | undefined;
  activeTurnErrorMessage?: string;
  activeAssistantItemId: RuntimeItemId | undefined;
  activeReasoningItemId: RuntimeItemId | undefined;
  activeToolItems: Map<string, PiTrackedToolCall>;
  pendingUserInputs: Map<ApprovalRequestId, PiPendingUserInput>;
  stopped: boolean;
  lastKnownTokenUsage: ThreadTokenUsageSnapshot | undefined;
  unsubscribe: (() => void) | undefined;
  readonly extensionsEnabled: boolean;
}

export function resolvePiExtensionMode(input: {
  readonly isolatedAccount: boolean;
  readonly hasExtensionEnabledDefault: boolean;
  readonly hasIsolatedMode: boolean;
}): { readonly noExtensions: boolean } {
  if (input.isolatedAccount && input.hasExtensionEnabledDefault) {
    throw new Error(
      "Stop extension-enabled default Pi sessions before starting an isolated Pi account.",
    );
  }
  return { noExtensions: input.isolatedAccount || input.hasIsolatedMode };
}

export function makePiExtensionModeCoordinator(
  getActiveModes: () => {
    readonly hasExtensionEnabledDefault: boolean;
    readonly hasIsolatedMode: boolean;
  },
) {
  let pendingExtensionEnabledOperations = 0;
  let pendingIsolatedModeOperations = 0;
  return {
    reserve(
      isolatedAccount: boolean,
      activeOverride?: {
        readonly hasExtensionEnabledDefault: boolean;
        readonly hasIsolatedMode: boolean;
      },
    ) {
      const active = activeOverride ?? getActiveModes();
      const hasExtensionEnabledDefault =
        pendingExtensionEnabledOperations > 0 || active.hasExtensionEnabledDefault;
      const hasIsolatedMode = pendingIsolatedModeOperations > 0 || active.hasIsolatedMode;
      if (!isolatedAccount && hasExtensionEnabledDefault && hasIsolatedMode) {
        throw new Error(
          "Wait for the Pi account-mode transition to finish before starting default work.",
        );
      }
      const mode = resolvePiExtensionMode({
        isolatedAccount,
        hasExtensionEnabledDefault,
        hasIsolatedMode,
      });
      if (mode.noExtensions) pendingIsolatedModeOperations += 1;
      else pendingExtensionEnabledOperations += 1;
      let released = false;
      return {
        noExtensions: mode.noExtensions,
        release: () => {
          if (released) return;
          released = true;
          if (mode.noExtensions) pendingIsolatedModeOperations -= 1;
          else pendingExtensionEnabledOperations -= 1;
        },
      };
    },
  };
}

export function makePiRuntimeEventBase(
  context: {
    readonly lifecycleGeneration?: string;
    readonly session: Pick<ProviderSession, "threadId" | "providerInstanceId">;
    readonly activeTurnId: TurnId | undefined;
  },
  options?: { readonly includeTurnId?: boolean },
) {
  return {
    eventId: EventId.makeUnsafe(crypto.randomUUID()),
    provider: PROVIDER,
    ...(context.session.providerInstanceId !== undefined
      ? { providerInstanceId: context.session.providerInstanceId }
      : {}),
    threadId: context.session.threadId,
    createdAt: new Date().toISOString(),
    ...(context.lifecycleGeneration !== undefined
      ? { lifecycleGeneration: context.lifecycleGeneration }
      : {}),
    ...(options?.includeTurnId !== false && context.activeTurnId
      ? { turnId: context.activeTurnId }
      : {}),
  };
}

interface PiStoredTurn {
  readonly id: TurnId;
  readonly items: unknown[];
  readonly toolItemIndexes: Map<string, number>;
  leafId?: string | null;
}

interface PiTrackedToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
  readonly itemId: RuntimeItemId;
  readonly itemType: "command_execution" | "file_change" | "dynamic_tool_call" | "web_search";
}

interface PiPendingUserInput {
  readonly resolve: (answers: ProviderUserInputAnswers) => void;
}

export interface PiUserInputOptionMapping {
  readonly value: string;
  readonly option: UserInputQuestion["options"][number];
}

export interface PiAdapterLiveOptions {
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
  readonly spawnProcess?: PiBashProcessSupervisorOptions["spawnProcess"];
  readonly teardownProcessTree?: typeof teardownProviderProcessTree;
  readonly agentGatewayFetch?: AgentGatewayMcpFetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function piGatewayToolResult(result: unknown): AgentToolResult<unknown> {
  if (isRecord(result) && result.isError === true) {
    const message = Array.isArray(result.content)
      ? result.content
          .flatMap((item) =>
            isRecord(item) && item.type === "text" && typeof item.text === "string"
              ? [item.text]
              : [],
          )
          .join("\n")
      : "";
    throw new Error(message || "Synara gateway tool failed.");
  }
  const content =
    isRecord(result) && Array.isArray(result.content)
      ? result.content.flatMap((item): Array<TextContent | ImageContent> => {
          if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
            return [{ type: "text", text: item.text }];
          }
          if (
            isRecord(item) &&
            item.type === "image" &&
            typeof item.data === "string" &&
            typeof item.mimeType === "string"
          ) {
            return [{ type: "image", data: item.data, mimeType: item.mimeType }];
          }
          return [];
        })
      : [];
  return {
    content:
      content.length > 0
        ? content
        : [{ type: "text", text: JSON.stringify(result ?? null) } satisfies TextContent],
    details: result,
  };
}

/** Keep the same provider surface on first install and credential rotation. */
export function piInstalledGatewayToolNames(freshNames: Iterable<string>): Set<string> {
  const installed = new Set(freshNames);
  if (installed.has(RUN_CODE_TOOL_NAME)) return new Set([RUN_CODE_TOOL_NAME]);
  // Older gateways expose individual tools, including hidden Computer specialists.
  if (SYNARA_COMPUTER_TOOL_NAMES.some((name) => installed.has(name))) {
    for (const name of SYNARA_COMPUTER_TOOL_NAMES) installed.add(name);
  }
  return installed;
}

// Startup precedes the first active turn. Only use authenticated, read-only
// discovery here. This compatibility endpoint is never installed as a Pi tool.
async function canFindPiGatewayTool(input: {
  readonly connection: AgentGatewayMcpConnection;
  readonly name: string;
  readonly fetch?: AgentGatewayMcpFetch;
  readonly signal?: AbortSignal;
}): Promise<boolean> {
  const result = piGatewayToolResult(
    await callAgentGatewayMcpTool({
      ...input,
      name: FIND_TOOLS_TOOL_NAME,
      arguments: { query: input.name },
    }),
  );
  const text = result.content.find((entry) => entry.type === "text")?.text;
  if (text === undefined) return false;
  let reply: unknown;
  try {
    reply = JSON.parse(text);
  } catch {
    return false;
  }
  return (
    isRecord(reply) &&
    Array.isArray(reply.tools) &&
    reply.tools.some((tool) => isRecord(tool) && tool.name === input.name)
  );
}

/**
 * Project the canonical MCP catalog into Pi's native custom-tool API. Tool
 * schemas and execution both remain owned by the gateway; Pi only adapts the
 * provider boundary.
 */
export async function buildPiAgentGatewayCustomTools(input: {
  readonly connection: AgentGatewayMcpConnection;
  readonly defineTool: (tool: ToolDefinition) => ToolDefinition;
  readonly enableComputerControl?: boolean;
  readonly fetch?: AgentGatewayMcpFetch;
  readonly signal?: AbortSignal;
}): Promise<ReadonlyArray<ToolDefinition>> {
  const gateway = {
    connection: input.connection,
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  };
  const tools = await listAgentGatewayMcpTools(gateway);
  if (tools.length === 0) {
    throw new Error("Synara MCP returned an empty tool catalog.");
  }
  const catalog = new Map(tools.map((tool) => [tool.name, tool]));
  if (input.enableComputerControl === true) {
    const required = ["computer_get_state", "computer_click", "computer_press_key", "computer_run"];
    const available = catalog.has(RUN_CODE_TOOL_NAME)
      ? await Promise.all(required.map((name) => canFindPiGatewayTool({ ...gateway, name })))
      : required.map((name) => catalog.has(name));
    const missing = required.filter((_, index) => !available[index]);
    if (missing.length > 0) {
      throw new Error(
        `Synara MCP catalog is missing required Computer tools: ${missing.join(", ")}.`,
      );
    }
  }
  return [...piInstalledGatewayToolNames(catalog.keys())].map((name) => {
    const tool = catalog.get(name);
    return input.defineTool({
      name,
      label: name,
      description:
        tool?.description ??
        (name.startsWith("computer_browser_")
          ? 'Read computer_help({topic:"browser"}) before calling. Gateway permissions apply.'
          : `Read computer_help({tool:"${name}"}) for arguments. Gateway permissions apply.`),
      parameters: (tool?.inputSchema ?? {
        type: "object",
        properties: {},
      }) as ToolDefinition["parameters"],
      execute: async (_toolCallId, params, signal) =>
        piGatewayToolResult(
          await callAgentGatewayMcpTool({
            connection: input.connection,
            name,
            arguments: params as Record<string, unknown>,
            ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
            ...(signal === undefined ? {} : { signal }),
          }),
        ),
    });
  });
}

function toMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim().length > 0) {
    return cause.message;
  }
  return fallback;
}

function trimToUndefined(value: string | null | undefined): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : undefined;
}

function trimPiDisplayText(value: string | undefined): string | undefined {
  return value === undefined ? undefined : trimToUndefined(stripTerminalControlSequences(value));
}

function isPiThinkingLevel(value: string | null | undefined): value is ThinkingLevel {
  return (
    value === "off" ||
    value === "minimal" ||
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
  );
}

function normalizePiThinkingLevel(value: string | null | undefined): ThinkingLevel | undefined {
  return isPiThinkingLevel(value) ? value : undefined;
}

function getLocalSupportedThinkingLevels(
  model: Pick<Model<Api>, "reasoning" | "thinkingLevelMap">,
): Set<ThinkingLevel> {
  if (!model.reasoning) {
    return new Set();
  }

  const thinkingLevelMap = model.thinkingLevelMap;
  if (thinkingLevelMap && Object.keys(thinkingLevelMap).length > 0) {
    return new Set(
      PI_THINKING_OPTIONS.filter((option) => {
        const mapped = thinkingLevelMap[option.value as keyof typeof thinkingLevelMap];
        if (mapped === null) {
          return false;
        }
        return mapped !== undefined || PI_DEFAULT_SUPPORTED_THINKING_LEVELS.has(option.value);
      }).map((option) => option.value),
    );
  }

  return new Set(PI_DEFAULT_SUPPORTED_THINKING_LEVELS);
}

// Mirrors Pi SDK clamping so model discovery does not advertise levels that will be ignored.
export function getPiSupportedThinkingOptions(
  model: Pick<Model<Api>, "reasoning" | "thinkingLevelMap">,
): ReadonlyArray<(typeof PI_THINKING_OPTIONS)[number]> {
  if (!model.reasoning) {
    return [];
  }
  const supportedLevels = getLocalSupportedThinkingLevels(model);
  return PI_THINKING_OPTIONS.filter((option) => supportedLevels.has(option.value));
}

/**
 * When Anthropic is already authenticated, ensure Fable 5.1, Fable 5, and Opus 4.8
 * appear even if an older pi-anthropic-oauth extension replaced the built-in
 * Anthropic catalog.
 */
export function ensurePiAnthropicCatalogModels(
  available: ReadonlyArray<Model<Api>>,
  all: ReadonlyArray<Model<Api>> = available,
): Model<Api>[] {
  const hasAnthropic = available.some((model) => model.provider === "anthropic");
  if (!hasAnthropic) {
    return [...available];
  }

  const result = [...available];
  const peer = result.find((model) => model.provider === "anthropic");
  if (!peer) {
    return result;
  }

  for (const modelId of PI_ANTHROPIC_ENSURED_MODEL_IDS) {
    if (result.some((model) => model.provider === "anthropic" && model.id === modelId)) {
      continue;
    }
    const fromAll = all.find((model) => model.provider === "anthropic" && model.id === modelId);
    if (fromAll) {
      result.push(fromAll);
      continue;
    }
    const template = PI_ANTHROPIC_ENSURED_MODEL_TEMPLATES[modelId];
    result.push({
      ...peer,
      ...template,
      id: template.id,
      name: template.name,
      provider: "anthropic",
      api: peer.api,
      baseUrl: peer.baseUrl,
    });
  }

  return result;
}

export async function getPiDiscoverableModels(
  modelRuntime: Pick<ModelRuntime, "getAvailableOfType" | "getModels">,
  signal?: AbortSignal,
): Promise<ReadonlyArray<Model<Api>>> {
  const available = await modelRuntime.getAvailableOfType(
    "chat",
    undefined,
    signal ? { signal } : undefined,
  );
  return ensurePiAnthropicCatalogModels(available, modelRuntime.getModels());
}

/**
 * Pi extensions own their provider catalogs, so normalize their display metadata
 * before it crosses Synara's trimmed-string RPC contract. A single malformed
 * extension model must not make the complete Pi catalog unavailable.
 */
export function toPiProviderModelDescriptor(
  model: Model<Api>,
  getProviderDisplayName: (provider: string) => string,
): ProviderListModelsResult["models"][number] | null {
  const provider = trimToUndefined(model.provider);
  const modelId = trimToUndefined(model.id);
  if (!provider || !modelId || provider !== model.provider || modelId !== model.id) {
    return null;
  }

  const slug = `${provider}/${modelId}`;
  const supportedThinkingOptions = getPiSupportedThinkingOptions(model);
  return {
    slug,
    name: trimToUndefined(model.name) ?? slug,
    upstreamProviderId: provider,
    upstreamProviderName: trimToUndefined(getProviderDisplayName(model.provider)) ?? provider,
    ...(supportedThinkingOptions.length > 0
      ? {
          supportedReasoningEfforts: supportedThinkingOptions.map((option) => ({
            value: option.value,
            label: option.label,
            description: option.description,
          })),
          ...(supportedThinkingOptions.some((option) => option.value === DEFAULT_PI_THINKING_LEVEL)
            ? { defaultReasoningEffort: DEFAULT_PI_THINKING_LEVEL }
            : {}),
        }
      : {}),
  };
}

function isPiAnthropicEnsuredModelId(modelId: string): modelId is PiAnthropicEnsuredModelId {
  return (PI_ANTHROPIC_ENSURED_MODEL_IDS as ReadonlyArray<string>).includes(modelId);
}

function parseModelReference(
  modelId: string | null | undefined,
): { readonly provider?: string; readonly id: string } | undefined {
  const trimmed = trimToUndefined(modelId);
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.includes("/")) {
    const [provider, ...rest] = trimmed.split("/");
    const id = rest.join("/");
    if (provider && id) {
      return { provider, id };
    }
  }
  if (trimmed.includes(":")) {
    const [provider, ...rest] = trimmed.split(":");
    const id = rest.join(":");
    if (provider && id) {
      return { provider, id };
    }
  }
  return { id: trimmed };
}

function createProviderModelFallback(
  registry: PiModelRegistry,
  parsed: { readonly provider: string; readonly id: string },
): Model<Api> | undefined {
  const providerDefault = registry.getAll().find((model) => model.provider === parsed.provider);
  if (!providerDefault) {
    return undefined;
  }
  // Zen mixes four protocols. A missing model must not inherit an arbitrary API.
  if (
    parsed.provider === "opencode" &&
    /^https:\/\/opencode\.ai\/(?:zen|inference)(?:\/|$)/u.test(providerDefault.baseUrl)
  ) {
    return undefined;
  }
  if (parsed.provider === "anthropic" && isPiAnthropicEnsuredModelId(parsed.id)) {
    const template = PI_ANTHROPIC_ENSURED_MODEL_TEMPLATES[parsed.id];
    return {
      ...providerDefault,
      ...template,
      id: template.id,
      name: template.name,
      provider: "anthropic",
      api: providerDefault.api,
      baseUrl: providerDefault.baseUrl,
    };
  }
  return {
    id: parsed.id,
    name: parsed.id,
    api: providerDefault.api,
    provider: parsed.provider,
    baseUrl: providerDefault.baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
    ...(providerDefault.compat ? { compat: providerDefault.compat } : {}),
  };
}

export function findModelInRegistry(
  registry: PiModelRegistry,
  modelId: string | null | undefined,
): Model<Api> | undefined {
  const parsed = parseModelReference(modelId);
  if (!parsed) {
    return undefined;
  }
  if (parsed.provider) {
    return (
      registry.find(parsed.provider, parsed.id) ??
      createProviderModelFallback(registry, { provider: parsed.provider, id: parsed.id })
    );
  }
  return registry
    .getAll()
    .find((model) => model.id === parsed.id || `${model.provider}/${model.id}` === parsed.id);
}

function extractResumeSessionFile(resumeCursor: unknown): string | undefined {
  if (typeof resumeCursor === "string" && resumeCursor.trim().length > 0) {
    return resumeCursor;
  }
  if (!resumeCursor || typeof resumeCursor !== "object") {
    return undefined;
  }
  const record = resumeCursor as Record<string, unknown>;
  for (const key of ["sessionFile", "sessionFilePath", "nativeHandle", "path"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return undefined;
}

function getSessionFile(session: PiAgentSession): string | undefined {
  return session.sessionFile ?? session.sessionManager.getSessionFile();
}

// Snapshot reads are not provider activity; transitions pass their actual timestamp.
function makeSessionSnapshot(
  context: PiSessionContext,
  updatedAt = context.session.updatedAt,
): ProviderSession {
  const resumeCursor = getSessionFile(context.runtime.session);
  return {
    provider: PROVIDER,
    ...(context.session.providerInstanceId
      ? { providerInstanceId: context.session.providerInstanceId }
      : {}),
    status: context.stopped ? "closed" : context.activeTurnId ? "running" : "ready",
    runtimeMode: context.session.runtimeMode,
    threadId: context.session.threadId,
    createdAt: context.session.createdAt,
    updatedAt,
    ...(context.session.cwd ? { cwd: context.session.cwd } : {}),
    ...(context.session.model ? { model: context.session.model } : {}),
    ...(resumeCursor ? { resumeCursor } : {}),
    ...(context.activeTurnId ? { activeTurnId: context.activeTurnId } : {}),
    ...(context.session.lastError ? { lastError: context.session.lastError } : {}),
  };
}

function normalizeTokenUsage(
  stats: ReturnType<PiAgentSession["getSessionStats"]>,
  contextWindow?: number | null,
): ThreadTokenUsageSnapshot | undefined {
  const inputTokens = stats.tokens.input;
  const cachedInputTokens = stats.tokens.cacheRead;
  const outputTokens = stats.tokens.output;
  const totalProcessedTokens = stats.tokens.total;
  const contextUsage = stats.contextUsage;
  const contextUsageWindowValue = positiveFiniteNumber(contextUsage?.contextWindow);
  const contextUsageWindow =
    contextUsageWindowValue !== undefined ? Math.floor(contextUsageWindowValue) : undefined;
  const fallbackWindowValue = positiveFiniteNumber(contextWindow);
  const fallbackWindow =
    fallbackWindowValue !== undefined ? Math.floor(fallbackWindowValue) : undefined;
  const maxTokens = contextUsageWindow ?? fallbackWindow;
  const contextUsageTokenValue = nonNegativeFiniteNumber(contextUsage?.tokens);
  const contextUsageTokens =
    contextUsageTokenValue !== undefined ? Math.round(contextUsageTokenValue) : undefined;
  const usedPercent = clampUsagePercent(contextUsage?.percent);
  const usedTokensFromPercent =
    contextUsageTokens === undefined && usedPercent !== undefined && maxTokens !== undefined
      ? Math.round((usedPercent / 100) * maxTokens)
      : undefined;
  const usedTokens =
    contextUsageTokens ??
    usedTokensFromPercent ??
    (contextUsage
      ? 0
      : maxTokens !== undefined
        ? Math.min(totalProcessedTokens, maxTokens)
        : totalProcessedTokens);
  if (
    usedTokens <= 0 &&
    inputTokens <= 0 &&
    cachedInputTokens <= 0 &&
    outputTokens <= 0 &&
    maxTokens === undefined &&
    usedPercent === undefined
  ) {
    return undefined;
  }
  return {
    usedTokens,
    ...(usedPercent !== undefined ? { usedPercent } : {}),
    ...(totalProcessedTokens > usedTokens ? { totalProcessedTokens } : {}),
    inputTokens,
    cachedInputTokens,
    outputTokens,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    lastUsedTokens: usedTokens,
    lastInputTokens: inputTokens,
    lastCachedInputTokens: cachedInputTokens,
    lastOutputTokens: outputTokens,
  };
}

function isPiReloadCommand(text: string): boolean {
  return /^\/reload(?:\s|$)/iu.test(text.trim());
}

function classifyPiRuntimeError(
  message: string,
): "provider_error" | "transport_error" | "permission_error" | "validation_error" | "unknown" {
  const normalized = message.toLowerCase();
  if (
    normalized.includes("network") ||
    normalized.includes("connection") ||
    normalized.includes("timeout") ||
    normalized.includes("econn") ||
    normalized.includes("fetch failed")
  ) {
    return "transport_error";
  }
  if (
    normalized.includes("api key") ||
    normalized.includes("auth") ||
    normalized.includes("unauthorized") ||
    normalized.includes("forbidden") ||
    normalized.includes("permission")
  ) {
    return "permission_error";
  }
  if (
    normalized.includes("invalid") ||
    normalized.includes("validation") ||
    normalized.includes("not available")
  ) {
    return "validation_error";
  }
  if (
    normalized.includes("rate limit") ||
    normalized.includes("quota") ||
    normalized.includes("usage limit") ||
    normalized.includes("overloaded") ||
    normalized.includes("provider")
  ) {
    return "provider_error";
  }
  return "unknown";
}

function runtimeErrorDetail(cause: unknown): unknown {
  if (cause instanceof Error) {
    return {
      name: cause.name,
      message: cause.message,
      ...(cause.stack ? { stack: cause.stack } : {}),
    };
  }
  return cause;
}

function textFromContent(content: string | (TextContent | ImageContent)[]): string {
  if (typeof content === "string") {
    return content;
  }
  return content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n\n");
}

function toolRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function firstStringValue(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return undefined;
}

function textFromToolResult(result: unknown): string | undefined {
  if (typeof result === "string") {
    return result;
  }
  const record = toolRecord(result);
  if (!record) {
    return undefined;
  }
  const directText = firstStringValue(record, [
    "output",
    "stdout",
    "stderr",
    "text",
    "summary",
    "message",
    "error",
  ]);
  if (directText) {
    return directText;
  }
  const content = Array.isArray(record.content) ? record.content : [];
  const parts = content.flatMap((block) => {
    const blockRecord = toolRecord(block);
    return blockRecord?.type === "text" && typeof blockRecord.text === "string"
      ? [blockRecord.text]
      : [];
  });
  return parts.length > 0 ? parts.join("\n") : undefined;
}

function toolExitCode(result: unknown): number | null | undefined {
  const record = toolRecord(result);
  if (!record) return undefined;
  const exitCode = record.exitCode;
  if (typeof exitCode === "number" && Number.isFinite(exitCode)) return exitCode;
  const code = record.code;
  if (typeof code === "number" && Number.isFinite(code)) return code;
  return null;
}

function toolRawOutput(result: unknown): Record<string, unknown> | undefined {
  if (result === undefined) return undefined;
  const text = textFromToolResult(result);
  const exitCode = toolExitCode(result);
  if (typeof result === "string") {
    return { stdout: result, content: result };
  }
  if (result === null) {
    return {};
  }
  const record = toolRecord(result);
  if (!record) {
    return text ? { stdout: text, content: text } : undefined;
  }
  return {
    ...record,
    ...(text ? { stdout: text, content: text } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  };
}

function toolPath(args: unknown): string | undefined {
  return firstStringValue(toolRecord(args), ["path", "filePath", "file", "relativePath"]);
}

function toolCommand(args: unknown): string | undefined {
  return firstStringValue(toolRecord(args), ["command", "cmd"]);
}

function toolSearchQuery(toolName: string, args: unknown): string | undefined {
  const record = toolRecord(args);
  if (!record) return undefined;
  if (toolName === "grep" || toolName === "find") {
    return firstStringValue(record, ["pattern", "query"]);
  }
  return firstStringValue(record, ["query", "pattern"]);
}

function toolEditEntries(args: unknown): ReadonlyArray<Record<string, unknown>> | undefined {
  const record = toolRecord(args);
  if (!record) return undefined;
  if (Array.isArray(record.edits)) {
    return record.edits.flatMap((edit) => {
      const editRecord = toolRecord(edit);
      return editRecord ? [editRecord] : [];
    });
  }
  const oldText = firstStringValue(record, ["oldText", "old_string", "oldString"]);
  const newText = firstStringValue(record, ["newText", "new_string", "newString"]);
  if (oldText !== undefined || newText !== undefined) {
    return [
      {
        ...(oldText !== undefined ? { oldText } : {}),
        ...(newText !== undefined ? { newText } : {}),
      },
    ];
  }
  return undefined;
}

function toolItemType(toolName: string): PiTrackedToolCall["itemType"] {
  switch (toolName) {
    case "bash":
      return "command_execution";
    case "edit":
    case "write":
      return "file_change";
    case "grep":
    case "find":
      return "web_search";
    default:
      return "dynamic_tool_call";
  }
}

function toolTitle(toolName: string, args: unknown): string {
  const command = toolName === "bash" ? trimPiDisplayText(toolCommand(args)) : undefined;
  if (command) return command;
  const filePath = trimPiDisplayText(toolPath(args));
  if (
    filePath &&
    (toolName === "read" || toolName === "edit" || toolName === "write" || toolName === "ls")
  ) {
    return `${toolName} ${filePath}`;
  }
  const query = trimPiDisplayText(toolSearchQuery(toolName, args));
  if (query && (toolName === "find" || toolName === "grep")) {
    return `${toolName} ${query}`;
  }
  return toolName.trim() || "Tool";
}

function toolLifecycleData(input: {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result?: unknown;
  partialResult?: unknown;
  isError?: boolean;
}): Record<string, unknown> {
  const { toolCallId, toolName, args } = input;
  const rawOutput = toolRawOutput(input.result ?? input.partialResult);
  const path = toolPath(args);
  const query = toolSearchQuery(toolName, args);
  const command = toolCommand(args);
  const edits = toolEditEntries(args);
  const content = toolRecord(args)?.content;
  const outputDetails = toolRecord(rawOutput?.details);
  const unifiedDiff = firstStringValue(outputDetails, ["diff"]);
  const base: Record<string, unknown> = {
    toolCallId,
    callId: toolCallId,
    toolName,
    name: toolName,
    tool: toolName,
    kind: toolName,
    args,
    input: args,
    rawInput: args,
    ...(rawOutput ? { rawOutput } : {}),
    ...(input.partialResult !== undefined ? { partialResult: input.partialResult } : {}),
    ...(input.result !== undefined ? { result: input.result } : {}),
    ...(input.isError !== undefined ? { isError: input.isError } : {}),
  };

  // Only completed gateway results carry dispatch evidence. Never infer calls
  // from program text, tool arguments or model-facing output.
  if (toolName === RUN_CODE_TOOL_NAME && input.result !== undefined) {
    const calls = toolRecord(outputDetails?._meta)?.toolCalls;
    if (Array.isArray(calls)) {
      const toolCalls = calls.flatMap((call) =>
        isRecord(call) &&
        typeof call.tool === "string" &&
        /^[A-Za-z0-9_.-]{1,128}$/u.test(call.tool) &&
        (call.status === "completed" || call.status === "failed")
          ? [{ tool: call.tool, status: call.status }]
          : [],
      );
      if (toolCalls.length > 0) base.toolCalls = toolCalls;
    }
  }

  switch (toolName) {
    case "bash":
      return {
        ...base,
        kind: "execute",
        ...(command ? { command } : {}),
        ...(rawOutput?.exitCode !== undefined ? { exitCode: rawOutput.exitCode } : {}),
      };
    case "read":
      return {
        ...base,
        kind: "read",
        ...(path
          ? {
              path,
              filePath: path,
              files: [{ path }],
              commandActions: [{ type: "read", name: "read", path }],
            }
          : {}),
      };
    case "edit":
      return {
        ...base,
        kind: "edit",
        ...(path ? { path, filePath: path, files: [{ path }], changes: [{ path }] } : {}),
        ...(edits ? { edits: edits.map((edit) => ({ ...edit, ...(path ? { path } : {}) })) } : {}),
        ...(unifiedDiff ? { unifiedDiff } : {}),
      };
    case "write":
      return {
        ...base,
        kind: "write",
        ...(path ? { path, filePath: path, files: [{ path }], changes: [{ path }] } : {}),
        ...(typeof content === "string" ? { content } : {}),
      };
    case "find":
      return {
        ...base,
        kind: "search",
        searchKind: "find",
        ...(query ? { query } : {}),
        ...(path ? { path } : {}),
        ...(query || path
          ? { commandActions: [{ type: "search", name: "find", query, path }] }
          : {}),
      };
    case "grep":
      return {
        ...base,
        kind: "search",
        searchKind: "grep",
        ...(query ? { query } : {}),
        ...(path ? { path } : {}),
        ...(query || path
          ? { commandActions: [{ type: "search", name: "grep", query, path }] }
          : {}),
      };
    case "ls":
      return {
        ...base,
        kind: "listFiles",
        ...(path
          ? {
              path,
              query: path,
              commandActions: [{ type: "listFiles", name: "ls", path }],
            }
          : {}),
      };
    default:
      return base;
  }
}

function mapMessageHistory(session: PiAgentSession): unknown[] {
  const items: unknown[] = [];
  const pendingTools = new Map<string, { toolName: string; args: unknown }>();
  for (const message of session.messages) {
    if (message.role === "user") {
      const text = textFromContent(message.content);
      if (text) items.push({ type: "user_message", text });
      continue;
    }
    if (message.role === "assistant") {
      for (const content of message.content) {
        if (content.type === "text" && content.text) {
          items.push({ type: "assistant_message", text: content.text });
          continue;
        }
        if (content.type === "thinking" && content.thinking) {
          items.push({ type: "reasoning", text: content.thinking });
          continue;
        }
        if (content.type === "toolCall") {
          pendingTools.set(content.id, { toolName: content.name, args: content.arguments });
          items.push({
            type: "tool_call",
            status: "started",
            callId: content.id,
            toolName: content.name,
            itemType: toolItemType(content.name),
            title: toolTitle(content.name, content.arguments),
            args: content.arguments,
            data: toolLifecycleData({
              toolCallId: content.id,
              toolName: content.name,
              args: content.arguments,
            }),
          });
        }
      }
      continue;
    }
    if (message.role === "toolResult") {
      const pending = pendingTools.get(message.toolCallId);
      pendingTools.delete(message.toolCallId);
      const toolName = pending?.toolName ?? message.toolName;
      const args = pending?.args;
      const result = { content: message.content };
      items.push({
        type: "tool_call",
        status: message.isError ? "failed" : "completed",
        callId: message.toolCallId,
        toolName,
        itemType: toolItemType(toolName),
        title: toolTitle(toolName, args),
        output: textFromContent(message.content),
        isError: message.isError,
        data: toolLifecycleData({
          toolCallId: message.toolCallId,
          toolName,
          args,
          result,
          isError: message.isError,
        }),
      });
    }
  }
  return items;
}

function readPiRuntimeApiKeyOverrides(
  environment: Readonly<NodeJS.ProcessEnv> | undefined,
): ReadonlyArray<readonly [provider: string, envKey: string, value: string]> {
  if (!environment) {
    return [];
  }
  return MODEL_PROVIDER_API_KEY_ENV_MAPPINGS.flatMap(({ provider, envKeys }) => {
    const envKey = envKeys.find((key) => trimToUndefined(environment[key]) !== undefined);
    if (!envKey) {
      return [];
    }
    const value = trimToUndefined(environment[envKey]);
    return value ? [[provider, envKey, value] as const] : [];
  });
}

export async function applyPiRuntimeApiKeysFromEnvironment(
  runtime: Pick<ModelRuntime, "setRuntimeApiKey">,
  environment: Readonly<NodeJS.ProcessEnv> | undefined,
): Promise<boolean> {
  const overrides = readPiRuntimeApiKeyOverrides(environment);
  for (const [provider, _envKey, value] of overrides) {
    await runtime.setRuntimeApiKey(provider, value);
  }
  return overrides.length > 0;
}

interface PiModelRuntimeInternals {
  readonly models?: {
    authContext?: {
      env(name: string): Promise<string | undefined>;
      fileExists(path: string): Promise<boolean>;
    };
    refresh(options?: Record<string, unknown>): Promise<{
      aborted: boolean;
      errors: Map<string, Error>;
    }>;
  };
  readonly credentials?: {
    readonly store?: {
      read(providerId: string, options?: unknown): Promise<unknown>;
    };
  };
  readonly config?: {
    readonly providers?: Map<string, PiRuntimeProviderConfig>;
  };
  readonly rebuildProviders?: () => void;
  readonly recomposeProvider?: (providerId: string) => void;
  readonly updateModelSnapshot?: () => void;
  readonly queueAvailabilityRefresh?: (signal?: AbortSignal) => Promise<void>;
  readonly refreshProviderAvailability?: (providerId: string, signal: AbortSignal) => Promise<void>;
}

interface PiRuntimeProviderConfig {
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly models?: ReadonlyArray<
    Readonly<Record<string, unknown>> & {
      readonly headers?: Readonly<Record<string, string>>;
    }
  >;
  readonly modelOverrides?: Readonly<
    Record<
      string,
      Readonly<Record<string, unknown>> & {
        readonly headers?: Readonly<Record<string, string>>;
      }
    >
  >;
  readonly [key: string]: unknown;
}

const PI_CONFIG_COMMAND_INHERITED_ENV_KEYS = new Set([
  "ALL_PROXY",
  "APPDATA",
  "COMSPEC",
  "HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "LANG",
  "LOCALAPPDATA",
  "LOGNAME",
  "NODE_EXTRA_CA_CERTS",
  "NO_PROXY",
  "PATH",
  "PATHEXT",
  "SHELL",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USER",
  "USERPROFILE",
  "WINDIR",
]);

function piConfigCommandEnvironment(
  selectedEnvironment: Readonly<NodeJS.ProcessEnv>,
): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        PI_CONFIG_COMMAND_INHERITED_ENV_KEYS.has(name.toUpperCase()) ||
        name.toUpperCase().startsWith("LC_") ||
        name.toUpperCase().startsWith("XDG_"),
    ),
  );
  return buildProviderProcessEnv({
    driver: PROVIDER,
    env: inherited,
    environment: Object.fromEntries(
      Object.entries(selectedEnvironment).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
  });
}

function makePiConfigValueResolver(selectedEnvironment: Readonly<NodeJS.ProcessEnv>) {
  const commandEnvironment = piConfigCommandEnvironment(selectedEnvironment);
  const commandCache = new Map<string, string | undefined>();
  return (config: string): string | undefined => {
    if (config.startsWith("!")) {
      if (!commandCache.has(config)) {
        try {
          const value = execShellCommandSync(config.slice(1), {
            encoding: "utf8",
            env: commandEnvironment,
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 10_000,
          }).trim();
          commandCache.set(
            config,
            value && value !== "undefined" && value !== "null" ? value : undefined,
          );
        } catch {
          commandCache.set(config, undefined);
        }
      }
      return commandCache.get(config);
    }

    let missing = false;
    const resolved = config.replace(
      /\$\$|\$!|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu,
      (match, bracedName: string | undefined, plainName: string | undefined) => {
        if (match === "$$") return "$";
        if (match === "$!") return "!";
        const value = selectedEnvironment[bracedName ?? plainName ?? ""];
        if (value === undefined) {
          missing = true;
          return "";
        }
        return value;
      },
    );
    return missing ? undefined : resolved;
  };
}

function resolvePiConfigHeaders(
  headers: Readonly<Record<string, string>> | undefined,
  resolveValue: (config: string) => string | undefined,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const resolved = Object.entries(headers).flatMap(([name, config]) => {
    const value = resolveValue(config);
    return value === undefined ? [] : [[name, value] as const];
  });
  return resolved.length > 0 ? Object.fromEntries(resolved) : undefined;
}

function isolatePiRuntimeConfig(
  runtime: ModelRuntime,
  selectedEnvironment: Readonly<NodeJS.ProcessEnv>,
): void {
  const internals = runtime as unknown as PiModelRuntimeInternals;
  const providers = internals.config?.providers;
  if (!providers) {
    throw new Error("Pi ModelRuntime config is unavailable for account isolation.");
  }
  const resolveValue = makePiConfigValueResolver(selectedEnvironment);
  for (const [providerId, provider] of providers) {
    const apiKey = provider.apiKey === undefined ? undefined : resolveValue(provider.apiKey);
    const headers = resolvePiConfigHeaders(provider.headers, resolveValue);
    const models = provider.models?.map((model) => {
      const resolvedHeaders = resolvePiConfigHeaders(model.headers, resolveValue);
      const { headers: _modelHeaders, ...modelBase } = model;
      return {
        ...modelBase,
        ...(resolvedHeaders !== undefined ? { headers: resolvedHeaders } : {}),
      };
    });
    const modelOverrides = provider.modelOverrides
      ? Object.fromEntries(
          Object.entries(provider.modelOverrides).map(([modelId, model]) => {
            const resolvedHeaders = resolvePiConfigHeaders(model.headers, resolveValue);
            const { headers: _modelHeaders, ...modelBase } = model;
            return [
              modelId,
              {
                ...modelBase,
                ...(resolvedHeaders !== undefined ? { headers: resolvedHeaders } : {}),
              },
            ];
          }),
        )
      : undefined;
    const {
      apiKey: _apiKey,
      headers: _headers,
      models: _models,
      modelOverrides: _modelOverrides,
      ...providerBase
    } = provider;
    providers.set(providerId, {
      ...providerBase,
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(headers !== undefined ? { headers } : {}),
      ...(models !== undefined ? { models } : {}),
      ...(modelOverrides !== undefined ? { modelOverrides } : {}),
    });
  }
  internals.rebuildProviders?.();

  const store = internals.credentials?.store;
  if (store) {
    const read = store.read.bind(store);
    store.read = async (providerId, options) => {
      const credential = await read(providerId, options);
      if (
        typeof credential !== "object" ||
        credential === null ||
        !("type" in credential) ||
        credential.type !== "api_key" ||
        !("key" in credential) ||
        typeof credential.key !== "string" ||
        !credential.key.startsWith("!")
      ) {
        return credential;
      }
      const key = resolveValue(credential.key);
      return key === undefined ? undefined : { ...credential, key };
    };
  }

  const models = internals.models;
  if (
    !models ||
    !internals.rebuildProviders ||
    !internals.recomposeProvider ||
    !internals.updateModelSnapshot ||
    !internals.queueAvailabilityRefresh ||
    !internals.refreshProviderAvailability
  ) {
    throw new Error("Pi ModelRuntime refresh internals are unavailable for account isolation.");
  }
  runtime.refresh = async (options = {}) => {
    if (options.providers) {
      for (const providerId of new Set(options.providers)) internals.recomposeProvider!(providerId);
      internals.updateModelSnapshot!();
    } else {
      internals.rebuildProviders!();
    }
    const result = await models.refresh({
      ...options,
      allowNetwork: options.allowNetwork ?? false,
    });
    internals.updateModelSnapshot!();
    if (options.providers) {
      await Promise.all(
        [...new Set(options.providers)].map((providerId) =>
          internals.refreshProviderAvailability!(
            providerId,
            options.signal ?? new AbortController().signal,
          ),
        ),
      );
    } else {
      await internals.queueAvailabilityRefresh!(options.signal);
    }
    return result;
  };
}

function isolatePiModelRuntimeFromAmbientEnvironment(
  runtime: ModelRuntime,
  environment: Readonly<NodeJS.ProcessEnv>,
): void {
  const models = (runtime as unknown as PiModelRuntimeInternals).models;
  const authContext = models?.authContext;
  if (!models || !authContext) {
    throw new Error("Pi ModelRuntime auth context is unavailable for account isolation.");
  }
  models.authContext = {
    ...authContext,
    env: async (name) => trimToUndefined(environment[name]),
    // Vertex is the only built-in provider that probes a credential file.
    // An isolated account must not discover ADC under the real user home.
    fileExists: async () => false,
  };
  isolatePiRuntimeConfig(runtime, environment);

  const getAuth = runtime.getAuth.bind(runtime);
  runtime.getAuth = (async (
    providerOrModel: string | Model<Api>,
    overrides?: Parameters<ModelRuntime["getAuth"]>[1],
  ) => {
    const provider =
      typeof providerOrModel === "string" ? providerOrModel : providerOrModel.provider;
    if (provider === "amazon-bedrock") {
      throw new Error(
        "Amazon Bedrock is disabled for isolated Pi accounts because the SDK falls back to the ambient AWS credential chain.",
      );
    }
    if (provider === "azure" || provider === "azure-openai-responses") {
      throw new Error(
        "Azure OpenAI is disabled for isolated Pi accounts because the SDK reads process-level Azure routing.",
      );
    }
    const result = await getAuth(providerOrModel as Model<Api>, overrides);
    if (
      provider === "google-vertex" &&
      result &&
      (!trimToUndefined(result.auth.apiKey) || result.auth.apiKey === "gcp-vertex-credentials")
    ) {
      throw new Error(
        "Vertex ADC is disabled for isolated Pi accounts; configure a real instance-scoped API key.",
      );
    }
    return result;
  }) as ModelRuntime["getAuth"];
}

// Keep session runtimes isolated so project extension provider registrations
// cannot leak between threads that share an agent directory.
export async function createPiModelRuntime(
  agentDir: string,
  piSdk: Pick<PiCodingAgentModule, "ModelRuntime">,
  importPackage: PiPackageImporter,
  signal?: AbortSignal,
  environment?: Readonly<Record<string, string>>,
  instanceId?: string,
  paths?: { readonly stateDir: string; readonly homeDir: string },
): Promise<ModelRuntime> {
  const hasAccountBoundary =
    environment !== undefined || (instanceId !== undefined && instanceId !== PROVIDER);
  const runtimeEnvironment = hasAccountBoundary
    ? buildProviderProcessEnv({
        driver: PROVIDER,
        env: {},
        environment: environment ?? {},
        ...(instanceId !== undefined ? { instanceId } : {}),
        ...(paths ? { isolationRootDir: paths.stateDir, homeDir: paths.homeDir } : {}),
      })
    : environment;
  const runtime = await piSdk.ModelRuntime.create({
    authPath: path.join(agentDir, "auth.json"),
    modelsPath: path.join(agentDir, "models.json"),
    ...(hasAccountBoundary ? { refreshOnCreate: false } : {}),
  });
  if (hasAccountBoundary) {
    isolatePiModelRuntimeFromAmbientEnvironment(runtime, runtimeEnvironment ?? {});
  }
  // Pi 1.3 switched Kimi's native protocol. Route legacy official endpoints at
  // request time so config reloads retain the repair without rewriting profiles.
  const getAuth = runtime.getAuth.bind(runtime);
  runtime.getAuth = (async (
    providerOrModel: string | Model<Api>,
    overrides?: Parameters<ModelRuntime["getAuth"]>[1],
  ) => {
    const resolution = await getAuth(providerOrModel as Model<Api>, overrides);
    if (
      !resolution ||
      typeof providerOrModel === "string" ||
      providerOrModel.provider !== "kimi-coding" ||
      providerOrModel.api !== "openai-completions" ||
      !/^https:\/\/api\.kimi\.com\/coding\/?$/u.test(
        resolution.auth.baseUrl ?? providerOrModel.baseUrl,
      )
    )
      return resolution;
    return {
      ...resolution,
      auth: { ...resolution.auth, baseUrl: "https://api.kimi.com/coding/v1" },
    };
  }) as ModelRuntime["getAuth"];

  // Pi renamed Azure in 1.0.3. Keep saved profiles, credentials and session model IDs
  // working under their original key; models.json and extensions still compose on top.
  const { azureProvider } = await importPackage<
    typeof import("@earendil-works/pi-ai/providers/azure")
  >("@earendil-works/pi-ai/providers/azure");
  const azure = azureProvider();
  const legacyAzureModels = azure
    .getModels()
    .filter((model) => model.api === "azure-openai-responses")
    .map((model) => Object.assign({}, model, { provider: "azure-openai-responses" }));
  await registerPiNativeCatalog(runtime, {
    ...azure,
    id: "azure-openai-responses",
    name: "Azure OpenAI",
    getModels: () => legacyAzureModels,
    getAllModels: () => legacyAzureModels,
  });
  // The alias must exist before its API key is applied. Only a credential
  // change needs another offline refresh after registration.
  if (await applyPiRuntimeApiKeysFromEnvironment(runtime, runtimeEnvironment)) {
    await runtime.refresh({ allowNetwork: false });
  }
  await refreshPiOpenCodeCatalog(runtime, importPackage, {
    signal,
    environment: runtimeEnvironment,
  });
  return runtime;
}

export async function refreshPiOpenRouterModels(
  runtime: ModelRuntime,
  importPackage: PiPackageImporter,
  options: {
    readonly environment?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly instanceId?: string | undefined;
  } = {},
): Promise<void> {
  const environment =
    options.environment ??
    (options.instanceId !== undefined && options.instanceId !== PROVIDER ? {} : process.env);
  // Explicit extension catalogs and custom endpoints own their model metadata.
  if (
    environment.PI_OFFLINE !== undefined ||
    runtime.getRegisteredProviderIds().includes("openrouter") ||
    !runtime.hasConfiguredAuth("openrouter") ||
    runtime.getProvider("openrouter")?.baseUrl !== OPENROUTER_BASE_URL
  )
    return;
  const live = await fetchOpenRouterModels();
  if (live.length === 0) return;
  const [{ openrouterProvider }, { isModelType }] = await Promise.all([
    importPackage<typeof import("@earendil-works/pi-ai/providers/openrouter")>(
      "@earendil-works/pi-ai/providers/openrouter",
    ),
    importPackage<typeof import("@earendil-works/pi-ai/utils/model-operations")>(
      "@earendil-works/pi-ai/utils/model-operations",
    ),
  ]);
  const base = openrouterProvider();
  const models = new Map(base.getModels().map((model) => [model.id, model]));
  for (const model of live) models.set(model.id, model);
  const otherModels = base.getAllModels?.().filter((model) => !isModelType(model, "chat")) ?? [];
  // Native providers remain below models.json, preserving user model overrides.
  await registerPiNativeCatalog(runtime, {
    ...base,
    getModels: () => [...models.values()],
    getAllModels: () => [...models.values(), ...otherModels],
    // Reuse the SDK store so a later session keeps discovered capacities offline.
    refreshModels: async ({ publish }) => {
      await publish({
        persist: { models: live, lastModified: Date.now(), checkedAt: Date.now() },
      });
    },
  });
}

function modelRegistryFacade(
  modelRuntime: ModelRuntime,
  piSdk: Pick<PiCodingAgentModule, "ModelRegistry">,
): ModelRegistry {
  return new piSdk.ModelRegistry(modelRuntime);
}

function extensionDisplayName(extension: {
  readonly path: string;
  readonly sourceInfo?: { readonly source?: string };
}): string {
  const source = trimToUndefined(extension.sourceInfo?.source);
  if (source) return source;
  const extensionPath = trimToUndefined(extension.path);
  return extensionPath ? path.basename(extensionPath).replace(/\.(?:ts|js)$/u, "") : "extension";
}

function makePiUserInputOption(label: string): UserInputQuestion["options"][number] {
  const normalizedLabel = trimPiDisplayText(label) ?? "Option";
  return { label: normalizedLabel, description: normalizedLabel };
}

export function makePiUserInputOptions(
  labels: ReadonlyArray<string>,
): ReadonlyArray<PiUserInputOptionMapping> {
  const labelCounts = new Map<string, number>();
  return labels.map((label, index) => {
    const baseLabel = trimPiDisplayText(label) ?? `Option ${index + 1}`;
    const count = (labelCounts.get(baseLabel) ?? 0) + 1;
    labelCounts.set(baseLabel, count);
    const displayLabel = count === 1 ? baseLabel : `${baseLabel} (${count})`;
    return {
      value: label,
      option: { label: displayLabel, description: baseLabel },
    };
  });
}

function firstPiUserInputAnswer(
  answers: ProviderUserInputAnswers,
  questionId: string,
): string | undefined {
  const answer = answers[questionId];
  if (typeof answer === "string") {
    return trimToUndefined(answer);
  }
  if (Array.isArray(answer)) {
    return trimToUndefined(answer.find((entry) => typeof entry === "string"));
  }
  return undefined;
}

const PLAIN_PI_EXTENSION_THEME = {
  fg(_color: string, text: string) {
    return text;
  },
  bg(_color: string, text: string) {
    return text;
  },
  bold(text: string) {
    return text;
  },
  italic(text: string) {
    return text;
  },
  underline(text: string) {
    return text;
  },
  inverse(text: string) {
    return text;
  },
  strikethrough(text: string) {
    return text;
  },
  getFgAnsi() {
    return "";
  },
  getBgAnsi() {
    return "";
  },
  getColorMode() {
    return "truecolor";
  },
  getThinkingBorderColor() {
    return (text: string) => text;
  },
  getBashModeBorderColor() {
    return (text: string) => text;
  },
} as unknown as ExtensionUIContext["theme"];

const makePiAdapter = (options?: PiAdapterLiveOptions) =>
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const agentGatewayCredentials = Option.getOrUndefined(
      yield* Effect.serviceOption(AgentGatewayCredentials),
    );
    const runtimeEventQueue = yield* Queue.bounded<ProviderRuntimeEvent>(
      PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY,
    );
    const sessions = new Map<ThreadId, PiSessionContext>();
    const piExtensionModeCoordinator = makePiExtensionModeCoordinator(() => ({
      hasExtensionEnabledDefault: [...sessions.values()].some(
        (context) => context.extensionsEnabled,
      ),
      hasIsolatedMode: [...sessions.values()].some((context) => !context.extensionsEnabled),
    }));
    const reservePiExtensionMode = (isolatedAccount: boolean, replacingThreadId?: ThreadId) =>
      piExtensionModeCoordinator.reserve(
        isolatedAccount,
        replacingThreadId === undefined
          ? undefined
          : {
              hasExtensionEnabledDefault: [...sessions.entries()].some(
                ([threadId, context]) =>
                  threadId !== replacingThreadId && context.extensionsEnabled,
              ),
              hasIsolatedMode: [...sessions.entries()].some(
                ([threadId, context]) =>
                  threadId !== replacingThreadId && !context.extensionsEnabled,
              ),
            },
      );
    const resolvePiSdk = async (input: {
      readonly binaryPath?: string | undefined;
      readonly environment?: Readonly<Record<string, string>> | undefined;
      readonly instanceId?: string | undefined;
    }) => {
      const { importPackage } = await resolvePiInstallation({
        binaryPath: input.binaryPath,
        env: buildProviderProcessEnv({
          driver: PROVIDER,
          environment: input.environment,
          instanceId: input.instanceId,
          homeDir: serverConfig.homeDir,
          isolationRootDir: serverConfig.stateDir,
        }),
      });
      return {
        codingAgent: await importPackage<PiCodingAgentModule>("@earendil-works/pi-coding-agent"),
        importPackage,
      };
    };
    const resetPiApiProviders = async (importPackage: PiPackageImporter) => {
      const { resetApiProviders } = await importPackage<
        typeof import("@earendil-works/pi-ai/compat")
      >("@earendil-works/pi-ai/compat");
      resetApiProviders();
    };
    const withPiDiscoveryReservation = async <A>(
      input: Parameters<typeof resolvePiSdk>[0],
      run: (noExtensions: boolean, loadSdk: () => ReturnType<typeof resolvePiSdk>) => Promise<A>,
    ): Promise<A> => {
      const { environment, instanceId } = input;
      const isolatedAccount =
        environment !== undefined || (instanceId !== undefined && instanceId !== PROVIDER);
      const reservation = reservePiExtensionMode(isolatedAccount);
      try {
        return await run(reservation.noExtensions, async () => {
          const sdk = await resolvePiSdk(input);
          if (isolatedAccount) await resetPiApiProviders(sdk.importPackage);
          return sdk;
        });
      } finally {
        reservation.release();
      }
    };
    // Serializes session lifecycle and turn dispatch per thread. Dispatch also
    // waits for a prior prompt's preflight decision before choosing prompt(),
    // steer(), or followUp().
    const dispatchLock = makeKeyedLock<ThreadId>();
    const ownsNativeEventLogger = options?.nativeEventLogger === undefined;
    const nativeEventLogger =
      options?.nativeEventLogger ??
      (options?.nativeEventLogPath !== undefined
        ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, { stream: "native" })
        : undefined);
    const runtimeEventIngress = yield* makeBoundedCallbackIngress<
      SizedProviderRuntimeEvent,
      never,
      never
    >(
      (item) =>
        (nativeEventLogger && item.event.raw
          ? nativeEventLogger.write(item.event.raw, item.event.threadId).pipe(Effect.ignore)
          : Effect.void
        ).pipe(Effect.andThen(Queue.offer(runtimeEventQueue, item.event)), Effect.asVoid),
      {
        capacity: PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY,
        maxBufferedBytes: PROVIDER_RUNTIME_CALLBACK_BUFFER_MAX_BYTES,
        terminalReserve: PROVIDER_RUNTIME_CALLBACK_TERMINAL_RESERVE,
        isTerminal: (item) => isTerminalProviderRuntimeEvent(item.event),
        sizeOf: (item) => item.bytes,
      },
    );

    const makeEventBase = makePiRuntimeEventBase;

    const offerRuntimeEvent = (event: ProviderRuntimeEvent) => {
      runtimeEventIngress.offer(compactProviderRuntimeEventForIngress(event));
    };

    const offerRuntimeError = (
      context: PiSessionContext,
      input: {
        readonly message: string;
        readonly cause?: unknown;
        readonly method: string;
        readonly messageType?: string;
      },
    ) => {
      offerRuntimeEvent({
        ...makeEventBase(context, { includeTurnId: false }),
        type: "runtime.error",
        payload: {
          message: input.message,
          class: classifyPiRuntimeError(input.message),
          ...(input.cause !== undefined ? { detail: runtimeErrorDetail(input.cause) } : {}),
        },
        raw: {
          source: "pi.sdk.event",
          method: input.method,
          ...(input.messageType ? { messageType: input.messageType } : {}),
          payload: input.cause ?? { message: input.message },
        },
      } satisfies ProviderRuntimeEvent);
    };

    const offerPiRetryWarning = (
      context: PiSessionContext,
      input: {
        readonly message: string;
        readonly method: string;
        readonly messageType?: string;
        readonly detail?: unknown;
      },
    ) => {
      offerRuntimeEvent({
        ...makeEventBase(context),
        type: "runtime.warning",
        payload: {
          message: input.message,
          detail: input.detail ?? { method: input.method },
        },
        raw: {
          source: "pi.sdk.event",
          method: input.method,
          ...(input.messageType ? { messageType: input.messageType } : {}),
          payload: input.detail ?? { message: input.message },
        },
      } satisfies ProviderRuntimeEvent);
    };

    const resolvePiExtensionUserInput = (
      context: PiSessionContext,
      requestId: ApprovalRequestId,
      answers: ProviderUserInputAnswers,
    ) => {
      const pending = context.pendingUserInputs.get(requestId);
      if (!pending) return false;
      pending.resolve(answers);
      return true;
    };

    const requestPiExtensionUserInput = (
      context: PiSessionContext,
      input: {
        readonly method: string;
        readonly question: UserInputQuestion;
        readonly opts?: Parameters<ExtensionUIContext["select"]>[2];
        readonly rawPayload?: Record<string, unknown>;
      },
    ): Promise<ProviderUserInputAnswers> => {
      if (context.stopped || input.opts?.signal?.aborted) {
        return Promise.resolve({});
      }

      const requestId = ApprovalRequestId.makeUnsafe(crypto.randomUUID());
      const runtimeRequestId = RuntimeRequestId.makeUnsafe(requestId);

      return new Promise((resolve) => {
        let settled = false;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        let abort: () => void = () => undefined;

        const cleanup = () => {
          if (timeoutId !== undefined) {
            clearTimeout(timeoutId);
            timeoutId = undefined;
          }
          input.opts?.signal?.removeEventListener("abort", abort);
        };
        const finish = (answers: ProviderUserInputAnswers) => {
          if (settled) return;
          settled = true;
          cleanup();
          context.pendingUserInputs.delete(requestId);
          offerRuntimeEvent({
            ...makeEventBase(context),
            type: "user-input.resolved",
            requestId: runtimeRequestId,
            payload: { answers },
            raw: {
              source: "pi.sdk.event",
              method: `${input.method}/answered`,
              payload: { requestId, answers },
            },
          } satisfies ProviderRuntimeEvent);
          resolve(answers);
        };
        abort = () => finish({});

        context.pendingUserInputs.set(requestId, { resolve: finish });
        if (typeof input.opts?.timeout === "number" && input.opts.timeout > 0) {
          timeoutId = setTimeout(abort, input.opts.timeout);
        }
        input.opts?.signal?.addEventListener("abort", abort, { once: true });

        offerRuntimeEvent({
          ...makeEventBase(context),
          type: "user-input.requested",
          requestId: runtimeRequestId,
          payload: { questions: [input.question] },
          raw: {
            source: "pi.sdk.event",
            method: input.method,
            payload: input.rawPayload ?? { requestId, question: input.question },
          },
        } satisfies ProviderRuntimeEvent);
      });
    };

    // Bridges the common Pi extension UI primitives onto Synara's existing
    // pending user-input flow; terminal/TUI-only APIs remain no-op by design.
    const makePiExtensionUIContext = (context: PiSessionContext): ExtensionUIContext => {
      const unsupportedWarnings = new Set<string>();
      const warnUnsupported = (method: string) => {
        if (unsupportedWarnings.has(method)) return;
        unsupportedWarnings.add(method);
        // Terminal-only extension chrome is a developer concern, not transcript content.
        Effect.runFork(
          Effect.logDebug("pi.extension_ui_unsupported", {
            threadId: context.session.threadId,
            method,
          }),
        );
      };
      const uiContext: ExtensionUIContext = {
        async select(title, options, opts) {
          const questionId = "selection";
          const optionMappings = makePiUserInputOptions(options);
          const answers = await requestPiExtensionUserInput(context, {
            method: "extension/ui/select",
            opts,
            question: {
              id: questionId,
              header: trimPiDisplayText(title) ?? "Pi plugin",
              question: trimPiDisplayText(title) ?? "Choose an option.",
              options: optionMappings.map((mapping) => mapping.option),
            },
            rawPayload: { title, options },
          });
          const answer = firstPiUserInputAnswer(answers, questionId);
          return optionMappings.find((mapping) => mapping.option.label === answer)?.value;
        },
        async confirm(title, message, opts) {
          const questionId = "confirmation";
          const answers = await requestPiExtensionUserInput(context, {
            method: "extension/ui/confirm",
            opts,
            question: {
              id: questionId,
              header: trimPiDisplayText(title) ?? "Pi plugin",
              question:
                trimPiDisplayText(message) ?? trimPiDisplayText(title) ?? "Confirm this action?",
              options: [makePiUserInputOption("Yes"), makePiUserInputOption("No")],
            },
            rawPayload: { title, message },
          });
          return firstPiUserInputAnswer(answers, questionId) === "Yes";
        },
        async input(title, placeholder, opts) {
          const questionId = "input";
          const answers = await requestPiExtensionUserInput(context, {
            method: "extension/ui/input",
            opts,
            question: {
              id: questionId,
              header: trimPiDisplayText(title) ?? "Pi plugin",
              question:
                trimPiDisplayText(placeholder) ?? trimPiDisplayText(title) ?? "Type a response.",
              options: [],
            },
            rawPayload: { title, placeholder },
          });
          return firstPiUserInputAnswer(answers, questionId);
        },
        notify(message, type = "info") {
          const normalized = trimPiDisplayText(message);
          if (!normalized) return;
          offerRuntimeEvent({
            ...makeEventBase(context),
            type: "runtime.warning",
            payload: { message: normalized, detail: { type } },
            raw: {
              source: "pi.sdk.event",
              method: "extension/ui/notify",
              payload: { message: normalized, type },
            },
          } satisfies ProviderRuntimeEvent);
        },
        onTerminalInput() {
          warnUnsupported("onTerminalInput");
          return () => undefined;
        },
        // Pi extensions use status and working-message callbacks for terminal
        // chrome. Synara has its own working header; neither belongs in the
        // transcript as a fake tool call.
        setStatus() {},
        setWorkingMessage() {},
        setWorkingVisible() {},
        setWorkingIndicator() {},
        setHiddenThinkingLabel() {},
        setWidget() {
          warnUnsupported("setWidget");
        },
        setFooter() {
          warnUnsupported("setFooter");
        },
        setHeader() {
          warnUnsupported("setHeader");
        },
        // The browser owns document/thread chrome; do not turn terminal title
        // changes into transcript rows.
        setTitle() {},
        async custom() {
          warnUnsupported("custom");
          return undefined as never;
        },
        pasteToEditor() {
          warnUnsupported("pasteToEditor");
        },
        setEditorText() {
          warnUnsupported("setEditorText");
        },
        getEditorText() {
          return "";
        },
        editor(title, prefill) {
          return uiContext.input(title, prefill);
        },
        addAutocompleteProvider() {
          warnUnsupported("addAutocompleteProvider");
        },
        setEditorComponent() {
          warnUnsupported("setEditorComponent");
        },
        getEditorComponent() {
          return undefined;
        },
        theme: PLAIN_PI_EXTENSION_THEME,
        getAllThemes() {
          return [];
        },
        getTheme() {
          return undefined;
        },
        setTheme() {
          return { success: false, error: "Synara does not expose Pi themes." };
        },
        getToolsExpanded() {
          return false;
        },
        setToolsExpanded() {},
      };
      return uiContext;
    };

    /**
     * Reinstall the Synara gateway tools against the rotated credential. The
     * bearer swap in completePrompt already keeps existing closures authorized;
     * this tail only rebuilds definitions when the per-rotation tools/list
     * catalog actually differs from what is installed. A diff that is only
     * logged and never installed would leave the model calling stale tools.
     */
    const reinstallPiGatewayTools = (context: PiSessionContext): void => {
      const lease = context.gatewaySessionLease;
      const connection = context.gatewayConnection;
      if (!lease || !connection) return;
      const threadId = context.session.threadId;
      Effect.runFork(
        Effect.promise(async () => {
          if (context.stopped || sessions.get(threadId) !== context) return;
          if (context.gatewaySessionLease !== lease || context.gatewayConnection !== connection) {
            return;
          }
          const fetchOptions =
            options?.agentGatewayFetch === undefined ? {} : { fetch: options.agentGatewayFetch };
          let freshNames: string[];
          try {
            const catalog = await listAgentGatewayMcpTools({ connection, ...fetchOptions });
            freshNames = catalog.map((tool) => tool.name);
          } catch {
            // Catalog unreadable: the installed definitions stay valid through
            // the rotated bearer, so keep them and stay available.
            return;
          }
          const installedNames = new Set(context.gatewayTools.map((tool) => tool.name));
          // Include enabled-session specialist forwarders in both sides of
          // this comparison. Off sessions still install no Computer schemas;
          // activation changes restart/resume at the reactor's turn boundary.
          const freshNameSet = piInstalledGatewayToolNames(freshNames);
          const sameCatalog =
            installedNames.size === freshNameSet.size &&
            [...freshNameSet].every((name) => installedNames.has(name));
          if (sameCatalog) return;
          let rebuilt: ReadonlyArray<ToolDefinition>;
          try {
            rebuilt = await buildPiAgentGatewayCustomTools({
              connection,
              defineTool: context.gatewayDefineTool,
              enableComputerControl: context.enableComputerControl === true,
              ...fetchOptions,
            });
          } catch (cause) {
            // Rotation must never silently drop computer:*: the installed
            // definitions stay valid through the rotated bearer, so keep them
            // and stay available. Session start releases the lease on a bad
            // catalog because nothing is installed yet; here clearing would
            // revoke working control mid-session.
            offerRuntimeEvent({
              ...makeEventBase(context, { includeTurnId: false }),
              type: "runtime.warning",
              payload: {
                message:
                  "Pi could not refresh the Synara gateway tool catalog after rotation; keeping the previous tools.",
                detail: { method: "gateway/rotate", cause: toMessage(cause, "refresh failed") },
              },
              raw: {
                source: "pi.sdk.event",
                method: "gateway/rotate",
                payload: { cause: cause ?? null },
              },
            } satisfies ProviderRuntimeEvent);
            return;
          }
          if (context.stopped || sessions.get(threadId) !== context) return;
          if (context.gatewaySessionLease !== lease || context.gatewayConnection !== connection) {
            return;
          }
          const rebuiltByName = new Map(rebuilt.map((tool) => [tool.name, tool]));
          const nextInstalled: ToolDefinition[] = [];
          for (const installed of context.gatewayTools) {
            const fresh = rebuiltByName.get(installed.name);
            if (!fresh) continue;
            // Mutate in place: the Pi SDK holds these same definition objects
            // and exposes no post-construction registration API.
            for (const key of Object.keys(installed)) {
              delete (installed as unknown as Record<string, unknown>)[key];
            }
            Object.assign(installed, fresh);
            nextInstalled.push(installed);
            rebuiltByName.delete(installed.name);
          }
          // Added tools cannot join the SDK's already-built registry; the
          // context still tracks them truthfully for future rotations, and a
          // warning names them so a newly-appearing computer:* is never a
          // silent gap until the session restarts.
          const addedNames = [...rebuiltByName.keys()];
          for (const added of rebuiltByName.values()) nextInstalled.push(added);
          context.gatewayTools = nextInstalled;
          context.gatewayControlAvailable = nextInstalled.length > 0;
          const removed = [...installedNames].filter((name) => !freshNameSet.has(name));
          const droppedComputer = removed.filter((name) => name.startsWith("computer"));
          const addedComputer = addedNames.filter((name) => name.startsWith("computer"));
          if (addedNames.length > 0 || droppedComputer.length > 0) {
            offerRuntimeEvent({
              ...makeEventBase(context, { includeTurnId: false }),
              type: "runtime.warning",
              payload: {
                message:
                  "Pi gateway tool catalog changed after rotation; added tools need a session restart before the model can call them.",
                detail: {
                  method: "gateway/rotate",
                  ...(addedNames.length > 0 ? { added: addedNames } : {}),
                  ...(removed.length > 0 ? { removed } : {}),
                  ...(addedComputer.length > 0 ? { addedComputer } : {}),
                  ...(droppedComputer.length > 0 ? { droppedComputer } : {}),
                },
              },
              raw: {
                source: "pi.sdk.event",
                method: "gateway/rotate",
                payload: { added: addedNames, removed },
              },
            } satisfies ProviderRuntimeEvent);
          }
          if (removed.length > 0) {
            try {
              context.runtime.session.setActiveToolsByName(
                context.runtime.session
                  .getActiveToolNames()
                  .filter((name) => !removed.includes(name)),
              );
            } catch {
              // Best effort: the definitions are already dropped from the context.
            }
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("pi.agent_gateway.tool_reinstall_failed", { threadId, cause }),
          ),
        ),
      );
    };

    // SDK messages end independently of the prompt's retries and tool loop.
    // Keep prompt settlement as a fallback for failures without message_end.
    const completeMessageItems = (
      context: PiSessionContext,
      failed: boolean,
      raw: ProviderRuntimeEvent["raw"],
    ) => {
      if (context.activeAssistantItemId) {
        offerRuntimeEvent({
          ...makeEventBase(context),
          itemId: context.activeAssistantItemId,
          type: "item.completed",
          payload: {
            itemType: "assistant_message",
            status: failed ? "failed" : "completed",
            title: "Assistant",
          },
          raw,
        } satisfies ProviderRuntimeEvent);
      }
      if (context.activeReasoningItemId) {
        offerRuntimeEvent({
          ...makeEventBase(context),
          itemId: context.activeReasoningItemId,
          type: "item.completed",
          payload: {
            itemType: "reasoning",
            status: failed ? "failed" : "completed",
            title: "Reasoning",
          },
          raw,
        } satisfies ProviderRuntimeEvent);
      }
      context.activeAssistantItemId = undefined;
      context.activeReasoningItemId = undefined;
    };

    const completePrompt = (
      context: PiSessionContext,
      turnId: TurnId,
      errorMessage: string | undefined,
      cause?: unknown,
    ) => {
      if (context.stopped || context.activeTurnId !== turnId) return;
      if (context.pendingAbortTurnId === turnId) context.pendingAbortTurnId = undefined;
      const raw = {
        source: "pi.sdk.event" as const,
        method: "prompt",
        payload: cause ?? {},
      };
      const stats = context.runtime.session.getSessionStats();
      const usage = normalizeTokenUsage(stats, context.runtime.session.model?.contextWindow);
      context.lastKnownTokenUsage = usage;
      const failure = errorMessage ? classifyPiTurnFailure(errorMessage) : undefined;
      const leafId = context.runtime.session.sessionManager.getLeafId();
      const turn = context.turns.find((candidate) => candidate.id === turnId);
      if (turn) turn.leafId = leafId;
      completeMessageItems(context, Boolean(errorMessage), raw);
      if (usage) {
        offerRuntimeEvent({
          ...makeEventBase(context),
          type: "thread.token-usage.updated",
          payload: { usage },
          raw,
        } satisfies ProviderRuntimeEvent);
      }
      if (errorMessage && failure?.state === "failed") {
        offerRuntimeError(context, {
          message: errorMessage,
          method: "prompt",
          cause,
        });
      }
      const completionBase = makeEventBase(context);
      if (context.gatewaySessionLease && context.gatewayConnection) {
        const outgoingLease = context.gatewaySessionLease;
        const drainage = outgoingLease.retireTurn(turnId);
        outgoingLease.release();
        // The replacement derives from the facts stashed at dispatch time, not
        // the start snapshot and not a fresh derivation.
        const replacementLease = acquireAgentGatewaySessionLease(
          agentGatewayCredentials,
          context.session.threadId,
          PROVIDER,
          context.gatewayCapabilityInput,
        );
        if (replacementLease) {
          context.gatewaySessionLease = replacementLease;
          // Installed gateway tools close over this object, so mutating it in
          // place keeps their bearer current without re-registration.
          Object.assign(context.gatewayConnection, replacementLease.connection);
          // Published before turn.completed below: guidance for the next turn
          // reads the new rotation's availability, never the retired one. The
          // reinstall tail corrects this once the fresh catalog is known.
          context.gatewayControlAvailable = true;
          reinstallPiGatewayTools(context);
        } else {
          delete context.gatewaySessionLease;
          delete context.gatewayConnection;
          context.gatewayControlAvailable = false;
          const rotationTurnId = TurnId.makeUnsafe(crypto.randomUUID());
          offerRuntimeEvent({
            ...makeEventBase(context, { includeTurnId: false }),
            turnId: rotationTurnId,
            type: "runtime.error",
            payload: {
              message:
                "Pi could not rotate the Synara gateway credential after the turn; Synara tools are unavailable until the session restarts.",
              class: classifyPiRuntimeError("gateway credential rotation failed"),
            },
            raw: {
              source: "pi.sdk.event",
              method: "gateway/rotate",
              payload: { turnId },
            },
          } satisfies ProviderRuntimeEvent);
        }
        Effect.runFork(
          Effect.promise(() => drainage).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("pi.agent_gateway.turn_retirement_failed", { turnId, cause }),
            ),
          ),
        );
      }
      context.activeTurnId = undefined;
      delete context.activeTurnErrorMessage;
      context.activeAssistantItemId = undefined;
      context.activeReasoningItemId = undefined;
      context.activeToolItems.clear();
      context.session = makeSessionSnapshot(context, new Date().toISOString());
      offerRuntimeEvent({
        ...completionBase,
        type: "turn.completed",
        payload:
          errorMessage && failure
            ? {
                state: failure.state,
                stopReason: failure.stopReason,
                errorMessage,
                usage: stats,
              }
            : { state: "completed", stopReason: null, usage: stats },
        raw,
      } satisfies ProviderRuntimeEvent);
    };

    const startPrompt = (
      context: PiSessionContext,
      turnId: TurnId,
      text: string,
      images: ImageContent[],
    ) => {
      delete context.activeTurnErrorMessage;
      // Marks the prompt as dispatched-but-not-yet-streaming: the SDK's
      // isStreaming flag only flips deep inside prompt()'s async preflight, so
      // a concurrent sendTurn/steerTurn must not read the gap as "settled".
      context.promptCommitting = turnId;
      let resolveCommit!: () => void;
      const committed = new Promise<void>((resolve) => {
        resolveCommit = resolve;
      });
      context.promptCommit = committed;
      let commitSettled = false;
      const settled = () => {
        if (commitSettled) return;
        commitSettled = true;
        if (context.promptCommitting === turnId) context.promptCommitting = undefined;
        if (context.promptCommit === committed) context.promptCommit = undefined;
        resolveCommit();
      };
      // A prompt owns all SDK retries, compaction and queued continuations.
      // agent_end is per attempt; agent_settled also fires before a rejection.
      void context.runtime.session
        .prompt(text, {
          ...(images.length > 0 ? { images } : {}),
          // Release a waiting dispatch once prompt() either commits its own
          // run or handles the input without a run. A rejected preflight is
          // released by the promise rejection path below.
          preflightResult: (success) => {
            if (success) settled();
          },
        })
        .then(
          () => {
            settled();
            completePrompt(context, turnId, context.activeTurnErrorMessage);
          },
          (cause) => {
            settled();
            completePrompt(context, turnId, toMessage(cause, "Pi turn failed."), cause);
          },
        );
    };

    const awaitPromptCommit = (context: PiSessionContext) => {
      const pending = context.promptCommit;
      return pending === undefined
        ? Effect.void
        : Effect.promise(() => pending).pipe(Effect.uninterruptible);
    };

    // A turn whose run fully settled but whose completion is still queued on
    // the prompt() promise is stale — close it out so the next dispatch starts
    // clean instead of joining a dead turn. A still-committing prompt
    // (isStreaming has not flipped yet) is live, not stale.
    const closeSettledActiveTurn = (context: PiSessionContext) => {
      const turnId = context.activeTurnId;
      if (
        turnId === undefined ||
        context.runtime.session.isStreaming ||
        context.promptCommitting === turnId
      ) {
        return;
      }
      completePrompt(context, turnId, context.activeTurnErrorMessage);
    };

    const buildProviderText = (context: PiSessionContext, text: string) =>
      buildPiTurnPrompt(context, {
        text,
        gatewayControlAvailable: context.gatewayControlAvailable,
      });

    const sendTurnBusyError = () =>
      new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "sendTurn",
        issue: "A Pi turn is already active for this thread.",
      });

    const applyPiModelSelection = (context: PiSessionContext, selection: PiModelSelection) =>
      Effect.gen(function* () {
        const model = findModelInRegistry(context.modelRegistry, selection.model);
        if (!model) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "model/set",
            issue: `Pi model '${selection.model}' is not available. Use a discovered model or a provider-qualified custom model slug like 'openai/gpt-5.5'.`,
          });
        }
        yield* Effect.tryPromise({
          try: () => context.runtime.session.setModel(model),
          catch: (cause) =>
            new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "model/set",
              detail: toMessage(cause, "Failed to set Pi model."),
              cause,
            }),
        });
        const thinkingLevel = normalizePiThinkingLevel(selection.options?.thinkingLevel);
        if (thinkingLevel) {
          context.runtime.session.setThinkingLevel(thinkingLevel);
        }
      });

    // /reload only exists as a bare text command — attachments make it a prompt.
    const isPiReloadPayload = (payload: { text: string; images: ImageContent[] }) =>
      payload.images.length === 0 && isPiReloadCommand(payload.text);

    const queuePiFollowUp = (
      context: PiSessionContext,
      payload: { text: string; images: ImageContent[] },
    ) =>
      Effect.tryPromise({
        try: () =>
          context.runtime.session.followUp(
            buildProviderText(context, payload.text),
            payload.images,
          ),
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "turn/followUp",
            detail: toMessage(cause, "Failed to queue Pi follow-up."),
            cause,
          }),
      });

    const steerPiTurn = (context: PiSessionContext, text: string, images: ImageContent[]) =>
      Effect.tryPromise({
        try: () => context.runtime.session.steer(text, images),
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "turn/steer",
            detail: toMessage(cause, "Failed to steer Pi turn."),
            cause,
          }),
      });

    const runPiReload = (context: PiSessionContext, command: string) =>
      Effect.gen(function* () {
        offerRuntimeEvent({
          ...makeEventBase(context),
          type: "turn.started",
          payload: {
            ...(context.runtime.session.model
              ? {
                  model: `${context.runtime.session.model.provider}/${context.runtime.session.model.id}`,
                }
              : {}),
            effort: context.runtime.session.thinkingLevel,
          },
          raw: { source: "pi.sdk.event", method: "reload", payload: { command } },
        } satisfies ProviderRuntimeEvent);
        yield* Effect.tryPromise({
          try: () => context.runtime.session.reload(),
          catch: (cause) =>
            new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "session/reload",
              detail: toMessage(cause, "Failed to reload Pi resources."),
              cause,
            }),
        }).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              const message = error.message;
              offerRuntimeEvent({
                ...makeEventBase(context),
                type: "turn.completed",
                payload: { state: "failed", stopReason: "error", errorMessage: message },
                raw: { source: "pi.sdk.event", method: "reload", payload: error },
              } satisfies ProviderRuntimeEvent);
              offerRuntimeError(context, {
                message,
                method: "session/reload",
                cause: error,
              });
              yield* cancelAgentGatewayTurn(context.gatewaySessionLease, context.activeTurnId);
              context.activeTurnId = undefined;
              context.session = makeSessionSnapshot(context, new Date().toISOString());
              return yield* Effect.fail(error);
            }),
          ),
        );
        offerRuntimeEvent({
          ...makeEventBase(context),
          type: "turn.completed",
          payload: { state: "completed", stopReason: "reload" },
          raw: { source: "pi.sdk.event", method: "reload", payload: { command } },
        } satisfies ProviderRuntimeEvent);
        yield* cancelAgentGatewayTurn(context.gatewaySessionLease, context.activeTurnId);
        context.activeTurnId = undefined;
        context.session = makeSessionSnapshot(context, new Date().toISOString());
      });

    const dispatchResult = (context: PiSessionContext, turnId: TurnId) => ({
      threadId: context.session.threadId,
      turnId,
      resumeCursor: getSessionFile(context.runtime.session),
    });

    const recordItem = (context: PiSessionContext, item: unknown, toolCallId?: string) => {
      const turn = context.activeTurnId
        ? context.turns.find((candidate) => candidate.id === context.activeTurnId)
        : context.turns.at(-1);
      if (!turn) return;
      if (toolCallId !== undefined) {
        const index = turn.toolItemIndexes.get(toolCallId);
        if (index !== undefined) {
          const previous = turn.items[index];
          turn.items[index] =
            isRecord(previous) && isRecord(item) ? { ...previous, ...item } : item;
          return;
        }
        turn.toolItemIndexes.set(toolCallId, turn.items.length);
      }
      turn.items.push(item);
    };

    const requireSession = Effect.fn("PiAdapter.requireSession")(function* (threadId: ThreadId) {
      const context = sessions.get(threadId);
      if (!context) {
        return yield* new ProviderAdapterSessionNotFoundError({ provider: PROVIDER, threadId });
      }
      if (context.stopped) {
        return yield* new ProviderAdapterSessionClosedError({ provider: PROVIDER, threadId });
      }
      return context;
    });

    const abortSessionTurn = (context: PiSessionContext) => {
      // Otherwise the SDK can start a queued continuation after aborting backoff.
      context.runtime.session.clearQueue();
      return context.runtime.session.abort();
    };

    // prompt()'s async preflight leaves no run for abort() to reach — an
    // interrupt in that window would no-op and the turn would start anyway.
    // Defer it: agent_start fires the abort once the run actually commits.
    const interruptActiveTurn = (context: PiSessionContext) => {
      const turnId = context.activeTurnId;
      if (
        turnId !== undefined &&
        context.promptCommitting === turnId &&
        !context.runtime.session.isStreaming
      ) {
        context.pendingAbortTurnId = turnId;
        // There is no agent run to abort yet, but prompt preflight may be
        // compacting. Abort that work now and keep the deferred run abort.
        return abortSessionTurn(context);
      }
      return abortSessionTurn(context);
    };

    const disposeSessionContext = async (context: PiSessionContext) => {
      try {
        // Stop retry and queued continuation before waiting for gateway drainage.
        context.runtime.session.clearQueue();
        context.runtime.session.abortRetry();
        await Effect.runPromise(
          cancelAgentGatewayTurn(context.gatewaySessionLease, context.activeTurnId),
        );
        context.unsubscribe?.();
        context.unsubscribe = undefined;
        for (const pending of Array.from(context.pendingUserInputs.values())) {
          pending.resolve({});
        }
        context.pendingUserInputs.clear();
        context.stopped = true;
        let runtimeFailure: unknown;
        try {
          await context.runtime.dispose();
        } catch (cause) {
          runtimeFailure = cause;
        }
        let processFailure: unknown;
        try {
          await context.processSupervisor.teardownAll();
        } catch (cause) {
          processFailure = cause;
        }
        if (runtimeFailure !== undefined && processFailure !== undefined) {
          throw new AggregateError(
            [runtimeFailure, processFailure],
            "Failed to dispose the Pi runtime and prove its subprocess trees exited.",
          );
        }
        if (processFailure !== undefined) throw processFailure;
        if (runtimeFailure !== undefined) throw runtimeFailure;
      } finally {
        context.gatewaySessionLease?.release();
        delete context.gatewaySessionLease;
      }
    };

    const handleMessageUpdate = (
      context: PiSessionContext,
      event: Extract<AgentSessionEvent, { type: "message_update" }>,
    ) => {
      if (event.message.role !== "assistant") return;
      const update = event.assistantMessageEvent;
      if (update.type === "text_delta") {
        if (!context.activeAssistantItemId) {
          context.activeAssistantItemId = RuntimeItemId.makeUnsafe(
            `pi-assistant-${crypto.randomUUID()}`,
          );
          offerRuntimeEvent({
            ...makeEventBase(context),
            itemId: context.activeAssistantItemId,
            type: "item.started",
            payload: { itemType: "assistant_message", status: "inProgress", title: "Assistant" },
            raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
          } satisfies ProviderRuntimeEvent);
        }
        recordItem(context, { type: "assistant_message", delta: update.delta });
        offerRuntimeEvent({
          ...makeEventBase(context),
          itemId: context.activeAssistantItemId,
          type: "content.delta",
          payload: {
            streamKind: "assistant_text",
            delta: update.delta,
            contentIndex: update.contentIndex,
          },
          raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
        } satisfies ProviderRuntimeEvent);
        return;
      }
      if (update.type === "thinking_delta") {
        if (!context.activeReasoningItemId) {
          context.activeReasoningItemId = RuntimeItemId.makeUnsafe(
            `pi-reasoning-${crypto.randomUUID()}`,
          );
          offerRuntimeEvent({
            ...makeEventBase(context),
            itemId: context.activeReasoningItemId,
            type: "item.started",
            payload: { itemType: "reasoning", status: "inProgress", title: "Reasoning" },
            raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
          } satisfies ProviderRuntimeEvent);
        }
        recordItem(context, { type: "reasoning", delta: update.delta });
        offerRuntimeEvent({
          ...makeEventBase(context),
          itemId: context.activeReasoningItemId,
          type: "content.delta",
          payload: {
            streamKind: "reasoning_text",
            delta: update.delta,
            contentIndex: update.contentIndex,
          },
          raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
        } satisfies ProviderRuntimeEvent);
      }
    };

    const handleSessionEvent = (context: PiSessionContext, event: AgentSessionEvent) => {
      switch (event.type) {
        case "agent_start":
          if (
            context.pendingAbortTurnId !== undefined &&
            context.pendingAbortTurnId === context.activeTurnId
          ) {
            // The committing prompt just started its run — land the interrupt
            // that was deferred because abort() had nothing to reach yet.
            void abortSessionTurn(context).catch((cause) => {
              offerRuntimeError(context, {
                message: toMessage(cause, "Failed to interrupt Pi turn."),
                method: "turn/interrupt",
                cause,
              });
            });
          }
          offerRuntimeEvent({
            ...makeEventBase(context),
            type: "thread.state.changed",
            payload: { state: "active" },
            raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
          } satisfies ProviderRuntimeEvent);
          return;
        case "turn_start":
          offerRuntimeEvent({
            ...makeEventBase(context),
            type: "turn.started",
            payload: {
              ...(context.runtime.session.model
                ? {
                    model: `${context.runtime.session.model.provider}/${context.runtime.session.model.id}`,
                  }
                : {}),
              effort: context.runtime.session.thinkingLevel,
            },
            raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
          } satisfies ProviderRuntimeEvent);
          return;
        case "message_end":
          if (event.message.role === "assistant") {
            completeMessageItems(
              context,
              event.message.stopReason === "error" || event.message.stopReason === "aborted",
              { source: "pi.sdk.event", messageType: event.type, payload: event },
            );
          }
          return;
        case "message_update":
          handleMessageUpdate(context, event);
          return;
        case "tool_execution_start": {
          const itemId = RuntimeItemId.makeUnsafe(`pi-tool-${event.toolCallId}`);
          const tracked: PiTrackedToolCall = {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            args: event.args,
            itemId,
            itemType: toolItemType(event.toolName),
          };
          context.activeToolItems.set(event.toolCallId, tracked);
          const title = toolTitle(event.toolName, event.args);
          recordItem(
            context,
            {
              type: "tool_call",
              callId: event.toolCallId,
              status: "started",
              toolName: event.toolName,
              args: event.args,
            },
            event.toolCallId,
          );
          offerRuntimeEvent({
            ...makeEventBase(context),
            itemId,
            providerRefs: { providerItemId: ProviderItemId.makeUnsafe(event.toolCallId) },
            type: "item.started",
            payload: {
              itemType: tracked.itemType,
              status: "inProgress",
              title,
              data: toolLifecycleData({
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                args: event.args,
              }),
            },
            raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
          } satisfies ProviderRuntimeEvent);
          return;
        }
        case "tool_execution_update": {
          const tracked = context.activeToolItems.get(event.toolCallId);
          if (!tracked) return;
          const detail = textFromToolResult(event.partialResult);
          recordItem(
            context,
            {
              type: "tool_call",
              callId: event.toolCallId,
              status: "updated",
              toolName: event.toolName,
              args: tracked.args,
              output: detail,
            },
            event.toolCallId,
          );
          offerRuntimeEvent({
            ...makeEventBase(context),
            itemId: tracked.itemId,
            providerRefs: { providerItemId: ProviderItemId.makeUnsafe(event.toolCallId) },
            type: "item.updated",
            payload: {
              itemType: tracked.itemType,
              status: "inProgress",
              title: toolTitle(event.toolName, tracked.args),
              ...(detail ? { detail } : {}),
              data: toolLifecycleData({
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                args: tracked.args,
                partialResult: event.partialResult,
              }),
            },
            raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
          } satisfies ProviderRuntimeEvent);
          return;
        }
        case "tool_execution_end": {
          const tracked = context.activeToolItems.get(event.toolCallId) ?? {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            args: undefined,
            itemId: RuntimeItemId.makeUnsafe(`pi-tool-${event.toolCallId}`),
            itemType: toolItemType(event.toolName),
          };
          context.activeToolItems.delete(event.toolCallId);
          const detail = textFromToolResult(event.result);
          recordItem(
            context,
            {
              type: "tool_call",
              callId: event.toolCallId,
              status: event.isError ? "failed" : "completed",
              toolName: event.toolName,
              ...(tracked.args !== undefined ? { args: tracked.args } : {}),
              output: detail,
              result: event.result,
            },
            event.toolCallId,
          );
          offerRuntimeEvent({
            ...makeEventBase(context),
            itemId: tracked.itemId,
            providerRefs: { providerItemId: ProviderItemId.makeUnsafe(event.toolCallId) },
            type: "item.completed",
            payload: {
              itemType: tracked.itemType,
              status: event.isError ? "failed" : "completed",
              title: toolTitle(event.toolName, tracked.args),
              ...(detail ? { detail } : {}),
              data: toolLifecycleData({
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                args: tracked.args,
                result: event.result,
                isError: event.isError,
              }),
            },
            raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
          } satisfies ProviderRuntimeEvent);
          return;
        }
        case "compaction_start": {
          const itemId = RuntimeItemId.makeUnsafe(`pi-compaction-${crypto.randomUUID()}`);
          offerRuntimeEvent({
            ...makeEventBase(context),
            itemId,
            type: "item.updated",
            payload: {
              itemType: "context_compaction",
              status: "inProgress",
              title: "Compacting context",
            },
            raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
          } satisfies ProviderRuntimeEvent);
          return;
        }
        case "compaction_end": {
          const itemId = RuntimeItemId.makeUnsafe(`pi-compaction-${crypto.randomUUID()}`);
          offerRuntimeEvent({
            ...makeEventBase(context),
            itemId,
            type: "item.completed",
            payload: {
              itemType: "context_compaction",
              status: event.aborted ? "failed" : "completed",
              title: "Context compacted",
              data: event,
            },
            raw: { source: "pi.sdk.event", messageType: event.type, payload: event },
          } satisfies ProviderRuntimeEvent);
          return;
        }
        case "agent_end": {
          // Capture this run's outcome without settling its retries/continuations.
          // A handled extension command may resolve without running the agent.
          const errorMessage = context.runtime.session.agent.state.errorMessage;
          if (errorMessage) context.activeTurnErrorMessage = errorMessage;
          else delete context.activeTurnErrorMessage;
          return;
        }
        case "auto_retry_start": {
          const delaySecs = event.delayMs / 1000;
          offerPiRetryWarning(context, {
            message: `Pi retrying after provider error (attempt ${event.attempt}/${event.maxAttempts}, retrying in ${delaySecs.toFixed(delaySecs < 10 ? 1 : 0)}s): ${event.errorMessage}`,
            method: "prompt/retry",
            messageType: event.type,
            detail: event,
          });
          return;
        }
        case "auto_retry_end": {
          // Cancelling backoff resolves prompt() without another agent_end,
          // while agent.state.errorMessage still contains the provider error.
          if (!event.success && event.finalError === "Retry cancelled") {
            context.activeTurnErrorMessage = event.finalError;
          }
          return;
        }
        default:
          return;
      }
    };

    const createSdkRuntime = async (input: {
      sdk: PiCodingAgentModule;
      importPackage: PiPackageImporter;
      cwd: string;
      agentDir: string;
      environment?: Readonly<Record<string, string>>;
      instanceId?: string;
      sessionManager: SessionManager;
      modelId?: string;
      thinkingLevel?: ThinkingLevel;
      processSupervisor: PiBashProcessSupervisor;
      gatewayTools?: ReadonlyArray<ToolDefinition>;
      signal?: AbortSignal;
      noExtensions?: boolean;
    }) => {
      const modelRuntime = await createPiModelRuntime(
        input.agentDir,
        input.sdk,
        input.importPackage,
        input.signal,
        input.environment,
        input.instanceId,
        { stateDir: serverConfig.stateDir, homeDir: serverConfig.homeDir },
      );
      input.signal?.throwIfAborted();
      const createRuntime: CreateAgentSessionRuntimeFactory = async ({
        cwd,
        agentDir,
        sessionManager,
        sessionStartEvent,
      }) => {
        const services = await input.sdk.createAgentSessionServices({
          cwd,
          agentDir,
          modelRuntime,
          resourceLoaderOptions: {
            extensionFactories: makePiBuiltInExtensionFactories(input.sdk),
            ...(input.noExtensions ? { noExtensions: true } : {}),
          },
        });
        const registry = modelRegistryFacade(services.modelRuntime, input.sdk);
        const requested = parseModelReference(input.modelId);
        if (
          requested?.provider === "openrouter" &&
          !registry.find(requested.provider, requested.id)
        ) {
          await refreshPiOpenRouterModels(services.modelRuntime, input.importPackage, {
            environment: input.environment,
            instanceId: input.instanceId,
          });
        }
        const model = findModelInRegistry(registry, input.modelId);
        if (input.modelId && !model) {
          throw new Error(
            `Pi model '${input.modelId}' is not available. Use a discovered model or a provider-qualified custom model slug like 'openai/gpt-5.5'.`,
          );
        }
        const shellPath = services.settingsManager.getShellPath();
        const commandPrefix = services.settingsManager.getShellCommandPrefix();
        input.processSupervisor.setShellPath(shellPath);
        return {
          ...(await input.sdk.createAgentSessionFromServices({
            services,
            sessionManager,
            ...(sessionStartEvent ? { sessionStartEvent } : {}),
            ...(model ? { model } : {}),
            thinkingLevel: input.thinkingLevel ?? DEFAULT_PI_THINKING_LEVEL,
            customTools: [
              input.sdk.defineTool(
                input.sdk.createBashToolDefinition(cwd, {
                  operations: input.processSupervisor.operations,
                  ...(commandPrefix === undefined ? {} : { commandPrefix }),
                  ...(shellPath === undefined ? {} : { shellPath }),
                }),
              ),
              ...(input.gatewayTools ?? []),
            ],
          })),
          services,
          diagnostics: services.diagnostics,
        };
      };
      const runtime = await input.sdk.createAgentSessionRuntime(createRuntime, {
        cwd: input.sessionManager.getCwd(),
        agentDir: input.agentDir,
        sessionManager: input.sessionManager,
      });
      return {
        runtime,
        modelRegistry: modelRegistryFacade(runtime.services.modelRuntime, input.sdk),
      };
    };

    const startSessionUnlocked = (
      input: Parameters<PiAdapterShape["startSession"]>[0],
      noExtensions: boolean,
      providerInstanceId: ProviderSession["providerInstanceId"],
    ) =>
      Effect.gen(function* () {
        const cwd = trimToUndefined(input.cwd) ?? serverConfig.cwd;
        const piOptions = input.providerOptions?.pi;
        const piEnvironment = piOptions?.environment;
        const isolatedAccount =
          piEnvironment !== undefined ||
          (providerInstanceId !== undefined && providerInstanceId !== PROVIDER);
        const sessionFile = extractResumeSessionFile(input.resumeCursor);
        const modelId =
          input.modelSelection?.provider === "pi" ? input.modelSelection.model : undefined;
        const thinkingLevel =
          input.modelSelection?.provider === "pi"
            ? normalizePiThinkingLevel(input.modelSelection.options?.thinkingLevel)
            : undefined;
        const existingContext = sessions.get(input.threadId);
        if (existingContext) {
          yield* Effect.tryPromise({
            try: () => disposeSessionContext(existingContext),
            catch: (cause) =>
              new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "session/restart",
                detail: toMessage(cause, "Failed to dispose previous Pi session."),
                cause,
              }),
          });
          if (sessions.get(input.threadId) === existingContext) {
            sessions.delete(input.threadId);
          }
        }
        const { codingAgent: piSdk, importPackage } = yield* Effect.tryPromise({
          try: async () => {
            const sdk = await resolvePiSdk({
              binaryPath: piOptions?.binaryPath,
              environment: piEnvironment,
              instanceId: providerInstanceId,
            });
            if (isolatedAccount) await resetPiApiProviders(sdk.importPackage);
            return sdk;
          },
          catch: (cause) =>
            new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "session/start",
              detail: toMessage(cause, "Failed to load Pi SDK."),
              cause,
            }),
        });
        const processSupervisor = makePiBashProcessSupervisor({
          lowerPriority: yield* providerProcessPriorityEnabled,
          getShellConfig: () => piSdk.getShellConfig(),
          ...(piEnvironment !== undefined ? { environment: piEnvironment } : {}),
          ...(providerInstanceId !== undefined ? { instanceId: providerInstanceId } : {}),
          homeDir: serverConfig.homeDir,
          isolationRootDir: serverConfig.stateDir,
          ...(options?.spawnProcess ? { spawnProcess: options.spawnProcess } : {}),
          ...(options?.teardownProcessTree
            ? { teardownProcessTree: options.teardownProcessTree }
            : {}),
        });
        const storagePaths = makePiStoragePaths({
          agentDir: piOptions?.agentDir,
          environment: piEnvironment,
          instanceId: providerInstanceId,
          stateDir: serverConfig.stateDir,
          homeDir: serverConfig.homeDir,
          sdkAgentDir: piSdk.getAgentDir(),
        });
        const agentDir = storagePaths.agentDir;
        const sessionManager = sessionFile
          ? piSdk.SessionManager.open(sessionFile, undefined, cwd)
          : piSdk.SessionManager.create(cwd, storagePaths.sessionDir);
        const agentGatewaySessionLease = acquireAgentGatewaySessionLease(
          agentGatewayCredentials,
          input.threadId,
          PROVIDER,
          input,
        );
        const agentGatewayConnection = agentGatewaySessionLease?.connection;
        if (input.enableComputerControl === true && !agentGatewayConnection) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/start",
            detail:
              "Computer Use could not start because Pi did not receive a thread-scoped Synara gateway connection.",
          });
        }
        const gatewayTools = agentGatewayConnection
          ? yield* releaseAgentGatewaySessionLeaseOnInterrupt(
              agentGatewaySessionLease,
              Effect.tryPromise({
                try: (signal) =>
                  buildPiAgentGatewayCustomTools({
                    connection: agentGatewayConnection,
                    defineTool: (tool) => piSdk.defineTool(tool),
                    enableComputerControl: input.enableComputerControl === true,
                    signal,
                    ...(options?.agentGatewayFetch === undefined
                      ? {}
                      : { fetch: options.agentGatewayFetch }),
                  }),
                catch: (cause) => cause,
              }),
            ).pipe(
              Effect.catch((cause) =>
                Effect.sync(() => agentGatewaySessionLease?.release()).pipe(
                  Effect.andThen(
                    input.enableComputerControl === true
                      ? Effect.fail(
                          new ProviderAdapterRequestError({
                            provider: PROVIDER,
                            method: "session/start",
                            detail: `Computer Use could not start because Pi could not install Synara gateway tools: ${toMessage(cause, "Gateway setup failed.")}`,
                            cause,
                          }),
                        )
                      : Effect.logWarning(
                          "Pi could not install thread-scoped Synara gateway tools",
                          cause,
                        ),
                  ),
                  Effect.as([] as ReadonlyArray<ToolDefinition>),
                ),
              ),
            )
          : [];
        const gatewayControlAvailable = gatewayTools.length > 0;
        if (!gatewayControlAvailable) {
          agentGatewaySessionLease?.release();
        }
        const { runtime, modelRegistry } = yield* releaseAgentGatewaySessionLeaseOnInterrupt(
          agentGatewaySessionLease,
          Effect.tryPromise({
            try: (signal) =>
              createSdkRuntime({
                signal,
                sdk: piSdk,
                importPackage,
                cwd,
                agentDir,
                ...(piEnvironment !== undefined ? { environment: piEnvironment } : {}),
                ...(providerInstanceId !== undefined ? { instanceId: providerInstanceId } : {}),
                sessionManager,
                ...(noExtensions ? { noExtensions: true } : {}),
                ...(modelId ? { modelId } : {}),
                ...(thinkingLevel ? { thinkingLevel } : {}),
                processSupervisor,
                ...(gatewayControlAvailable ? { gatewayTools } : {}),
              }),
            catch: (cause) =>
              new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "session/start",
                detail: toMessage(cause, "Failed to start Pi session."),
                cause,
              }),
          }),
        ).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              agentGatewaySessionLease?.release();
            }),
          ),
        );
        const now = new Date().toISOString();
        const model = runtime.session.model
          ? `${runtime.session.model.provider}/${runtime.session.model.id}`
          : modelId;
        const resumeCursor = getSessionFile(runtime.session);
        const session: ProviderSession = {
          provider: PROVIDER,
          ...(providerInstanceId !== undefined ? { providerInstanceId } : {}),
          status: "ready",
          runtimeMode: input.runtimeMode,
          cwd,
          threadId: input.threadId,
          createdAt: now,
          updatedAt: now,
          ...(model ? { model } : {}),
          ...(resumeCursor ? { resumeCursor } : {}),
        };
        const context: PiSessionContext = {
          enableComputerControl: input.enableComputerControl === true,
          gatewayCapabilityInput: captureAgentGatewayCapabilityInput(input),
          ...(input.lifecycleGeneration !== undefined
            ? { lifecycleGeneration: input.lifecycleGeneration }
            : {}),
          runtime,
          gatewayControlAvailable,
          ...(gatewayControlAvailable && agentGatewaySessionLease
            ? {
                gatewaySessionLease: agentGatewaySessionLease,
                gatewayConnection: agentGatewayConnection!,
              }
            : {}),
          gatewayTools: [...gatewayTools],
          gatewayDefineTool: (tool) => piSdk.defineTool(tool),
          processSupervisor,
          modelRegistry,
          session,
          turns: [],
          activeTurnId: undefined,
          promptCommitting: undefined,
          promptCommit: undefined,
          pendingAbortTurnId: undefined,
          activeAssistantItemId: undefined,
          activeReasoningItemId: undefined,
          activeToolItems: new Map(),
          pendingUserInputs: new Map(),
          stopped: false,
          lastKnownTokenUsage: undefined,
          unsubscribe: undefined,
          extensionsEnabled: !noExtensions,
        };
        context.unsubscribe = runtime.session.subscribe((event) =>
          handleSessionEvent(context, event),
        );
        sessions.set(input.threadId, context);
        yield* Effect.tryPromise({
          try: () =>
            runtime.session.bindExtensions({
              uiContext: makePiExtensionUIContext(context),
              abortHandler: () => {
                void interruptActiveTurn(context).catch((cause) => {
                  offerRuntimeError(context, {
                    message: toMessage(cause, "Failed to interrupt Pi turn."),
                    method: "turn/interrupt",
                    cause,
                  });
                });
              },
            }),
          catch: (cause) =>
            new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "extension/bind",
              detail: toMessage(cause, "Failed to bind Pi extensions."),
              cause,
            }),
        }).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              yield* Effect.tryPromise({
                try: () => disposeSessionContext(context),
                catch: (cause) =>
                  new ProviderAdapterRequestError({
                    provider: PROVIDER,
                    method: "session/start-cleanup",
                    detail: toMessage(cause, "Failed to prove Pi startup cleanup completed."),
                    cause,
                  }),
              });
              if (sessions.get(input.threadId) === context) {
                sessions.delete(input.threadId);
              }
              return yield* Effect.fail(error);
            }),
          ),
        );
        const loadedExtensions = runtime.session.resourceLoader.getExtensions().extensions;
        if (loadedExtensions.length > 0) {
          const extensionNames = loadedExtensions.map(extensionDisplayName);
          offerRuntimeEvent({
            ...makeEventBase(context, { includeTurnId: false }),
            type: "runtime.warning",
            payload: {
              message:
                "Pi extensions are loaded with Synara's limited UI bridge. select/confirm/input and notifications are supported; terminal status, widgets, and editor hooks are ignored.",
              detail: {
                extensionCount: loadedExtensions.length,
                extensions: extensionNames,
              },
            },
            raw: {
              source: "pi.sdk.event",
              method: "extension/ui-limited-warning",
              payload: { extensionCount: loadedExtensions.length, extensions: extensionNames },
            },
          } satisfies ProviderRuntimeEvent);
        }
        offerRuntimeEvent({
          ...makeEventBase(context),
          type: "session.started",
          payload: { message: "Pi session started", resume: session.resumeCursor },
        } satisfies ProviderRuntimeEvent);
        offerRuntimeEvent({
          ...makeEventBase(context),
          type: "thread.started",
          payload: { providerThreadId: runtime.session.sessionId },
        } satisfies ProviderRuntimeEvent);
        const initialUsage = normalizeTokenUsage(
          runtime.session.getSessionStats(),
          runtime.session.model?.contextWindow,
        );
        context.lastKnownTokenUsage = initialUsage;
        if (initialUsage) {
          offerRuntimeEvent({
            ...makeEventBase(context),
            type: "thread.token-usage.updated",
            payload: { usage: initialUsage },
          } satisfies ProviderRuntimeEvent);
        }
        return session;
      });

    const startSession: PiAdapterShape["startSession"] = (input) => {
      const piEnvironment = input.providerOptions?.pi?.environment;
      const providerInstanceId = resolvePiStartInstanceId(input);
      const isolatedAccount =
        piEnvironment !== undefined ||
        (providerInstanceId !== undefined && providerInstanceId !== PROVIDER);
      return Effect.acquireUseRelease(
        Effect.try({
          try: () => reservePiExtensionMode(isolatedAccount, input.threadId),
          catch: (cause) =>
            new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "session/start",
              detail: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        }),
        (reservation) =>
          dispatchLock.withLock(
            input.threadId,
            startSessionUnlocked(input, reservation.noExtensions, providerInstanceId),
          ),
        (reservation) => Effect.sync(reservation.release),
      );
    };

    const buildPromptPayload = (input: {
      readonly input?: string | undefined;
      readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
    }) =>
      Effect.gen(function* () {
        const text =
          appendFileAttachmentsPromptBlock({
            text: input.input,
            attachments: input.attachments,
            attachmentsDir: serverConfig.attachmentsDir,
            include: "all-files",
          }) ?? "";
        const images = yield* Effect.forEach(
          input.attachments ?? [],
          (attachment) =>
            Effect.gen(function* () {
              if (attachment.type !== "image" || !attachment.mimeType) return undefined;
              const attachmentPath = resolveProviderAttachmentPath({
                attachmentsDir: serverConfig.attachmentsDir,
                attachment,
              });
              if (!attachmentPath) {
                return yield* new ProviderAdapterValidationError({
                  provider: PROVIDER,
                  operation: "turn/start",
                  issue: `Invalid attachment id '${attachment.id}'.`,
                });
              }
              const bytes = yield* fileSystem.readFile(attachmentPath).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapterRequestError({
                      provider: PROVIDER,
                      method: "turn/start",
                      detail: toMessage(cause, "Failed to read attachment file."),
                      cause,
                    }),
                ),
              );
              return {
                type: "image" as const,
                data: Buffer.from(bytes).toString("base64"),
                mimeType: attachment.mimeType,
              };
            }),
          { concurrency: 1 },
        );
        return {
          text,
          images: images.filter((image): image is ImageContent => image !== undefined),
        };
      });

    const sendTurn: PiAdapterShape["sendTurn"] = (input) =>
      dispatchLock.withLock(
        input.threadId,
        Effect.gen(function* () {
          const context = yield* requireSession(input.threadId);
          // Snapshot the session's computer-control fact for the turn being
          // dispatched. Credential rotation at completion consumes this stashed
          // value, not the start snapshot and not a fresh derivation. Turns
          // carry no per-turn override; the session fact is the only source.
          context.gatewayCapabilityInput = captureAgentGatewayCapabilityInput({
            enableComputerControl: context.enableComputerControl === true,
          });
          if (
            context.pendingAbortTurnId !== undefined &&
            context.pendingAbortTurnId === context.activeTurnId
          ) {
            return yield* sendTurnBusyError();
          }
          yield* awaitPromptCommit(context);
          if (input.modelSelection?.provider === "pi") {
            yield* applyPiModelSelection(context, input.modelSelection);
          }
          const payload = yield* buildPromptPayload(input);
          if (context.stopped) {
            return yield* new ProviderAdapterSessionClosedError({
              provider: PROVIDER,
              threadId: input.threadId,
            });
          }
          closeSettledActiveTurn(context);
          const liveTurnId = context.activeTurnId;
          if (liveTurnId !== undefined) {
            // A turn is active: route the send through the SDK's follow-up
            // queue instead of prompt(), which would throw the raw "Agent is
            // already processing" error mid-run.
            if (context.pendingAbortTurnId === liveTurnId || isPiReloadPayload(payload)) {
              return yield* sendTurnBusyError();
            }
            yield* queuePiFollowUp(context, payload);
            return dispatchResult(context, liveTurnId);
          }
          if (context.runtime.session.isStreaming) {
            // A run Synara did not dispatch is active (e.g. extension-triggered).
            return yield* sendTurnBusyError();
          }
          const turnId = TurnId.makeUnsafe(crypto.randomUUID());
          context.activeTurnId = turnId;
          context.turns.push({ id: turnId, items: [], toolItemIndexes: new Map() });
          context.session = makeSessionSnapshot(context, new Date().toISOString());
          if (isPiReloadPayload(payload)) {
            yield* runPiReload(context, payload.text);
            return dispatchResult(context, turnId);
          }
          startPrompt(context, turnId, buildProviderText(context, payload.text), payload.images);
          return dispatchResult(context, turnId);
        }),
      );

    const steerTurn: NonNullable<PiAdapterShape["steerTurn"]> = (input) =>
      dispatchLock.withLock(
        input.threadId,
        Effect.gen(function* () {
          const context = yield* requireSession(input.threadId);
          // Same dispatch-time snapshot as sendTurn, so a steered fresh turn
          // rotates from current facts.
          context.gatewayCapabilityInput = captureAgentGatewayCapabilityInput({
            enableComputerControl: context.enableComputerControl === true,
          });
          if (
            context.pendingAbortTurnId !== undefined &&
            context.pendingAbortTurnId === context.activeTurnId
          ) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "steerTurn",
              issue: "A Pi turn is already active for this thread.",
            });
          }
          yield* awaitPromptCommit(context);
          const payload = yield* buildPromptPayload(input);
          if (context.stopped) {
            return yield* new ProviderAdapterSessionClosedError({
              provider: PROVIDER,
              threadId: input.threadId,
            });
          }
          closeSettledActiveTurn(context);
          if (
            context.pendingAbortTurnId !== undefined &&
            context.pendingAbortTurnId === context.activeTurnId
          ) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "steerTurn",
              issue: "A Pi turn is already active for this thread.",
            });
          }
          const joinedTurnId = context.activeTurnId;
          if (joinedTurnId === undefined && context.runtime.session.isStreaming) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "steerTurn",
              issue: "A Pi turn is already active for this thread.",
            });
          }
          const providerText = buildProviderText(context, payload.text);
          const turnId = joinedTurnId ?? TurnId.makeUnsafe(crypto.randomUUID());
          if (joinedTurnId === undefined) {
            context.activeTurnId = turnId;
            context.turns.push({ id: turnId, items: [], toolItemIndexes: new Map() });
          }
          if (
            joinedTurnId !== undefined &&
            (context.runtime.session.isStreaming || context.promptCommitting === joinedTurnId)
          ) {
            yield* steerPiTurn(context, providerText, payload.images);
          } else {
            startPrompt(context, turnId, providerText, payload.images);
          }
          return dispatchResult(context, turnId);
        }),
      );

    const interruptTurn: PiAdapterShape["interruptTurn"] = (threadId, turnId) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        if (turnId !== undefined && turnId !== context.activeTurnId) {
          yield* Effect.logWarning("pi.stale_interrupt_ignored", {
            threadId,
            requestedTurnId: turnId,
            activeTurnId: context.activeTurnId,
          });
          return;
        }
        const activeTurnId = turnId ?? context.activeTurnId;
        yield* withAgentGatewayTurnCancellation(
          context.gatewaySessionLease,
          activeTurnId,
          Effect.tryPromise({
            try: () => interruptActiveTurn(context),
            catch: (cause) =>
              new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "turn/interrupt",
                detail: toMessage(cause, "Failed to interrupt Pi turn."),
                cause,
              }),
          }),
        );
      });

    const respondUnsupported = (threadId: ThreadId, method: string) =>
      Effect.fail(
        new ProviderAdapterRequestError({
          provider: PROVIDER,
          method,
          detail: `Pi does not expose Synara approval/user-input requests for thread ${threadId}.`,
        }),
      );

    const respondToUserInput: PiAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      answers,
    ) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        if (!resolvePiExtensionUserInput(context, requestId, answers)) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "user-input/respond",
            detail: `Unknown pending Pi user-input request: ${requestId}`,
          });
        }
      });

    const stopSession: PiAdapterShape["stopSession"] = (threadId) =>
      dispatchLock.withLock(
        threadId,
        Effect.gen(function* () {
          const context = sessions.get(threadId);
          if (!context) return;
          yield* Effect.tryPromise({
            try: () => disposeSessionContext(context),
            catch: (cause) =>
              new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "session/stop",
                detail: toMessage(cause, "Failed to stop Pi session."),
                cause,
              }),
          });
          if (sessions.get(threadId) === context) {
            sessions.delete(threadId);
          }
          offerRuntimeEvent({
            ...makeEventBase(context),
            type: "thread.state.changed",
            payload: { state: "closed", detail: { reason: "stopped" } },
          } satisfies ProviderRuntimeEvent);
          offerRuntimeEvent({
            ...makeEventBase(context),
            type: "session.exited",
            payload: { reason: "stopped", exitKind: "graceful" },
          } satisfies ProviderRuntimeEvent);
        }),
      );

    const listSessions: PiAdapterShape["listSessions"] = () =>
      Effect.sync(() =>
        Array.from(sessions.values()).map((context) => makeSessionSnapshot(context)),
      );

    const hasSession: PiAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => {
        const context = sessions.get(threadId);
        return context !== undefined && !context.stopped;
      });

    const snapshotThread = (context: PiSessionContext): ProviderThreadSnapshot => {
      const historyItems = mapMessageHistory(context.runtime.session);
      const activeTurn = context.activeTurnId
        ? context.turns.find((turn) => turn.id === context.activeTurnId)
        : undefined;
      const turns = [
        ...(historyItems.length > 0
          ? [
              {
                id: TurnId.makeUnsafe(`pi-history-${context.runtime.session.sessionId}`),
                items: historyItems,
              },
            ]
          : []),
        ...(activeTurn ? [{ id: activeTurn.id, items: [...activeTurn.items] }] : []),
      ];
      return {
        threadId: context.session.threadId,
        ...(context.session.cwd ? { cwd: context.session.cwd } : {}),
        turns:
          turns.length > 0
            ? turns
            : context.turns.map((turn) => ({ id: turn.id, items: [...turn.items] })),
      };
    };

    const readThread: PiAdapterShape["readThread"] = (threadId) =>
      requireSession(threadId).pipe(Effect.map(snapshotThread));

    const rollbackThread: PiAdapterShape["rollbackThread"] = (threadId, numTurns) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        const nextLength = Math.max(0, context.turns.length - Math.max(0, numTurns));
        context.turns.splice(nextLength);
        const leafId = context.turns.at(-1)?.leafId;
        if (leafId) {
          context.runtime.session.sessionManager.branch(leafId);
        } else if (nextLength === 0) {
          context.runtime.session.sessionManager.resetLeaf();
        }
        return snapshotThread(context);
      });

    const compactThread: NonNullable<PiAdapterShape["compactThread"]> = (threadId) =>
      requireSession(threadId).pipe(
        Effect.flatMap((context) =>
          Effect.tryPromise({
            try: () => context.runtime.session.compact(),
            catch: (cause) =>
              new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "thread/compact",
                detail: toMessage(cause, "Failed to compact Pi thread."),
                cause,
              }),
          }),
        ),
        Effect.asVoid,
      );

    const stopAll: PiAdapterShape["stopAll"] = () =>
      settleConcurrentTeardowns(sessions.keys(), stopSession);

    const listModels: NonNullable<PiAdapterShape["listModels"]> = (input) =>
      Effect.tryPromise({
        try: (signal) =>
          withPiDiscoveryReservation(input, async (noExtensions, loadSdk) => {
            const { codingAgent: piSdk, importPackage } = await loadSdk();
            const { agentDir } = makePiStoragePaths({
              agentDir: input.agentDir,
              environment: input.environment,
              instanceId: input.instanceId,
              stateDir: serverConfig.stateDir,
              homeDir: serverConfig.homeDir,
              sdkAgentDir: piSdk.getAgentDir(),
            });
            const cwd = trimToUndefined(input.cwd) ?? serverConfig.cwd;
            const modelRuntime = await createPiModelRuntime(
              agentDir,
              piSdk,
              importPackage,
              signal,
              input.environment,
              input.instanceId,
              { stateDir: serverConfig.stateDir, homeDir: serverConfig.homeDir },
            );
            const services = await piSdk.createAgentSessionServices({
              cwd,
              agentDir,
              modelRuntime,
              ...(noExtensions ? { resourceLoaderOptions: { noExtensions: true } } : {}),
            });
            await refreshPiOpenRouterModels(services.modelRuntime, importPackage, {
              environment: input.environment,
              instanceId: input.instanceId,
            });
            const registry = modelRegistryFacade(services.modelRuntime, piSdk);
            const extensionCount = services.resourceLoader.getExtensions().extensions.length;
            const models = (await getPiDiscoverableModels(services.modelRuntime, signal)).flatMap(
              (model) => {
                const descriptor = toPiProviderModelDescriptor(
                  model,
                  registry.getProviderDisplayName.bind(registry),
                );
                return descriptor ? [descriptor] : [];
              },
            );

            return {
              models,
              source: extensionCount > 0 ? "pi.sdk+extensions" : "pi.sdk",
              cached: false,
            } satisfies ProviderListModelsResult;
          }),
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "model/list",
            detail: toMessage(cause, "Failed to list Pi models."),
            cause,
          }),
      });

    const listSkills: NonNullable<PiAdapterShape["listSkills"]> = (input) =>
      Effect.tryPromise({
        try: (signal) =>
          withPiDiscoveryReservation(input, async (noExtensions, loadSdk) => {
            const active = input.threadId
              ? sessions.get(ThreadId.makeUnsafe(input.threadId))
              : undefined;
            const loader = active?.runtime.session.resourceLoader;
            if (active && input.forceReload) {
              await active.runtime.session.reload();
            }
            let services:
              | Awaited<ReturnType<PiCodingAgentModule["createAgentSessionServices"]>>
              | undefined;
            if (!loader) {
              const { codingAgent: piSdk, importPackage } = await loadSdk();
              const { agentDir } = makePiStoragePaths({
                agentDir: input.agentDir,
                environment: input.environment,
                instanceId: input.instanceId,
                stateDir: serverConfig.stateDir,
                homeDir: serverConfig.homeDir,
                sdkAgentDir: piSdk.getAgentDir(),
              });
              const modelRuntime = await createPiModelRuntime(
                agentDir,
                piSdk,
                importPackage,
                signal,
                input.environment,
                input.instanceId,
                { stateDir: serverConfig.stateDir, homeDir: serverConfig.homeDir },
              );
              services = await piSdk.createAgentSessionServices({
                cwd: input.cwd,
                agentDir,
                modelRuntime,
                ...(noExtensions ? { resourceLoaderOptions: { noExtensions: true } } : {}),
              });
            }
            if (services && input.forceReload) {
              await services.resourceLoader.reload();
            }
            const resourceLoader = loader ?? services?.resourceLoader;
            if (!resourceLoader) {
              throw new Error("Failed to create Pi resource loader.");
            }
            const result = resourceLoader.getSkills();
            return {
              skills: result.skills.map((skill) => {
                const description = trimToUndefined(skill.description);
                const scope = trimToUndefined(skill.sourceInfo.source);
                return {
                  name: skill.name,
                  ...(description ? { description } : {}),
                  path: skill.filePath,
                  enabled: !skill.disableModelInvocation,
                  ...(scope ? { scope } : {}),
                };
              }),
              source: "pi.sdk",
              cached: false,
            } satisfies ProviderListSkillsResult;
          }),
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "skill/list",
            detail: toMessage(cause, "Failed to list Pi skills."),
            cause,
          }),
      });

    const listCommands: NonNullable<PiAdapterShape["listCommands"]> = (input) =>
      Effect.tryPromise({
        try: (signal) =>
          withPiDiscoveryReservation(input, async (noExtensions, loadSdk) => {
            const active = input.threadId
              ? sessions.get(ThreadId.makeUnsafe(input.threadId))
              : undefined;
            const session = active?.runtime.session;
            const reloadCommand = {
              name: "reload",
              description: "Reload Pi extensions, skills, prompts, themes, tools, and settings",
            };
            if (session) {
              if (input.forceReload) {
                await session.reload();
              }
              const extensionCommands = session.extensionRunner
                .getRegisteredCommands()
                .map((command) => ({
                  name: command.invocationName,
                  description: trimToUndefined(command.description) ?? "Extension command",
                }));
              const promptCommands = session.promptTemplates.map((template) => ({
                name: template.name,
                description: trimToUndefined(template.description) ?? "Prompt template",
              }));
              const skillCommands = session.resourceLoader.getSkills().skills.map((skill) => ({
                name: `skill:${skill.name}`,
                description: trimToUndefined(skill.description) ?? "Skill",
              }));
              return {
                commands: [
                  reloadCommand,
                  ...extensionCommands,
                  ...promptCommands,
                  ...skillCommands,
                ],
                source: "pi.sdk",
                cached: false,
              } satisfies ProviderListCommandsResult;
            }
            const { codingAgent: piSdk, importPackage } = await loadSdk();
            const { agentDir } = makePiStoragePaths({
              agentDir: input.agentDir,
              environment: input.environment,
              instanceId: input.instanceId,
              stateDir: serverConfig.stateDir,
              homeDir: serverConfig.homeDir,
              sdkAgentDir: piSdk.getAgentDir(),
            });
            const modelRuntime = await createPiModelRuntime(
              agentDir,
              piSdk,
              importPackage,
              signal,
              input.environment,
              input.instanceId,
              { stateDir: serverConfig.stateDir, homeDir: serverConfig.homeDir },
            );
            const services = await piSdk.createAgentSessionServices({
              cwd: input.cwd,
              agentDir,
              modelRuntime,
              ...(noExtensions ? { resourceLoaderOptions: { noExtensions: true } } : {}),
            });
            if (input.forceReload) {
              await services.resourceLoader.reload();
            }
            const promptCommands = services.resourceLoader.getPrompts().prompts.map((template) => ({
              name: template.name,
              description: trimToUndefined(template.description) ?? "Prompt template",
            }));
            const skillCommands = services.resourceLoader.getSkills().skills.map((skill) => ({
              name: `skill:${skill.name}`,
              description: trimToUndefined(skill.description) ?? "Skill",
            }));
            return {
              commands: [reloadCommand, ...promptCommands, ...skillCommands],
              source: "pi.sdk",
              cached: false,
            } satisfies ProviderListCommandsResult;
          }),
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "command/list",
            detail: toMessage(cause, "Failed to list Pi commands."),
            cause,
          }),
      });

    const getComposerCapabilities: NonNullable<PiAdapterShape["getComposerCapabilities"]> = () =>
      Effect.succeed({
        provider: PROVIDER,
        supportsSkillMentions: true,
        supportsSkillDiscovery: true,
        supportsNativeSlashCommandDiscovery: true,
        supportsPluginMentions: false,
        supportsPluginDiscovery: false,
        supportsRuntimeModelList: true,
        supportsThreadCompaction: true,
        supportsThreadImport: false,
      } satisfies ProviderComposerCapabilities);

    yield* Effect.addFinalizer(() =>
      stopAll().pipe(
        Effect.orDie,
        Effect.andThen(runtimeEventIngress.stop),
        Effect.ensuring(
          ownsNativeEventLogger && nativeEventLogger
            ? nativeEventLogger.close().pipe(Effect.ignore)
            : Effect.void,
        ),
        Effect.ensuring(Queue.shutdown(runtimeEventQueue)),
      ),
    );

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
        supportsSkillMentions: true,
        supportsSkillDiscovery: true,
        supportsNativeSlashCommandDiscovery: true,
        supportsPluginMentions: false,
        supportsPluginDiscovery: false,
        supportsRuntimeModelList: true,
        supportsTurnSteering: true,
      },
      startSession,
      sendTurn,
      steerTurn,
      interruptTurn,
      respondToRequest: (threadId) => respondUnsupported(threadId, "request/respond"),
      respondToUserInput,
      stopSession,
      listSessions,
      hasSession,
      hasRetainedSession: (threadId) => Effect.sync(() => sessions.has(threadId)),
      readThread,
      rollbackThread,
      compactThread,
      stopAll,
      listModels,
      listSkills,
      listCommands,
      getComposerCapabilities,
      get streamEvents() {
        return Stream.fromQueue(runtimeEventQueue);
      },
    } satisfies PiAdapterShape;
  });

export function makePiAdapterLive(options?: PiAdapterLiveOptions) {
  return Layer.effect(PiAdapter, makePiAdapter(options));
}
