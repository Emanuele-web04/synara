import type * as Acp from "@agentclientprotocol/sdk";
import type {
  RuntimeContentStreamKind,
  ThreadTokenUsageSnapshot,
  ToolLifecycleItemType,
} from "@synara/contracts";
import { summarizeToolRawOutput } from "@synara/shared/toolOutputSummary";

import { canonicalSynaraComputerToolName } from "../../agentGateway/computerToolPermission.ts";
import { computeUsagePercent, nonNegativeInteger, positiveInteger } from "../tokenUsage.ts";
import { isImageGenerationToolName } from "../imageGenerationTool.ts";
import {
  ACP_IMAGE_GENERATION_TOOL_KIND,
  ACP_SUBAGENT_TOOL_KIND,
  canonicalItemTypeFromAcpToolKind,
} from "./AcpAdapterSupport.ts";

type AcpTextStreamKind = Extract<RuntimeContentStreamKind, "assistant_text" | "reasoning_text">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimNonEmpty(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export interface AcpSessionMode {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

export interface AcpSessionModeState {
  readonly currentModeId: string;
  readonly availableModes: ReadonlyArray<AcpSessionMode>;
}

export interface AcpToolCallState {
  readonly toolCallId: string;
  readonly kind?: string;
  readonly title?: string;
  readonly status?: "pending" | "inProgress" | "completed" | "failed";
  readonly command?: string;
  readonly detail?: string;
  /** ACP extension metadata is kept separate from the provider-visible tool data. */
  readonly metadata?: Record<string, unknown>;
  readonly data: Record<string, unknown>;
}

export interface AcpPlanUpdate {
  readonly explanation?: string | null;
  readonly plan: ReadonlyArray<{
    readonly step: string;
    readonly status: "pending" | "inProgress" | "completed";
  }>;
}

export interface AcpPermissionRequest {
  readonly kind: string | "unknown";
  readonly detail?: string;
  readonly toolCall?: AcpToolCallState;
}

export type AcpParsedSessionEvent =
  | {
      readonly _tag: "ModeChanged";
      readonly modeId: string;
    }
  | {
      readonly _tag: "SessionInfoUpdated";
      readonly metadata: Record<string, unknown>;
    }
  | {
      readonly _tag: "AssistantItemStarted";
      readonly itemId: string;
    }
  | {
      readonly _tag: "AssistantItemCompleted";
      readonly itemId: string;
    }
  | {
      readonly _tag: "PlanUpdated";
      readonly payload: AcpPlanUpdate;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "ToolCallUpdated";
      readonly toolCall: AcpToolCallState;
      readonly rawPayload: unknown;
      readonly replayed?: boolean;
    }
  | {
      readonly _tag: "ContentDelta";
      readonly itemId?: string;
      readonly text: string;
      readonly streamKind?: AcpTextStreamKind;
      readonly metadata?: Record<string, unknown>;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "UsageUpdated";
      readonly usage: ThreadTokenUsageSnapshot;
      readonly cost?: Acp.Cost | null | undefined;
      readonly rawPayload: unknown;
    };

type AcpSessionSetupResponse =
  | Acp.LoadSessionResponse
  | Acp.NewSessionResponse
  | Acp.ResumeSessionResponse;

type AcpToolCallUpdate = Extract<
  Acp.SessionNotification["update"],
  { readonly sessionUpdate: "tool_call" | "tool_call_update" }
>;

export function extractModelConfigId(sessionResponse: {
  readonly configOptions?: ReadonlyArray<Acp.SessionConfigOption> | null | undefined;
}): string | undefined {
  return findSessionConfigSelectOption(sessionResponse.configOptions, "model")?.id.trim();
}

export function findSessionConfigSelectOption(
  configOptions: ReadonlyArray<Acp.SessionConfigOption> | null | undefined,
  category: string,
): Extract<Acp.SessionConfigOption, { readonly type: "select" }> | undefined {
  let legacyOption: Extract<Acp.SessionConfigOption, { readonly type: "select" }> | undefined;
  for (const option of configOptions ?? []) {
    const id = option.id.trim();
    if (option.type !== "select" || !id) continue;
    if (option.category === category) return option;
    if (option.category == null && id === category) legacyOption ??= option;
  }
  return legacyOption;
}

export function findSessionConfigOption(
  configOptions: ReadonlyArray<Acp.SessionConfigOption> | null | undefined,
  configId: string,
): Acp.SessionConfigOption | undefined {
  if (!configOptions) {
    return undefined;
  }
  const normalizedConfigId = configId.trim();
  if (!normalizedConfigId) {
    return undefined;
  }
  return configOptions.find((option) => option.id.trim() === normalizedConfigId);
}

export function collectSessionConfigOptionValues(
  configOption: Acp.SessionConfigOption,
): ReadonlyArray<string> {
  if (configOption.type !== "select") {
    return [];
  }
  return configOption.options.flatMap((entry) =>
    "value" in entry ? [entry.value] : entry.options.map((option) => option.value),
  );
}

export function parseSessionModeState(
  sessionResponse: AcpSessionSetupResponse,
): AcpSessionModeState | undefined {
  const modes = sessionResponse.modes;
  if (!modes) return undefined;
  const currentModeId = modes.currentModeId.trim();
  if (!currentModeId) {
    return undefined;
  }
  const availableModes = modes.availableModes
    .map((mode) => {
      const id = mode.id.trim();
      const name = mode.name.trim();
      if (!id || !name) {
        return undefined;
      }
      const description = mode.description?.trim() || undefined;
      return description !== undefined
        ? ({ id, name, description } satisfies AcpSessionMode)
        : ({ id, name } satisfies AcpSessionMode);
    })
    .filter((mode): mode is AcpSessionMode => mode !== undefined);
  if (availableModes.length === 0) {
    return undefined;
  }
  return {
    currentModeId,
    availableModes,
  };
}

function normalizePlanStepStatus(raw: unknown): "pending" | "inProgress" | "completed" {
  switch (raw) {
    case "completed":
      return "completed";
    case "in_progress":
    case "inProgress":
      return "inProgress";
    default:
      return "pending";
  }
}

function normalizeToolCallStatus(
  raw: unknown,
  fallback?: "pending" | "inProgress" | "completed" | "failed",
): "pending" | "inProgress" | "completed" | "failed" | undefined {
  switch (raw) {
    case "pending":
      return "pending";
    case "in_progress":
    case "inProgress":
      return "inProgress";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    default:
      return fallback;
  }
}

// Converts ACP's unstable usage updates into Synara's context-window snapshot shape.
function tokenUsageSnapshotFromAcpUsageUpdate(input: {
  readonly size: unknown;
  readonly used: unknown;
  readonly inputTokens?: unknown;
  readonly outputTokens?: unknown;
  readonly cachedInputTokens?: unknown;
  readonly cacheWriteTokens?: unknown;
  readonly reasoningOutputTokens?: unknown;
}): ThreadTokenUsageSnapshot | undefined {
  const usedTokens = nonNegativeInteger(input.used);
  if (usedTokens === undefined) {
    return undefined;
  }
  const maxTokens = positiveInteger(input.size);
  const usedPercent = computeUsagePercent(usedTokens, maxTokens);
  const inputTokens = nonNegativeInteger(input.inputTokens);
  const outputTokens = nonNegativeInteger(input.outputTokens);
  const cachedInputTokens = nonNegativeInteger(input.cachedInputTokens);
  const cacheWriteTokens = nonNegativeInteger(input.cacheWriteTokens);
  const reasoningOutputTokens = nonNegativeInteger(input.reasoningOutputTokens);
  return {
    usedTokens,
    ...(usedPercent !== undefined ? { usedPercent } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    compactsAutomatically: true,
  };
}

function normalizeCommandValue(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parts = value
    .map((entry) => (typeof entry === "string" && entry.trim().length > 0 ? entry.trim() : null))
    .filter((entry): entry is string => entry !== null);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function extractCommandFromTitle(title: string | undefined): string | undefined {
  if (!title) {
    return undefined;
  }
  const match = /`([^`]+)`/.exec(title);
  return match?.[1]?.trim() || undefined;
}

function extractToolCallCommand(rawInput: unknown, title: string | undefined): string | undefined {
  if (isRecord(rawInput)) {
    const directCommand = normalizeCommandValue(rawInput.command);
    if (directCommand) {
      return directCommand;
    }
    const executable = typeof rawInput.executable === "string" ? rawInput.executable.trim() : "";
    const args = normalizeCommandValue(rawInput.args);
    if (executable && args) {
      return `${executable} ${args}`;
    }
    if (executable) {
      return executable;
    }
  }
  return extractCommandFromTitle(title);
}

function extractTextContentFromToolCallContent(
  content: ReadonlyArray<Acp.ToolCallContent> | null | undefined,
): string | undefined {
  if (!content) return undefined;
  const chunks = content
    .map((entry) => {
      if (entry.type !== "content") {
        return undefined;
      }
      const nestedContent = entry.content;
      if (nestedContent.type !== "text") {
        return undefined;
      }
      return nestedContent.text.trim().length > 0 ? nestedContent.text.trim() : undefined;
    })
    .filter((entry): entry is string => entry !== undefined);
  return chunks.length > 0 ? chunks.join("\n") : undefined;
}

function summarizeToolCallLocations(
  locations: ReadonlyArray<Acp.ToolCallLocation> | null | undefined,
): string | undefined {
  const paths = (locations ?? [])
    .map((location) =>
      location.line === undefined || location.line === null
        ? location.path.trim()
        : `${location.path.trim()}:${location.line}`,
    )
    .filter((entry) => entry.length > 0);
  if (paths.length === 0) {
    return undefined;
  }
  return paths.length === 1 ? paths[0] : `${paths[0]} +${paths.length - 1} more`;
}

function summarizeToolCallContent(
  content: ReadonlyArray<Acp.ToolCallContent> | null | undefined,
): string | undefined {
  for (const entry of content ?? []) {
    if (entry.type === "diff") {
      return entry.path.trim() || undefined;
    }
    if (entry.type !== "content") {
      continue;
    }
    const nested = entry.content;
    if (nested.type === "resource_link") {
      return (nested.title ?? nested.name ?? nested.uri).trim() || undefined;
    }
    if (nested.type === "resource") {
      const resource = nested.resource;
      const uri = "uri" in resource && typeof resource.uri === "string" ? resource.uri.trim() : "";
      return uri || undefined;
    }
  }
  return extractTextContentFromToolCallContent(content);
}

export function isProviderGenericToolTitle(
  title: string | undefined,
  kind: string | undefined,
): boolean {
  const normalized = title?.toLowerCase().replace(/\s+/g, " ").trim();
  if (!normalized) {
    return false;
  }
  if (normalized === "tool" || normalized === "terminal" || normalized === "tool call") {
    return true;
  }
  if (kind === "search" && normalized === "find") {
    return true;
  }
  if (kind === "read" && (normalized === "read" || normalized === "read file")) {
    return true;
  }
  return false;
}

function normalizeToolKind(kind: unknown): string | undefined {
  return typeof kind === "string" && kind.trim().length > 0 ? kind.trim() : undefined;
}

function readNativeToolName(rawInput: unknown): unknown {
  return isRecord(rawInput)
    ? (rawInput._toolName ?? rawInput.toolName ?? rawInput.tool_name)
    : undefined;
}

function readInferenceToolName(
  metadata: Record<string, unknown> | null | undefined,
): string | undefined {
  const value = metadata?.["cognition.ai/inferenceToolName"];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function inferToolKindFromProviderTitle(title: string | undefined): string | undefined {
  const normalized = title?.toLowerCase().replace(/\s+/g, " ").trim();
  switch (normalized) {
    case "find":
      return "search";
    case "read":
    case "read file":
      return "read";
    case "terminal":
      return "execute";
    default:
      return undefined;
  }
}

interface AcpSubagentToolInput {
  readonly description?: string;
  readonly prompt?: string;
}

const ACP_SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set(["task", "agent", "subagent"]);

// Cursor's ACP bridge surfaces its `Task` subagent tool as a generic `other` tool call
// whose rawInput carries the native tool name plus the task description/prompt. The
// subagent streams nothing back over ACP until it finishes (only `cursor/task`, a
// completion-only notification), so this detection is what lets the client render it
// as a subagent run instead of an idle-looking generic tool.
function parseSubagentToolInput(rawInput: unknown): AcpSubagentToolInput | undefined {
  if (!isRecord(rawInput)) {
    return undefined;
  }
  const toolName =
    typeof rawInput._toolName === "string" ? rawInput._toolName.trim().toLowerCase() : undefined;
  if (!toolName || !ACP_SUBAGENT_TOOL_NAMES.has(toolName)) {
    return undefined;
  }
  const description =
    typeof rawInput.description === "string" ? trimNonEmpty(rawInput.description) : undefined;
  const prompt = typeof rawInput.prompt === "string" ? trimNonEmpty(rawInput.prompt) : undefined;
  return {
    ...(description !== undefined ? { description } : {}),
    ...(prompt !== undefined ? { prompt } : {}),
  };
}

function deriveGenericToolActionTitle(
  kind: string | undefined,
  status: "pending" | "inProgress" | "completed" | "failed" | undefined,
): string | undefined {
  const running = status === "pending" || status === "inProgress" || status === undefined;
  switch (kind) {
    case ACP_IMAGE_GENERATION_TOOL_KIND:
      return "Image generation";
    case "execute":
      return "Ran command";
    case "edit":
      return running ? "Editing" : "Edited";
    case "delete":
      return running ? "Deleting" : "Deleted";
    case "move":
      return running ? "Moving" : "Moved";
    case "search":
      return running ? "Searching" : "Searched";
    case "fetch":
      return running ? "Fetching" : "Fetched";
    case "read":
      return running ? "Reading" : "Read";
    default:
      return undefined;
  }
}

function deriveToolActivityPresentation(input: {
  readonly itemType: ToolLifecycleItemType;
  readonly title?: string;
  readonly detail?: string;
  readonly data: Record<string, unknown>;
  readonly fallbackSummary: string;
}): { readonly summary: string; readonly detail?: string } {
  const summary = input.title?.trim() || input.fallbackSummary;
  const detail = input.detail?.trim();
  return detail ? { summary, detail } : { summary };
}

function makeToolCallState(
  input: {
    readonly toolCallId: string;
    readonly title?: string | null | undefined;
    readonly kind?: Acp.ToolKind | null | undefined;
    readonly status?: Acp.ToolCallStatus | null | undefined;
    readonly rawInput?: unknown;
    readonly rawOutput?: unknown;
    readonly content?: ReadonlyArray<Acp.ToolCallContent> | null | undefined;
    readonly locations?: ReadonlyArray<Acp.ToolCallLocation> | null | undefined;
    readonly metadata?: Record<string, unknown> | null | undefined;
  },
  options?: {
    readonly fallbackStatus?: "pending" | "inProgress" | "completed" | "failed";
  },
): AcpToolCallState | undefined {
  const toolCallId = input.toolCallId.trim();
  if (!toolCallId) {
    return undefined;
  }
  const subagent = parseSubagentToolInput(input.rawInput);
  // A subagent's own description ("Explore composer UI") is the row heading; the
  // provider title ("Task: Explore composer UI") is only the fallback.
  const title = subagent?.description ?? (input.title?.trim() || undefined);
  const textContent = extractTextContentFromToolCallContent(input.content);
  const structuredContent = summarizeToolCallContent(input.content);
  const locationDetail = summarizeToolCallLocations(input.locations);
  const outputDetail = summarizeToolRawOutput(input.rawOutput);
  const status = normalizeToolCallStatus(input.status, options?.fallbackStatus);
  const protocolKind = normalizeToolKind(input.kind);
  const nativeToolName = readNativeToolName(input.rawInput);
  // A provider's native identifier wins over presentation. Bare exact titles are
  // only a fallback for generic kinds with no native name, never approval policy.
  const imageGeneration =
    isImageGenerationToolName(nativeToolName) ||
    (nativeToolName === undefined &&
      (protocolKind === undefined || protocolKind === "other") &&
      isImageGenerationToolName(title));
  const kind = subagent
    ? ACP_SUBAGENT_TOOL_KIND
    : imageGeneration
      ? ACP_IMAGE_GENERATION_TOOL_KIND
      : (protocolKind ?? inferToolKindFromProviderTitle(title));
  // Only execution-like calls carry a command. `extractToolCallCommand` also
  // scrapes backticked paths out of titles ("Read `/home/x`"), which Grok
  // emits for kind:"read" — without this gate the transcript rendered every
  // file read as "Ran <path>" with the terminal icon.
  const command =
    subagent ||
    (kind !== undefined && kind !== "other" && kind !== "execute" && kind !== "terminal")
      ? undefined
      : extractToolCallCommand(input.rawInput, title);
  const normalizedTitle =
    title && title.toLowerCase() !== "terminal" && title.toLowerCase() !== "tool call"
      ? title
      : undefined;
  const inferenceToolName = readInferenceToolName(input.metadata);
  const data: Record<string, unknown> = { toolCallId };
  if (inferenceToolName) {
    data.inferenceToolName = inferenceToolName;
  }
  if (kind) {
    data.kind = kind;
  }
  if (subagent) {
    // Shape read by the web collab-action extractor (`item.tool` / `item.prompt`).
    data.tool = "task";
    if (subagent.prompt) {
      data.prompt = subagent.prompt;
    }
  }
  if (command) {
    data.command = command;
  }
  // Native name fields identify the tool; provider titles are presentation only.
  // Keep arguments intact in rawInput, never promote their values into a title.
  const computerToolName = canonicalSynaraComputerToolName(nativeToolName);
  if (computerToolName) {
    data.toolName = computerToolName;
  }
  if (input.rawInput !== undefined) {
    data.rawInput = input.rawInput;
  }
  if (input.rawOutput !== undefined) {
    data.rawOutput = input.rawOutput;
  }
  if (input.content !== undefined) {
    data.content = input.content;
  }
  if (input.locations !== undefined) {
    data.locations = input.locations;
  }
  const kindSpecificTitleIsGeneric = isProviderGenericToolTitle(title, kind);
  // A healthy subagent row previews its prompt (from data), not a restated title or
  // the bookkeeping rawOutput ({ durationMs, isBackground }); failures keep the detail.
  const fallbackDetail =
    subagent && status !== "failed"
      ? undefined
      : status === "failed"
        ? (textContent ??
          outputDetail ??
          command ??
          locationDetail ??
          structuredContent ??
          (kindSpecificTitleIsGeneric ? undefined : normalizedTitle))
        : (command ??
          locationDetail ??
          structuredContent ??
          outputDetail ??
          (kindSpecificTitleIsGeneric ? undefined : normalizedTitle) ??
          textContent);
  const actionTitle = deriveGenericToolActionTitle(kind, status);
  const hasPresentationSeed =
    title !== undefined ||
    kind !== undefined ||
    command !== undefined ||
    locationDetail !== undefined ||
    structuredContent !== undefined ||
    outputDetail !== undefined ||
    normalizedTitle !== undefined ||
    textContent !== undefined;
  const itemType = canonicalItemTypeFromAcpToolKind(kind);
  const presentation = hasPresentationSeed
    ? deriveToolActivityPresentation({
        itemType,
        data,
        fallbackSummary:
          actionTitle ??
          (itemType === "command_execution"
            ? "Ran command"
            : itemType === "collab_agent_tool_call"
              ? "Subagent task"
              : "Tool"),
        ...(normalizedTitle !== undefined && !kindSpecificTitleIsGeneric
          ? { title: normalizedTitle }
          : actionTitle !== undefined
            ? { title: actionTitle }
            : {}),
        ...(fallbackDetail !== undefined ? { detail: fallbackDetail } : {}),
      })
    : undefined;
  return {
    toolCallId,
    ...(kind ? { kind } : {}),
    ...(presentation?.summary ? { title: presentation.summary } : {}),
    ...(status ? { status } : {}),
    ...(command ? { command } : {}),
    ...(presentation?.detail ? { detail: presentation.detail } : {}),
    ...(input.metadata && Object.keys(input.metadata).length > 0
      ? { metadata: input.metadata }
      : {}),
    data,
  };
}

function parseTypedToolCallState(
  event: AcpToolCallUpdate,
  options?: {
    readonly fallbackStatus?: "pending" | "inProgress" | "completed" | "failed";
  },
): AcpToolCallState | undefined {
  return makeToolCallState(
    {
      toolCallId: event.toolCallId,
      title: event.title,
      kind: event.kind,
      status: event.status,
      rawInput: event.rawInput,
      rawOutput: event.rawOutput,
      content: event.content,
      locations: event.locations,
      metadata: event._meta,
    },
    options,
  );
}

export function mergeToolCallState(
  previous: AcpToolCallState | undefined,
  next: AcpToolCallState,
): AcpToolCallState {
  const nextKind = typeof next.data.kind === "string" ? next.data.kind : undefined;
  // Sparse completion updates often repeat ACP's generic kind without the native
  // name. They describe the same call and must not erase its detected image kind.
  const kind =
    nextKind === "other" &&
    previous?.kind === ACP_IMAGE_GENERATION_TOOL_KIND &&
    readNativeToolName(next.data.rawInput) === undefined
      ? previous.kind
      : (nextKind ?? previous?.kind);
  const status = next.status ?? previous?.status;
  const nextTitleIsGeneric = isProviderGenericToolTitle(next.title, kind);
  const actionTitle = nextTitleIsGeneric ? deriveGenericToolActionTitle(kind, status) : undefined;
  const title = nextTitleIsGeneric
    ? (actionTitle ?? previous?.title ?? next.title)
    : (next.title ?? previous?.title);
  const command = next.command ?? previous?.command;
  const detail = next.detail ?? previous?.detail;
  return {
    toolCallId: next.toolCallId,
    ...(kind ? { kind } : {}),
    ...(title ? { title } : {}),
    ...(status ? { status } : {}),
    ...(command ? { command } : {}),
    ...(detail ? { detail } : {}),
    ...(next.metadata || previous?.metadata
      ? { metadata: { ...previous?.metadata, ...next.metadata } }
      : {}),
    data: {
      ...previous?.data,
      ...next.data,
      ...(kind === ACP_IMAGE_GENERATION_TOOL_KIND ? { kind } : {}),
    },
  };
}

export function parsePermissionRequest(params: Acp.RequestPermissionRequest): AcpPermissionRequest {
  const toolCall = makeToolCallState(
    {
      toolCallId: params.toolCall.toolCallId,
      title: params.toolCall.title,
      kind: params.toolCall.kind,
      status: params.toolCall.status,
      rawInput: params.toolCall.rawInput,
      rawOutput: params.toolCall.rawOutput,
      content: params.toolCall.content,
      locations: params.toolCall.locations,
      metadata: params.toolCall._meta,
    },
    { fallbackStatus: "pending" },
  );
  const kind = normalizeToolKind(params.toolCall.kind) ?? "unknown";
  const detail =
    toolCall?.command ??
    toolCall?.title ??
    toolCall?.detail ??
    (typeof params.sessionId === "string" ? `Session ${params.sessionId}` : undefined);
  return {
    kind,
    ...(detail ? { detail } : {}),
    ...(toolCall ? { toolCall } : {}),
  };
}

export function parseSessionUpdateEvent(params: Acp.SessionNotification): {
  readonly modeId?: string;
  readonly events: ReadonlyArray<AcpParsedSessionEvent>;
} {
  const upd = params.update;
  const events: Array<AcpParsedSessionEvent> = [];
  let modeId: string | undefined;

  switch (upd.sessionUpdate) {
    case "session_info_update": {
      if (isRecord(upd._meta)) {
        events.push({ _tag: "SessionInfoUpdated", metadata: upd._meta });
      }
      break;
    }
    case "current_mode_update": {
      modeId = upd.currentModeId.trim();
      if (modeId) {
        events.push({
          _tag: "ModeChanged",
          modeId,
        });
      }
      break;
    }
    case "plan": {
      const plan = upd.entries.map((entry, index) => ({
        step: entry.content.trim().length > 0 ? entry.content.trim() : `Step ${index + 1}`,
        status: normalizePlanStepStatus(entry.status),
      }));
      if (plan.length > 0) {
        events.push({
          _tag: "PlanUpdated",
          payload: {
            plan,
          },
          rawPayload: params,
        });
      }
      break;
    }
    case "tool_call": {
      const toolCall = parseTypedToolCallState(upd, {
        fallbackStatus: "pending",
      });
      if (toolCall) {
        events.push({
          _tag: "ToolCallUpdated",
          toolCall,
          rawPayload: params,
        });
      }
      break;
    }
    case "tool_call_update": {
      const toolCall = parseTypedToolCallState(upd);
      if (toolCall) {
        events.push({
          _tag: "ToolCallUpdated",
          toolCall,
          rawPayload: params,
        });
      }
      break;
    }
    case "agent_message_chunk": {
      if (upd.content.type === "text" && upd.content.text.length > 0) {
        const itemId = trimNonEmpty(upd.messageId);
        events.push({
          _tag: "ContentDelta",
          ...(itemId ? { itemId } : {}),
          text: upd.content.text,
          streamKind: "assistant_text",
          ...(upd._meta ? { metadata: upd._meta } : {}),
          rawPayload: params,
        });
      }
      break;
    }
    case "agent_thought_chunk": {
      if (upd.content.type === "text" && upd.content.text.length > 0) {
        const itemId = trimNonEmpty(upd.messageId);
        events.push({
          _tag: "ContentDelta",
          ...(itemId ? { itemId } : {}),
          text: upd.content.text,
          streamKind: "reasoning_text",
          ...(upd._meta ? { metadata: upd._meta } : {}),
          rawPayload: params,
        });
      }
      break;
    }
    case "usage_update": {
      const usageMeta = isRecord(upd._meta) ? upd._meta : undefined;
      const usage = tokenUsageSnapshotFromAcpUsageUpdate({
        size: upd.size,
        used: upd.used,
        inputTokens: usageMeta?.["cognition.ai/inputTokens"],
        outputTokens: usageMeta?.["cognition.ai/outputTokens"],
        cachedInputTokens:
          usageMeta?.["cognition.ai/cachedReadTokens"] ??
          usageMeta?.["cognition.ai/cachedInputTokens"],
        cacheWriteTokens: usageMeta?.["cognition.ai/cachedWriteTokens"],
        reasoningOutputTokens:
          usageMeta?.["cognition.ai/thoughtTokens"] ??
          usageMeta?.["cognition.ai/reasoningOutputTokens"],
      });
      if (usage) {
        events.push({
          _tag: "UsageUpdated",
          usage,
          ...(upd.cost !== undefined ? { cost: upd.cost } : {}),
          rawPayload: params,
        });
      }
      break;
    }
    default:
      break;
  }

  return { ...(modeId !== undefined ? { modeId } : {}), events };
}
