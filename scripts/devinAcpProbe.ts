#!/usr/bin/env bun
// FILE: devinAcpProbe.ts
// Purpose: Probes a real `devin acp` subprocess over newline-framed stdio JSON-RPC.
// Layer: Opt-in provider capability diagnostic; never runs in CI or tests.
// Usage: bun scripts/devinAcpProbe.ts [--turn] [--prompt <text>] [--seed-code] [--timeout-ms <ms>] [report-path]

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { spawnProcess } from "@synara/shared/processRuntime";
import { teardownChildProcessTree } from "../apps/server/src/platform/supervisedProcessTeardown.ts";

type JsonObject = Record<string, unknown>;
type JsonRpcId = number | string | null;

const DEFAULT_TIMEOUT_MS = 20_000;
const STDERR_TAIL_BYTES = 8 * 1024;
const MAX_REVERSE_TERMINALS = 128;
const MAX_STORED_COMMANDS = 1_000;
const TURN_PROMPT = "Reply with exactly: ok";

const usage = `Usage: bun scripts/devinAcpProbe.ts [--turn] [--timeout-ms <ms>] [report-path]

Runs one opt-in, local, in-process Devin ACP probe in a fresh temporary cwd.
The JSON report always goes to stdout. When report-path is present, the same
JSON is also written there. The human summary is written to stderr so stdout
remains machine-readable.

Options:
  --turn              Send one read-only prompt (default: ${JSON.stringify(TURN_PROMPT)})
  --prompt <text>     Prompt to send with --turn
  --seed-code         Seed the temporary cwd with a tiny searchable TypeScript fixture
  --timeout-ms <ms>   Per-step JSON-RPC timeout (default: ${DEFAULT_TIMEOUT_MS})
  --help              Show this help

Environment:
  SYNARA_DEVIN_PROBE_BINARY  Devin binary to spawn (default: devin)

The probe never passes --cloud and never runs devin update, migrate, or sandbox setup.
Reverse terminal requests are simulated rather than executed; reverse filesystem
access is confined to the temporary probe cwd.`;

interface ProbeCliOptions {
  readonly turn: boolean;
  readonly prompt?: string;
  readonly seedCode: boolean;
  readonly shareAfterTurn: boolean;
  readonly timeoutMs: number;
  readonly outputPath?: string;
  readonly help: boolean;
}

function parseArgs(argv: ReadonlyArray<string>): ProbeCliOptions {
  let turn = false;
  let prompt: string | undefined;
  let seedCode = false;
  let shareAfterTurn = false;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let outputPath: string | undefined;
  let help = false;
  let positionalOnly = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (positionalOnly) {
      if (outputPath !== undefined) throw new Error(`Unexpected extra report path: ${arg}`);
      outputPath = arg;
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (arg === "--turn") {
      turn = true;
      continue;
    }
    if (arg === "--seed-code") {
      seedCode = true;
      continue;
    }
    if (arg === "--share-after-turn") {
      shareAfterTurn = true;
      turn = true;
      continue;
    }
    if (arg === "--prompt") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("Missing value for --prompt.");
      prompt = value;
      turn = true;
      index += 1;
      continue;
    }
    if (arg.startsWith("--prompt=")) {
      prompt = arg.slice("--prompt=".length);
      turn = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--timeout-ms") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("Missing value for --timeout-ms.");
      timeoutMs = parseTimeoutMs(value);
      index += 1;
      continue;
    }
    if (arg.startsWith("--timeout-ms=")) {
      timeoutMs = parseTimeoutMs(arg.slice("--timeout-ms=".length));
      continue;
    }
    if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}`);
    if (outputPath !== undefined) throw new Error(`Unexpected extra report path: ${arg}`);
    outputPath = arg;
  }

  return {
    turn,
    ...(prompt !== undefined ? { prompt } : {}),
    seedCode,
    shareAfterTurn,
    timeoutMs,
    ...(outputPath !== undefined ? { outputPath } : {}),
    help,
  };
}

function parseTimeoutMs(raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 100 || value > 600_000) {
    throw new Error(`Invalid --timeout-ms value ${JSON.stringify(raw)}; expected 100..600000.`);
  }
  return value;
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): JsonObject {
  return isRecord(value) ? value : {};
}

function countObject(map: ReadonlyMap<string, number>): Record<string, number> {
  return Object.fromEntries(
    [...map.entries()].toSorted(([left], [right]) => left.localeCompare(right)),
  );
}

function increment(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function metaKeys(value: unknown): Array<string> {
  const meta = asRecord(value)._meta;
  return isRecord(meta) ? Object.keys(meta).toSorted() : [];
}

function valueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function shapeOf(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== "object") return valueType(value);
  if (Array.isArray(value)) {
    return {
      type: "array",
      count: value.length,
      ...(value.length > 0 && depth < 3 ? { first: shapeOf(value[0], depth + 1) } : {}),
    };
  }
  const record = value as JsonObject;
  const keys = Object.keys(record);
  if (depth >= 3) return { type: "object", keys };
  return {
    type: "object",
    keys,
    fields: Object.fromEntries(keys.map((key) => [key, shapeOf(record[key], depth + 1)])),
  };
}

function flattenSelectOptionValues(options: unknown): Array<string> {
  if (!Array.isArray(options)) return [];
  const values: Array<string> = [];
  const visit = (entries: ReadonlyArray<unknown>) => {
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      if (typeof entry.value === "string") values.push(entry.value);
      if (Array.isArray(entry.options)) visit(entry.options);
    }
  };
  visit(options);
  return values;
}

function summarizeConfigOption(option: unknown): JsonObject {
  const record = asRecord(option);
  const rawOptions = Array.isArray(record.options) ? record.options : [];
  const values = flattenSelectOptionValues(rawOptions);
  const type = typeof record.type === "string" ? record.type : null;
  const isModel = record.category === "model" || record.id === "model";
  return {
    id: typeof record.id === "string" ? record.id : null,
    name: typeof record.name === "string" ? record.name : null,
    category: typeof record.category === "string" ? record.category : null,
    type,
    currentValue: "currentValue" in record ? (record.currentValue ?? null) : null,
    count: type === "select" ? values.length : null,
    ...(isModel
      ? {
          values,
          options: rawOptions,
        }
      : {}),
  };
}

function summarizeConfigOptions(configOptions: unknown): Array<JsonObject> {
  return Array.isArray(configOptions) ? configOptions.map(summarizeConfigOption) : [];
}

function firstModelValue(configOptions: unknown): string | undefined {
  if (!Array.isArray(configOptions)) return undefined;
  for (const option of configOptions) {
    const record = asRecord(option);
    if (record.category !== "model" && record.id !== "model") continue;
    if (typeof record.currentValue === "string" && record.currentValue.length > 0) {
      return record.currentValue;
    }
  }
  return undefined;
}

function summarizeSessionInfo(
  entry: unknown,
  probeSessionId: string | undefined,
  cwd: string,
): unknown {
  if (!isRecord(entry)) return entry === undefined ? null : shapeOf(entry);
  const meta = asRecord(entry._meta);
  return {
    keys: Object.keys(entry).toSorted(),
    types: Object.fromEntries(Object.keys(entry).map((key) => [key, valueType(entry[key])])),
    metaKeys: Object.keys(meta).toSorted(),
    metaTypes: Object.fromEntries(Object.keys(meta).map((key) => [key, valueType(meta[key])])),
    sessionIdMatchesProbe: probeSessionId !== undefined && entry.sessionId === probeSessionId,
    cwdMatchesProbe: entry.cwd === cwd,
    additionalDirectoriesCount: Array.isArray(entry.additionalDirectories)
      ? entry.additionalDirectories.length
      : Array.isArray(meta["cognition.ai/additionalWorkspaceDirs"])
        ? (meta["cognition.ai/additionalWorkspaceDirs"] as Array<unknown>).length
        : null,
  };
}

function summarizeSessionListResult(
  result: unknown,
  probeSessionId: string | undefined,
  cwd: string,
): unknown {
  const record = asRecord(result);
  const sessions = Array.isArray(record.sessions) ? record.sessions : [];
  return {
    keys: Object.keys(record).toSorted(),
    count: sessions.length,
    firstEntry: summarizeSessionInfo(sessions[0], probeSessionId, cwd),
    nextCursorType: "nextCursor" in record ? valueType(record.nextCursor) : "missing",
    metaKeys: metaKeys(record),
  };
}

function summarizeSessionNewResult(result: unknown): JsonObject {
  const record = asRecord(result);
  const meta = asRecord(record._meta);
  return {
    sessionId: typeof record.sessionId === "string" ? record.sessionId : null,
    modes: record.modes ?? null,
    configOptions: summarizeConfigOptions(record.configOptions),
    metaKeys: metaKeys(record),
    planFilePath:
      typeof meta["cognition.ai/planFilePath"] === "string"
        ? meta["cognition.ai/planFilePath"]
        : null,
  };
}

function summarizeInitializeResult(result: unknown): JsonObject {
  const record = asRecord(result);
  const capabilities = asRecord(record.agentCapabilities);
  return {
    agentInfo: record.agentInfo ?? null,
    protocolVersion: record.protocolVersion ?? null,
    authMethodIds: Array.isArray(record.authMethods)
      ? record.authMethods
          .map((method) => asRecord(method).id)
          .filter((id): id is string => typeof id === "string")
      : [],
    capabilityKeys: Object.keys(capabilities).toSorted(),
    capabilityMetaKeys: Object.keys(asRecord(capabilities._meta)).toSorted(),
    metaKeys: metaKeys(record),
  };
}

type ProbeOutcome =
  | {
      readonly kind: "success";
      readonly result: unknown;
      readonly durationMs: number;
    }
  | {
      readonly kind: "jsonrpc-error";
      readonly error: JsonObject;
      readonly durationMs: number;
    }
  | {
      readonly kind: "local-error";
      readonly error: JsonObject;
      readonly durationMs: number;
    };

function outcomeWithoutSuccessResult(outcome: ProbeOutcome): JsonObject {
  if (outcome.kind === "success") {
    return {
      kind: outcome.kind,
      durationMs: outcome.durationMs,
      resultShape: shapeOf(outcome.result),
    };
  }
  if (outcome.kind === "jsonrpc-error") {
    return { kind: outcome.kind, durationMs: outcome.durationMs, error: outcome.error };
  }
  return { kind: outcome.kind, durationMs: outcome.durationMs, error: outcome.error };
}

class JsonRpcFailure extends Error {
  constructor(readonly error: JsonObject) {
    super(typeof error.message === "string" ? error.message : "JSON-RPC request failed");
    this.name = "JsonRpcFailure";
  }
}

class ProbeTimeoutFailure extends Error {
  constructor(
    readonly method: string,
    readonly timeoutMs: number,
  ) {
    super(`Timed out after ${timeoutMs}ms waiting for ${method}.`);
    this.name = "ProbeTimeoutFailure";
  }
}

class ProbeEventCollector {
  notificationSerial = 0;
  readonly notificationMethodCounts = new Map<string, number>();
  readonly sessionUpdateCounts = new Map<string, number>();
  readonly reverseRequestCounts = new Map<string, number>();
  readonly reverseErrorCounts = new Map<string, number>();
  readonly nonJsonStdoutLines: Array<string> = [];
  readonly orphanResponseIds: Array<unknown> = [];
  readonly availableCommandsBySession = new Map<string, Array<JsonObject>>();
  readonly toolCallTitles: Array<string> = [];
  readonly agentMessageText: Array<string> = [];
  readonly toolCallMetaKeys: Array<Array<string>> = [];
  readonly toolCallMetaTypes: Array<Record<string, string>> = [];
  fastContextToolCallCount = 0;
  availableCommandUpdateCount = 0;
  permissionRequestCount = 0;
  permissionSelectedCount = 0;
  permissionCancelledCount = 0;
  terminalCreateCount = 0;
  filesystemReadCount = 0;
  filesystemWriteCount = 0;

  handleNotification(message: JsonObject): void {
    this.notificationSerial += 1;
    const method = typeof message.method === "string" ? message.method : "<unknown>";
    increment(this.notificationMethodCounts, method);
    if (method !== "session/update") return;

    const params = asRecord(message.params);
    const update = asRecord(params.update);
    const updateType =
      typeof update.sessionUpdate === "string" ? update.sessionUpdate : "<missing>";
    increment(this.sessionUpdateCounts, updateType);

    if (updateType === "agent_message_chunk") {
      const content = asRecord(update.content);
      const text = typeof content.text === "string" ? content.text : "";
      if (text && this.agentMessageText.join("").length < 8_000) this.agentMessageText.push(text);
    }

    if (updateType === "tool_call" || updateType === "tool_call_update") {
      const title = typeof update.title === "string" ? update.title : "";
      const meta = asRecord(update._meta);
      const inferenceToolName =
        typeof meta["cognition.ai/inferenceToolName"] === "string"
          ? meta["cognition.ai/inferenceToolName"]
          : "";
      const fastContext =
        meta["cognition.ai/fastContext"] === true ||
        inferenceToolName === "find_code_context" ||
        title.toLowerCase().includes("fast context");
      if (fastContext) this.fastContextToolCallCount += 1;
      if (title && this.toolCallTitles.length < 100) this.toolCallTitles.push(title);
      if (this.toolCallMetaKeys.length < 100) {
        this.toolCallMetaKeys.push(Object.keys(meta).toSorted());
        this.toolCallMetaTypes.push(
          Object.fromEntries(Object.entries(meta).map(([key, value]) => [key, valueType(value)])),
        );
      }
    }

    if (updateType !== "available_commands_update" || !Array.isArray(update.availableCommands)) {
      return;
    }
    this.availableCommandUpdateCount += 1;
    const commands = update.availableCommands.slice(0, MAX_STORED_COMMANDS).map((command) => {
      const record = asRecord(command);
      return {
        name: typeof record.name === "string" ? record.name : null,
        description: typeof record.description === "string" ? record.description : null,
      };
    });
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "<unknown>";
    this.availableCommandsBySession.set(sessionId, commands);
  }

  snapshotSessionUpdateCounts(): Map<string, number> {
    return new Map(this.sessionUpdateCounts);
  }

  diffSessionUpdateCounts(before: ReadonlyMap<string, number>): Record<string, number> {
    const diff = new Map<string, number>();
    for (const [key, after] of this.sessionUpdateCounts) {
      const delta = after - (before.get(key) ?? 0);
      if (delta > 0) diff.set(key, delta);
    }
    return countObject(diff);
  }

  report(): JsonObject {
    return {
      notificationMethodCounts: countObject(this.notificationMethodCounts),
      sessionUpdateCounts: countObject(this.sessionUpdateCounts),
      reverseRequestCounts: countObject(this.reverseRequestCounts),
      reverseErrorCounts: countObject(this.reverseErrorCounts),
      permissionRequests: this.permissionRequestCount,
      permissionSelections: {
        selected: this.permissionSelectedCount,
        cancelled: this.permissionCancelledCount,
      },
      benignReverseHandlers: {
        filesystemReads: this.filesystemReadCount,
        filesystemWrites: this.filesystemWriteCount,
        simulatedTerminals: this.terminalCreateCount,
      },
      agentMessageText: this.agentMessageText.join(""),
      fastContextToolCalls: this.fastContextToolCallCount,
      toolCallTitles: this.toolCallTitles,
      toolCallMetaKeys: this.toolCallMetaKeys,
      toolCallMetaTypes: this.toolCallMetaTypes,
      nonJsonStdoutLines: this.nonJsonStdoutLines,
      orphanResponseIds: this.orphanResponseIds,
    };
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds));
}

function reverseFailure(code: number, message: string): JsonObject {
  return { code, message };
}

function confinedPath(cwd: string, rawPath: unknown): string {
  if (typeof rawPath !== "string" || rawPath.length === 0 || !isAbsolute(rawPath)) {
    throw reverseFailure(-32602, "Filesystem request did not include an absolute path.");
  }
  const root = resolve(cwd);
  const candidate = resolve(rawPath);
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
    throw reverseFailure(-32602, "Filesystem path is outside the probe working directory.");
  }
  return candidate;
}

async function confinedExistingPath(cwd: string, rawPath: unknown): Promise<string> {
  const candidate = confinedPath(cwd, rawPath);
  const canonical = await realpath(candidate).catch(() => {
    throw reverseFailure(-32603, "Filesystem path does not exist in the probe working directory.");
  });
  const root = resolve(cwd);
  if (canonical !== root && !canonical.startsWith(`${root}${sep}`)) {
    throw reverseFailure(-32602, "Filesystem path escapes the probe working directory.");
  }
  return canonical;
}

function readLines(content: string, line: unknown, limit: unknown): string {
  if ((line === null || line === undefined) && (limit === null || limit === undefined)) {
    return content;
  }
  const startLine = typeof line === "number" && Number.isFinite(line) ? Math.max(0, line - 1) : 0;
  const maxLines =
    typeof limit === "number" && Number.isFinite(limit) ? Math.max(0, limit) : undefined;
  const lines = content.split("\n");
  const selected = lines.slice(
    startLine,
    maxLines === undefined ? undefined : startLine + maxLines,
  );
  return selected.join("\n");
}

class DevinAcpJsonRpcConnection {
  private nextId = 0;
  private readonly pending = new Map<
    number,
    {
      readonly method: string;
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: Error) => void;
      readonly timer: NodeJS.Timeout;
    }
  >();
  private readonly decoder = new StringDecoder("utf8");
  private stdoutPending = "";
  private transportFailure: Error | undefined;
  private readonly terminals = new Set<string>();
  private terminalCounter = 0;
  private stderrTail = "";
  private stderrByteCount = 0;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly cwd: string,
    readonly events: ProbeEventCollector,
  ) {
    child.stdout.on("data", (chunk: Buffer) => this.acceptStdout(chunk));
    child.stdout.once("end", () => {
      const trailing = this.decoder.end();
      if (trailing.length > 0) this.acceptStdoutText(trailing, true);
      if (this.stdoutPending.trim().length > 0) {
        this.handleStdoutLine(this.stdoutPending);
        this.stdoutPending = "";
      }
      this.failAll(new Error("Devin ACP stdout ended."));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderrByteCount += chunk.byteLength;
      this.stderrTail = `${this.stderrTail}${chunk.toString("utf8")}`.slice(-STDERR_TAIL_BYTES);
    });
    child.once("error", (error) => {
      this.transportFailure = error;
      this.failAll(error);
    });
    child.once("exit", (code, signal) => {
      this.failAll(
        new Error(`Devin ACP process exited (code=${String(code)}, signal=${String(signal)}).`),
      );
    });
    child.stdin.once("error", (error) => {
      this.transportFailure = error;
      this.failAll(error);
    });
  }

  get stderr(): JsonObject {
    return {
      byteCount: this.stderrByteCount,
      truncated: this.stderrByteCount > STDERR_TAIL_BYTES,
      tail: this.stderrTail.trimEnd(),
    };
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.transportFailure !== undefined) {
      return Promise.reject(this.transportFailure);
    }
    if (this.child.exitCode !== null || this.child.signalCode !== null) {
      return Promise.reject(
        new Error(
          `Devin ACP process is not running (code=${String(this.child.exitCode)}, signal=${String(this.child.signalCode)}).`,
        ),
      );
    }

    this.nextId += 1;
    const id = this.nextId;
    const frame = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
    return new Promise((resolveRequest, rejectRequest) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectRequest(new ProbeTimeoutFailure(method, timeoutMs));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { method, resolve: resolveRequest, reject: rejectRequest, timer });
      try {
        this.child.stdin.write(frame, (error) => {
          if (!error) return;
          const pending = this.pending.get(id);
          if (!pending) return;
          clearTimeout(pending.timer);
          this.pending.delete(id);
          pending.reject(error);
        });
      } catch (error) {
        const pending = this.pending.get(id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(id);
        }
        rejectRequest(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private acceptStdout(chunk: Buffer): void {
    this.acceptStdoutText(this.decoder.write(chunk), false);
  }

  private acceptStdoutText(text: string, final: boolean): void {
    this.stdoutPending += text;
    const lines = this.stdoutPending.split("\n");
    this.stdoutPending = final ? "" : (lines.pop() ?? "");
    for (const line of lines) this.handleStdoutLine(line);
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      if (this.events.nonJsonStdoutLines.length < 20) {
        this.events.nonJsonStdoutLines.push(trimmed.slice(0, 500));
      }
      return;
    }
    if (!isRecord(message)) {
      if (this.events.nonJsonStdoutLines.length < 20) {
        this.events.nonJsonStdoutLines.push(trimmed.slice(0, 500));
      }
      return;
    }

    if (typeof message.method === "string") {
      if (Object.hasOwn(message, "id")) {
        void this.handleReverseRequest(message);
      } else {
        this.events.handleNotification(message);
      }
      return;
    }

    if (typeof message.id === "number") {
      const pending = this.pending.get(message.id);
      if (!pending) {
        this.events.orphanResponseIds.push(message.id);
        return;
      }
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (Object.hasOwn(message, "error")) {
        pending.reject(new JsonRpcFailure(asRecord(message.error)));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (Object.hasOwn(message, "id")) this.events.orphanResponseIds.push(message.id);
  }

  private sendReverseResponse(id: unknown, response: JsonObject): void {
    if (typeof id !== "number" && typeof id !== "string" && id !== null) return;
    const frame = `${JSON.stringify({ jsonrpc: "2.0", id: id as JsonRpcId, ...response })}\n`;
    try {
      this.child.stdin.write(frame);
    } catch {
      // A broken transport is reflected in the probe's owning request outcome.
    }
  }

  private async handleReverseRequest(message: JsonObject): Promise<void> {
    const method = String(message.method);
    increment(this.events.reverseRequestCounts, method);
    try {
      const result = await this.reverseRequestResult(method, message.params);
      this.sendReverseResponse(message.id, { result });
    } catch (error) {
      increment(this.events.reverseErrorCounts, method);
      if (isRecord(error) && typeof error.code === "number") {
        this.sendReverseResponse(message.id, { error });
      } else {
        this.sendReverseResponse(message.id, {
          error: reverseFailure(-32603, "Probe reverse-request handler failed."),
        });
      }
    }
  }

  private async reverseRequestResult(method: string, params: unknown): Promise<unknown> {
    const record = asRecord(params);
    switch (method) {
      case "session/request_permission":
        return this.permissionResponse(record);
      case "fs/read_text_file": {
        this.events.filesystemReadCount += 1;
        const path = await confinedExistingPath(this.cwd, record.path);
        const content = await readFile(path, "utf8");
        return { content: readLines(content, record.line, record.limit) };
      }
      case "fs/write_text_file": {
        this.events.filesystemWriteCount += 1;
        const candidate = confinedPath(this.cwd, record.path);
        const root = resolve(this.cwd);
        const parent = await realpath(dirname(candidate)).catch(() => {
          throw reverseFailure(
            -32603,
            "Filesystem parent directory does not exist in the probe cwd.",
          );
        });
        if (parent !== root && !parent.startsWith(`${root}${sep}`)) {
          throw reverseFailure(-32602, "Filesystem parent escapes the probe working directory.");
        }
        const existing = await realpath(candidate).catch(() => undefined);
        if (existing !== undefined && existing !== root && !existing.startsWith(`${root}${sep}`)) {
          throw reverseFailure(-32602, "Filesystem target escapes the probe working directory.");
        }
        if (typeof record.content !== "string") {
          throw reverseFailure(-32602, "Filesystem write content must be a string.");
        }
        await writeFile(candidate, record.content, "utf8");
        return {};
      }
      case "terminal/create": {
        if (this.terminals.size >= MAX_REVERSE_TERMINALS) {
          throw reverseFailure(-32000, "Probe reverse terminal capacity exhausted.");
        }
        this.terminalCounter += 1;
        const terminalId = `probe-terminal-${this.terminalCounter}`;
        this.terminals.add(terminalId);
        this.events.terminalCreateCount += 1;
        return { terminalId };
      }
      case "terminal/output": {
        const terminalId = record.terminalId;
        if (typeof terminalId !== "string" || !this.terminals.has(terminalId)) {
          throw reverseFailure(-32602, "Unknown probe terminal.");
        }
        return { output: "", truncated: false, exitStatus: { exitCode: 0 } };
      }
      case "terminal/wait_for_exit": {
        const terminalId = record.terminalId;
        if (typeof terminalId !== "string" || !this.terminals.has(terminalId)) {
          throw reverseFailure(-32602, "Unknown probe terminal.");
        }
        return { exitCode: 0 };
      }
      case "terminal/kill":
      case "terminal/release": {
        const terminalId = record.terminalId;
        if (typeof terminalId === "string") this.terminals.delete(terminalId);
        return {};
      }
      case "elicitation/create":
        return { action: "cancel" };
      case "get_output":
        // Devin's legacy background-shell extension. Do not execute or block on real shells.
        return { output: "" };
      default:
        throw reverseFailure(-32601, "Method not found");
    }
  }

  private permissionResponse(params: JsonObject): JsonObject {
    this.events.permissionRequestCount += 1;
    const options = Array.isArray(params.options) ? params.options : [];
    const selected = options.find((option) => {
      const record = asRecord(option);
      const kind = typeof record.kind === "string" ? record.kind.toLowerCase() : "";
      const optionId = typeof record.optionId === "string" ? record.optionId.toLowerCase() : "";
      const name = typeof record.name === "string" ? record.name.toLowerCase() : "";
      return kind.startsWith("allow") || optionId.includes("allow") || name.includes("allow");
    });
    const optionId = asRecord(selected).optionId;
    if (typeof optionId === "string") {
      this.events.permissionSelectedCount += 1;
      return { outcome: { outcome: "selected", optionId } };
    }
    this.events.permissionCancelledCount += 1;
    return { outcome: { outcome: "cancelled" } };
  }

  private failAll(error: Error): void {
    if (this.pending.size === 0) return;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

async function probeRequest(
  connection: DevinAcpJsonRpcConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
): Promise<ProbeOutcome> {
  const started = performance.now();
  try {
    const result = await connection.request(method, params, timeoutMs);
    return { kind: "success", result, durationMs: Math.round(performance.now() - started) };
  } catch (error) {
    const durationMs = Math.round(performance.now() - started);
    if (error instanceof JsonRpcFailure) {
      return { kind: "jsonrpc-error", error: error.error, durationMs };
    }
    const localError: JsonObject = {
      name: error instanceof Error ? error.name : "Error",
      message: error instanceof Error ? error.message : String(error),
    };
    if (error instanceof ProbeTimeoutFailure) localError.timeoutMs = error.timeoutMs;
    return { kind: "local-error", error: localError, durationMs };
  }
}

function outcomeFailedLocally(outcome: ProbeOutcome | undefined): boolean {
  return outcome?.kind === "local-error";
}

function outcomeFailedAtAll(outcome: ProbeOutcome | undefined): boolean {
  return outcome !== undefined && outcome.kind !== "success";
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

function parseDevinCredentialsToml(raw: string): { apiKey?: string; apiServerUrl?: string } {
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
  return {
    ...(apiKey ? { apiKey } : {}),
    ...(apiServerUrl ? { apiServerUrl } : {}),
  };
}

function devinCredentialsPath(env: NodeJS.ProcessEnv): string | undefined {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim();
  if (process.platform === "win32") {
    const appData = env.APPDATA?.trim();
    return appData ? join(appData, "devin", "credentials.toml") : undefined;
  }
  if (!home) return undefined;
  const dataHome = env.XDG_DATA_HOME?.trim() || join(home, ".local", "share");
  return join(dataHome, "devin", "credentials.toml");
}

async function readDevinStoredCredentials(
  env: NodeJS.ProcessEnv,
): Promise<{ apiKey?: string; apiServerUrl?: string; path?: string }> {
  const path = devinCredentialsPath(env);
  if (!path) return {};
  const raw = await readFile(path, "utf8").catch(() => undefined);
  if (raw === undefined) return {};
  return { ...parseDevinCredentialsToml(raw), path };
}

function environmentApiKey(env: NodeJS.ProcessEnv): string | undefined {
  for (const key of ["WINDSURF_API_KEY", "DEVIN_API_KEY", "windsurf_api_key"] as const) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return undefined;
}

function environmentApiServerUrl(env: NodeJS.ProcessEnv): string | undefined {
  for (const key of ["WINDSURF_API_SERVER_URL", "DEVIN_API_SERVER_URL"] as const) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return undefined;
}

function isLoopbackHostname(rawHostname: string): boolean {
  const hostname = rawHostname.replace(/^\[(.*)\]$/u, "$1").toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "::1")
    return true;
  if (/^127(?:\.\d{1,3}){3}$/u.test(hostname)) return true;
  return false;
}

function validatedApiServerUrl(
  raw: string | undefined,
):
  | { readonly kind: "unset" }
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "rejected"; readonly reason: string } {
  const candidate = raw?.trim();
  if (!candidate) return { kind: "unset" };
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { kind: "rejected", reason: "malformed" };
  }
  if (parsed.username || parsed.password) return { kind: "rejected", reason: "credentials_in_url" };
  if (parsed.protocol === "https:") {
    parsed.hash = "";
    parsed.search = "";
    return { kind: "url", url: parsed.toString().replace(/\/+$/u, "") };
  }
  if (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname)) {
    parsed.hash = "";
    parsed.search = "";
    return { kind: "url", url: parsed.toString().replace(/\/+$/u, "") };
  }
  return { kind: "rejected", reason: "unsupported_scheme_or_insecure_non_loopback" };
}

interface AuthPlan {
  readonly attempt: boolean;
  readonly methodId?: string;
  readonly meta?: JsonObject;
  readonly reason?: string;
  readonly credentialSource: "environment" | "credentials.toml" | "none";
  readonly apiServerUrlConfigured: boolean;
  readonly apiServerUrlRejected?: string;
  readonly secrets: ReadonlyArray<string>;
}

async function resolveAuthPlan(initializeResult: unknown): Promise<AuthPlan> {
  const authMethods = Array.isArray(asRecord(initializeResult).authMethods)
    ? (asRecord(initializeResult).authMethods as Array<unknown>)
    : [];
  const methodIds = new Set(
    authMethods
      .map((method) => asRecord(method).id)
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map((id) => id.trim()),
  );
  const stored = await readDevinStoredCredentials(process.env);
  const envApiKey = environmentApiKey(process.env);
  const apiKey = envApiKey ?? stored.apiKey;
  const apiServerUrl = environmentApiServerUrl(process.env) ?? stored.apiServerUrl;
  const endpoint = validatedApiServerUrl(apiServerUrl);
  const secrets = [apiKey, apiServerUrl].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const credentialSource = envApiKey ? "environment" : apiKey ? "credentials.toml" : "none";
  const shared = {
    credentialSource,
    apiServerUrlConfigured: endpoint.kind === "url",
    ...(endpoint.kind === "rejected" ? { apiServerUrlRejected: endpoint.reason } : {}),
    secrets,
  } as const;

  if (methodIds.size === 0) {
    return { ...shared, attempt: false, reason: "agent advertised no auth methods" };
  }

  if (apiKey && endpoint.kind !== "rejected") {
    const apiKeyMethod = ["windsurf-api-key", "windsurf.api_key", "devin.api_key", "api_key"].find(
      (id) => methodIds.has(id),
    );
    const methodId =
      apiKeyMethod ?? (methodIds.has("devin-browser") ? "windsurf-api-key" : undefined);
    if (methodId) {
      return {
        ...shared,
        attempt: true,
        methodId,
        meta: {
          headless: true,
          api_key: apiKey,
          ...(endpoint.kind === "url" ? { api_server_url: endpoint.url } : {}),
        },
      };
    }
  }

  if (methodIds.has("cached_token")) {
    return {
      ...shared,
      attempt: true,
      methodId: "cached_token",
      meta: { headless: true },
    };
  }

  const interactive = new Set(["browser_login", "devin-browser", "devin.com", "oauth"]);
  const nonInteractive = [...methodIds].find((id) => !interactive.has(id));
  if (nonInteractive) {
    return {
      ...shared,
      attempt: true,
      methodId: nonInteractive,
      meta: { headless: true },
    };
  }

  return {
    ...shared,
    attempt: false,
    reason: apiKey
      ? "no advertised headless API-key auth method"
      : "only interactive auth methods advertised and no headless credential is available",
  };
}

async function waitForNotificationQuiescence(
  events: ProbeEventCollector,
  quietMs: number,
  maxMs: number,
): Promise<void> {
  const started = Date.now();
  let lastSerial = events.notificationSerial;
  let lastChangeAt = started;
  while (Date.now() - started < maxMs) {
    await sleep(25);
    if (events.notificationSerial !== lastSerial) {
      lastSerial = events.notificationSerial;
      lastChangeAt = Date.now();
      continue;
    }
    if (Date.now() - lastChangeAt >= quietMs) return;
  }
}

function redactSecrets(value: unknown, secrets: ReadonlyArray<string>): unknown {
  if (typeof value === "string") {
    let redacted = value;
    for (const secret of secrets) {
      if (secret.length > 0) redacted = redacted.split(secret).join("[redacted]");
    }
    return redacted;
  }
  if (Array.isArray(value)) return value.map((entry) => redactSecrets(entry, secrets));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, redactSecrets(entry, secrets)]),
    );
  }
  return value;
}

function outcomeErrorLabel(outcome: ProbeOutcome | undefined): string {
  if (!outcome) return "not run";
  if (outcome.kind === "success") return "success";
  if (outcome.kind === "jsonrpc-error") {
    const code = typeof outcome.error.code === "number" ? outcome.error.code : "?";
    const message = typeof outcome.error.message === "string" ? outcome.error.message : "error";
    return `${code} ${message}`;
  }
  return `local: ${String(outcome.error.message ?? "error")}`;
}

function buildHumanSummary(report: JsonObject): string {
  const probe = asRecord(report.probe);
  const initializeSummary = asRecord(report.initializeSummary);
  const agentInfo = asRecord(initializeSummary.agentInfo);
  const sessionSummary = asRecord(report.sessionNewSummary);
  const commands = asRecord(report.availableCommands);
  const methodProbes = asRecord(report.methodProbes);
  const cleanup = asRecord(report.cleanup);
  const sessionList = asRecord(report.sessionListSummary);
  const lines = [
    `Devin ACP probe: ${String(report.status)}`,
    `agent=${String(agentInfo.name ?? "unknown")} version=${String(agentInfo.version ?? "unknown")} protocol=${String(initializeSummary.protocolVersion ?? "unknown")}`,
    `session=${String(sessionSummary.sessionId ?? "unavailable")} commands=${String(commands.count ?? 0)} configOptions=${Array.isArray(sessionSummary.configOptions) ? sessionSummary.configOptions.length : 0}`,
    `methods: fork=${outcomeErrorLabel(methodProbes["session/fork"] as ProbeOutcome | undefined)}; set_model=${outcomeErrorLabel(methodProbes["session/set_model"] as ProbeOutcome | undefined)}; share=${outcomeErrorLabel(methodProbes["session/share"] as ProbeOutcome | undefined)}; revert listSteps=${outcomeErrorLabel(methodProbes["_cognition.ai/revert/listSteps"] as ProbeOutcome | undefined)}`,
    `session/list count=${String(sessionList.count ?? "unavailable")}; teardown=${String(cleanup.teardown ?? "unknown")}; temp=${String(cleanup.tempCwdRemoved === true ? "removed" : "not removed")}`,
  ];
  if (probe.outputPath) lines.push(`report written to ${String(probe.outputPath)}`);
  return lines.join("\n");
}

async function runProbe(
  options: ProbeCliOptions,
): Promise<{ report: JsonObject; exitCode: number }> {
  const startedAt = new Date();
  const binary = process.env.SYNARA_DEVIN_PROBE_BINARY?.trim() || "devin";
  const args = ["acp", "--process-model", "in-process"] as const;
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "synara-devin-acp-probe-")));
  if (options.seedCode) {
    writeFileSync(
      join(cwd, "alpha.ts"),
      "export function authenticateProbeUser(token: string) {\n  return token === 'probe-token';\n}\n",
      "utf8",
    );
    writeFileSync(
      join(cwd, "beta.ts"),
      "import { authenticateProbeUser } from './alpha';\nexport const probeResult = authenticateProbeUser('probe-token');\n",
      "utf8",
    );
  }
  const events = new ProbeEventCollector();
  let tempCwdRemoved = false;
  let tempCleanupError: string | undefined;
  let teardownDescription = "not run";
  let teardownFailed = false;
  let child: ChildProcessWithoutNullStreams | undefined;
  let connection: DevinAcpJsonRpcConnection | undefined;
  let initialize: ProbeOutcome | undefined;
  let authenticate: ProbeOutcome | undefined;
  let authReport: JsonObject = { attempted: false, reason: "initialize did not complete" };
  let sessionNew: ProbeOutcome | undefined;
  let sessionLoad: ProbeOutcome | undefined;
  let sessionList: ProbeOutcome | undefined;
  let turn: ProbeOutcome | undefined;
  const methodProbes: Record<string, ProbeOutcome> = {};
  const methodProbeInputs: Record<string, unknown> = {};
  const closeOutcomes: Record<string, ProbeOutcome> = {};
  const extraSessionIds: Array<string> = [];
  let secrets: ReadonlyArray<string> = [];
  let turnReport: unknown = null;

  try {
    child = spawnProcess(binary, [...args], {
      cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
      ownProcessGroup: true,
    }) as ChildProcessWithoutNullStreams;
    connection = new DevinAcpJsonRpcConnection(child, cwd, events);

    const initializeParams = {
      protocolVersion: 1,
      clientInfo: { name: "synara-devin-acp-probe", version: "1" },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        elicitation: { form: {} },
        _meta: {
          "cognition.ai/subagentSupport": true,
          "cognition.ai/subagentControl": true,
          "cognition.ai/fastContext": true,
          "cognition.ai/contextUsage": true,
          "cognition.ai/sessionStats": true,
          "cognition.ai/revert": true,
        },
      },
    };
    initialize = await probeRequest(connection, "initialize", initializeParams, options.timeoutMs);

    let sessionId: string | undefined;
    if (initialize.kind === "success") {
      const authPlan = await resolveAuthPlan(initialize.result);
      secrets = authPlan.secrets;
      authReport = {
        attempted: authPlan.attempt,
        ...(authPlan.methodId ? { methodId: authPlan.methodId } : {}),
        ...(authPlan.reason ? { reason: authPlan.reason } : {}),
        credentialSource: authPlan.credentialSource,
        apiServerUrlConfigured: authPlan.apiServerUrlConfigured,
        ...(authPlan.apiServerUrlRejected
          ? { apiServerUrlRejected: authPlan.apiServerUrlRejected }
          : {}),
      };
      if (authPlan.attempt && authPlan.methodId && authPlan.meta) {
        authenticate = await probeRequest(
          connection,
          "authenticate",
          { methodId: authPlan.methodId, _meta: authPlan.meta },
          options.timeoutMs,
        );
        authReport = { ...authReport, outcome: outcomeWithoutSuccessResult(authenticate) };
      }

      sessionNew = await probeRequest(
        connection,
        "session/new",
        {
          cwd,
          mcpServers: [],
          _meta: { "cognition.ai/persistOnCreate": true },
        },
        options.timeoutMs,
      );
      if (sessionNew.kind === "success") {
        const sessionResult = asRecord(sessionNew.result);
        if (typeof sessionResult.sessionId === "string") sessionId = sessionResult.sessionId;
      }
    }

    if (sessionId) {
      await waitForNotificationQuiescence(events, 200, 2_000);

      const sessionConfigOptions =
        sessionNew?.kind === "success" ? asRecord(sessionNew.result).configOptions : undefined;
      const modelId =
        firstModelValue(sessionConfigOptions) ?? "synara-probe-current-model-unavailable";
      const probes: Array<readonly [string, unknown]> = [
        ["session/fork", { sessionId, cwd, mcpServers: [] }],
        ["session/set_model", { sessionId, modelId }],
        ["session/share", { sessionId }],
        ["_cognition.ai/revert/listSteps", { sessionId }],
      ];
      for (const [method, params] of probes) {
        methodProbeInputs[method] = params;
        const outcome = await probeRequest(connection, method, params, options.timeoutMs);
        methodProbes[method] = outcome;
        if (
          method === "session/fork" &&
          outcome.kind === "success" &&
          typeof asRecord(outcome.result).sessionId === "string"
        ) {
          extraSessionIds.push(asRecord(outcome.result).sessionId as string);
        }
      }

      sessionLoad = await probeRequest(
        connection,
        "session/load",
        { sessionId, cwd, mcpServers: [] },
        options.timeoutMs,
      );
      sessionList = await probeRequest(connection, "session/list", { cwd }, options.timeoutMs);

      if (options.turn) {
        const beforeUpdates = events.snapshotSessionUpdateCounts();
        const beforeReverse = new Map(events.reverseRequestCounts);
        turn = await probeRequest(
          connection,
          "session/prompt",
          { sessionId, prompt: [{ type: "text", text: options.prompt ?? TURN_PROMPT }] },
          options.timeoutMs,
        );
        await waitForNotificationQuiescence(events, 100, 1_000);
        if (options.shareAfterTurn) {
          methodProbeInputs["session/prompt:/share"] = {
            sessionId,
            prompt: [{ type: "text", text: "/share" }],
          };
          methodProbes["session/prompt:/share"] = await probeRequest(
            connection,
            "session/prompt",
            { sessionId, prompt: [{ type: "text", text: "/share" }] },
            options.timeoutMs,
          );
          await waitForNotificationQuiescence(events, 100, 1_000);
        }
        const reverseDiff = new Map<string, number>();
        for (const [method, after] of events.reverseRequestCounts) {
          const delta = after - (beforeReverse.get(method) ?? 0);
          if (delta > 0) reverseDiff.set(method, delta);
        }
        turnReport = {
          prompt: options.prompt ?? TURN_PROMPT,
          outcome: turn,
          completed: turn.kind === "success",
          stopReason: turn.kind === "success" ? (asRecord(turn.result).stopReason ?? null) : null,
          updateTypeCounts: events.diffSessionUpdateCounts(beforeUpdates),
          reverseRequestCounts: countObject(reverseDiff),
        };
      }

      const supportsClose =
        initialize.kind === "success" &&
        asRecord(asRecord(initialize.result).agentCapabilities).sessionCapabilities !== undefined &&
        isRecord(asRecord(asRecord(initialize.result).agentCapabilities).sessionCapabilities) &&
        asRecord(asRecord(asRecord(initialize.result).agentCapabilities).sessionCapabilities)
          .close !== undefined;
      if (supportsClose) {
        for (const closeSessionId of [...extraSessionIds, sessionId]) {
          closeOutcomes[closeSessionId] = await probeRequest(
            connection,
            "session/close",
            { sessionId: closeSessionId },
            Math.min(options.timeoutMs, 5_000),
          );
        }
      }
    }
  } catch (error) {
    authReport = {
      ...authReport,
      harnessError: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (child) {
      if (child.pid === undefined) {
        teardownDescription = "spawn failed before process creation";
      } else {
        try {
          const teardown = await teardownChildProcessTree(child);
          teardownDescription = teardown.escalated ? "SIGTERM escalated to SIGKILL" : "SIGTERM";
          if (teardown.signalErrors.length > 0) {
            teardownDescription = `${teardownDescription}; signal errors=${teardown.signalErrors.length}`;
          }
        } catch (error) {
          teardownFailed = true;
          teardownDescription = error instanceof Error ? error.message : String(error);
        }
      }
    }
    try {
      rmSync(cwd, { recursive: true, force: true });
      tempCwdRemoved = true;
    } catch (error) {
      tempCleanupError = error instanceof Error ? error.message : String(error);
    }
  }

  const sessionNewResult = sessionNew?.kind === "success" ? sessionNew.result : undefined;
  const sessionNewSummary = summarizeSessionNewResult(sessionNewResult);
  const probeSessionId =
    typeof sessionNewSummary.sessionId === "string" ? sessionNewSummary.sessionId : undefined;
  const commandList =
    (probeSessionId ? events.availableCommandsBySession.get(probeSessionId) : undefined) ??
    [...events.availableCommandsBySession.values()].at(-1) ??
    [];
  const loadResult = sessionLoad?.kind === "success" ? asRecord(sessionLoad.result) : {};
  const listResult = sessionList?.kind === "success" ? sessionList.result : undefined;
  const initializeSummary = summarizeInitializeResult(
    initialize?.kind === "success" ? initialize.result : undefined,
  );
  const finishedAt = new Date();
  const localProbeFailure = [
    initialize,
    sessionNew,
    sessionLoad,
    sessionList,
    turn,
    ...Object.values(methodProbes),
    ...Object.values(closeOutcomes),
  ].some(outcomeFailedLocally);
  const coreFailure = outcomeFailedAtAll(initialize) || outcomeFailedAtAll(sessionNew);
  const harnessError = typeof authReport.harnessError === "string";
  const status =
    coreFailure || harnessError || teardownFailed
      ? "failed"
      : localProbeFailure || tempCleanupError !== undefined
        ? "partial"
        : "ok";

  const report: JsonObject = {
    schemaVersion: 1,
    generatedBy: "scripts/devinAcpProbe.ts",
    status,
    probe: {
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      binary,
      argv: args,
      cwdWasTemporary: true,
      tempCwd: cwd,
      timeoutMs: options.timeoutMs,
      turn: options.turn,
      platform: process.platform,
      arch: process.arch,
      pid: child?.pid ?? null,
      ...(options.outputPath ? { outputPath: resolve(options.outputPath) } : {}),
    },
    initialize: initialize,
    initializeSummary,
    authentication: authReport,
    sessionNew: sessionNew ? outcomeWithoutSuccessResult(sessionNew) : null,
    sessionNewSummary,
    availableCommands: {
      count: commandList.length,
      commands: commandList,
      updateCount: events.availableCommandUpdateCount,
      sessionIds: [...events.availableCommandsBySession.keys()],
    },
    methodProbes,
    methodProbeInputs,
    sessionLoad: {
      outcome: sessionLoad ? outcomeWithoutSuccessResult(sessionLoad) : null,
      meta: loadResult._meta ?? null,
      metaKeys: metaKeys(loadResult),
      resultShape: sessionLoad?.kind === "success" ? shapeOf(sessionLoad.result) : null,
    },
    sessionList: sessionList ? outcomeWithoutSuccessResult(sessionList) : null,
    sessionListSummary: summarizeSessionListResult(listResult, probeSessionId, cwd),
    turn: turnReport,
    events: events.report(),
    cleanup: {
      closeOutcomes,
      teardown: teardownDescription,
      teardownFailed,
      tempCwdRemoved,
      ...(tempCleanupError ? { tempCleanupError } : {}),
    },
    childStderr: connection?.stderr ?? null,
  };

  // Credentials are used only inside authenticate metadata. Redact the exact
  // values recursively in case a transport error or stderr frame echoes them.
  return {
    report: redactSecrets(report, secrets) as JsonObject,
    exitCode: status === "ok" ? 0 : 1,
  };
}

async function main(): Promise<void> {
  let options: ProbeCliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(usage);
    return;
  }

  const { report, exitCode } = await runProbe(options);
  const json = `${JSON.stringify(report, null, 2)}\n`;
  process.stdout.write(json);
  let writeError: string | undefined;
  if (options.outputPath) {
    try {
      writeFileSync(resolve(options.outputPath), json, "utf8");
    } catch (error) {
      writeError = error instanceof Error ? error.message : String(error);
    }
  }
  console.error(buildHumanSummary(report));
  if (writeError) {
    console.error(`Unable to write report file: ${writeError}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = exitCode;
}

await main();
