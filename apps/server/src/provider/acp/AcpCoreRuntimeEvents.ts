import {
  type RuntimeEventRawSource,
  RuntimeItemId,
  type CanonicalRequestType,
  EventId,
  RuntimeTaskId,
  type ProviderApprovalDecision,
  type ProviderKind,
  type ProviderRuntimeEvent,
  type RuntimeContentStreamKind,
  type RuntimeRequestId,
  type ThreadTokenUsageSnapshot,
  type ThreadId,
  type TurnId,
} from "@synara/contracts";

import { DateTime, Effect, Random } from "effect";
import type { EventNdjsonLogger } from "../Layers/EventNdjsonLogger.ts";
import { acceptAcpPlanUpdate, isAcpNestedTaskToolCall } from "./AcpAdapterSessionSupport.ts";
import { canonicalItemTypeFromAcpToolKind } from "./AcpAdapterSupport.ts";
import type { AcpPermissionRequest, AcpPlanUpdate, AcpToolCallState } from "./AcpRuntimeModel.ts";

type AcpTextStreamKind = Extract<RuntimeContentStreamKind, "assistant_text" | "reasoning_text">;

type AcpAdapterRawSource = Extract<
  RuntimeEventRawSource,
  "acp.jsonrpc" | `acp.${string}.extension`
>;

interface AcpEventStamp {
  readonly eventId: EventId;
  readonly createdAt: string;
}

export function stampAcpRuntimeEventLifecycleGeneration(
  event: ProviderRuntimeEvent,
  lifecycleGeneration: string | undefined,
): ProviderRuntimeEvent {
  return lifecycleGeneration === undefined ? event : { ...event, lifecycleGeneration };
}

type AcpCanonicalRequestType = Extract<
  CanonicalRequestType,
  "exec_command_approval" | "file_read_approval" | "file_change_approval" | "tool_approval"
>;

export function canonicalRequestTypeFromAcpKind(kind: string | "unknown"): AcpCanonicalRequestType {
  switch (kind) {
    case "execute":
      return "exec_command_approval";
    case "read":
      return "file_read_approval";
    case "edit":
    case "delete":
    case "move":
      return "file_change_approval";
    default:
      // ACP tool kinds also include search/fetch/think/other, and permission
      // requests for them still need an answer. "unknown" maps to no request
      // kind, so the approval never renders and the turn hangs — treat the
      // remainder as generic tool approvals.
      return "tool_approval";
  }
}

function runtimeItemStatusFromAcpToolStatus(
  status: AcpToolCallState["status"],
): "inProgress" | "completed" | "failed" | undefined {
  switch (status) {
    case "pending":
    case "inProgress":
      return "inProgress";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    default:
      return undefined;
  }
}

function runtimeItemLifecycleFromAcpToolStatus(
  status: AcpToolCallState["status"],
): "item.started" | "item.updated" | "item.completed" {
  switch (status) {
    case "pending":
      return "item.started";
    case "completed":
    case "failed":
      return "item.completed";
    default:
      return "item.updated";
  }
}

export function makeAcpRequestOpenedEvent(input: {
  readonly stamp: AcpEventStamp;
  readonly provider: ProviderKind;
  readonly threadId: ThreadId;
  readonly turnId: TurnId | undefined;
  readonly providerRefs?: ProviderRuntimeEvent["providerRefs"];
  readonly requestId: RuntimeRequestId;
  readonly permissionRequest: AcpPermissionRequest;
  readonly detail: string;
  readonly args: unknown;
  readonly source: AcpAdapterRawSource;
  readonly method: string;
  readonly rawPayload: unknown;
}): ProviderRuntimeEvent {
  return {
    type: "request.opened",
    ...input.stamp,
    provider: input.provider,
    threadId: input.threadId,
    turnId: input.turnId,
    ...(input.providerRefs ? { providerRefs: input.providerRefs } : {}),
    requestId: input.requestId,
    payload: {
      requestType: canonicalRequestTypeFromAcpKind(input.permissionRequest.kind),
      detail: input.detail,
      args: input.args,
      ...acpPermissionToolCallId(input.permissionRequest),
    },
    raw: {
      source: input.source,
      method: input.method,
      payload: input.rawPayload,
    },
  };
}

export function makeAcpRequestResolvedEvent(input: {
  readonly stamp: AcpEventStamp;
  readonly provider: ProviderKind;
  readonly threadId: ThreadId;
  readonly turnId: TurnId | undefined;
  readonly providerRefs?: ProviderRuntimeEvent["providerRefs"];
  readonly requestId: RuntimeRequestId;
  readonly permissionRequest: AcpPermissionRequest;
  readonly decision: ProviderApprovalDecision;
}): ProviderRuntimeEvent {
  return {
    type: "request.resolved",
    ...input.stamp,
    provider: input.provider,
    threadId: input.threadId,
    turnId: input.turnId,
    ...(input.providerRefs ? { providerRefs: input.providerRefs } : {}),
    requestId: input.requestId,
    payload: {
      requestType: canonicalRequestTypeFromAcpKind(input.permissionRequest.kind),
      decision: input.decision,
      ...acpPermissionToolCallId(input.permissionRequest),
    },
  };
}

// The tool call a permission request gates, so a declined approval can be tied
// to the tool row the agent reports for the same `toolCallId`.
function acpPermissionToolCallId(permissionRequest: AcpPermissionRequest): {
  readonly toolCallId?: string;
} {
  const toolCallId = permissionRequest.toolCall?.toolCallId.trim();
  return toolCallId ? { toolCallId } : {};
}

export function makeAcpPlanUpdatedEvent(input: {
  readonly stamp: AcpEventStamp;
  readonly provider: ProviderKind;
  readonly threadId: ThreadId;
  readonly turnId: TurnId | undefined;
  readonly payload: AcpPlanUpdate;
  readonly source: AcpAdapterRawSource;
  readonly method: string;
  readonly rawPayload: unknown;
}): ProviderRuntimeEvent {
  return {
    type: "turn.tasks.updated",
    ...input.stamp,
    provider: input.provider,
    threadId: input.threadId,
    turnId: input.turnId,
    payload: {
      ...(input.payload.explanation !== undefined
        ? { explanation: input.payload.explanation }
        : {}),
      tasks: input.payload.plan.map((task) => ({
        task: task.step,
        status: task.status,
      })),
    },
    raw: {
      source: input.source,
      method: input.method,
      payload: input.rawPayload,
    },
  };
}

export function makeAcpToolCallEvent(input: {
  readonly stamp: AcpEventStamp;
  readonly provider: ProviderKind;
  readonly threadId: ThreadId;
  readonly turnId: TurnId | undefined;
  readonly toolCall: AcpToolCallState;
  readonly providerRefs?: ProviderRuntimeEvent["providerRefs"];
  readonly rawPayload: unknown;
}): ProviderRuntimeEvent {
  const runtimeStatus = runtimeItemStatusFromAcpToolStatus(input.toolCall.status);
  return {
    type: runtimeItemLifecycleFromAcpToolStatus(input.toolCall.status),
    ...input.stamp,
    provider: input.provider,
    threadId: input.threadId,
    turnId: input.turnId,
    itemId: RuntimeItemId.makeUnsafe(input.toolCall.toolCallId),
    ...(input.providerRefs ? { providerRefs: input.providerRefs } : {}),
    payload: {
      itemType: canonicalItemTypeFromAcpToolKind(input.toolCall.kind),
      ...(runtimeStatus ? { status: runtimeStatus } : {}),
      ...(input.toolCall.title ? { title: input.toolCall.title } : {}),
      ...(input.toolCall.detail ? { detail: input.toolCall.detail } : {}),
      ...(Object.keys(input.toolCall.data).length > 0 ? { data: input.toolCall.data } : {}),
    },
    raw: {
      source: "acp.jsonrpc",
      method: "session/update",
      payload: input.rawPayload,
    },
  };
}

export function makeAcpTranscriptItemEvent(input: {
  readonly stamp: AcpEventStamp;
  readonly provider: ProviderKind;
  readonly threadId: ThreadId;
  readonly turnId: TurnId | undefined;
  readonly itemId: string;
  readonly itemType?: "assistant_message" | "reasoning";
  readonly lifecycle: "item.started" | "item.completed";
  readonly providerRefs?: ProviderRuntimeEvent["providerRefs"];
}): ProviderRuntimeEvent {
  return {
    type: input.lifecycle,
    ...input.stamp,
    provider: input.provider,
    threadId: input.threadId,
    turnId: input.turnId,
    itemId: RuntimeItemId.makeUnsafe(input.itemId),
    ...(input.providerRefs ? { providerRefs: input.providerRefs } : {}),
    payload: {
      itemType: input.itemType ?? "assistant_message",
      status: input.lifecycle === "item.completed" ? "completed" : "inProgress",
    },
  };
}

export function makeAcpContentDeltaEvent(input: {
  readonly stamp: AcpEventStamp;
  readonly provider: ProviderKind;
  readonly threadId: ThreadId;
  readonly turnId: TurnId | undefined;
  readonly itemId?: string;
  readonly text: string;
  readonly streamKind?: AcpTextStreamKind;
  readonly providerRefs?: ProviderRuntimeEvent["providerRefs"];
  readonly rawPayload: unknown;
}): ProviderRuntimeEvent {
  return {
    type: "content.delta",
    ...input.stamp,
    provider: input.provider,
    threadId: input.threadId,
    turnId: input.turnId,
    ...(input.itemId ? { itemId: RuntimeItemId.makeUnsafe(input.itemId) } : {}),
    ...(input.providerRefs ? { providerRefs: input.providerRefs } : {}),
    payload: {
      streamKind: input.streamKind ?? "assistant_text",
      delta: input.text,
    },
    raw: {
      source: "acp.jsonrpc",
      method: "session/update",
      payload: input.rawPayload,
    },
  };
}

export function makeAcpTokenUsageEvent(input: {
  readonly stamp: AcpEventStamp;
  readonly provider: ProviderKind;
  readonly threadId: ThreadId;
  readonly turnId: TurnId | undefined;
  readonly providerRefs?: ProviderRuntimeEvent["providerRefs"];
  readonly usage: ThreadTokenUsageSnapshot;
  readonly method?: string;
  readonly rawPayload: unknown;
}): ProviderRuntimeEvent {
  return {
    type: "thread.token-usage.updated",
    ...input.stamp,
    provider: input.provider,
    threadId: input.threadId,
    turnId: input.turnId,
    ...(input.providerRefs ? { providerRefs: input.providerRefs } : {}),
    payload: {
      usage: input.usage,
    },
    raw: {
      source: "acp.jsonrpc",
      method: input.method ?? "session/update",
      payload: input.rawPayload,
    },
  };
}

export function makeAcpSessionEvents<
  Session extends {
    readonly threadId: ThreadId;
    activeTurnId: TurnId | undefined;
    lastPlanFingerprint: string | undefined;
  },
>(
  provider: ProviderKind,
  nativeEventLogger: EventNdjsonLogger | undefined,
  publish: (session: Session, event: ProviderRuntimeEvent) => Effect.Effect<void>,
) {
  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
  const nextEventId = Effect.map(Random.nextUUIDv4, (id) => EventId.makeUnsafe(id));
  const makeEventStamp = () => Effect.all({ eventId: nextEventId, createdAt: nowIso });

  const logNative = (threadId: ThreadId, method: string, payload: unknown) =>
    Effect.gen(function* () {
      if (!nativeEventLogger) return;
      const observedAt = new Date().toISOString();
      yield* nativeEventLogger.write(
        {
          observedAt,
          event: {
            id: crypto.randomUUID(),
            kind: "notification",
            provider,
            createdAt: observedAt,
            method,
            threadId,
            payload,
          },
        },
        threadId,
      );
    });

  const emitPlanUpdate = (
    ctx: Session,
    payload: AcpPlanUpdate,
    rawPayload: unknown,
    source: AcpAdapterRawSource = "acp.jsonrpc",
    method = "session/update",
  ) =>
    Effect.gen(function* () {
      if (!acceptAcpPlanUpdate(ctx, payload)) return;
      yield* publish(
        ctx,
        makeAcpPlanUpdatedEvent({
          stamp: yield* makeEventStamp(),
          provider,
          threadId: ctx.threadId,
          turnId: ctx.activeTurnId,
          payload,
          source,
          method,
          rawPayload,
        }),
      );
    });

  const emitNestedTaskLifecycle = (
    ctx: Session & {
      readonly nestedTaskLifecycleByToolCallId: Map<string, "active" | "completed">;
    },
    toolCall: AcpToolCallState,
    turnId: TurnId,
  ) =>
    Effect.gen(function* () {
      if (!isAcpNestedTaskToolCall(toolCall)) return;
      const { toolCallId, status, detail } = toolCall;
      const tasks = ctx.nestedTaskLifecycleByToolCallId;
      const previous = tasks.get(toolCallId);
      // A late progress update cannot make a finished task extend the idle budget again.
      if (previous === "completed") return;
      const terminal = status === "completed" || status === "failed";
      if (!terminal && previous === "active") return;
      tasks.set(toolCallId, terminal ? "completed" : "active");
      const taskId = RuntimeTaskId.makeUnsafe(toolCallId);
      if (terminal) {
        yield* publish(ctx, {
          type: "task.completed",
          ...(yield* makeEventStamp()),
          provider,
          threadId: ctx.threadId,
          turnId,
          payload: { taskId, status, ...(detail ? { summary: detail } : {}) },
        });
        return;
      }
      const { rawInput } = toolCall.data;
      const description =
        typeof rawInput === "object" &&
        rawInput !== null &&
        "description" in rawInput &&
        typeof rawInput.description === "string"
          ? rawInput.description
          : detail;
      yield* publish(ctx, {
        type: "task.started",
        ...(yield* makeEventStamp()),
        provider,
        threadId: ctx.threadId,
        turnId,
        payload: { taskId, taskType: "subagent", ...(description ? { description } : {}) },
      });
    });

  return { nowIso, makeEventStamp, logNative, emitPlanUpdate, emitNestedTaskLifecycle };
}
