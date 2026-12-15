import {
  NULL_BOOT_OWNERSHIP,
  orphanedBootUdids,
  processIsAlive,
  type BootOwnershipStore,
} from "./bootOwnership.ts";
import {
  DEVICE_SYNARA_BOOT_LIMIT,
  DEVICE_THREAD_STATE_MAX_DEVICES,
  ThreadId,
  type DeviceAttachPhase,
  type DeviceAvailability,
  type DeviceBootResult,
  type DeviceGeometry,
  type DeviceDescribeUiResult,
  type DeviceDescriptor,
  type DeviceEvent,
  type DeviceHardwareButton,
  type DeviceInstallAppResult,
  type DeviceLaunchAppResult,
  type DeviceListResult,
  type DeviceOpenPaneReason,
  type DeviceStartRecordingResult,
  type DeviceStopRecordingResult,
  type DeviceUiNode,
  type ThreadDeviceState,
} from "@synara/contracts";

import {
  DeviceBackendError,
  fitDeviceMessage,
  type DeviceBackend,
  type DeviceConfiguration,
  type DeviceInputOptions,
  type DeviceKeyEvent,
  type DeviceLaunchOptions,
  type DeviceLogQuery,
  type DeviceLogResult,
  type DeviceScreenshotCapture,
  type DeviceSwipeGesture,
  type DeviceTapOptions,
  type DeviceTouchPhase,
  type DeviceTypeTextOutcome,
} from "./DeviceBackend.ts";
import {
  effectiveValue,
  findFocusedNode,
  isSecureField,
  uiFingerprint,
} from "./deviceUiSnapshot.ts";
import { DeviceFrameTransport, type DeviceFrameSink } from "./deviceFrameTransport.ts";
import {
  DeviceUiTargetError,
  SCROLL_SWIPE_DURATION_MS,
  describeTarget,
  findTarget,
  targetPhrase,
  planScrollStep,
  visibleLabels,
  type DeviceUiTarget,
  type DeviceUiTargetMatch,
} from "./uiTreeTargeting.ts";

export const DEVICE_IDLE_SHUTDOWN_MS = 10 * 60 * 1000;

/** A simulator reports booted before its display exists, so a cold-boot attach can fail for 20s or more; 60s covers that. */
export const DEVICE_ATTACH_DEADLINE_MS = 60_000;

export const DEVICE_ATTACH_RETRY_MS = 750;

const DISPLAY_TIMEOUT_MESSAGE =
  "The simulator booted but never published a screen to capture. Shut it down and start it again; " +
  "if that keeps happening, the runtime may need reinstalling from Xcode's Platforms settings.";

export function isTransientAttachFailure(error: unknown): boolean {
  if (error instanceof DeviceBackendError && error.retryable) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /framebuffer surface|display has no|is not booted|not attached|no display/iu.test(message);
}

export const DEVICE_DEFAULT_MAX_SCROLLS = 8;

export const DEVICE_SETTLE_DEFAULTS = {
  quietMs: 300,
  timeoutMs: 2_500,
  pollMs: 100,
  startDelayMs: 120,
  /** An action's effect (home gesture, push after a network call) can take half a second to start, which a bare quiet window reads as settled. */
  changeGraceMs: 1_000,
} as const;

/** The first launch after an install or cold boot has taken over four seconds to bring the app forward. */
const APP_CHANGE_TIMEOUT_MS = 10_000;

export const DEVICE_WAIT_MAX_MS = 30_000;

const HID_USAGE = { a: 0x04, returnKey: 0x28, deleteKey: 0x2a } as const;

export interface DeviceSettleOutcome {
  readonly settled: boolean;
  readonly waitedMs: number;
  readonly root: DeviceUiNode | null;
}

export interface DeviceObservation extends DeviceSettleOutcome {
  readonly changed: boolean | null;
}

export type DeviceTextMethod = "auto" | "keys" | "value";

export interface DeviceTextEntryOutcome {
  readonly method: "keys" | "value";
  readonly submitted: boolean;
}

export interface DeviceWaitOutcome {
  readonly status: "ready" | "timeout" | "ambiguous";
  readonly waitedMs: number;
  readonly root: DeviceUiNode | null;
  readonly match: DeviceUiTargetMatch | null;
}

export type DeviceEventListener = (event: DeviceEvent) => void;

export interface DeviceManagerOptions {
  readonly backend: DeviceBackend;
  readonly transport?: DeviceFrameTransport;
  readonly idleShutdownMs?: number;
  readonly bootLimit?: number;
  readonly bootOwnership?: BootOwnershipStore;
  readonly attachDeadlineMs?: number;
  readonly attachRetryMs?: number;
  readonly setTimeout?: (handler: () => void, ms: number) => NodeJS.Timeout;
  readonly clearTimeout?: (handle: NodeJS.Timeout) => void;
  readonly now?: () => number;
}

interface ThreadAttachment {
  version: number;
  attachedDeviceUdid: string | null;
  agentActiveCount: number;
  attachmentSource: "user" | "agent";
  readonly agentDevicesByTurn: Map<string, Set<string>>;
  readonly endedAgentTurns: Set<string>;
  lastError: string | null;
  attachPhase: DeviceAttachPhase | null;
  attachToken: number;
  paneSurfacedUdid: string | null;
}

export class DeviceManager {
  private readonly backend: DeviceBackend;
  private readonly transport: DeviceFrameTransport;
  private readonly idleShutdownMs: number;
  private readonly bootLimit: number;
  private readonly bootOwnership: BootOwnershipStore;
  private readonly attachDeadlineMs: number;
  private readonly attachRetryMs: number;
  private readonly schedule: (handler: () => void, ms: number) => NodeJS.Timeout;
  private readonly cancel: (handle: NodeJS.Timeout) => void;
  private readonly now: () => number;

  private readonly threads = new Map<string, ThreadAttachment>();
  private lastDiscovery: {
    readonly availability: DeviceAvailability;
    readonly devices: readonly DeviceDescriptor[];
  } | null = null;
  private readonly synaraBooted = new Set<string>();
  /** A booting device can still read as shut down in a listing, and reconciling against it would release its slot. */
  private readonly bootsInFlight = new Map<string, Promise<DeviceBootResult>>();
  private readonly idleTimers = new Map<string, NodeJS.Timeout>();
  private readonly idleShutdowns = new Map<string, Promise<void>>();
  private readonly activeDeviceActions = new Map<string, number>();
  private activeStreamUdid: string | null = null;
  private desiredStreamUdid: string | null = null;
  private streamTransition: Promise<void> = Promise.resolve();
  private readonly recording = new Set<string>();
  private readonly listeners = new Set<DeviceEventListener>();
  private readonly disposal = new AbortController();

  private get disposed(): boolean {
    return this.disposal.signal.aborted;
  }

  constructor(options: DeviceManagerOptions) {
    this.backend = options.backend;
    this.transport = options.transport ?? new DeviceFrameTransport();
    this.idleShutdownMs = options.idleShutdownMs ?? DEVICE_IDLE_SHUTDOWN_MS;
    this.bootLimit = options.bootLimit ?? DEVICE_SYNARA_BOOT_LIMIT;
    this.bootOwnership = options.bootOwnership ?? NULL_BOOT_OWNERSHIP;
    this.attachDeadlineMs = options.attachDeadlineMs ?? DEVICE_ATTACH_DEADLINE_MS;
    this.attachRetryMs = options.attachRetryMs ?? DEVICE_ATTACH_RETRY_MS;
    this.schedule = options.setTimeout ?? ((handler, ms) => setTimeout(handler, ms));
    this.cancel = options.clearTimeout ?? ((handle) => clearTimeout(handle));
    this.now = options.now ?? Date.now;
    this.backend.onStreamInterrupted?.((udid, reason) =>
      this.handleStreamInterrupted(udid, reason),
    );
  }

  private async recordBootOwnership(): Promise<void> {
    await this.bootOwnership.write([...this.synaraBooted]).catch(() => undefined);
  }

  async reclaimOrphanedBoots(
    isProcessAlive: (pid: number) => boolean = processIsAlive,
  ): Promise<readonly string[]> {
    const recorded = await this.bootOwnership.read().catch(() => null);
    if (recorded === null || recorded.udids.length === 0) return [];

    const devices = await this.backend.listDevices({ includeShutdown: false }).catch(() => []);
    const orphans = orphanedBootUdids(
      recorded,
      devices.map((device) => device.udid),
      isProcessAlive,
    );
    for (const udid of orphans) {
      await this.backend.shutdown(udid).catch(() => undefined);
    }
    if (!isProcessAlive(recorded.pid)) await this.bootOwnership.clear().catch(() => undefined);
    return orphans;
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.cancel(timer);
        signal?.removeEventListener("abort", abort);
        reject(signal?.reason);
      };
      const timer = this.schedule(() => {
        signal?.removeEventListener("abort", abort);
        resolve();
      }, ms);
      timer.unref?.();
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }

  onEvent(listener: DeviceEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async availability(): Promise<DeviceAvailability> {
    return await this.backend.availability();
  }

  async list(options: { readonly includeShutdown?: boolean } = {}): Promise<DeviceListResult> {
    const availability = await this.backend.availability();
    const devices = await this.discover(availability, options);
    return { devices, availability };
  }

  /** Discovery is gated only on platform: simctl lists devices before the helper exists, and requiring availability deadlocked a fresh machine. */
  private async discover(
    availability: DeviceAvailability,
    options: { readonly includeShutdown?: boolean } = {},
  ): Promise<readonly DeviceDescriptor[]> {
    if (availability.kind === "unsupported-platform") return [];
    const devices = await this.backend.listDevices(options).catch(() => []);
    return devices.map((device) => this.describe(device));
  }

  async getThreadState(threadId: string): Promise<ThreadDeviceState> {
    return await this.snapshot(threadId);
  }

  async synaraBootedDevices(): Promise<readonly DeviceDescriptor[]> {
    const listed = await this.backend.listDevices({ includeShutdown: true }).catch(() => null);
    // A failed listing says nothing about what is running; reconciling against
    // it would drop every device Synara booted.
    if (listed !== null) this.reconcileSynaraBooted(listed);
    const devices = listed ?? [];
    return devices
      .filter((device) => this.synaraBooted.has(device.udid))
      .map((device) => this.describe(device));
  }

  private reconcileSynaraBooted(devices: readonly DeviceDescriptor[]): void {
    const running = new Set(
      devices
        .filter((device) => device.state === "booted" || device.state === "booting")
        .map((device) => device.udid),
    );
    for (const udid of this.synaraBooted) {
      if (running.has(udid) || this.bootsInFlight.has(udid)) continue;
      this.synaraBooted.delete(udid);
      this.clearIdleTimer(udid);
    }
  }

  async boot(udid: string, signal?: AbortSignal): Promise<DeviceBootResult> {
    this.assertNotDisposed();
    await this.waitForIdleShutdown(udid);
    this.assertNotDisposed();
    signal?.throwIfAborted();
    const listed = await this.backend.listDevices({ includeShutdown: true }).catch(() => null);
    this.assertNotDisposed();
    signal?.throwIfAborted();
    const pendingBoot = this.bootsInFlight.get(udid);
    if (pendingBoot) return await pendingBoot;
    if (listed !== null) this.reconcileSynaraBooted(listed);
    const devices = listed ?? [];
    const known = devices.find((device) => device.udid === udid) ?? null;
    if (known?.state === "booted") {
      return { kind: "booted", device: this.describe(known) };
    }
    if (this.synaraBooted.size >= this.bootLimit) {
      return {
        kind: "boot-limit-reached",
        limit: this.bootLimit,
        synaraBooted: await this.synaraBootedDevices(),
      };
    }

    // Take the slot before the await: a boot lasts about a minute, so concurrent requests would all pass the cap check.
    this.synaraBooted.add(udid);
    const pending = this.completeBoot(udid).finally(() => this.bootsInFlight.delete(udid));
    this.bootsInFlight.set(udid, pending);
    return await pending;
  }

  private async completeBoot(udid: string): Promise<DeviceBootResult> {
    let device: DeviceDescriptor;
    try {
      device = await this.backend.boot(udid);
    } catch (cause) {
      this.synaraBooted.delete(udid);
      throw cause;
    }
    // Persisted before the caller is told the boot succeeded, so a crash in the
    // next instant still leaves a record to reclaim from.
    await this.recordBootOwnership();
    this.clearIdleTimer(udid);
    await this.publishAllThreads();
    return { kind: "booted", device: { ...device, bootSource: "synara" } };
  }

  async ensureBooted(udid: string, signal?: AbortSignal): Promise<void> {
    this.assertNotDisposed();
    signal?.throwIfAborted();
    const listed = await this.backend.listDevices({ includeShutdown: true }).catch(() => null);
    signal?.throwIfAborted();
    const device = listed?.find((candidate) => candidate.udid === udid);
    const pendingBoot = this.bootsInFlight.get(udid);
    if (!pendingBoot && device?.state !== "shutdown") return;
    const result = await (pendingBoot ?? this.boot(udid, signal));
    signal?.throwIfAborted();
    if (result.kind === "booted") return;
    const running = result.synaraBooted.map((candidate) => candidate.name).join(", ");
    throw new DeviceBackendError(
      `${device?.name ?? udid} is shut down, and Synara already runs the ${result.limit} simulators it may boot${running ? ` (${running})` : ""}. Ask the user which one to shut down, then retry.`,
    );
  }

  async shutdown(udid: string, onlyIfIdle = false): Promise<void> {
    await this.stopRecordingIfActive(udid).catch(() => undefined);
    await this.stopStream(udid, onlyIfIdle ? this.disposal.signal : undefined);
    if (onlyIfIdle && (this.disposed || this.isDeviceBusy(udid))) return;
    const attachedTokens = onlyIfIdle
      ? new Map(
          [...this.threads].map(([threadId, attachment]) => [threadId, attachment.attachToken]),
        )
      : null;
    await this.backend.shutdown(udid);
    this.synaraBooted.delete(udid);
    await this.recordBootOwnership();
    this.clearIdleTimer(udid);
    for (const [threadId, attachment] of this.threads) {
      if (attachment.attachedDeviceUdid !== udid) continue;
      if (attachedTokens !== null && attachedTokens.get(threadId) !== attachment.attachToken)
        continue;
      attachment.attachedDeviceUdid = null;
      attachment.attachPhase = null;
      // Stops a retry loop still waiting on this device's display: it is not
      // coming, and the loop would otherwise time out into a misleading error.
      attachment.attachToken += 1;
      await this.publish(threadId);
    }
    await this.publishAllThreads();
  }

  async attach(
    threadId: string,
    udid: string,
    source: "user" | "agent" = "user",
  ): Promise<ThreadDeviceState> {
    this.assertNotDisposed();
    const attachment = this.threadState(threadId);
    const previous = attachment.attachedDeviceUdid;
    // Cleared before releasing: `releaseDevice` asks whether anyone still holds
    // the device, and this thread must no longer count as a holder.
    attachment.attachedDeviceUdid = udid;
    attachment.attachmentSource = source;
    attachment.lastError = null;
    attachment.attachPhase = "connecting";
    const token = (attachment.attachToken += 1);
    if (previous !== null && previous !== udid) await this.releaseDevice(previous, "switched");
    this.clearIdleTimer(udid);
    await this.waitForIdleShutdown(udid);
    this.assertNotDisposed();
    if (attachment.attachToken !== token) return await this.snapshot(threadId);

    if (this.activeStreamUdid === udid || this.desiredStreamUdid === udid) {
      attachment.attachPhase = null;
      return await this.publish(threadId);
    }

    const state = await this.publish(threadId);
    void this.bringStreamUp(threadId, udid, token);
    return state;
  }

  private async bringStreamUp(threadId: string, udid: string, token: number): Promise<void> {
    const deadline = this.now() + this.attachDeadlineMs;
    let sawTransientFailure = false;

    while (!this.disposed) {
      const attachment = this.threads.get(threadId);
      if (!attachment || attachment.attachToken !== token) return;

      if (
        (attachment.attachmentSource === "agent" &&
          this.transport.deviceSubscriberCount(udid) === 0) ||
        this.wouldStealStream(udid)
      ) {
        if (attachment.attachPhase !== null) {
          attachment.attachPhase = null;
          await this.publish(threadId);
        }
        return;
      }

      try {
        const started = await this.startStream(udid);
        if (!started) return;
        if (attachment.attachPhase === null && attachment.lastError === null) return;
        attachment.attachPhase = null;
        attachment.lastError = null;
        await this.publish(threadId);
        return;
      } catch (error) {
        if (!isTransientAttachFailure(error)) {
          attachment.attachPhase = null;
          attachment.lastError = errorMessage(error);
          await this.publish(threadId);
          return;
        }
        const phase: DeviceAttachPhase = /is not booted/iu.test(errorMessage(error))
          ? "booting"
          : "waiting-for-display";
        if (attachment.attachPhase !== phase) {
          attachment.attachPhase = phase;
          await this.publish(threadId);
        }
        sawTransientFailure = true;
      }

      if (this.now() >= deadline) break;
      await this.delay(this.attachRetryMs);
    }

    const attachment = this.threads.get(threadId);
    if (!attachment || attachment.attachToken !== token) return;
    attachment.attachPhase = null;
    if (sawTransientFailure && !this.disposed) attachment.lastError = DISPLAY_TIMEOUT_MESSAGE;
    await this.publish(threadId);
  }

  async ensureThreadAttached(threadId: string, udid: string): Promise<void> {
    const attached = this.threadState(threadId).attachedDeviceUdid;
    if (attached === udid) return;
    if (attached !== null) return;
    await this.attach(threadId, udid, "agent");
    this.updateIdleTimer(udid);
  }

  async detach(threadId: string): Promise<ThreadDeviceState> {
    const attachment = this.threadState(threadId);
    const udid = attachment.attachedDeviceUdid;
    attachment.attachedDeviceUdid = null;
    attachment.attachPhase = null;
    attachment.attachToken += 1;
    if (udid !== null) await this.releaseDevice(udid);
    return await this.publish(threadId);
  }

  async handleThreadRemoved(threadId: string): Promise<void> {
    if (!this.threads.has(threadId)) return;
    await this.detach(threadId);
    const devices = new Set<string>();
    for (const used of this.threads.get(threadId)!.agentDevicesByTurn.values())
      for (const udid of used) devices.add(udid);
    this.threads.delete(threadId);
    for (const device of devices) this.updateIdleTimer(device);
  }

  subscribeFrames(udid: string, sink: DeviceFrameSink): () => void {
    if (this.disposed) return () => {};
    const unsubscribe = this.transport.subscribe(udid, sink);
    this.clearIdleTimer(udid);
    void (async () => {
      await this.waitForIdleShutdown(udid);
      if (this.disposed || this.transport.deviceSubscriberCount(udid) === 0) return;
      const waiting = [...this.threads].find(
        ([, attachment]) =>
          attachment.attachedDeviceUdid === udid && this.activeStreamUdid !== udid,
      );
      if (waiting) {
        const [threadId, attachment] = waiting;
        void this.bringStreamUp(threadId, udid, attachment.attachToken);
      } else {
        void this.startStream(udid).catch(() => undefined);
      }
    })().catch(() => undefined);
    return () => {
      unsubscribe();
      this.updateIdleTimer(udid);
      if (this.transport.deviceSubscriberCount(udid) === 0) {
        void this.stopStream(udid).catch(() => undefined);
      }
    };
  }

  async tap(udid: string, x: number, y: number, options: DeviceTapOptions = {}): Promise<void> {
    await this.withDeviceAction(udid, () => this.backend.tap(udid, x, y, options));
  }

  async touch(
    udid: string,
    input: { readonly phase: DeviceTouchPhase; readonly x: number; readonly y: number },
    options?: DeviceInputOptions,
  ): Promise<void> {
    if (!this.backend.touch) throw new DeviceBackendError("Live simulator input is unavailable.");
    await this.withDeviceAction(udid, () =>
      this.backend.touch!(udid, input.phase, input.x, input.y, options),
    );
  }

  async tapElement(
    udid: string,
    target: DeviceUiTarget,
    options: {
      readonly maxScrolls?: number | undefined;
      readonly holdMs?: number;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<DeviceUiTargetMatch> {
    options.signal?.throwIfAborted();
    const match = await this.scrollToElement(udid, target, options);
    options.signal?.throwIfAborted();
    await this.tap(udid, match.point.x, match.point.y, options);
    return match;
  }

  async scrollToElement(
    udid: string,
    target: DeviceUiTarget,
    options: { readonly maxScrolls?: number | undefined; readonly signal?: AbortSignal } = {},
  ): Promise<DeviceUiTargetMatch> {
    const maxScrolls = options.maxScrolls ?? DEVICE_DEFAULT_MAX_SCROLLS;
    let tree = await this.describeUi(udid);
    let match = this.locate(tree.root, target);
    let previousPosition: string | null = null;

    for (let scrolls = 0; scrolls < maxScrolls; scrolls += 1) {
      options.signal?.throwIfAborted();
      const step =
        match === null ? this.pageDownStep(tree.root) : planScrollStep(match.node, tree.root);
      if (step === null) return match as DeviceUiTargetMatch;

      const positionBefore = match === null ? null : match.node.frame.y;
      await this.swipe(udid, step, options);
      tree = await this.describeUi(udid);
      match = this.locate(tree.root, target);

      if (
        match !== null &&
        match.onScreen &&
        match.node.frame.y === positionBefore &&
        this.isFixedChrome(tree.root, match.node)
      ) {
        return match;
      }

      // A list at its end keeps rendering the same; compare visible labels too, since an absent target has no position.
      const position = match === null ? this.treeFingerprint(tree.root) : `y:${match.node.frame.y}`;
      if (previousPosition !== null && position === previousPosition) {
        throw new DeviceUiTargetError(
          match === null
            ? `No element ${targetPhrase(target)} appeared after scrolling to the end of the screen.`
            : `Scrolling stopped moving ${describeTarget(target)} after ${scrolls + 1} ` +
                `swipe${scrolls === 0 ? "" : "s"}; the list appears to be at its end and the element is still out of reach.`,
          match === null ? visibleLabels(tree.root) : [],
          match === null,
        );
      }
      previousPosition = position;
    }

    if (match !== null && planScrollStep(match.node, tree.root) === null) return match;
    throw new DeviceUiTargetError(
      `Could not bring ${describeTarget(target)} into view within ${maxScrolls} swipes. ` +
        `Raise maxSwipes, or scroll manually with device_swipe if it sits in a nested scroll area.`,
      match === null ? visibleLabels(tree.root) : [],
      match === null,
    );
  }

  private locate(root: DeviceUiNode, target: DeviceUiTarget): DeviceUiTargetMatch | null {
    try {
      return findTarget(root, target);
    } catch (error) {
      if (error instanceof DeviceUiTargetError && error.notFound) return null;
      throw error;
    }
  }

  private pageDownStep(root: DeviceUiNode): DeviceSwipeGesture {
    const midX = root.frame.x + root.frame.width / 2;
    const centre = root.frame.y + root.frame.height / 2;
    const distance = root.frame.height * 0.6;
    return {
      fromX: midX,
      fromY: centre + distance / 2,
      toX: midX,
      toY: centre - distance / 2,
      durationMs: SCROLL_SWIPE_DURATION_MS,
    };
  }

  private treeFingerprint(root: DeviceUiNode): string {
    return visibleLabels(root).join("|");
  }

  async swipe(
    udid: string,
    gesture: DeviceSwipeGesture,
    options?: DeviceInputOptions,
  ): Promise<void> {
    await this.withDeviceAction(udid, () => this.backend.swipe(udid, gesture, options));
  }

  private isFixedChrome(root: DeviceUiNode, target: DeviceUiNode, chrome = false): boolean {
    const ownsChrome =
      chrome ||
      /^(?:AX)?(?:NavigationBar|TabBar)$/iu.test(root.role) ||
      /^(?:AX)?(?:NavigationBar|TabBar)$/iu.test(root.subrole ?? "");
    if (root === target) return ownsChrome;
    return root.children.some((child) => this.isFixedChrome(child, target, ownsChrome));
  }

  async typeText(udid: string, text: string): Promise<DeviceTypeTextOutcome> {
    return await this.withDeviceAction(udid, () => this.backend.typeText(udid, text));
  }

  /** The guest maps each key through its own hardware layout (an Italian simulator turns "-" into "'") and only ASCII has keys. */
  async enterText(
    udid: string,
    text: string,
    options: {
      readonly method?: DeviceTextMethod;
      readonly clear?: boolean;
      readonly submit?: boolean;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<DeviceTextEntryOutcome> {
    options.signal?.throwIfAborted();
    const body = text.replace(/\n+$/u, "");
    const submit = options.submit === true || body.length !== text.length;
    const printableAscii = /^[\x20-\x7e\t\n]*$/u.test(body);
    let method: "keys" | "value";
    if (options.method === "keys") {
      if (!printableAscii) {
        throw new DeviceBackendError(
          'method "keys" types printable ASCII only; use method "value" (or "auto") for this text.',
        );
      }
      method = "keys";
    } else if (options.method === "value") {
      method = "value";
    } else {
      method =
        printableAscii &&
        (await this.withDeviceAction(udid, () => this.backend.usesUsKeyboardLayout(udid)).catch(
          () => false,
        ))
          ? "keys"
          : "value";
    }

    if (method === "value" && body.length > 0) {
      const tree = await this.describeUi(udid);
      const focused = findFocusedNode(tree.root);
      if (focused === null) {
        throw new DeviceUiTargetError(
          "No element has keyboard focus, so there is nowhere to put the text. Tap the field first, then retry.",
        );
      }
      if (isSecureField(focused) && options.clear !== true) {
        throw new DeviceBackendError(
          "Secure fields cannot be appended to through accessibility; pass clear: true to replace the whole value.",
        );
      } else {
        const current = options.clear === true ? "" : (effectiveValue(focused) ?? "");
        options.signal?.throwIfAborted();
        await this.withDeviceAction(udid, () =>
          this.backend.setFocusedValue(udid, `${current}${body}`, options),
        );
      }
    }
    if (method === "keys") {
      options.signal?.throwIfAborted();
      if (options.clear === true) await this.clearFocusedField(udid, options.signal);
      if (body.length > 0) {
        const outcome = await this.withDeviceAction(udid, () =>
          this.backend.typeText(udid, body, options),
        );
        if (outcome.skipped > 0) {
          throw new DeviceBackendError(
            `${outcome.skipped} character(s) have no key and were not typed; retry with method "value".`,
          );
        }
      }
    } else if (body.length === 0 && options.clear === true) {
      await this.withDeviceAction(udid, () => this.backend.setFocusedValue(udid, "", options));
    }
    options.signal?.throwIfAborted();
    if (submit) await this.pressKey(udid, HID_USAGE.returnKey, [], options.signal);
    return { method, submitted: submit };
  }

  private async clearFocusedField(udid: string, signal?: AbortSignal): Promise<void> {
    await this.pressKey(udid, HID_USAGE.a, ["command"], signal);
    await this.pressKey(udid, HID_USAGE.deleteKey, [], signal);
  }

  private async pressKey(
    udid: string,
    keyCode: number,
    modifiers: DeviceKeyEvent["modifiers"],
    signal?: AbortSignal,
  ): Promise<void> {
    await this.withDeviceAction(udid, () =>
      this.backend.keyEvent(
        udid,
        { keyCode, modifiers, direction: "down" },
        signal ? { signal } : undefined,
      ),
    );
    // Once a key-down is delivered, its release must still reach the device.
    await this.withDeviceAction(udid, () =>
      this.backend.keyEvent(udid, { keyCode, modifiers, direction: "up" }),
    );
  }

  /** Reads failing mid-transition count as change, not error: a launch or dismissal briefly makes the tree unreadable. */
  async waitForSettle(
    udid: string,
    options: {
      readonly quietMs?: number;
      readonly timeoutMs?: number;
      readonly signal?: AbortSignal;
      readonly seed?: { readonly root: DeviceUiNode; readonly fingerprint: string };
    } = {},
  ): Promise<DeviceSettleOutcome> {
    const quietMs = options.quietMs ?? DEVICE_SETTLE_DEFAULTS.quietMs;
    const timeoutMs = options.timeoutMs ?? DEVICE_SETTLE_DEFAULTS.timeoutMs;
    const started = this.now();
    let root: DeviceUiNode | null = options.seed?.root ?? null;
    let fingerprint: string | null = options.seed?.fingerprint ?? null;
    if (options.seed === undefined) {
      await this.delay(Math.min(DEVICE_SETTLE_DEFAULTS.startDelayMs, timeoutMs), options.signal);
    } else {
      await this.delay(DEVICE_SETTLE_DEFAULTS.pollMs, options.signal);
    }
    let stableSince = this.now();
    while (true) {
      options.signal?.throwIfAborted();
      const read = await this.describeUi(udid).catch(() => null);
      const next = read === null ? null : uiFingerprint(read.root);
      if (read !== null) root = read.root;
      if (next === null || next !== fingerprint) {
        fingerprint = next;
        stableSince = this.now();
      } else if (this.now() - stableSince >= quietMs) {
        return { settled: true, waitedMs: this.now() - started, root };
      }
      if (this.now() - started >= timeoutMs) {
        return { settled: false, waitedMs: this.now() - started, root };
      }
      await this.delay(DEVICE_SETTLE_DEFAULTS.pollMs, options.signal);
    }
  }

  async observe(
    udid: string,
    action: () => Promise<void>,
    options: {
      readonly quietMs?: number;
      readonly timeoutMs?: number;
      /** A launch reports success before its app is frontmost, so the old or blank screen holding still would read as settled. */
      readonly awaitApp?: "different" | "any";
      readonly awaitChange?: boolean;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<DeviceObservation> {
    const beforeTree = await this.describeUi(udid).catch(() => null);
    const before = beforeTree === null ? null : uiFingerprint(beforeTree.root);
    options.signal?.throwIfAborted();
    await action();
    options.signal?.throwIfAborted();
    const acted = this.now();
    if (options.awaitApp !== undefined) {
      const transitioned = await this.waitForApp(
        udid,
        beforeTree?.root.label,
        before,
        options.awaitApp,
        options.signal,
      );
      if (!transitioned) {
        return {
          settled: false,
          waitedMs: this.now() - acted,
          root: (await this.describeUi(udid).catch(() => null))?.root ?? null,
          changed: null,
        };
      }
    } else if (before !== null) {
      const change = await this.waitForChange(
        udid,
        before,
        options.signal,
        options.awaitChange ? options.timeoutMs : undefined,
      );
      if (change.changed === null) {
        if (options.awaitChange) {
          return {
            settled: false,
            waitedMs: this.now() - acted,
            root: change.lastRoot ?? (await this.describeUi(udid).catch(() => null))?.root ?? null,
            changed: false,
          };
        }
        if (
          change.lastRoot !== null &&
          (options.quietMs ?? DEVICE_SETTLE_DEFAULTS.quietMs) <=
            DEVICE_SETTLE_DEFAULTS.changeGraceMs
        ) {
          return {
            settled: true,
            waitedMs: this.now() - acted,
            root: change.lastRoot,
            changed: false,
          };
        }
      } else {
        const settled = await this.waitForSettle(udid, { ...options, seed: change.changed });
        const after = settled.root === null ? null : uiFingerprint(settled.root);
        return {
          ...settled,
          waitedMs: this.now() - acted,
          changed: after === null ? null : before !== after,
        };
      }
    }
    const settled = await this.waitForSettle(udid, options);
    const after = settled.root === null ? null : uiFingerprint(settled.root);
    return {
      ...settled,
      waitedMs: this.now() - acted,
      changed: before === null || after === null ? null : before !== after,
    };
  }

  private async waitForChange(
    udid: string,
    baseline: string,
    signal?: AbortSignal,
    timeoutMs: number = DEVICE_SETTLE_DEFAULTS.changeGraceMs,
  ): Promise<{
    readonly changed: { readonly root: DeviceUiNode; readonly fingerprint: string } | null;
    readonly lastRoot: DeviceUiNode | null;
  }> {
    const started = this.now();
    let lastRoot: DeviceUiNode | null = null;
    let allMatched = true;
    while (this.now() - started < timeoutMs) {
      signal?.throwIfAborted();
      const tree = await this.describeUi(udid).catch(() => null);
      if (tree === null) {
        allMatched = false;
      } else {
        const fingerprint = uiFingerprint(tree.root);
        if (fingerprint !== baseline)
          return { changed: { root: tree.root, fingerprint }, lastRoot };
        lastRoot = tree.root;
      }
      await this.delay(DEVICE_SETTLE_DEFAULTS.pollMs, signal);
    }
    return { changed: null, lastRoot: allMatched ? lastRoot : null };
  }

  private async waitForApp(
    udid: string,
    previous: string | null | undefined,
    baseline: string | null,
    mode: "different" | "any",
    signal?: AbortSignal,
  ): Promise<boolean> {
    const started = this.now();
    let transitioned = baseline === null;
    while (this.now() - started < APP_CHANGE_TIMEOUT_MS) {
      signal?.throwIfAborted();
      const tree = await this.describeUi(udid).catch(() => null);
      const label = tree?.root.label?.trim();
      if (tree === null || !label || (baseline !== null && uiFingerprint(tree.root) !== baseline))
        transitioned = true;
      if (label && (mode === "different" ? label !== previous?.trim() : transitioned)) return true;
      await this.delay(DEVICE_SETTLE_DEFAULTS.pollMs, signal);
    }
    return false;
  }

  async waitFor(
    udid: string,
    target: DeviceUiTarget,
    options: { readonly gone?: boolean; readonly timeoutMs: number; readonly signal?: AbortSignal },
  ): Promise<DeviceWaitOutcome> {
    const started = this.now();
    const timeoutMs = Math.min(options.timeoutMs, DEVICE_WAIT_MAX_MS);
    let root: DeviceUiNode | null = null;
    while (true) {
      options.signal?.throwIfAborted();
      const read = await this.describeUi(udid).catch(() => null);
      if (read !== null) {
        root = read.root;
        let match: DeviceUiTargetMatch | null = null;
        let ambiguous = false;
        try {
          const found = findTarget(read.root, target);
          match = found.onScreen ? found : null;
        } catch (error) {
          if (!(error instanceof DeviceUiTargetError)) throw error;
          ambiguous = !error.notFound;
        }
        const present = match !== null || ambiguous;
        if (options.gone === true ? !present : present) {
          return {
            status: ambiguous && options.gone !== true ? "ambiguous" : "ready",
            waitedMs: this.now() - started,
            root,
            match,
          };
        }
      }
      if (this.now() - started >= timeoutMs) {
        return { status: "timeout", waitedMs: this.now() - started, root, match: null };
      }
      await this.delay(200, options.signal);
    }
  }

  async keyEvent(udid: string, event: DeviceKeyEvent): Promise<void> {
    await this.withDeviceAction(udid, () => this.backend.keyEvent(udid, event));
  }

  async pressButton(
    udid: string,
    button: DeviceHardwareButton,
    options?: DeviceInputOptions,
  ): Promise<void> {
    await this.withDeviceAction(udid, () => this.backend.pressButton(udid, button, options));
  }

  async install(
    udid: string,
    appPath: string,
    signal?: AbortSignal,
  ): Promise<DeviceInstallAppResult> {
    return await this.withDeviceAction(udid, () => {
      signal?.throwIfAborted();
      return this.backend.install(udid, appPath);
    });
  }

  async launch(
    udid: string,
    bundleId: string,
    launchArguments?: readonly string[],
    options?: DeviceLaunchOptions,
  ): Promise<DeviceLaunchAppResult> {
    return await this.withDeviceAction(udid, () =>
      this.backend.launch(udid, bundleId, launchArguments, options),
    );
  }

  async configure(udid: string, configuration: DeviceConfiguration): Promise<void> {
    await this.withDeviceAction(udid, () => this.backend.configure(udid, configuration));
  }

  async readLogs(udid: string, query: DeviceLogQuery): Promise<DeviceLogResult> {
    return await this.withDeviceAction(udid, () => this.backend.readLogs(udid, query));
  }

  async openUrl(udid: string, url: string): Promise<void> {
    await this.withDeviceAction(udid, () => this.backend.openUrl(udid, url));
  }

  async screenshot(
    udid: string,
    options: {
      readonly save?: boolean;
      readonly maxInlineBytes?: number;
      readonly resolution?: "pixels" | "points";
      readonly proof?: boolean;
    } = {},
  ): Promise<DeviceScreenshotCapture> {
    return await this.withDeviceAction(udid, () => this.backend.screenshot(udid, options));
  }

  async startRecording(udid: string): Promise<DeviceStartRecordingResult> {
    this.assertNotDisposed();
    const alreadyTracked = this.recording.has(udid);
    this.recording.add(udid);
    this.clearIdleTimer(udid);
    try {
      return await this.withDeviceAction(udid, () => this.backend.startRecording(udid));
    } catch (error) {
      if (!alreadyTracked) this.recording.delete(udid);
      this.updateIdleTimer(udid);
      throw error;
    }
  }

  async stopRecording(udid: string): Promise<DeviceStopRecordingResult> {
    const result = await this.backend.stopRecording(udid);
    this.recording.delete(udid);
    this.updateIdleTimer(udid);
    return result;
  }

  async describeUi(udid: string): Promise<DeviceDescribeUiResult> {
    return await this.withDeviceAction(udid, () => this.backend.describeUi(udid));
  }

  frameGeometry(udid: string): DeviceGeometry | null {
    return this.backend.geometry(udid);
  }

  async pointSize(
    udid: string,
  ): Promise<{ readonly width: number; readonly height: number } | null> {
    const geometry = this.backend.geometry(udid);
    if (geometry) return { width: geometry.pointWidth, height: geometry.pointHeight };
    const tree = await this.describeUi(udid).catch(() => null);
    if (tree === null || tree.root.frame.width <= 0 || tree.root.frame.height <= 0) return null;
    return { width: tree.root.frame.width, height: tree.root.frame.height };
  }

  async withAgentActivity<A>(
    threadId: string,
    action: () => Promise<A>,
    deviceUse?: { readonly udid: string; readonly turnId: string | null },
  ): Promise<A> {
    this.assertNotDisposed();
    const attachment = this.threadState(threadId);
    const udid = deviceUse?.udid;
    if (udid !== undefined) {
      this.clearIdleTimer(udid);
      this.activeDeviceActions.set(udid, (this.activeDeviceActions.get(udid) ?? 0) + 1);
      const turnId = deviceUse?.turnId ?? null;
      if (turnId !== null && !attachment.endedAgentTurns.has(turnId)) {
        const devices = attachment.agentDevicesByTurn.get(turnId) ?? new Set<string>();
        devices.add(udid);
        attachment.agentDevicesByTurn.set(turnId, devices);
      }
    }
    const becameActive = attachment.agentActiveCount === 0;
    attachment.agentActiveCount += 1;
    try {
      if (udid !== undefined) await this.waitForIdleShutdown(udid);
      // Capture the 0→1 edge before the wait: overlapping calls may already be counted.
      if (becameActive && !this.disposed && this.threads.get(threadId) === attachment)
        await this.publish(threadId, { reuseDiscovery: true });
      this.assertNotDisposed();
      return await action();
    } finally {
      attachment.agentActiveCount = Math.max(0, attachment.agentActiveCount - 1);
      if (udid !== undefined) {
        const remaining = (this.activeDeviceActions.get(udid) ?? 1) - 1;
        if (remaining === 0) this.activeDeviceActions.delete(udid);
        else this.activeDeviceActions.set(udid, remaining);
        this.updateIdleTimer(udid);
      }
      if (
        !this.disposed &&
        this.threads.get(threadId) === attachment &&
        attachment.agentActiveCount === 0
      )
        await this.publish(threadId, { reuseDiscovery: true });
    }
  }

  endAgentTurn(threadId: string, turnId?: string): void {
    const attachment = this.threads.get(threadId);
    if (!attachment || this.disposed) return;
    if (turnId === undefined && attachment.agentDevicesByTurn.size > 1) return;
    const devices = new Set<string>();
    for (const [heldTurn, used] of attachment.agentDevicesByTurn) {
      if (turnId !== undefined && heldTurn !== turnId) continue;
      for (const udid of used) devices.add(udid);
      attachment.agentDevicesByTurn.delete(heldTurn);
      attachment.endedAgentTurns.add(heldTurn);
    }
    if (turnId !== undefined) attachment.endedAgentTurns.add(turnId);
    while (attachment.endedAgentTurns.size > 64)
      attachment.endedAgentTurns.delete(attachment.endedAgentTurns.values().next().value!);
    for (const udid of devices) this.updateIdleTimer(udid);
  }

  requestOpenPane(threadId: string, udid: string, reason: DeviceOpenPaneReason): void {
    this.threadState(threadId).paneSurfacedUdid = udid;
    this.emit({
      type: "device.open-pane-requested",
      threadId: ThreadId.makeUnsafe(threadId),
      udid,
      reason,
    });
  }

  async surfaceDeviceForAgent(
    threadId: string,
    udid: string,
    reason: DeviceOpenPaneReason,
  ): Promise<void> {
    if (this.threadState(threadId).paneSurfacedUdid === udid) return;
    await this.ensureThreadAttached(threadId, udid).catch(() => undefined);
    this.requestOpenPane(threadId, udid, reason);
  }

  async recordThreadError(threadId: string, message: string): Promise<void> {
    this.threadState(threadId).lastError = message;
    await this.publish(threadId, { reuseDiscovery: true });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposal.abort();
    const active = this.activeStreamUdid;
    const desired = this.desiredStreamUdid;
    this.activeStreamUdid = null;
    this.desiredStreamUdid = null;
    if (active !== null) this.transport.resetDevice(active);
    if (desired !== null && desired !== active) this.transport.resetDevice(desired);
    for (const [, timer] of this.idleTimers) this.cancel(timer);
    this.idleTimers.clear();
    await Promise.allSettled(this.idleShutdowns.values());
    const recording = Array.from(this.recording);
    const booted = Array.from(this.synaraBooted);
    // Terminal backend cleanup closes the streams; a normal stream stop can queue behind the helper work that disposal must interrupt.
    for (const udid of recording) await this.stopRecordingIfActive(udid).catch(() => undefined);
    for (const udid of booted) {
      await this.backend.shutdown(udid).catch(() => undefined);
      this.synaraBooted.delete(udid);
    }
    await this.bootOwnership.clear().catch(() => undefined);
    this.listeners.clear();
    await this.backend.dispose().catch(() => undefined);
  }

  private threadState(threadId: string): ThreadAttachment {
    let attachment = this.threads.get(threadId);
    if (!attachment) {
      attachment = {
        version: 0,
        attachedDeviceUdid: null,
        agentActiveCount: 0,
        attachmentSource: "user",
        agentDevicesByTurn: new Map(),
        endedAgentTurns: new Set(),
        lastError: null,
        attachPhase: null,
        attachToken: 0,
        paneSurfacedUdid: null,
      };
      this.threads.set(threadId, attachment);
    }
    return attachment;
  }

  private describe(device: DeviceDescriptor): DeviceDescriptor {
    const bootSource = this.synaraBooted.has(device.udid) ? "synara" : device.bootSource;
    const geometry = this.backend.geometry(device.udid) ?? device.geometry;
    if (bootSource === device.bootSource && geometry === device.geometry) return device;
    return { ...device, bootSource, ...(geometry ? { geometry } : {}) };
  }

  private isAttachedAnywhere(udid: string): boolean {
    for (const [, attachment] of this.threads) {
      if (attachment.attachedDeviceUdid === udid) return true;
    }
    return false;
  }

  private isDeviceBusy(udid: string): boolean {
    if (
      this.bootsInFlight.has(udid) ||
      this.recording.has(udid) ||
      this.activeDeviceActions.has(udid) ||
      this.transport.deviceSubscriberCount(udid) > 0
    )
      return true;
    for (const attachment of this.threads.values()) {
      if (attachment.attachedDeviceUdid === udid && attachment.attachmentSource === "user")
        return true;
      for (const devices of attachment.agentDevicesByTurn.values())
        if (devices.has(udid)) return true;
    }
    return false;
  }

  private updateIdleTimer(udid: string): void {
    if (this.disposed || !this.synaraBooted.has(udid)) return;
    if (this.isDeviceBusy(udid)) {
      this.clearIdleTimer(udid);
      return;
    }
    if (this.idleTimers.has(udid)) return;
    const timer = this.schedule(() => {
      if (this.idleTimers.get(udid) !== timer) return;
      this.idleTimers.delete(udid);
      void this.beginIdleShutdown(udid);
    }, this.idleShutdownMs);
    timer.unref?.();
    this.idleTimers.set(udid, timer);
  }

  private wouldStealStream(udid: string): boolean {
    const active = this.activeStreamUdid;
    return (
      active !== null &&
      active !== udid &&
      this.transport.deviceSubscriberCount(udid) === 0 &&
      this.transport.deviceSubscriberCount(active) > 0
    );
  }

  private handleStreamInterrupted(udid: string, reason: string): void {
    const recovery = this.streamTransition.then(async () => {
      if (this.disposed || this.activeStreamUdid !== udid) return;
      this.activeStreamUdid = null;
      this.transport.resetDevice(udid);
      const needed =
        this.desiredStreamUdid === udid && this.transport.deviceSubscriberCount(udid) > 0;
      if (!needed) {
        if (this.desiredStreamUdid === udid) this.desiredStreamUdid = null;
        return;
      }
      this.desiredStreamUdid = udid;
      try {
        await this.reconcileStream();
      } catch (error) {
        const message = `The simulator helper stopped (${reason}) and could not be restarted: ${errorMessage(error)}`;
        for (const [threadId, attachment] of this.threads) {
          if (attachment.attachedDeviceUdid !== udid) continue;
          attachment.attachPhase = null;
          attachment.lastError = message;
          await this.publish(threadId);
        }
      }
    });
    this.streamTransition = recovery.catch(() => undefined);
  }

  private async startStream(udid: string): Promise<boolean> {
    if (this.disposed) return false;
    this.desiredStreamUdid = udid;
    await this.queueStreamReconciliation();
    return this.activeStreamUdid === udid;
  }

  private async clearStreamStartupState(udid: string): Promise<void> {
    const cleared: string[] = [];
    for (const [threadId, attachment] of this.threads) {
      if (
        attachment.attachedDeviceUdid !== udid ||
        (attachment.lastError === null && attachment.attachPhase === null)
      ) {
        continue;
      }
      attachment.lastError = null;
      attachment.attachPhase = null;
      cleared.push(threadId);
    }
    for (const threadId of cleared) await this.publish(threadId);
  }

  async requestKeyframe(udid: string): Promise<void> {
    if (this.activeStreamUdid !== udid || this.disposed) return;
    if (this.backend.requestKeyframe) {
      this.transport.resetDevice(udid);
      try {
        await this.backend.requestKeyframe(udid);
        return;
      } catch {}
    }
    this.desiredStreamUdid = null;
    await this.queueStreamReconciliation();
    if (
      this.disposed ||
      this.desiredStreamUdid !== null ||
      this.transport.deviceSubscriberCount(udid) === 0
    ) {
      return;
    }
    await this.startStream(udid);
  }

  private async stopStream(udid: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    if (this.desiredStreamUdid === udid) {
      this.desiredStreamUdid = null;
    } else if (this.desiredStreamUdid !== null || this.activeStreamUdid !== udid) {
      return;
    }
    const transition = this.queueStreamReconciliation();
    if (!signal) return await transition;

    // Quit owns terminal cleanup; an idle poweroff must release its wait on the normal stream transition so quit can reach it.
    const interrupted = Promise.withResolvers<void>();
    const onAbort = () => interrupted.resolve();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await Promise.race([transition, interrupted.promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private queueStreamReconciliation(): Promise<void> {
    const transition = this.streamTransition.then(() => this.reconcileStream());
    this.streamTransition = transition.catch(() => undefined);
    return transition;
  }

  private async reconcileStream(): Promise<void> {
    while (!this.disposed) {
      const desired = this.desiredStreamUdid;
      if (this.activeStreamUdid === desired) return;
      if (this.activeStreamUdid !== null) {
        const active = this.activeStreamUdid;
        this.activeStreamUdid = null;
        this.transport.resetDevice(active);
        await this.backend.detachStream(active);
        continue;
      }
      if (desired === null) return;

      try {
        await this.backend.attachStream(desired, (frame) => {
          if (this.desiredStreamUdid === desired || this.activeStreamUdid === desired) {
            this.transport.publish(desired, frame);
          }
        });
      } catch (error) {
        if (!this.disposed && this.desiredStreamUdid === desired) {
          this.desiredStreamUdid = null;
          throw error;
        }
        continue;
      }

      if (this.disposed) return;
      if (this.desiredStreamUdid !== desired) {
        this.transport.resetDevice(desired);
        await this.backend.detachStream(desired);
        continue;
      }
      this.activeStreamUdid = desired;
      await this.clearStreamStartupState(desired);
    }
  }

  private async releaseDevice(
    udid: string,
    reason: "detached" | "switched" = "detached",
  ): Promise<void> {
    await this.stopRecordingIfActive(udid).catch(() => undefined);
    if (this.isAttachedAnywhere(udid) || this.isDeviceBusy(udid)) return;
    if (this.transport.deviceSubscriberCount(udid) === 0) {
      await this.stopStream(udid).catch(() => undefined);
    }
    if (!this.synaraBooted.has(udid)) return;
    if (reason === "switched") {
      this.clearIdleTimer(udid);
      await this.beginIdleShutdown(udid);
      return;
    }
    this.updateIdleTimer(udid);
  }

  private async stopRecordingIfActive(udid: string): Promise<void> {
    if (!this.recording.has(udid)) return;
    await this.stopRecording(udid);
  }

  private beginIdleShutdown(udid: string): Promise<void> {
    const inFlight = this.idleShutdowns.get(udid);
    if (inFlight) return inFlight;
    const shutdown = this.shutdownIfStillIdle(udid).finally(() => {
      if (this.idleShutdowns.get(udid) === shutdown) this.idleShutdowns.delete(udid);
    });
    this.idleShutdowns.set(udid, shutdown);
    return shutdown;
  }

  private async shutdownIfStillIdle(udid: string): Promise<void> {
    if (this.disposed) return;
    if (this.isDeviceBusy(udid) || !this.synaraBooted.has(udid)) return;
    await this.shutdown(udid, true).catch(() => undefined);
  }

  private async withDeviceAction<A>(udid: string, action: () => Promise<A>): Promise<A> {
    this.assertNotDisposed();
    this.clearIdleTimer(udid);
    this.activeDeviceActions.set(udid, (this.activeDeviceActions.get(udid) ?? 0) + 1);
    try {
      await this.waitForIdleShutdown(udid);
      this.assertNotDisposed();
      return await action();
    } finally {
      const remaining = (this.activeDeviceActions.get(udid) ?? 1) - 1;
      if (remaining === 0) this.activeDeviceActions.delete(udid);
      else this.activeDeviceActions.set(udid, remaining);
      this.updateIdleTimer(udid);
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new DeviceBackendError("Device manager is disposed.");
  }

  /** An idle poweroff already sent to simctl cannot be cancelled; renew its owned boot first. */
  private async waitForIdleShutdown(udid: string): Promise<void> {
    const shutdown = this.idleShutdowns.get(udid);
    if (!shutdown) return;
    await shutdown;
    this.assertNotDisposed();
    const resuming = this.idleShutdowns.get(udid);
    if (resuming !== undefined && resuming !== shutdown) {
      await resuming;
      this.assertNotDisposed();
      return;
    }
    if (!this.synaraBooted.has(udid) && this.isDeviceBusy(udid)) {
      const restoration = this.boot(udid)
        .then((result) => {
          if (result.kind !== "booted")
            throw new DeviceBackendError(
              "The simulator boot limit was reached while resuming device use.",
            );
        })
        .finally(() => {
          if (this.idleShutdowns.get(udid) === restoration) this.idleShutdowns.delete(udid);
        });
      this.idleShutdowns.set(udid, restoration);
      await restoration;
      this.assertNotDisposed();
    }
  }

  private clearIdleTimer(udid: string): void {
    const timer = this.idleTimers.get(udid);
    if (!timer) return;
    this.cancel(timer);
    this.idleTimers.delete(udid);
  }

  /** Reusing discovery avoids about a dozen process spawns per agent tool call; only for publishes that leave the device list unchanged. */
  private async snapshot(
    threadId: string,
    options: { readonly reuseDiscovery?: boolean } = {},
  ): Promise<ThreadDeviceState> {
    const attachment = this.threadState(threadId);
    let discovery = options.reuseDiscovery ? this.lastDiscovery : null;
    if (discovery === null) {
      const availability = await this.backend.availability();
      const devices = await this.discover(availability, { includeShutdown: true });
      discovery = { availability, devices };
      this.lastDiscovery = discovery;
    }
    const { availability, devices } = discovery;
    return {
      threadId: threadId as ThreadDeviceState["threadId"],
      version: attachment.version,
      attachedDeviceUdid: attachment.attachedDeviceUdid as ThreadDeviceState["attachedDeviceUdid"],
      devices: fitDeviceList(devices, attachment.attachedDeviceUdid),
      agentActive: attachment.agentActiveCount > 0,
      availability,
      lastError: attachment.lastError === null ? null : fitDeviceMessage(attachment.lastError),
      attachPhase: attachment.attachPhase,
    };
  }

  private async publish(
    threadId: string,
    options: { readonly reuseDiscovery?: boolean } = {},
  ): Promise<ThreadDeviceState> {
    const attachment = this.threadState(threadId);
    attachment.version += 1;
    const state = await this.snapshot(threadId, options);
    this.emit({ type: "device.thread-state", state });
    return state;
  }

  private async publishAllThreads(): Promise<void> {
    for (const [threadId] of this.threads) await this.publish(threadId);
  }

  private emit(event: DeviceEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {}
    }
  }
}

function fitDeviceList(
  devices: readonly DeviceDescriptor[],
  attachedUdid: string | null,
): readonly DeviceDescriptor[] {
  if (devices.length <= DEVICE_THREAD_STATE_MAX_DEVICES) return devices;
  const rank = (device: DeviceDescriptor) =>
    device.udid === attachedUdid ? 0 : device.state === "shutdown" ? 2 : 1;
  return devices.toSorted((a, b) => rank(a) - rank(b)).slice(0, DEVICE_THREAD_STATE_MAX_DEVICES);
}

export function errorMessage(error: unknown): string {
  if (error instanceof DeviceBackendError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
