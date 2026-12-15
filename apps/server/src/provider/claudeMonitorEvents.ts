// Claude's Monitor wakes the agent with a task-notification turn the SDK stream never forwards, so read it from the transcript tail.

import { Effect, FileSystem } from "effect";

import { findClaudeSessionTranscriptPath } from "./claudeProjectImport.ts";
import { readAppendedLines } from "./claudeWorkflowRuntime.ts";

const TRANSCRIPT_TAIL_BYTES = 512 * 1024;
const MAX_MONITOR_EVENT_CHARS = 2_000;

export interface ClaudeMonitorNotification {
  readonly taskId: string;
  readonly message: string;
  readonly name: string;
  readonly output: string;
  readonly outcome: "updated" | "completed" | "failed" | "stopped";
}

export interface ClaudeMonitorEvent extends ClaudeMonitorNotification {
  readonly id: string;
  readonly createdAt: string;
  readonly taskId: string;
  readonly message: string;
}

export interface ClaudeMonitorEventCursor {
  sessionId: string | undefined;
  path: string | undefined;
  offset: number | undefined;
  readonly seenIds: Set<string>;
}

export function makeClaudeMonitorEventCursor(): ClaudeMonitorEventCursor {
  return { sessionId: undefined, path: undefined, offset: undefined, seenIds: new Set() };
}

function tagText(body: string, tag: string): string | undefined {
  return new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(body)?.[1];
}

export function parseClaudeMonitorEventNotification(
  text: string,
): ClaudeMonitorNotification | undefined {
  const body = tagText(text, "task-notification");
  const taskId = body ? tagText(body, "task-id")?.trim() : undefined;
  const event = body ? tagText(body, "event") : undefined;
  if (!body || !taskId || event === undefined) return undefined;
  const name = (tagText(body, "summary") ?? "")
    .trim()
    .replace(/^Monitor event:\s*/i, "")
    .replace(/^Monitor\s+/i, "")
    .replace(/"([^"]*)"/, "$1");
  const status = tagText(body, "status")?.trim();
  const outcome =
    status === "completed" || status === "failed" || status === "stopped"
      ? status
      : status === "cancelled"
        ? "stopped"
        : "updated";
  const output = event.trim().slice(0, MAX_MONITOR_EVENT_CHARS);
  const displayName = name.replace(/\s+stream ended$/i, "").slice(0, MAX_MONITOR_EVENT_CHARS);
  const lines = event
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const message = [name, lines.join(" · ")].filter((part) => part.length > 0).join(" — ");
  if (message.length === 0) return undefined;
  return {
    taskId,
    name: displayName,
    output,
    outcome,
    message:
      message.length > MAX_MONITOR_EVENT_CHARS
        ? `${message.slice(0, MAX_MONITOR_EVENT_CHARS - 1)}…`
        : message,
  };
}

function notificationText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((block) =>
      block && typeof block === "object" && (block as { type?: unknown }).type === "text"
        ? (block as { text?: unknown }).text
        : undefined,
    )
    .filter((value): value is string => typeof value === "string")
    .join("\n");
  return text.length > 0 ? text : undefined;
}

function monitorEventFromLine(line: string, notBeforeMs: number) {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!entry || typeof entry !== "object") return undefined;
  const record = entry as Record<string, unknown>;
  const origin = record.origin as { kind?: unknown } | undefined;
  if (
    record.type !== "user" ||
    record.isSidechain === true ||
    origin?.kind !== "task-notification" ||
    typeof record.uuid !== "string" ||
    typeof record.timestamp !== "string"
  ) {
    return undefined;
  }
  const createdAtMs = Date.parse(record.timestamp);
  if (!Number.isFinite(createdAtMs) || createdAtMs < notBeforeMs) return undefined;
  const text = notificationText((record.message as { content?: unknown } | undefined)?.content);
  const parsed = text ? parseClaudeMonitorEventNotification(text) : undefined;
  if (!parsed) return undefined;
  return {
    id: record.uuid,
    createdAt: new Date(createdAtMs).toISOString(),
    ...parsed,
  } satisfies ClaudeMonitorEvent;
}

export const readClaudeMonitorEvents = (
  fileSystem: FileSystem.FileSystem,
  cursor: ClaudeMonitorEventCursor,
  input: {
    readonly sessionId: string;
    readonly configDir?: string | undefined;
    readonly notBefore: string;
  },
): Effect.Effect<ReadonlyArray<ClaudeMonitorEvent>> =>
  Effect.gen(function* () {
    if (cursor.sessionId !== input.sessionId) {
      cursor.sessionId = input.sessionId;
      cursor.path = undefined;
      cursor.offset = undefined;
    }
    cursor.path ??= yield* Effect.tryPromise(() =>
      findClaudeSessionTranscriptPath({
        sessionId: input.sessionId,
        ...(input.configDir ? { configDir: input.configDir } : {}),
      }),
    );
    if (!cursor.path) return [];
    const size = Number((yield* fileSystem.stat(cursor.path)).size);
    if (
      cursor.offset === undefined ||
      cursor.offset > size ||
      size - cursor.offset > TRANSCRIPT_TAIL_BYTES
    ) {
      cursor.offset = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    }
    const appended = yield* readAppendedLines(
      fileSystem,
      cursor.path,
      cursor.offset,
      Number.POSITIVE_INFINITY,
    );
    if (!appended) return [];
    cursor.offset = appended.nextOffset;
    const notBeforeMs = Date.parse(input.notBefore);
    const events: Array<ClaudeMonitorEvent> = [];
    for (const line of appended.lines) {
      const event = monitorEventFromLine(line, Number.isFinite(notBeforeMs) ? notBeforeMs : 0);
      if (!event || cursor.seenIds.has(event.id)) continue;
      cursor.seenIds.add(event.id);
      events.push(event);
    }
    return events;
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<ClaudeMonitorEvent> => []));
