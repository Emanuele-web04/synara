import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { chmodSync, mkdtempSync } from "node:fs";
import { access, chmod, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  cuaRequest,
  cuaCleanupAcknowledged,
  CuaTransportError,
  CUA_DRIVER_VERSION,
  CUA_NATIVE_REVISION,
  CUA_SETUP_TIMEOUT_MS,
  CUA_READ_TOOLS,
  CUA_ACTION_TOOLS,
  CUA_BROWSER_TOOLS,
  CUA_BROWSER_MUTATION_TOOLS,
  type CuaReply,
  type CuaToolResult,
  type CuaComputerTask,
  type CuaPreviewTarget,
  parseCuaComputerTask,
  parseCuaShieldArgs,
  cuaComputerTaskKey,
} from "@synara/shared/cuaDriverProtocol";
import type { ComputerFrameTapHost } from "./computerFrameTap";
import { linuxBrowserCallIsReadOnly, linuxCuaAdmissionRefusal } from "./linuxCuaAdmission";
import {
  cuaHostProcessIsAlive,
  markCuaRuntimeDirectorySync,
  sweepOwnedCuaRuntimeDirectories,
} from "./cuaRuntimeOwnership";
import type { ComputerShieldHost } from "./computerShield";
import type { ComputerInputMonitorState, PhysicalComputerInput } from "./escapeKillSwitchMonitor";
import {
  cuaActionDiagnosticMessage,
  parseCuaActionDiagnostics,
} from "@synara/shared/cuaActionDiagnostics";

interface TaskCursor {
  task: CuaComputerTask;
  firstActionObserved: boolean;
  enabled: boolean;
}

interface TaskRequest {
  readonly task: CuaComputerTask;
  stopped: boolean;
}

export const CUA_CURSOR_IDLE_HIDE_MS = 60_000;
const CUA_DRIVER_MISSING_MESSAGE =
  "Cua Driver is not bundled. Run the provisioning script (`node apps/desktop/scripts/provision-cua-driver.mjs`, needs the pinned Rust toolchain) in this checkout, then relaunch Synara.";

interface ControlledTarget {
  pid: number;
  windowId?: number;
  threadId?: string;
  browserTargetId?: string;
  browserTabId?: string;
}

interface Generation {
  nativeInputEpoch: number;
  browserInputControl: boolean;
  child: ChildProcess;
  socket: string;
  session: string;
  scrollGeneration: string;
  exited: Promise<void>;
  didExit: boolean;
  retired: boolean;
  cancellationReady: boolean;
  inputInFlight: boolean;
  inputTask: CuaComputerTask | undefined;
  browserInputInFlight: boolean;
  inputEverDispatched: boolean;
  sessionOpening?: Promise<void>;
  /** The control connection (`session_begin`) makes the driver count an active proxy session; its EOF reaps owned sessions. */
  controlSession: string;
  controlSocket: Socket | undefined;
  endedBrowserSessions: Set<string>;
  liveBrowserSessions: Set<string>;
  endedTaskSessions: Set<string>;
  appliedCursorStyle: string;
  appliedSessionCursorStyles: Map<string, string>;
  taskCursors: Map<string, TaskCursor>;
  clipboardRestores: Map<string, string>;
  retirement?: Promise<void>;
}

const CLIPBOARD_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isClipboardToken = (value: unknown): value is string =>
  typeof value === "string" && CLIPBOARD_TOKEN_PATTERN.test(value);

function browserSessionLabel(threadId: string): string {
  return `synara-browser-${threadId}`;
}

/**
 * The badge paints the session string verbatim and clips at 28 chars, so lead with the human label and embed the full thread id.
 * The `agent·` prefix keeps task labels out of the browser, `default` and runtime-key namespaces.
 */
const AGENT_SESSION_LABEL_PREFIX = "agent·";
const AGENT_SESSION_LABEL_MAX_CHARS = 120;
const agentBadgeComponent = (value: string) => value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
function agentSessionLabel(task: CuaComputerTask): string {
  const threadId = agentBadgeComponent(task.threadId) || "task";
  const label = [...agentBadgeComponent(task.label ?? "")]
    .slice(0, AGENT_SESSION_LABEL_MAX_CHARS)
    .join("");
  if (label.length === 0) return `${AGENT_SESSION_LABEL_PREFIX}${threadId}`;
  return `${AGENT_SESSION_LABEL_PREFIX}${label}·${threadId}`;
}

export interface CuaCursorStyle {
  readonly fill?: string;
  readonly rim?: string;
  readonly shadow?: string;
}

const CUA_CURSOR_COLOR_PATTERN = /^#[0-9a-f]{6}$/;

function normalizeCuaCursorColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const candidate = value.trim().toLowerCase();
  return CUA_CURSOR_COLOR_PATTERN.test(candidate) ? candidate : undefined;
}

function normalizeCuaCursorStyle(
  style: CuaCursorStyle | null | undefined,
): CuaCursorStyle | undefined {
  if (!style || typeof style !== "object") return undefined;
  const fill = normalizeCuaCursorColor(style.fill);
  const rim = normalizeCuaCursorColor(style.rim);
  const shadow = normalizeCuaCursorColor(style.shadow);
  if (!fill && !rim && !shadow) return undefined;
  return {
    ...(fill ? { fill } : {}),
    ...(rim ? { rim } : {}),
    ...(shadow ? { shadow } : {}),
  };
}

interface HostPermissions {
  accessibility: boolean;
  screenRecording: boolean;
  inputMonitoring?: boolean;
}

function permissionsChanged(a: HostPermissions, b: HostPermissions): boolean {
  return a.accessibility !== b.accessibility || a.screenRecording !== b.screenRecording;
}

const log = (message: string) => console.info(`[desktop-cua] ${message}`);
const safeNativeId = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
    ? value
    : undefined;
const LOGGABLE_CUA_CODES = new Set([
  "computer_input_paused",
  "desktop_input_paused",
  "same_pid_keyboard_ambiguity",
  "cua_action_failed",
  "cua_refusal",
  "invalid_arguments",
  "input_admission_closed",
  "target_not_on_active_space",
  "target_unavailable",
  "auth_sheet_focused",
  "input_monitor_unavailable",
  "gui_host_required",
  "background_pixel_focus_unavailable",
  "bring_to_front_exact_window_verified",
  "bring_to_front_exact_window_unverified",
  "bring_to_front_pid_out_of_range",
  "bring_to_front_window_id_out_of_range",
  "bring_to_front_pid_not_found",
  "bring_to_front_window_not_found",
  "bring_to_front_window_pid_mismatch",
  "bring_to_front_window_not_ordinary",
  "bring_to_front_interrupted",
  "bring_to_front_process_verified",
  "bring_to_front_process_unverified",
]);

export const ESCAPE_INPUT_COOLDOWN_MS = 1_500;

function launchAppMatchNames(input: unknown): string[] {
  if (!input || typeof input !== "object") return [];
  const args = input as Record<string, unknown>;
  const names: string[] = [];
  if (typeof args.name === "string" && args.name.length > 0) names.push(args.name.toLowerCase());
  if (typeof args.bundle_id === "string" && args.bundle_id.length > 0) {
    names.push(args.bundle_id.toLowerCase());
    const tail = args.bundle_id.split(".").pop();
    if (tail) names.push(tail.toLowerCase());
  }
  return names;
}

/** A daemon whose host died by SIGKILL can stay alive on its AppKit overlay after tokio exits; kill daemons whose recorded host pid is gone. */
export function sweepOrphanedCuaDrivers(): void {
  if (process.platform === "win32") return;
  let listing: string;
  try {
    listing = execFileSync("ps", ["-axo", "pid,args"], { encoding: "utf8" });
  } catch {
    return;
  }
  reapOrphanedCuaDrivers(listing);
}

export function sweepOrphanedCuaDriversInBackground(): Promise<void> {
  if (process.platform === "win32") return Promise.resolve();
  return new Promise((resolve) => {
    execFile("ps", ["-axo", "pid,args"], { encoding: "utf8" }, (error, listing) => {
      if (!error) {
        try {
          reapOrphanedCuaDrivers(listing);
        } catch (sweepError) {
          log(`orphaned driver sweep failed: ${String(sweepError)}`);
        }
      }
      resolve();
    });
  });
}

function reapOrphanedCuaDrivers(listing: string): void {
  const liveSocketDirs = new Set<string>();
  for (const line of listing.split("\n")) {
    if (!/cua-driver\s+serve\s+--embedded/.test(line)) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (!pid || pid === process.pid) continue;
    const socketDir = line.match(/--socket\s+(\S+)\//)?.[1];
    // Protect the socket dir of every running daemon even if its env is unreadable; reaping it would sever new connections.
    if (socketDir) liveSocketDirs.add(socketDir);
    let env: string;
    try {
      env = execFileSync("ps", ["eww", "-p", String(pid), "-o", "command"], {
        encoding: "utf8",
      });
    } catch {
      continue;
    }
    const hostPid = Number(env.match(/CUA_DRIVER_EMBEDDED_HOST_PID=(\d+)/)?.[1]);
    if (!hostPid) continue;
    if (cuaHostProcessIsAlive(hostPid)) continue;
    try {
      process.kill(pid, "SIGKILL");
      log(`killed orphaned cua-driver pid=${pid} (host pid ${hostPid} gone)`);
    } catch {}
  }
  for (const entry of sweepOwnedCuaRuntimeDirectories({ directory: tmpdir(), liveSocketDirs }))
    log(`removed stale owned driver directory ${entry}`);
}

const DRIVER_SESSION_DEATH_CODES = new Set([
  "session_ended",
  "session-expired",
  "session_expired",
  "unknown_session",
  "session_not_found",
]);

function isDriverSessionDeath(reply: CuaReply): boolean {
  if (!reply.ok) {
    return (
      reply.effect !== "dispatched-unknown" &&
      typeof reply.error === "string" &&
      reply.error.includes("has ended") &&
      reply.error.includes("start_session")
    );
  }
  const result = reply.result;
  if (!result?.isError) return false;
  const code = result.structuredContent?.code;
  if (typeof code === "string" && DRIVER_SESSION_DEATH_CODES.has(code)) return true;
  const texts: string[] = [];
  for (const part of result.content ?? []) {
    if (part && typeof part.text === "string") texts.push(part.text);
  }
  const message = result.structuredContent?.message;
  if (typeof message === "string") texts.push(message);
  const joined = texts.join("\n");
  return joined.includes("has ended") && joined.includes("start_session");
}

const MAX_ENDED_DRIVER_SESSIONS = 256;

function rememberBoundedSession(set: Set<string>, label: string): void {
  set.delete(label);
  set.add(label);
  while (set.size > MAX_ENDED_DRIVER_SESSIONS) {
    set.delete(set.values().next().value!);
  }
}

export class CuaDriverHost {
  private static readonly defaultOwnPids: ReadonlySet<number> = new Set([process.pid]);
  private directory = "";
  private server: Server | undefined;
  private generation: Generation | undefined;
  private starting: Promise<Generation> | undefined;
  private retiring: Promise<void> = Promise.resolve();
  private closed = false;
  private suspended = false;
  private inputMonitorArmed = false;
  private inputMonitorRequested = false;
  private nativeInputCleanupPending: Generation | undefined;
  private activeForegroundInput = false;
  private readonly controlledTargets = new Map<string, ControlledTarget>();
  private readonly takeoverTargets = new Map<string, ControlledTarget>();
  private readonly browserTargets = new Map<string, ControlledTarget>();
  private readonly repliedConnections = new WeakSet<Socket>();
  private activeInputTaskKey: string | undefined;
  private readonly monitoredTasks = new Map<string, string>();
  private inputInterruptCooldownUntil = 0;
  private readonly inFlightInputInterrupts = new Set<AbortController>();
  private readonly activeTaskCalls = new Map<AbortController, string>();
  private readonly desktopPauses = new Set<string>();
  private desktopObservationRequired = false;
  private browserObservationRequired = false;
  private readonly browserRecoveryObservations = new Map<string, number>();
  private desktopEpoch = 0;
  private desktopInterruptionCount = 0;
  private observedNativeRevision: number | undefined;
  private operations: Promise<void> = Promise.resolve();
  private stopping: Promise<void> = Promise.resolve();
  private cursorStyleUpdates: Promise<void> = Promise.resolve();
  private epoch = 0;
  private inputMonitorEpochChanges = 0;
  private readonly connections = new Set<Socket>();
  private permissions: HostPermissions | undefined;
  private readonly pendingPermissionChecks = new Map<() => void, string | undefined>();
  private readonly userStoppedTasks = new Set<string>();
  private readonly admittedTaskRequests = new Set<TaskRequest>();
  private readonly knownTasks = new Map<string, CuaComputerTask>();
  private readonly endedFrameTasks = new Set<string>();
  private frameTapTask: CuaComputerTask | undefined;
  constructor(
    private readonly options: {
      binaryPath: string;
      bundleId: string;
      capability: string;
      setup: () => Promise<void>;
      checkPermissions?: (options?: { readonly force: boolean }) => Promise<HostPermissions>;
      releaseHeldInput?: () => Promise<void>;
      startupTimeoutMs?: number;
      normalizeOverview?: (result: CuaToolResult) => CuaToolResult;
      frameTap?: ComputerFrameTapHost;
      onInputMonitorArmedChange?: (armed: boolean) => void;
      inputMonitorState?: () => ComputerInputMonitorState;
      activateInputMonitor?: () => Promise<void>;
      shield?: ComputerShieldHost;
      nativeRevision?: number | null;
      hostEndpoint?: string;
      ownPids?: () => ReadonlySet<number>;
      cursorStyle?: () => CuaCursorStyle | null | undefined;
    },
  ) {}

  get isInputMonitorRequested(): boolean {
    return this.inputMonitorRequested;
  }

  async listen(): Promise<string> {
    // Create the private socket directory synchronously so pre-`app.whenReady()` startup does not stall behind threadpool callbacks.
    this.directory = mkdtempSync(join(tmpdir(), "synara-cua-"));
    chmodSync(this.directory, 0o700);
    markCuaRuntimeDirectorySync(this.directory);
    const endpoint =
      this.options.hostEndpoint ??
      (process.platform === "win32"
        ? `\\\\.\\pipe\\synara-cua-host-${randomUUID().slice(0, 8)}`
        : join(this.directory, "host.sock"));
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint, resolve);
    });
    if (process.platform !== "win32") chmodSync(endpoint, 0o600);
    return endpoint;
  }

  private accept(socket: Socket): void {
    this.connections.add(socket);
    socket.once("close", () => this.connections.delete(socket));
    socket.on("error", () => undefined);
    const chunks: Buffer[] = [];
    let bytes = 0;
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) {
        socket.destroy();
        return;
      }
      const end = chunk.indexOf(10);
      chunks.push(end < 0 ? chunk : chunk.subarray(0, end));
      if (end < 0) return;
      socket.removeAllListeners("data");
      let request: Record<string, unknown>;
      try {
        request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!request || typeof request !== "object" || Array.isArray(request))
          throw new Error("Invalid request");
      } catch {
        socket.destroy();
        return;
      }
      void this.handle(request, socket).then(
        (result) => {
          this.repliedConnections.add(socket);
          socket.end(JSON.stringify({ ...result, ...this.desktopState() }) + "\n");
        },
        (error) => {
          this.repliedConnections.add(socket);
          socket.end(
            JSON.stringify({
              ok: false,
              error: String(error),
              effect: "not-dispatched",
              ...this.desktopState(),
            }) + "\n",
          );
        },
      );
    });
    socket.setTimeout(60_000, () => socket.destroy());
  }

  private async handle(request: Record<string, unknown>, connection: Socket): Promise<CuaReply> {
    const name = typeof request.name === "string" ? request.name : "";
    if (request.method !== "call" || !CUA_ACTION_TOOLS.has(name))
      return this.handleRequest(request, connection);
    const started = Date.now();
    let reply: CuaReply | undefined;
    try {
      reply = await this.handleRequest(request, connection);
      return reply;
    } finally {
      const task = reply ? parseCuaComputerTask(request.task) : undefined;
      const args =
        request.args && typeof request.args === "object"
          ? (request.args as Record<string, unknown>)
          : {};
      const structured = reply?.result?.structuredContent;
      const diagnostics = parseCuaActionDiagnostics(structured);
      const effect = structured?.effect ?? reply?.effect;
      const refusal = structured?.refusal as Record<string, unknown> | undefined;
      const code = structured?.code ?? refusal?.code;
      log(
        JSON.stringify({
          event: "computer_action",
          ts: new Date().toISOString(),
          thread: task?.threadId,
          turn: task?.turnId,
          tool: name,
          layer: "driver-host",
          code: typeof code === "string" && LOGGABLE_CUA_CODES.has(code) ? code : undefined,
          pid: safeNativeId(args.pid),
          windowId: safeNativeId(args.window_id),
          effect:
            typeof effect === "string" &&
            ["refused", "not-dispatched", "dispatched-unknown", "verified"].includes(effect)
              ? effect
              : "unknown",
          failed: !reply?.ok || reply.result?.isError === true,
          ...(diagnostics
            ? {
                diagnostics,
                reason: cuaActionDiagnosticMessage(diagnostics),
              }
            : {}),
          ms: Date.now() - started,
        }),
      );
    }
  }

  private async handleRequest(
    request: Record<string, unknown>,
    connection: Socket,
  ): Promise<CuaReply> {
    const supplied =
      typeof request.capability === "string" ? Buffer.from(request.capability) : Buffer.alloc(0);
    const expected = Buffer.from(this.options.capability);
    if (
      expected.length < 32 ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      throw new Error("Computer host authority is required.");
    const task = parseCuaComputerTask(request.task);
    if (request.task !== undefined && !task) throw new Error("Invalid computer task attribution.");
    const admitted = request.method === "call" && task ? { task, stopped: false } : undefined;
    if (admitted) {
      this.admittedTaskRequests.add(admitted);
      const key = cuaComputerTaskKey(admitted.task);
      this.knownTasks.delete(key);
      this.knownTasks.set(key, admitted.task);
      while (this.knownTasks.size > 256)
        this.knownTasks.delete(this.knownTasks.keys().next().value!);
    }
    try {
      return await this.handleAuthenticatedRequest(request, connection, task, admitted);
    } finally {
      if (admitted) this.admittedTaskRequests.delete(admitted);
    }
  }

  private async handleAuthenticatedRequest(
    request: Record<string, unknown>,
    connection: Socket,
    task: CuaComputerTask | undefined,
    admitted: TaskRequest | undefined,
  ): Promise<CuaReply> {
    const taskStopped = () =>
      admitted?.stopped === true || (task && this.userStoppedTasks.has(cuaComputerTaskKey(task)));
    if (request.method === "stop") {
      if (task) {
        const scope = await this.stopTaskInput(task);
        return { ok: true, result: { stop_scope: scope } };
      }
      if (this.closed || this.suspended) await this.stop();
      else await this.interruptInput();
      return { ok: true };
    }
    if (request.method === "end_task") {
      if (!task) throw new Error("Computer task attribution is required.");
      await this.endTask(task, task.turnId === undefined);
      return { ok: true };
    }
    if (request.method === "shield") {
      return this.handleShield(request, task);
    }
    if (request.method === "end_browser_thread") {
      if (!task) throw new Error("Computer task attribution is required.");
      for (const [key, target] of this.browserTargets) {
        if (target.threadId === task.threadId) this.browserTargets.delete(key);
      }
      const endTask = task;
      const previousEnd = this.operations;
      const endOperation = (async () => {
        await previousEnd;
        await this.stopping;
        const generation = this.generation;
        const label = browserSessionLabel(endTask.threadId);
        if (
          this.closed ||
          !generation ||
          generation.retired ||
          generation.didExit ||
          !generation.controlSocket ||
          generation.controlSocket.destroyed ||
          (!generation.liveBrowserSessions.has(label) &&
            !generation.endedBrowserSessions.has(label))
        )
          return;
        try {
          await cuaRequest<CuaReply>(
            generation.socket,
            {
              method: "call",
              name: "end_session",
              args: { session: label },
              session_id: generation.controlSession,
            },
            { timeoutMs: 5_000 },
          );
          generation.liveBrowserSessions.delete(label);
          rememberBoundedSession(generation.endedBrowserSessions, label);
        } catch {
          generation.liveBrowserSessions.delete(label);
          rememberBoundedSession(generation.endedBrowserSessions, label);
        }
      })();
      this.operations = endOperation.then(
        () => undefined,
        () => undefined,
      );
      await endOperation;
      return { ok: true };
    }
    if (
      request.method === "call" &&
      request.name === "clipboard_write" &&
      request.args &&
      typeof request.args === "object" &&
      "restore_token" in request.args
    ) {
      const args = request.args as Record<string, unknown>;
      if (
        Array.isArray(args) ||
        Object.keys(args).length !== 1 ||
        !isClipboardToken(args.restore_token)
      )
        return {
          ok: false,
          error: "Clipboard cleanup accepts only a valid restore token.",
          effect: "not-dispatched",
        };
      return this.restoreClipboard(args.restore_token, task);
    }
    if (this.closed) throw new Error("Computer host is closed.");
    if (this.suspended)
      throw new Error("Computer host is suspended while the backend is stopping.");
    if (taskStopped()) return this.taskStoppedReply();
    const activeComputerWork =
      request.method === "call" &&
      typeof request.name === "string" &&
      request.name !== "check_permissions" &&
      (process.platform !== "linux" || task !== undefined) &&
      (CUA_ACTION_TOOLS.has(request.name) ||
        (CUA_BROWSER_MUTATION_TOOLS.has(request.name) &&
          (process.platform !== "linux" ||
            !linuxBrowserCallIsReadOnly(request.name, request.args))) ||
        (task !== undefined &&
          request.modelObservation === true &&
          (CUA_READ_TOOLS.has(request.name) || CUA_BROWSER_TOOLS.has(request.name))));
    if (activeComputerWork) {
      this.inputMonitorRequested = true;
      const activationEpoch = this.epoch;
      const activationMonitorEpochChanges = this.inputMonitorEpochChanges;
      await this.options.activateInputMonitor?.();
      if (
        activationEpoch !== this.epoch ||
        connection.destroyed ||
        this.closed ||
        this.suspended ||
        taskStopped()
      ) {
        const monitor = this.options.inputMonitorState?.();
        if (
          !connection.destroyed &&
          !this.closed &&
          !this.suspended &&
          monitor?.ready === false &&
          this.epoch - activationEpoch ===
            this.inputMonitorEpochChanges - activationMonitorEpochChanges
        )
          return this.inputMonitorUnavailableReply(monitor);
        return {
          ok: false,
          error: "Cancelled before listener activation completed.",
          effect: "not-dispatched",
        };
      }
      if (this.options.activateInputMonitor) this.inputMonitorArmed = true;
      if (task) {
        this.monitoredTasks.set(cuaComputerTaskKey(task), task.threadId);
        while (this.monitoredTasks.size > 256)
          this.monitoredTasks.delete(this.monitoredTasks.keys().next().value!);
      }
    }
    // On macOS wait for the first granted snapshot so the daemon cannot cache a denied TCC result before setup completes.
    if (
      !this.options.checkPermissions &&
      (request.method === "probe" ||
        (request.method === "call" && request.name === "check_permissions"))
    )
      this.warm();
    if (request.method === "probe") {
      try {
        await access(this.options.binaryPath);
      } catch {
        return {
          ok: false,
          error: CUA_DRIVER_MISSING_MESSAGE,
        };
      }
      return {
        ok: true,
        result: { version: CUA_DRIVER_VERSION, running: !!this.generation },
      };
    }
    if (request.method === "setup") {
      connection.setTimeout(CUA_SETUP_TIMEOUT_MS);
      await this.stop();
      if (connection.destroyed || this.closed || this.suspended)
        return {
          ok: false,
          error: "Cancelled before permission setup.",
          effect: "not-dispatched",
        };
      await this.options.setup();
      return { ok: true };
    }
    const name = request.name;
    if (
      request.method !== "call" ||
      typeof name !== "string" ||
      (!CUA_READ_TOOLS.has(name) && !CUA_ACTION_TOOLS.has(name) && !CUA_BROWSER_TOOLS.has(name))
    )
      throw new Error("Unsupported computer host request.");
    if (process.platform === "linux" && !CUA_BROWSER_TOOLS.has(name)) {
      const refusal = linuxCuaAdmissionRefusal(name, request.args, request.deliveryMode);
      if (refusal) return refusal;
    }
    if (CUA_BROWSER_TOOLS.has(name) && !task)
      throw new Error("Computer browser calls require task attribution.");
    if (CUA_BROWSER_TOOLS.has(name)) {
      const args =
        request.args && typeof request.args === "object" && !Array.isArray(request.args)
          ? (request.args as Record<string, unknown>)
          : {};
      const pid = args.pid;
      if (typeof pid === "number" && Number.isSafeInteger(pid) && this.ownPids().has(pid)) {
        const message =
          "Computer browser calls may never target this application's own processes; the integrated browser is a separate surface.";
        return {
          ok: true,
          result: {
            isError: true,
            content: [{ type: "text", text: message }],
            structuredContent: { effect: "refused", code: "browser_self_target", message },
          },
        };
      }
    }
    if (this.desktopPauses.size > 0) return this.desktopPauseReply();
    const previous = this.operations;
    const stopping = this.stopping;
    const epoch = this.epoch;
    const operation = (async (): Promise<CuaReply> => {
      await previous;
      await stopping;
      if (this.closed || this.suspended || connection.destroyed || epoch !== this.epoch)
        return {
          ok: false,
          error: "Cancelled before dispatch.",
          effect: "not-dispatched",
        } as const;
      if (this.desktopPauses.size > 0) return this.desktopPauseReply();
      if (process.platform === "linux" && CUA_BROWSER_TOOLS.has(name)) {
        const generation = await this.ensureSpawned();
        if (
          this.closed ||
          this.suspended ||
          connection.destroyed ||
          epoch !== this.epoch ||
          generation.retired ||
          generation.didExit
        )
          return { ok: false, error: "Cancelled before dispatch.", effect: "not-dispatched" };
        const refusal = linuxCuaAdmissionRefusal(
          name,
          request.args,
          request.deliveryMode,
          generation.browserInputControl,
        );
        if (refusal) return refusal;
      }
      if (!this.inputMonitorAvailable(name, request.args))
        return this.inputMonitorUnavailableReply();
      if (
        (CUA_ACTION_TOOLS.has(name) || CUA_BROWSER_MUTATION_TOOLS.has(name)) &&
        this.nativeInputCleanupPending
      ) {
        await this.interruptNativeInput(this.nativeInputCleanupPending);
        if (epoch !== this.epoch || connection.destroyed)
          return {
            ok: false,
            error: "Cancelled while waiting for native input cleanup.",
            effect: "not-dispatched",
          };
      }
      if (
        this.inputInterruptCooldownUntil > Date.now() &&
        (CUA_ACTION_TOOLS.has(name) || CUA_BROWSER_MUTATION_TOOLS.has(name))
      )
        return this.inputInterruptedReply();
      if (taskStopped()) {
        return this.taskStoppedReply();
      }
      if (name === "check_permissions" && this.options.checkPermissions) {
        const check = this.options.checkPermissions;
        const cancelled = () =>
          this.closed ||
          this.suspended ||
          connection.destroyed ||
          epoch !== this.epoch ||
          taskStopped();
        let permissions = await this.checkPermissions(connection, check, false, task);
        if (!permissions || cancelled())
          return {
            ok: false,
            error: "Cancelled before permission check completed.",
            effect: "not-dispatched",
          } as const;
        if (this.permissions && permissionsChanged(this.permissions, permissions)) {
          // One probe can read TCC mid-transition and report a phantom change; arming on it deadlocks, so require a confirming read.
          const confirmed = await this.checkPermissions(connection, check, true, task);
          if (!confirmed || cancelled())
            return {
              ok: false,
              error: "Cancelled before permission check completed.",
              effect: "not-dispatched",
            } as const;
          permissions = confirmed;
        }
        if (this.permissions && permissionsChanged(this.permissions, permissions)) {
          this.epoch += 1;
          this.desktopEpoch += 1;
          this.desktopObservationRequired = true;
          this.browserObservationRequired = true;
          log(
            `permission state changed accessibility ${this.permissions.accessibility} -> ${permissions.accessibility}, ` +
              `screen_recording ${this.permissions.screenRecording} -> ${permissions.screenRecording}; requiring fresh desktop observation`,
          );
          if (this.generation) await this.retire(this.generation);
        }
        this.permissions = permissions;
        if (
          permissions.accessibility &&
          permissions.screenRecording &&
          permissions.inputMonitoring !== false
        )
          this.warm();
        const monitor = this.inputMonitorRequested ? this.options.inputMonitorState?.() : undefined;
        return {
          ok: true,
          result: {
            structuredContent: {
              accessibility: permissions.accessibility,
              screen_recording: permissions.screenRecording,
              ...(permissions.inputMonitoring !== undefined
                ? { input_monitoring: permissions.inputMonitoring }
                : {}),
              ...(monitor
                ? {
                    input_monitor_ready: monitor.ready,
                    ...(monitor.error ? { input_monitor_error: monitor.error } : {}),
                  }
                : {}),
              source: {
                attribution: "host",
                host_bundle_id: this.options.bundleId,
                probe: "appsnap-permission-helper",
              },
            },
          },
        };
      }
      const browserRecoverySetup = this.isIsolatedBrowserSetup(name, request.args);
      const browserRecoveryObserved = this.hasBrowserRecoveryObservation(request.args, task);
      // Launching names an app, not anything on screen; gating it left tasks stuck after lock or sleep because the app had no window yet.
      if (
        (this.desktopObservationRequired &&
          ((CUA_ACTION_TOOLS.has(name) && name !== "launch_app") ||
            name === "check_input_ready")) ||
        (this.browserObservationRequired &&
          CUA_BROWSER_MUTATION_TOOLS.has(name) &&
          !browserRecoverySetup &&
          !browserRecoveryObserved) ||
        ((this.takeoverTargets.has(task ? cuaComputerTaskKey(task) : "anonymous") ||
          (!task && this.takeoverTargets.size > 0)) &&
          (CUA_ACTION_TOOLS.has(name) ||
            (CUA_BROWSER_MUTATION_TOOLS.has(name) &&
              !browserRecoverySetup &&
              !browserRecoveryObserved) ||
            name === "check_input_ready"))
      ) {
        log(`refused ${name}: fresh desktop observation still required`);
        return this.desktopPauseReply();
      }
      if (
        task &&
        (request.modelObservation === true ||
          CUA_ACTION_TOOLS.has(name) ||
          CUA_BROWSER_TOOLS.has(name))
      )
        this.frameTapTask = task;
      const reply = await this.call(
        name,
        request.args,
        connection,
        request.modelObservation === true,
        task,
        request.deliveryMode === "foreground",
      );
      if (
        task &&
        !this.endedFrameTasks.has(cuaComputerTaskKey(task)) &&
        !taskStopped() &&
        epoch === this.epoch &&
        !connection.destroyed &&
        reply.ok &&
        !reply.result?.isError &&
        reply.result?.structuredContent?.effect !== "refused" &&
        reply.result?.structuredContent?.status !== "refused" &&
        (request.modelObservation === true ||
          CUA_ACTION_TOOLS.has(name) ||
          CUA_BROWSER_TOOLS.has(name))
      ) {
        const target = this.frameTapTarget(task, request.args);
        if (target) {
          try {
            this.options.frameTap?.update(target);
          } catch (error) {
            log(`computer frame tap update failed: ${String(error)}`);
          }
        } else if (name === "launch_app") {
          void this.primeTapAfterLaunch(task, request.args, connection, epoch).catch(
            (error: unknown) => log(`computer frame tap launch prime failed: ${String(error)}`),
          );
        }
      }
      return reply;
    })();
    this.operations = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async handleShield(
    request: Record<string, unknown>,
    task: CuaComputerTask | undefined,
  ): Promise<CuaReply> {
    const args = parseCuaShieldArgs(request.args);
    if (!args) throw new Error("Invalid computer shield request.");
    const shield = this.options.shield;
    if (args.action === "engage") {
      if (this.closed || this.suspended) {
        return {
          ok: false,
          error: "The activation shield is unavailable while the computer host is stopped.",
          effect: "not-dispatched",
        };
      }
      if (this.desktopPauses.size > 0) {
        return {
          ok: false,
          error:
            "The activation shield is unavailable while the desktop is paused. " +
            "Observe the desktop again before activating windows.",
          effect: "not-dispatched",
        };
      }
      if (!shield) {
        return {
          ok: false,
          error: "The activation shield is not available in this build.",
          effect: "not-dispatched",
        };
      }
      try {
        await shield.engage(
          {
            shieldId: args.shieldId,
            frame: args.frame,
            windowId: args.windowId,
            pid: args.pid,
            ...(args.label !== undefined ? { label: args.label } : {}),
          },
          task,
        );
      } catch (error) {
        return {
          ok: false,
          error: `The activation shield could not be shown: ${
            error instanceof Error ? error.message : String(error)
          }`,
          effect: "not-dispatched",
        };
      }
      return { ok: true, result: { engaged: true, shield_id: args.shieldId } };
    }
    if (args.action === "release") {
      await shield?.release(args.shieldId);
      return { ok: true };
    }
    const released = (await shield?.releaseAll()) ?? 0;
    return { ok: true, result: { released } };
  }

  private checkPermissions(
    connection: Socket,
    check: (options?: { readonly force: boolean }) => Promise<HostPermissions>,
    force = false,
    task?: CuaComputerTask,
  ): Promise<HostPermissions | undefined> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.pendingPermissionChecks.delete(cancel);
        connection.removeListener("close", cancel);
      };
      const cancel = () => {
        cleanup();
        resolve(undefined);
      };
      this.pendingPermissionChecks.set(cancel, task ? cuaComputerTaskKey(task) : undefined);
      connection.once("close", cancel);
      void Promise.resolve()
        .then(() => check({ force }))
        .then(
          (permissions) => {
            cleanup();
            resolve(permissions);
          },
          (error) => {
            cleanup();
            reject(error);
          },
        );
    });
  }

  private async call(
    name: string,
    input: unknown,
    connection: Socket,
    modelObservation: boolean,
    task?: CuaComputerTask,
    foregroundDelivery = false,
  ): Promise<CuaReply> {
    let generation: Generation | undefined;
    let dispatched = false;
    let clipboardPreservationDispatched = false;
    let cursorEnabled: boolean | undefined;
    const admittedEpoch = this.epoch;
    const admittedDesktopEpoch = this.desktopEpoch;
    const isBrowser = CUA_BROWSER_TOOLS.has(name);
    const mutation = isBrowser ? CUA_BROWSER_MUTATION_TOOLS.has(name) : CUA_ACTION_TOOLS.has(name);
    const label = isBrowser && task ? browserSessionLabel(task.threadId) : undefined;
    const agentLabel = !isBrowser && task ? agentSessionLabel(task) : undefined;
    const callCancel = new AbortController();
    if (mutation) this.inFlightInputInterrupts.add(callCancel);
    if (task) this.activeTaskCalls.set(callCancel, cuaComputerTaskKey(task));
    const abort = () => {
      if (this.repliedConnections.has(connection)) return;
      const alreadyInterrupted = callCancel.signal.aborted;
      callCancel.abort();
      if (mutation && dispatched && !alreadyInterrupted) {
        void this.interruptInput().catch((error: unknown) =>
          log(`disconnected input cleanup failed: ${String(error)}`),
        );
      }
    };
    connection.once("close", abort);
    let cancelledBeforeDispatch = false;
    try {
      let reply: CuaReply | undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        generation = await this.ensureStarted();
        if (
          connection.destroyed ||
          generation.retired ||
          admittedEpoch !== this.epoch ||
          this.desktopPauses.size > 0 ||
          callCancel.signal.aborted
        ) {
          cancelledBeforeDispatch = !dispatched;
          throw new Error("Cancelled before dispatch.");
        }
        let args: Record<string, unknown> =
          input && typeof input === "object" && !Array.isArray(input)
            ? (input as Record<string, unknown>)
            : {};
        if (
          name === "invoke_menu" &&
          (!foregroundDelivery ||
            process.platform !== "darwin" ||
            (this.observedNativeRevision ?? 0) < 42 ||
            args.window_id !== undefined)
        ) {
          const {
            foreground_menu_bundle: _bundle,
            foreground_restore_window: _restore,
            ...menu
          } = args;
          args = menu;
        }
        let browserSessionId: string | undefined;
        if (isBrowser && label) {
          await this.ensureControlSession(generation);
          if (generation.endedBrowserSessions.has(label)) {
            const revived = await cuaRequest<CuaReply>(
              generation.socket,
              {
                method: "call",
                name: "start_session",
                args: { session: label },
                session_id: generation.controlSession,
              },
              { timeoutMs: 10_000 },
            );
            if (revived.ok && !revived.result?.isError)
              generation.endedBrowserSessions.delete(label);
          }
          browserSessionId = generation.controlSession;
        } else if (agentLabel && generation.endedTaskSessions.has(agentLabel)) {
          const revived = await cuaRequest<CuaReply>(
            generation.socket,
            {
              method: "call",
              name: "start_session",
              args: { session: agentLabel },
            },
            { timeoutMs: 10_000 },
          );
          if (revived.ok && !revived.result?.isError) {
            generation.endedTaskSessions.delete(agentLabel);
            generation.appliedSessionCursorStyles.delete(agentLabel);
          }
        }
        if (agentLabel) await this.applyCursorStyleForSession(generation, agentLabel);
        if (agentLabel && !generation.taskCursors.get(agentLabel)?.enabled) {
          // Showing/hiding a cursor must not end its driver session: that
          // session can still own retained accessibility refs across turns.
          cursorEnabled = await this.setTaskCursorEnabled(generation, agentLabel, true);
        }
        if (admittedEpoch !== this.epoch || connection.destroyed || callCancel.signal.aborted) {
          cancelledBeforeDispatch = !dispatched;
          throw new Error("Cancelled before dispatch.");
        }
        if (process.platform === "linux" && isBrowser) {
          const refusal = linuxCuaAdmissionRefusal(
            name,
            input,
            foregroundDelivery ? "foreground" : undefined,
            generation.browserInputControl,
          );
          if (refusal) return refusal;
        }
        if (
          name === "scroll" &&
          (args.require_visible_scroll_area === true ||
            args._synara_scroll_generation !== undefined)
        ) {
          if (
            process.platform !== "darwin" ||
            (this.observedNativeRevision ?? 0) < 41 ||
            args._synara_scroll_generation !== generation.scrollGeneration
          )
            return {
              ok: false,
              effect: "not-dispatched",
              error: "This driver cannot verify the original scroll observation.",
            };
          args = { ...args };
          delete args._synara_scroll_generation;
        }
        if (!this.inputMonitorAvailable(name, input)) return this.inputMonitorUnavailableReply();
        if (mutation || modelObservation) {
          const target = this.controlledTarget(input, task, isBrowser);
          if (target) {
            this.controlledTargets.set(task ? cuaComputerTaskKey(task) : "anonymous", target);
            while (this.controlledTargets.size > 256)
              this.controlledTargets.delete(this.controlledTargets.keys().next().value!);
          }
        }
        if (mutation) {
          this.activeInputTaskKey = task ? cuaComputerTaskKey(task) : "anonymous";
          this.activeForegroundInput =
            foregroundDelivery ||
            (args as Record<string, unknown>).delivery_mode === "foreground" ||
            name === "bring_to_front";
        }
        dispatched = true;
        if (label) generation.liveBrowserSessions.add(label);
        if (mutation) {
          generation.inputInFlight = true;
          generation.browserInputInFlight = isBrowser;
          generation.inputTask = task;
        }
        generation.inputEverDispatched ||= generation.inputInFlight;
        const clipboardArgs = args as Record<string, unknown>;
        if (
          name === "clipboard_write" &&
          clipboardArgs.preserve === true &&
          isClipboardToken(clipboardArgs.preserve_token)
        ) {
          if (!generation.clipboardRestores.has(clipboardArgs.preserve_token))
            generation.clipboardRestores.set(
              clipboardArgs.preserve_token,
              task ? cuaComputerTaskKey(task) : "anonymous",
            );
          while (generation.clipboardRestores.size > 256)
            generation.clipboardRestores.delete(generation.clipboardRestores.keys().next().value!);
          clipboardPreservationDispatched = true;
        }
        const attemptReply = await cuaRequest<CuaReply>(
          generation.socket,
          {
            method: "call",
            name,
            ...(mutation && (this.options.nativeRevision !== null || generation.browserInputControl)
              ? { expected_input_epoch: generation.nativeInputEpoch }
              : {}),
            // The spread order is the guard: the label overwrites any caller `session`, and the daemon injects `_session_id` from the envelope.
            args: {
              ...args,
              session: label ?? agentLabel ?? generation.session,
            },
            ...(browserSessionId ? { session_id: browserSessionId } : {}),
          },
          { timeoutMs: 30_000, mutation, signal: callCancel.signal },
        );
        if (attemptReply.result?.structuredContent?.input_cleanup_unconfirmed === true) {
          // A tool reply is not a release acknowledgement; OS key-ups cannot prove the browser received its matching release.
          generation.inputInFlight = true;
          generation.browserInputInFlight ||= isBrowser;
          this.nativeInputCleanupPending = generation;
        } else if (mutation && this.nativeInputCleanupPending !== generation) {
          generation.inputInFlight = false;
          generation.browserInputInFlight = false;
          generation.inputTask = undefined;
        }
        if (isDriverSessionDeath(attemptReply)) {
          if (isBrowser && label) {
            generation.liveBrowserSessions.delete(label);
            rememberBoundedSession(generation.endedBrowserSessions, label);
            if (attempt === 0) continue;
          } else if (agentLabel) {
            rememberBoundedSession(generation.endedTaskSessions, agentLabel);
            if (attempt === 0) continue;
          } else if (attempt === 0) {
            await this.retire(generation).catch(() => undefined);
            continue;
          }
        }
        reply = attemptReply;
        break;
      }
      if (!reply || !generation) throw new Error("Cancelled before dispatch.");
      if (
        mutation &&
        (reply.result?.structuredContent?.code === "focus_restore_failed" ||
          parseCuaActionDiagnostics(reply.result?.structuredContent)?.error_code ===
            "focus_restore_failed")
      ) {
        this.desktopObservationRequired = true;
        this.epoch += 1;
        this.desktopEpoch += 1;
        const key = task ? cuaComputerTaskKey(task) : "anonymous";
        const target = this.controlledTargets.get(key);
        if (target) this.takeoverTargets.set(key, { ...target });
      }
      if (
        admittedDesktopEpoch !== this.desktopEpoch &&
        (CUA_READ_TOOLS.has(name) || name === "get_browser_state")
      ) {
        log(
          `refused stale ${name} read (desktop epoch ${admittedDesktopEpoch} -> ${this.desktopEpoch})`,
        );
        return this.desktopPauseReply();
      }
      if (
        name === "get_window_state" &&
        process.platform === "darwin" &&
        (this.observedNativeRevision ?? 0) >= 41 &&
        reply.ok &&
        !reply.result?.isError &&
        reply.result?.structuredContent
      ) {
        reply.result.structuredContent._synara_scroll_generation = generation.scrollGeneration;
      }
      if (isBrowser && task && reply.ok && !reply.result?.isError)
        this.rememberBrowserTarget(input, reply.result, task);
      if (
        modelObservation &&
        this.inputInterruptCooldownUntil <= Date.now() &&
        !connection.destroyed &&
        !generation.retired &&
        !generation.didExit &&
        admittedEpoch === this.epoch &&
        this.desktopPauses.size === 0 &&
        reply.ok &&
        !reply.result?.isError &&
        reply.result !== undefined
      ) {
        const nativeObservation =
          (name === "get_window_state" || name === "get_desktop_state") &&
          reply.result.structuredContent?.screenshot_frame_valid !== false &&
          (reply.result.content?.some((part) => part.type === "image" && !!part.data) ||
            Array.isArray(reply.result.structuredContent?.elements));
        const browserObservation =
          name === "get_browser_state" && this.isBrowserSnapshot(input, reply.result);
        if (nativeObservation || browserObservation) {
          if (nativeObservation) this.desktopObservationRequired = false;
          if (browserObservation) {
            const key = this.browserRecoveryKey(input, task);
            if (key) this.browserRecoveryObservations.set(key, this.desktopEpoch);
            while (this.browserRecoveryObservations.size > 256)
              this.browserRecoveryObservations.delete(
                this.browserRecoveryObservations.keys().next().value!,
              );
          }
          const key = task ? cuaComputerTaskKey(task) : "anonymous";
          const interrupted = this.takeoverTargets.get(key);
          if (interrupted && this.observationMatchesTarget(name, input, interrupted, reply.result))
            this.takeoverTargets.delete(key);
          log(`fresh model observation via ${name}; matching input gate cleared`);
        }
      }
      if (name === "get_desktop_state" && reply.result && this.options.normalizeOverview)
        this.options.normalizeOverview(reply.result);
      if (agentLabel && task && !isDriverSessionDeath(reply)) {
        const cursor = generation.taskCursors.get(agentLabel);
        const sameTurn = cursor && cuaComputerTaskKey(cursor.task) === cuaComputerTaskKey(task);
        const firstAction = mutation && (!sameTurn || !cursor.firstActionObserved);
        generation.taskCursors.delete(agentLabel);
        generation.taskCursors.set(agentLabel, {
          task,
          firstActionObserved: mutation || (sameTurn && cursor.firstActionObserved) || false,
          enabled: cursorEnabled ?? cursor?.enabled ?? false,
        });
        if (!cursor || firstAction)
          await this.logCursorState(
            generation,
            agentLabel,
            task,
            firstAction ? "first-action" : "session-created",
          );
        while (generation.taskCursors.size > 256) {
          const oldest = generation.taskCursors.keys().next().value!;
          if (!(await this.endCursorSession(generation, oldest))) {
            generation.taskCursors.delete(oldest);
          }
        }
      }
      return reply;
    } catch (error) {
      let detail = String(error);
      if (generation && !cancelledBeforeDispatch && !callCancel.signal.aborted) {
        try {
          if (
            clipboardPreservationDispatched &&
            generation.cancellationReady &&
            this.options.nativeRevision !== null
          ) {
            try {
              await this.interruptNativeInput(generation);
            } catch (cleanupError) {
              await this.retire(generation);
              throw cleanupError;
            }
          } else {
            await this.retire(generation);
          }
        } catch (cleanupError) {
          detail += `; ${String(cleanupError)}`;
        }
      }
      return {
        ok: false,
        error: detail,
        effect: dispatched && mutation ? "dispatched-unknown" : "not-dispatched",
      };
    } finally {
      if (mutation) {
        this.activeForegroundInput = false;
        this.activeInputTaskKey = undefined;
      }
      connection.removeListener("close", abort);
      this.inFlightInputInterrupts.delete(callCancel);
      this.activeTaskCalls.delete(callCancel);
    }
  }

  private restoreClipboard(token: string, task: CuaComputerTask | undefined): Promise<CuaReply> {
    const generation = this.generation;
    const owner = task ? cuaComputerTaskKey(task) : "anonymous";
    const previous = this.operations;
    const stopping = this.stopping;
    const operation = (async (): Promise<CuaReply> => {
      await previous;
      await stopping;
      if (
        !generation ||
        this.generation !== generation ||
        generation.retired ||
        generation.didExit ||
        generation.clipboardRestores.get(token) !== owner
      )
        return {
          ok: false,
          error: "No saved clipboard belongs to this task in the live driver.",
          effect: "not-dispatched",
        };
      if (this.nativeInputCleanupPending === generation) {
        try {
          await this.interruptNativeInput(generation);
        } catch (error) {
          return { ok: false, error: String(error), effect: "not-dispatched" };
        }
      }
      if (
        this.generation !== generation ||
        generation.retired ||
        generation.didExit ||
        this.nativeInputCleanupPending === generation
      )
        return {
          ok: false,
          error: "Clipboard cleanup requires the original live driver with native input drained.",
          effect: "not-dispatched",
        };
      try {
        const reply = await cuaRequest<CuaReply>(
          generation.socket,
          {
            method: "call",
            name: "clipboard_write",
            args: { restore_token: token, session: generation.session },
          },
          { timeoutMs: 5_000, mutation: true },
        );
        if (
          reply.ok &&
          !reply.result?.isError &&
          typeof reply.result?.structuredContent?.clipboard_restored === "boolean"
        )
          generation.clipboardRestores.delete(token);
        return reply;
      } catch (error) {
        return {
          ok: false,
          error: String(error),
          effect: error instanceof CuaTransportError ? error.effect : "dispatched-unknown",
        };
      }
    })();
    this.operations = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async logCursorState(
    generation: Generation,
    label: string,
    task: CuaComputerTask,
    stage: "session-created" | "first-action",
  ): Promise<void> {
    if (this.observedNativeRevision === 0) return;
    const fields: Record<string, unknown> = {
      event: "computer_cursor",
      ts: new Date().toISOString(),
      thread: task.threadId,
      turn: task.turnId,
      stage,
    };
    try {
      const reply = await cuaRequest<CuaReply>(
        generation.socket,
        {
          method: "call",
          name: "get_agent_cursor_state",
          args: { session: label },
        },
        { timeoutMs: 250 },
      );
      const state = reply.result?.structuredContent;
      const motion = state?.motion as Record<string, unknown> | undefined;
      fields.status = reply.ok && !reply.result?.isError ? "reported" : "unavailable";
      if (typeof state?.enabled === "boolean") fields.enabled = state.enabled;
      if (state && "position" in state) fields.has_position = state.position != null;
      if (typeof motion?.idle_hide_ms === "number" && Number.isFinite(motion.idle_hide_ms))
        fields.idle_hide_ms = motion.idle_hide_ms;
      if (typeof state?.overlay_ready === "boolean") fields.overlay_ready = state.overlay_ready;
      if (typeof state?.render_visible === "boolean") fields.render_visible = state.render_visible;
      if (state?.overlay_scope === "main_display") fields.overlay_scope = state.overlay_scope;
    } catch {
      fields.status = "query-failed";
    }
    log(JSON.stringify(fields));
  }

  private async endCursorSession(generation: Generation, label: string): Promise<boolean> {
    const cursor = generation.taskCursors.get(label);
    const hidden = await this.setTaskCursorEnabled(generation, label, false);
    if (hidden) generation.taskCursors.delete(label);
    else if (cursor) cursor.enabled = false;
    log(
      JSON.stringify({
        event: "computer_cursor",
        ts: new Date().toISOString(),
        thread: cursor?.task.threadId,
        turn: cursor?.task.turnId,
        stage: "task-end",
        status: hidden ? "hidden" : "hide-failed",
      }),
    );
    return hidden;
  }

  private async setTaskCursorEnabled(
    generation: Generation,
    label: string,
    enabled: boolean,
  ): Promise<boolean> {
    try {
      const reply = await cuaRequest<CuaReply>(
        generation.socket,
        {
          method: "call",
          name: "set_agent_cursor_enabled",
          args: { session: label, enabled },
        },
        { timeoutMs: 500 },
      );
      return reply.ok && !reply.result?.isError;
    } catch {
      return false;
    }
  }

  private async endTaskCursors(
    task: CuaComputerTask,
    allTurns = task.turnId === undefined,
  ): Promise<void> {
    const previous = this.operations;
    const operation = (async () => {
      await previous;
      const generation = this.generation;
      if (!generation || generation.retired || generation.didExit) return;
      for (const [label, cursor] of generation.taskCursors) {
        if (
          cursor.task.threadId === task.threadId &&
          (allTurns || cursor.task.turnId === task.turnId)
        )
          await this.endCursorSession(generation, label);
      }
    })();
    this.operations = operation.catch(() => undefined);
    await operation;
  }

  private async endTask(
    task: CuaComputerTask,
    allTurns: boolean,
    waitForCursor = true,
  ): Promise<void> {
    const taskKey = cuaComputerTaskKey(task);
    this.controlledTargets.delete(taskKey);
    this.takeoverTargets.delete(taskKey);
    this.monitoredTasks.delete(taskKey);
    if (allTurns) {
      for (const [key, target] of this.controlledTargets) {
        if (target.threadId === task.threadId) this.controlledTargets.delete(key);
      }
      for (const [key, target] of this.takeoverTargets) {
        if (target.threadId === task.threadId) this.takeoverTargets.delete(key);
      }
      for (const [key, threadId] of this.monitoredTasks) {
        if (threadId === task.threadId) this.monitoredTasks.delete(key);
      }
    }
    if (this.monitoredTasks.size === 0) {
      this.inputMonitorRequested = false;
      this.inputMonitorArmed = false;
      this.options.onInputMonitorArmedChange?.(false);
    }
    this.rememberTask(this.endedFrameTasks, task);
    if (
      this.frameTapTask?.threadId === task.threadId &&
      (allTurns || task.turnId === this.frameTapTask.turnId)
    ) {
      this.rememberTask(this.endedFrameTasks, this.frameTapTask);
      this.frameTapTask = undefined;
    }
    const cursorEnded = this.endTaskCursors(task, allTurns);
    if (!waitForCursor)
      void cursorEnded.catch((error: unknown) =>
        log(`stopped task cursor cleanup failed: ${String(error)}`),
      );
    await Promise.all([
      this.options.frameTap?.endTask(task),
      this.options.shield?.endTask(task),
      ...(waitForCursor ? [cursorEnded] : []),
    ]);
  }

  private warmAttempted = false;

  private warm(): void {
    if (this.warmAttempted || this.closed || this.suspended) return;
    const raw = process.env.SYNARA_CUA_WARM_ON_FIRST_TOUCH?.trim().toLowerCase();
    if (raw !== "1" && raw !== "true" && raw !== "on" && raw !== "yes") return;
    this.warmAttempted = true;
    void this.ensureSpawned().catch((error: unknown) => {
      log(`driver warm-up failed: ${String(error)}`);
    });
  }

  private async ensureControlSession(generation: Generation): Promise<void> {
    if (generation.controlSocket && !generation.controlSocket.destroyed) return;
    if (generation.controlSocket) {
      for (const label of generation.liveBrowserSessions)
        rememberBoundedSession(generation.endedBrowserSessions, label);
      generation.liveBrowserSessions.clear();
    }
    const socket = createConnection(generation.socket);
    generation.controlSocket = socket;
    socket.on("error", () => undefined);
    try {
      const reply = await new Promise<CuaReply>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const timeout = setTimeout(() => reject(new Error("session_begin timed out")), 10_000);
        const fail = () => {
          clearTimeout(timeout);
          reject(new Error("session_begin connection closed"));
        };
        socket.once("close", fail);
        socket.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          const end = Buffer.concat(chunks).indexOf(10);
          if (end < 0) return;
          clearTimeout(timeout);
          socket.removeListener("close", fail);
          socket.removeAllListeners("data");
          try {
            resolve(JSON.parse(Buffer.concat(chunks).subarray(0, end).toString("utf8")));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
        socket.write(
          JSON.stringify({
            method: "session_begin",
            session_id: generation.controlSession,
          }) + "\n",
        );
      });
      if (!reply.ok) throw new Error(reply.error ?? "session_begin refused.");
    } catch (error) {
      socket.destroy();
      if (generation.controlSocket === socket) generation.controlSocket = undefined;
      throw error;
    }
  }

  private ensureSpawned(): Promise<Generation> {
    if (this.starting) return this.starting;
    const start = async () => {
      await this.retiring;
      if (this.closed) throw new Error("Computer host is closed.");
      if (this.generation && !this.generation.retired && !this.generation.didExit)
        return this.generation;
      if (this.generation) await this.retire(this.generation);
      try {
        await access(this.options.binaryPath);
      } catch {
        throw new Error(CUA_DRIVER_MISSING_MESSAGE);
      }
      const endpoint =
        process.platform === "win32"
          ? `\\\\.\\pipe\\synara-cua-driver-${randomUUID().slice(0, 8)}`
          : join(this.directory, `driver-${randomUUID().slice(0, 8)}.sock`);
      // Park the compact cursor between actions with a one-minute native expiry if cleanup is unacknowledged; upstream cannot parse these flags.
      const expectsPatched = this.options.nativeRevision !== null;
      const child = spawn(
        this.options.binaryPath,
        [
          "serve",
          "--embedded",
          "--socket",
          endpoint,
          ...(expectsPatched
            ? ["--compact-cursor", "--idle-hide-ms", String(CUA_CURSOR_IDLE_HIDE_MS)]
            : []),
        ],
        {
          stdio: ["pipe", "ignore", "pipe"],
          env: {
            ...process.env,
            CUA_DRIVER_EMBEDDED: "1",
            CUA_DRIVER_HOST_BUNDLE_ID: this.options.bundleId,
            CUA_DRIVER_PERMISSION_MODE: "standard",
            CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
            // Upgrade lifecycle belongs to the app, not the managed driver —
            // the self-update check is an upstream network call plus a stderr
            // banner on every spawn.
            CUA_DRIVER_RS_UPDATE_CHECK: "0",
            SYNARA_CUA_FOREGROUND_OBSERVATION_MS: "100",
            // The detector watches for changes the action spawned (~200 ms); 350 ms saves ~650 ms per background action versus the one-second default.
            SYNARA_CUA_BACKGROUND_OBSERVATION_MS: "350",
            CUA_DRIVER_PARENT_LIVENESS_STDIN: "1",
            CUA_DRIVER_EMBEDDED_HOST_PID: String(process.pid),
            CUA_DRIVER_RS_HOME: join(this.directory, "state"),
          },
        },
      );
      const stderrTail: string[] = [];
      let stderrPending = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        const lines = (stderrPending + chunk.toString("utf8")).split("\n");
        stderrPending = lines.pop()!.slice(-4096);
        for (const line of lines) {
          if (!line.trim()) continue;
          const overlay = line.match(
            /^synara_cua_overlay_init code=(overlay_display_unavailable|overlay_window_unavailable)$/,
          );
          const restore = line.match(
            /^synara_cua_focus_restore status=(not-needed|restored|failed|unobservable|user-changed)$/,
          );
          if (overlay || restore)
            log(
              JSON.stringify({
                event: overlay ? "computer_cursor_init" : "computer_focus_restore",
                ts: new Date().toISOString(),
                ...(overlay ? { code: overlay[1] } : { status: restore![1] }),
              }),
            );
          stderrTail.push(line.slice(0, 200));
          if (stderrTail.length > 20) stderrTail.shift();
        }
      });
      const exited = new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        child.once("error", () => resolve());
      });
      void exited.then(() => {
        if (stderrTail.length) log(`driver stderr tail: ${stderrTail.join(" | ")}`);
      });
      const generation: Generation = {
        nativeInputEpoch: 0,
        browserInputControl: false,
        child,
        socket: endpoint,
        session: `synara-${randomUUID()}`,
        scrollGeneration: randomUUID(),
        exited,
        didExit: false,
        retired: false,
        cancellationReady: false,
        inputInFlight: false,
        inputTask: undefined,
        browserInputInFlight: false,
        inputEverDispatched: false,
        controlSession: `synara-transport-${randomUUID()}`,
        controlSocket: undefined,
        endedBrowserSessions: new Set<string>(),
        liveBrowserSessions: new Set<string>(),
        endedTaskSessions: new Set<string>(),
        appliedCursorStyle: "",
        appliedSessionCursorStyles: new Map<string, string>(),
        taskCursors: new Map<string, TaskCursor>(),
        clipboardRestores: new Map<string, string>(),
      };
      this.generation = generation;
      this.updateInputMonitorArmed();
      void exited.then(() => {
        generation.didExit = true;
      });
      try {
        let metadata: CuaReply | undefined;
        for (let attempt = 0; attempt < 80; attempt++) {
          if (generation.retired || generation.didExit)
            throw new Error("Cua Driver stopped during startup.");
          try {
            metadata = await cuaRequest<CuaReply>(
              endpoint,
              { method: "metadata" },
              { timeoutMs: 200 },
            );
            break;
          } catch {
            await delay(50);
          }
        }
        const expectedNativeRevision =
          this.options.nativeRevision === undefined
            ? CUA_NATIVE_REVISION
            : this.options.nativeRevision;
        const reportedRevision = metadata?.result?.synara_native_revision;
        if (
          !metadata?.ok ||
          metadata.result?.driver_version !== CUA_DRIVER_VERSION ||
          (expectedNativeRevision !== null && reportedRevision !== expectedNativeRevision) ||
          metadata.result?.embedded !== true ||
          metadata.result?.pid !== child.pid
        )
          throw new Error("Cua Driver identity/version/native revision handshake failed.");
        this.observedNativeRevision =
          typeof reportedRevision === "number" && Number.isSafeInteger(reportedRevision)
            ? reportedRevision
            : 0;
        generation.browserInputControl =
          process.platform === "linux" &&
          reportedRevision === CUA_NATIVE_REVISION &&
          metadata.result?.synara_browser_input_control === 1;
        if (generation.retired || generation.didExit)
          throw new Error("Cua Driver stopped during startup.");
        generation.cancellationReady =
          expectedNativeRevision !== null || generation.browserInputControl;
        if (process.platform !== "win32") await chmod(endpoint, 0o600);
        if (generation.retired || generation.didExit)
          throw new Error("Cua Driver stopped during startup.");
        return generation;
      } catch (error) {
        await this.retire(generation);
        throw error;
      }
    };
    this.starting = start().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async openSession(generation: Generation): Promise<void> {
    generation.sessionOpening ??= (async () => {
      const startupTimeoutMs = this.options.startupTimeoutMs ?? 5_000;
      if (generation.retired || generation.didExit)
        throw new Error("Cua Driver stopped during startup.");
      const session = await cuaRequest<CuaReply>(
        generation.socket,
        {
          method: "call",
          name: "start_session",
          args: { session: generation.session },
        },
        { timeoutMs: startupTimeoutMs },
      );
      if (!session.ok || session.result?.isError)
        throw new Error("Cua session initialization failed.");
      if (generation.retired || generation.didExit)
        throw new Error("Cua Driver stopped during startup.");
      const motion = await cuaRequest<CuaReply>(
        generation.socket,
        {
          method: "call",
          name: "set_agent_cursor_motion",
          args: {
            session: generation.session,
            glide_duration_ms: 100,
            dwell_after_click_ms: 0,
          },
        },
        { timeoutMs: startupTimeoutMs },
      );
      if (!motion.ok || motion.result?.isError)
        throw new Error("Cua cursor initialization failed.");
      const style = normalizeCuaCursorStyle(this.options.cursorStyle?.());
      if (style && this.observedNativeRevision !== 0) {
        try {
          const styled = await cuaRequest<CuaReply>(
            generation.socket,
            {
              method: "call",
              name: "set_agent_cursor_style",
              args: { session: generation.session, ...style },
            },
            { timeoutMs: startupTimeoutMs },
          );
          if (!styled.ok || styled.result?.isError) {
            log("shared cursor session style was refused; keeping the stock cursor");
          } else {
            generation.appliedCursorStyle = JSON.stringify(style);
          }
        } catch (error) {
          log(`shared cursor session style failed: ${String(error)}`);
        }
      }
    })();
    try {
      await generation.sessionOpening;
    } catch (error) {
      await this.retire(generation);
      throw error;
    }
  }

  private async ensureStarted(): Promise<Generation> {
    const generation = await this.ensureSpawned();
    await this.openSession(generation);
    return generation;
  }

  private async terminate(generation: Generation): Promise<void> {
    if (generation.didExit) return;
    // End the lifetime pipe too: Tokio's blocking stdin reader otherwise
    // keeps the native runtime alive during graceful shutdown.
    generation.child.stdin?.end();
    const graceful = setTimeout(() => generation.child.kill("SIGTERM"), 500);
    const force = setTimeout(() => generation.child.kill("SIGKILL"), 1_500);
    try {
      await Promise.race([generation.exited, delay(4_000)]);
    } finally {
      clearTimeout(graceful);
      clearTimeout(force);
    }
    if (!generation.didExit)
      log(
        `driver pid=${generation.child.pid} did not exit after SIGKILL; releasing the generation anyway`,
      );
  }

  private retire(generation: Generation): Promise<void> {
    if (generation.retirement) return generation.retirement;
    generation.retired = true;
    this.browserTargets.clear();
    this.browserRecoveryObservations.clear();
    if (this.nativeInputCleanupPending === generation) this.nativeInputCleanupPending = undefined;
    this.updateInputMonitorArmed();
    generation.controlSocket?.destroy();
    generation.controlSocket = undefined;
    this.retiring = this.retiring.then(async () => {
      // Captured up front: the exit event can land after the dead socket broke the request, leaving the OS believing a button or modifier is held.
      const inputUncertain = generation.inputInFlight;
      const releaseHeldInput = async () => {
        if (!inputUncertain || generation.browserInputInFlight || !this.options.releaseHeldInput)
          return false;
        try {
          await this.options.releaseHeldInput();
          log("released held input left by the dead driver generation");
          return true;
        } catch (error) {
          log(`held-input release failed: ${String(error)}`);
          return false;
        }
      };
      if (generation.didExit && generation.inputInFlight) {
        if (await releaseHeldInput()) {
          if (this.generation === generation) this.generation = undefined;
          await rm(generation.socket, { force: true });
          return;
        }
        throw new Error(
          "Cua Driver exited during input without confirming native cleanup. Computer admission is closed.",
        );
      }
      if (!generation.didExit && generation.cancellationReady) {
        let cleanupConfirmed = false;
        try {
          const reply = await cuaRequest<CuaReply>(
            generation.socket,
            {
              method: "cancel_input",
              args: { expected_pid: generation.child.pid },
            },
            { timeoutMs: 5_000 },
          );
          cleanupConfirmed =
            reply.ok === true && cuaCleanupAcknowledged(reply.result, generation.child.pid);
        } catch {
          cleanupConfirmed = false;
        }
        if (!cleanupConfirmed) {
          if (!generation.didExit) await Promise.race([generation.exited, delay(500)]);
          if (generation.didExit) {
            const cleared = !generation.inputInFlight || (await releaseHeldInput());
            if (cleared) {
              if (this.generation === generation) this.generation = undefined;
              await rm(generation.socket, { force: true });
              return;
            }
            throw new Error(
              "Cua Driver exited during input without confirming native cleanup. Computer admission is closed.",
            );
          }
          if (!generation.inputEverDispatched) {
            await this.terminate(generation);
            if (this.generation === generation) this.generation = undefined;
            await rm(generation.socket, { force: true });
            return;
          }
          await releaseHeldInput();
          throw new Error(
            "Cua Driver did not confirm native input cleanup. Computer admission is closed; the driver was not killed or replaced.",
          );
        }
        generation.inputInFlight = false;
      }
      await this.terminate(generation);
      if (this.generation === generation) this.generation = undefined;
      await rm(generation.socket, { force: true });
    });
    generation.retirement = this.retiring;
    // A throwing cleanup must not leave `this.retiring` rejected forever, or one mid-input daemon death would refuse every later generation.
    this.retiring = this.retiring.then(
      () => undefined,
      () => undefined,
    );
    return generation.retirement;
  }

  setCursorStyle(style: CuaCursorStyle | null | undefined): Promise<void> {
    const next = normalizeCuaCursorStyle(style);
    const nextJson = next ? JSON.stringify(next) : "";
    const apply = async (): Promise<void> => {
      const generation = this.generation;
      if (!generation || generation.retired || generation.didExit) return;
      if (!generation.sessionOpening) return;
      await generation.sessionOpening.catch(() => undefined);
      if (
        this.closed ||
        generation.retired ||
        generation.didExit ||
        generation.appliedCursorStyle === nextJson ||
        this.observedNativeRevision === 0
      )
        return;
      try {
        const reply = await cuaRequest<CuaReply>(
          generation.socket,
          {
            method: "call",
            name: "set_agent_cursor_style",
            args: next ? { session: generation.session, ...next } : { session: generation.session },
          },
          { timeoutMs: 5_000 },
        );
        if (!reply.ok || reply.result?.isError) {
          log("live cursor style push was refused; keeping the previous style");
          return;
        }
        generation.appliedCursorStyle = nextJson;
      } catch (error) {
        log(`live cursor style push failed: ${String(error)}`);
      }
    };
    this.cursorStyleUpdates = this.cursorStyleUpdates.then(apply, apply);
    return this.cursorStyleUpdates;
  }

  private async applyCursorStyleForSession(generation: Generation, session: string): Promise<void> {
    const style = normalizeCuaCursorStyle(this.options.cursorStyle?.());
    const previous = generation.appliedSessionCursorStyles.get(session);
    if (!style && previous === undefined) return;
    const styleJson = style ? JSON.stringify(style) : "";
    if (previous === styleJson) return;
    if (this.observedNativeRevision === 0) return;
    try {
      const reply = await cuaRequest<CuaReply>(
        generation.socket,
        {
          method: "call",
          name: "set_agent_cursor_style",
          args: style ? { session, ...style } : { session },
        },
        { timeoutMs: 5_000 },
      );
      if (!reply.ok || reply.result?.isError) {
        log("task cursor style was refused; keeping the previous cursor");
        return;
      }
      if (style) generation.appliedSessionCursorStyles.set(session, styleJson);
      else generation.appliedSessionCursorStyles.delete(session);
      while (generation.appliedSessionCursorStyles.size > 256) {
        generation.appliedSessionCursorStyles.delete(
          generation.appliedSessionCursorStyles.keys().next().value!,
        );
      }
    } catch (error) {
      log(`task cursor style setup failed: ${String(error)}`);
    }
  }

  stop(): Promise<void> {
    this.inputMonitorRequested = false;
    if (this.inputMonitorArmed) {
      this.inputMonitorArmed = false;
      this.options.onInputMonitorArmedChange?.(false);
    }
    this.controlledTargets.clear();
    this.takeoverTargets.clear();
    this.browserTargets.clear();
    this.browserRecoveryObservations.clear();
    this.monitoredTasks.clear();
    this.epoch += 1;
    this.desktopEpoch += 1;
    for (const cancel of this.pendingPermissionChecks.keys()) cancel();
    const admitted = this.operations;
    const frameTapStopped = this.options.frameTap?.stop();
    const shieldStopped = this.options.shield?.stop();
    void frameTapStopped?.catch(() => undefined);
    void shieldStopped?.catch(() => undefined);
    const stopping = this.stopping.then(async () => {
      if (this.generation) await this.retire(this.generation);
      await this.starting?.catch(() => undefined);
      if (this.generation) await this.retire(this.generation);
      await admitted;
      await this.retiring;
      await frameTapStopped;
      await shieldStopped;
    });
    this.stopping = stopping.then(
      () => undefined,
      () => undefined,
    );
    return stopping;
  }

  private interruptInput(): Promise<void> {
    this.epoch += 1;
    this.desktopEpoch += 1;
    for (const cancel of this.pendingPermissionChecks.keys()) cancel();
    const admitted = this.operations;
    const frameTapStopped = this.options.frameTap?.stop();
    const shieldStopped = this.options.shield?.stop();
    void frameTapStopped?.catch(() => undefined);
    void shieldStopped?.catch(() => undefined);
    for (const interrupt of this.inFlightInputInterrupts) interrupt.abort();
    const interrupting = this.stopping.then(async () => {
      await this.starting?.catch(() => undefined);
      if (this.generation) await this.interruptNativeInput(this.generation);
      await admitted;
      await this.retiring;
      await frameTapStopped;
      await shieldStopped;
    });
    this.stopping = interrupting.then(
      () => undefined,
      () => undefined,
    );
    return interrupting;
  }

  private async interruptNativeInput(generation: Generation): Promise<void> {
    if (generation.retired || generation.didExit) return;
    if (this.options.nativeRevision === null && !generation.browserInputControl) return;
    this.nativeInputCleanupPending = generation;
    let confirmed = false;
    try {
      const reply = await cuaRequest<CuaReply>(
        generation.socket,
        { method: "interrupt_input", args: { expected_pid: generation.child.pid } },
        { timeoutMs: 5_000 },
      );
      const state = reply.result;
      confirmed =
        reply.ok === true &&
        state !== undefined &&
        state.pid === generation.child.pid &&
        state.input_interrupted === true &&
        state.input_admission_open === true &&
        state.cleanup_complete === true &&
        state.pending_input === 0 &&
        typeof state.input_epoch === "number" &&
        Number.isSafeInteger(state.input_epoch) &&
        state.input_epoch > generation.nativeInputEpoch;
      if (confirmed) generation.nativeInputEpoch = state!.input_epoch as number;
    } catch {
      confirmed = false;
    }
    if (generation.retired || generation.didExit) return;
    if (!confirmed) {
      if (!generation.browserInputInFlight)
        await this.options.releaseHeldInput?.().catch((error: unknown) => {
          log(`interrupted held-input release failed: ${String(error)}`);
        });
      throw new Error(
        "Cua Driver has not confirmed input interruption and cleanup. Input remains paused; a later attempt will recheck the native drain.",
      );
    }
    generation.inputInFlight = false;
    generation.browserInputInFlight = false;
    generation.inputTask = undefined;
    if (this.nativeInputCleanupPending === generation) this.nativeInputCleanupPending = undefined;
  }

  emergencyStopInput(): boolean {
    if (this.closed) return false;
    if (this.generation === undefined && this.starting === undefined) return false;
    log("physical Escape: interrupting computer input");
    this.desktopObservationRequired = true;
    this.browserObservationRequired = true;
    this.inputInterruptCooldownUntil = Date.now() + ESCAPE_INPUT_COOLDOWN_MS;
    void this.interruptInput().catch((error: unknown) => {
      log(`emergency input interrupt failed: ${String(error)}`);
    });
    return true;
  }

  physicalInput(event: PhysicalComputerInput): boolean {
    if (this.closed || !this.generation || this.generation.retired) return false;
    if (
      !this.activeForegroundInput &&
      !this.desktopObservationRequired &&
      this.takeoverTargets.size === 0
    )
      return false;
    const affected = [...this.controlledTargets].filter(
      ([key]) => this.activeForegroundInput && key === this.activeInputTaskKey,
    );
    const alreadyPaused =
      this.desktopObservationRequired ||
      this.browserObservationRequired ||
      this.takeoverTargets.size > 0;
    if (!alreadyPaused) {
      log(
        JSON.stringify({
          event: "computer_physical_input",
          ts: new Date().toISOString(),
          kind: event.kind,
          eventType: event.eventType,
          sourcePid: event.sourcePid,
          sourceStateId: event.sourceStateId,
          sourceTagged: event.sourceTagged,
          modifierKey: event.modifierKey,
          ...(event.capturedAt &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(event.capturedAt)
            ? { capturedAt: event.capturedAt }
            : {}),
          pid: safeNativeId(event.pid),
          windowId: safeNativeId(event.windowId),
          targets: affected.map(([, target]) => ({
            thread: target.threadId,
            pid: target.pid,
            windowId: target.windowId,
          })),
          foreground: true,
        }),
      );
    }
    for (const [key, target] of affected) this.takeoverTargets.set(key, { ...target });
    if (this.activeForegroundInput && affected.length === 0) {
      this.desktopObservationRequired = true;
      this.browserObservationRequired = true;
    }
    const affectedInputInFlight =
      this.activeForegroundInput &&
      [...this.inFlightInputInterrupts].some((input) => !input.signal.aborted);
    this.inputInterruptCooldownUntil = Date.now() + ESCAPE_INPUT_COOLDOWN_MS;
    if (alreadyPaused && !affectedInputInFlight) {
      this.epoch += 1;
      this.desktopEpoch += 1;
      return true;
    }
    void this.interruptInput().catch((error: unknown) =>
      log(`human takeover interrupt failed: ${String(error)}`),
    );
    return true;
  }

  inputMonitorStateChanged(state: ComputerInputMonitorState): void {
    if (
      state.ready ||
      state.error === "input_monitor_idle" ||
      state.error === "input_monitor_starting" ||
      this.closed ||
      !this.generation ||
      this.generation.retired
    )
      return;
    this.desktopObservationRequired = true;
    this.browserObservationRequired = true;
    this.inputMonitorEpochChanges += 1;
    void this.interruptInput().catch((error: unknown) =>
      log(`input listener interruption failed: ${String(error)}`),
    );
  }

  private updateInputMonitorArmed(): void {
    const armed =
      !this.closed &&
      this.generation !== undefined &&
      !this.generation.retired &&
      (!this.options.activateInputMonitor || this.inputMonitorRequested);
    if (armed === this.inputMonitorArmed) return;
    this.inputMonitorArmed = armed;
    try {
      this.options.onInputMonitorArmedChange?.(armed);
    } catch {}
  }

  private ownPids(): ReadonlySet<number> {
    return this.options.ownPids?.() ?? CuaDriverHost.defaultOwnPids;
  }

  async stopTaskByUser(task: CuaComputerTask): Promise<void> {
    await this.stopTaskInput(task);
  }

  private async stopTaskInput(task: CuaComputerTask): Promise<"task" | "generation"> {
    const key = cuaComputerTaskKey(task);
    const matches = (candidate: CuaComputerTask) =>
      candidate.threadId === task.threadId &&
      (task.turnId === undefined || candidate.turnId === task.turnId);
    const stoppedKeys = new Set([key]);
    this.rememberTask(this.userStoppedTasks, task);
    for (const known of this.knownTasks.values()) {
      if (!matches(known)) continue;
      stoppedKeys.add(cuaComputerTaskKey(known));
      this.rememberTask(this.userStoppedTasks, known);
    }
    for (const admitted of this.admittedTaskRequests) {
      if (!matches(admitted.task)) continue;
      admitted.stopped = true;
      stoppedKeys.add(cuaComputerTaskKey(admitted.task));
      this.rememberTask(this.userStoppedTasks, admitted.task);
    }
    for (const [cancel, owner] of this.pendingPermissionChecks) {
      if (owner !== undefined && stoppedKeys.has(owner)) cancel();
    }
    for (const [cancel, owner] of this.activeTaskCalls) {
      if (stoppedKeys.has(owner)) cancel.abort();
    }
    const scope =
      this.generation?.inputInFlight &&
      this.generation.inputTask !== undefined &&
      matches(this.generation.inputTask)
        ? "generation"
        : "task";
    const interrupted = scope === "generation" ? this.interruptInput() : Promise.resolve();
    await Promise.all([interrupted, this.endTask(task, task.turnId === undefined, false)]);
    log(
      JSON.stringify({
        event: "computer_task_stop",
        thread: task.threadId,
        turn: task.turnId,
        scope,
      }),
    );
    return scope;
  }

  private taskStoppedReply(): CuaReply {
    return {
      ok: false,
      error: "The user stopped computer use for this turn. Do not retry actions.",
      effect: "not-dispatched",
    };
  }

  private rememberTask(set: Set<string>, task: CuaComputerTask): void {
    set.add(cuaComputerTaskKey(task));
    while (set.size > 256) set.delete(set.values().next().value!);
  }

  private inputMonitorAvailable(name: string, input: unknown): boolean {
    const linuxBrowserMutation =
      process.platform === "linux" &&
      CUA_BROWSER_MUTATION_TOOLS.has(name) &&
      !linuxBrowserCallIsReadOnly(name, input);
    const required =
      CUA_ACTION_TOOLS.has(name) ||
      linuxBrowserMutation ||
      (process.platform === "darwin" &&
        this.options.nativeRevision !== null &&
        CUA_BROWSER_MUTATION_TOOLS.has(name));
    if (!required) return true;
    const monitor = this.options.inputMonitorState?.();
    return monitor?.ready ?? !linuxBrowserMutation;
  }

  private isIsolatedBrowserSetup(name: string, input: unknown): boolean {
    if (name !== "browser_prepare" || !input || typeof input !== "object" || Array.isArray(input))
      return false;
    const args = input as Record<string, unknown>;
    const profile = args.profile;
    return (
      args.allow_launch === true &&
      args.pid === undefined &&
      args.window_id === undefined &&
      args.target_id === undefined &&
      args.strategy === undefined &&
      profile !== null &&
      typeof profile === "object" &&
      !Array.isArray(profile) &&
      ((profile as Record<string, unknown>).mode === "isolated_new" ||
        (profile as Record<string, unknown>).mode === "isolated_named")
    );
  }

  private browserRecoveryKey(
    input: unknown,
    task: CuaComputerTask | undefined,
  ): string | undefined {
    if (!task || !input || typeof input !== "object" || Array.isArray(input)) return undefined;
    const args = input as Record<string, unknown>;
    if (
      typeof args.target_id !== "string" ||
      args.target_id.length === 0 ||
      typeof args.tab_id !== "string" ||
      args.tab_id.length === 0
    )
      return undefined;
    return JSON.stringify([cuaComputerTaskKey(task), args.target_id, args.tab_id]);
  }

  private hasBrowserRecoveryObservation(
    input: unknown,
    task: CuaComputerTask | undefined,
  ): boolean {
    const key = this.browserRecoveryKey(input, task);
    return key !== undefined && this.browserRecoveryObservations.get(key) === this.desktopEpoch;
  }

  private controlledTarget(
    input: unknown,
    task: CuaComputerTask | undefined,
    browser: boolean,
  ): ControlledTarget | undefined {
    if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
    const args = input as Record<string, unknown>;
    if (browser && task && typeof args.target_id === "string") {
      const bound = this.browserTargets.get(JSON.stringify([task.threadId, args.target_id]));
      if (bound)
        return {
          ...bound,
          ...(typeof args.tab_id === "string" ? { browserTabId: args.tab_id } : {}),
        };
    }
    if (
      typeof args.pid !== "number" ||
      !Number.isSafeInteger(args.pid) ||
      args.pid <= 0 ||
      args.pid > 0x7fffffff
    )
      return undefined;
    return {
      pid: args.pid,
      ...(task ? { threadId: task.threadId } : {}),
      ...(typeof args.window_id === "number" &&
      Number.isSafeInteger(args.window_id) &&
      args.window_id > 0 &&
      args.window_id <= 0xffffffff
        ? { windowId: args.window_id }
        : {}),
    };
  }

  private rememberBrowserTarget(
    input: unknown,
    result: CuaToolResult | undefined,
    task: CuaComputerTask,
  ): void {
    const data = result?.structuredContent;
    if (data?.status !== "ok" || data.mode !== "bind" || typeof data.target_id !== "string") return;
    const target = this.controlledTarget(input, task, false);
    if (!target) return;
    const bound = { ...target, browserTargetId: data.target_id };
    this.browserTargets.set(JSON.stringify([task.threadId, data.target_id]), bound);
    while (this.browserTargets.size > 256)
      this.browserTargets.delete(this.browserTargets.keys().next().value!);
    this.controlledTargets.set(cuaComputerTaskKey(task), bound);
  }

  private isBrowserSnapshot(input: unknown, result: CuaToolResult): boolean {
    if (!input || typeof input !== "object" || Array.isArray(input)) return false;
    const args = input as Record<string, unknown>;
    const data = result.structuredContent;
    const snapshot = data?.snapshot;
    const snapshotId =
      data?.snapshot_id ??
      (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
        ? (snapshot as Record<string, unknown>).id
        : undefined);
    return (
      data?.status === "ok" &&
      data.mode === "snapshot" &&
      typeof args.target_id === "string" &&
      args.target_id.length > 0 &&
      typeof args.tab_id === "string" &&
      args.tab_id.length > 0 &&
      data.target_id === args.target_id &&
      data.tab_id === args.tab_id &&
      typeof snapshotId === "string" &&
      /^p[0-9]+$/.test(snapshotId) &&
      Array.isArray(data.refs)
    );
  }

  private observationMatchesTarget(
    name: string,
    input: unknown,
    target: ControlledTarget,
    result: CuaToolResult,
  ): boolean {
    if (!input || typeof input !== "object" || Array.isArray(input)) return false;
    const args = input as Record<string, unknown>;
    if (target.browserTargetId !== undefined) {
      if (name !== "get_browser_state") return false;
      return (
        args.target_id === target.browserTargetId &&
        (target.browserTabId === undefined || args.tab_id === target.browserTabId)
      );
    }
    const state = result.structuredContent;
    const exactWindow = args.window_id === target.windowId;
    return (
      name === "get_window_state" &&
      args.pid === target.pid &&
      state?.pid === target.pid &&
      safeNativeId(args.window_id) !== undefined &&
      state.window_id === args.window_id &&
      !state.degraded &&
      state.screenshot_frame_valid !== false &&
      (target.windowId === undefined ||
        exactWindow ||
        (state.window_is_on_screen === true &&
          state.window_on_current_space === true &&
          Array.isArray(state.elements) &&
          state.elements.length > 0))
    );
  }

  private frameTapTarget(task: CuaComputerTask, input: unknown): CuaPreviewTarget | undefined {
    if (!input || typeof input !== "object") return undefined;
    const args = input as Record<string, unknown>;
    if (
      typeof args.pid !== "number" ||
      !Number.isSafeInteger(args.pid) ||
      args.pid <= 0 ||
      args.pid > 0x7fffffff ||
      typeof args.window_id !== "number" ||
      !Number.isSafeInteger(args.window_id) ||
      args.window_id <= 0 ||
      args.window_id > 0xffffffff
    )
      return undefined;
    return { task, pid: args.pid, windowId: args.window_id };
  }

  private async primeTapAfterLaunch(
    task: CuaComputerTask,
    input: unknown,
    connection: Socket,
    epoch: number,
  ): Promise<void> {
    const candidates = launchAppMatchNames(input);
    if (candidates.length === 0 || !this.options.frameTap) return;
    const reply = await this.call("list_windows", {}, connection, false);
    if (
      epoch !== this.epoch ||
      this.endedFrameTasks.has(cuaComputerTaskKey(task)) ||
      this.userStoppedTasks.has(cuaComputerTaskKey(task)) ||
      !reply.ok ||
      reply.result?.isError
    )
      return;
    const windows = (reply.result?.structuredContent as { windows?: unknown } | undefined)?.windows;
    if (!Array.isArray(windows)) return;
    let best: { pid: number; windowId: number; area: number } | undefined;
    for (const row of windows) {
      if (!row || typeof row !== "object") continue;
      const record = row as Record<string, unknown>;
      const pid = record.pid;
      const windowId = record.window_id;
      const bounds = record.bounds as { width?: unknown; height?: unknown } | undefined;
      const width = typeof bounds?.width === "number" ? bounds.width : 0;
      const height = typeof bounds?.height === "number" ? bounds.height : 0;
      if (
        typeof pid !== "number" ||
        !Number.isSafeInteger(pid) ||
        pid <= 0 ||
        typeof windowId !== "number" ||
        !Number.isSafeInteger(windowId) ||
        windowId <= 0 ||
        record.is_on_screen !== true ||
        width <= 0 ||
        height <= 0
      )
        continue;
      const appName = typeof record.app_name === "string" ? record.app_name.toLowerCase() : "";
      if (!candidates.some((candidate) => appName === candidate || appName.includes(candidate)))
        continue;
      const area = width * height;
      if (!best || area > best.area) best = { pid, windowId, area };
    }
    if (!best) {
      log("computer frame tap launch prime: no on-screen window matched the launched app");
      return;
    }
    if (
      epoch !== this.epoch ||
      this.endedFrameTasks.has(cuaComputerTaskKey(task)) ||
      this.userStoppedTasks.has(cuaComputerTaskKey(task))
    )
      return;
    log(`computer frame tap launch prime: streaming pid ${best.pid} window ${best.windowId}`);
    this.options.frameTap.update({
      task,
      pid: best.pid,
      windowId: best.windowId,
    });
  }

  suspend(): Promise<void> {
    this.suspended = true;
    return this.stop();
  }

  resume(): void {
    if (!this.closed) this.suspended = false;
  }

  private desktopState(): Pick<
    CuaReply,
    | "desktopEpoch"
    | "desktopPauses"
    | "desktopInterruptions"
    | "driverNativeRevision"
    | "driverBrowserInputControl"
    | "hostPlatform"
  > {
    return {
      desktopEpoch: this.desktopEpoch,
      desktopPauses: [...this.desktopPauses].toSorted(),
      desktopInterruptions: this.desktopInterruptionCount,
      hostPlatform: process.platform,
      ...(this.observedNativeRevision !== undefined
        ? { driverNativeRevision: this.observedNativeRevision }
        : {}),
      ...(process.platform === "linux"
        ? {
            driverBrowserInputControl:
              this.generation?.browserInputControl === true &&
              !this.generation.retired &&
              !this.generation.didExit,
          }
        : {}),
    };
  }

  pauseDesktop(reason: string): Promise<void> {
    this.desktopPauses.add(reason);
    this.desktopInterruptionCount += 1;
    this.desktopObservationRequired = true;
    this.browserObservationRequired = true;
    log(`desktop input paused (${reason}); requiring fresh desktop observation`);
    return this.stop();
  }

  resumeDesktop(reason: string): void {
    if (this.desktopPauses.delete(reason))
      log(`desktop pause "${reason}" lifted; ${this.desktopPauses.size} pause(s) remain`);
  }

  private desktopPauseReply(): CuaReply {
    const message =
      this.desktopPauses.size > 0
        ? "Computer input is paused because the desktop is locked, asleep or inactive. Return to the desktop, then read fresh state before continuing."
        : "Computer input was interrupted or the user changed the controlled window. Read fresh computer state and inspect it before continuing; do not replay an uncertain action.";
    return {
      ok: true,
      result: {
        isError: true,
        content: [{ type: "text", text: message }],
        structuredContent: {
          effect: "refused",
          code: "computer_input_paused",
          layer: "driver-host",
          message,
          requery_hint:
            "After physical input stops, observe a usable window of the affected app with computer_get_state and its exact window_id. Do not replay an uncertain action.",
        },
      },
    };
  }

  private inputMonitorUnavailableReply(monitor = this.options.inputMonitorState?.()): CuaReply {
    const message =
      process.platform === "linux"
        ? "A working global Escape stop is unavailable in this Linux desktop session. Computer browser actions remain paused; browser observation is still available."
        : monitor?.error === "input-monitoring-required"
          ? "Allow Input Monitoring in System Settings, then wait for the computer input listener to reconnect before continuing."
          : "The computer input listener is unavailable. Input remains paused until the listener reconnects.";
    return {
      ok: true,
      result: {
        isError: true,
        content: [{ type: "text", text: message }],
        structuredContent: {
          effect: "refused",
          code: "input_monitor_unavailable",
          message,
          ...(monitor?.error ? { input_monitor_error: monitor.error } : {}),
        },
      },
    };
  }

  private inputInterruptedReply(): CuaReply {
    const message =
      "Computer input was interrupted by physical input. Wait for the user to finish, then read fresh computer state before continuing. Do not replay an uncertain action.";
    return {
      ok: true,
      result: {
        isError: true,
        content: [{ type: "text", text: message }],
        structuredContent: {
          effect: "refused",
          code: "computer_input_paused",
          layer: "driver-host",
          message,
          wait_seconds: Math.max(0, (this.inputInterruptCooldownUntil - Date.now()) / 1000),
          requery_hint:
            "Wait, then observe the affected target before deciding the next action. Waiting alone does not resume input.",
        },
      },
    };
  }

  async dispose(): Promise<void> {
    this.closed = true;
    this.updateInputMonitorArmed();
    try {
      await this.stop();
    } finally {
      await this.options.frameTap?.dispose().catch(() => undefined);
      await this.options.shield?.dispose().catch(() => undefined);
      for (const socket of this.connections) socket.destroy();
      await new Promise<void>((resolve) => {
        if (this.server) this.server.close(() => resolve());
        else resolve();
      });
      if (this.directory && !this.generation)
        await rm(this.directory, { recursive: true, force: true });
    }
  }
}
