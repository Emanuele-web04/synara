import type { ComputerFrameListener, ComputerStreamFrame } from "./ComputerBackend.ts";
import { createHash } from "node:crypto";

const MAX_FORCE_RETRIES = 1;

export const DEFAULT_STILL_INTERVAL_MS = 500;

export const MIN_STILL_INTERVAL_MS = 100;

export function resolveStillIntervalMs(intervalMs: number | undefined): number {
  return Math.max(MIN_STILL_INTERVAL_MS, intervalMs ?? DEFAULT_STILL_INTERVAL_MS);
}
function frameDigest(bytes: Uint8Array): string {
  return `${bytes.byteLength}:${createHash("sha1").update(bytes).digest("hex")}`;
}

class StillFrameDedupe {
  #publishedDigest: string | undefined;
  #pendingForce = false;

  deferForce(): void {
    this.#pendingForce = true;
  }

  takeForce(explicit: boolean): boolean {
    const force = explicit || this.#pendingForce;
    this.#pendingForce = false;
    return force;
  }

  get forcePending(): boolean {
    return this.#pendingForce;
  }

  shouldPublish(bytes: Uint8Array, force: boolean): boolean {
    const digest = frameDigest(bytes);
    if (!force && digest === this.#publishedDigest) return false;
    this.#publishedDigest = digest;
    return true;
  }

  reset(): void {
    this.#publishedDigest = undefined;
    this.#pendingForce = false;
  }
}

export interface StillFramePublisherOptions {
  readonly capture: (force: boolean) => Promise<Uint8Array | undefined>;
  readonly isCaptureAvailable: () => boolean;
  readonly prepare?: () => Promise<void>;
  readonly emit: (frame: ComputerStreamFrame) => void;
  readonly now: () => number;
  readonly intervalMs: number;
}

export class StillFramePublisher {
  private readonly options: StillFramePublisherOptions;
  private readonly dedupe = new StillFrameDedupe();

  private listener: ComputerFrameListener | undefined;
  private attachmentGeneration = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private inFlight = false;
  private nextSequence = 1;
  private forceRetries = 0;

  constructor(options: StillFramePublisherOptions) {
    this.options = options;
  }

  async attach(listener: ComputerFrameListener): Promise<void> {
    const generation = ++this.attachmentGeneration;
    this.listener = undefined;
    this.clearTimer();
    this.dedupe.reset();
    await this.options.prepare?.();
    // A detach or newer attach supersedes this preparation, even when callers
    // reuse the same callback or preparations finish out of order.
    if (this.attachmentGeneration !== generation) return;
    this.listener = listener;
    await this.publish({ force: true });
    if (this.attachmentGeneration !== generation) return;
    this.timer = setInterval(() => {
      void this.publish();
    }, this.options.intervalMs);
    this.timer.unref?.();
  }

  async detach(): Promise<void> {
    this.attachmentGeneration += 1;
    this.listener = undefined;
    this.clearTimer();
    this.dedupe.reset();
  }

  async requestKeyframe(): Promise<void> {
    if (!this.listener) return;
    await this.publish({ force: true });
  }

  async publish(options: { readonly force?: boolean } = {}): Promise<void> {
    const listener = this.listener;
    const generation = this.attachmentGeneration;
    if (!listener || !this.options.isCaptureAvailable()) return;
    if (this.inFlight) {
      if (options.force) {
        this.forceRetries = 0;
        this.dedupe.deferForce();
      }
      return;
    }
    this.inFlight = true;
    if (options.force === true) this.forceRetries = 0;
    const force = this.dedupe.takeForce(options.force === true);
    try {
      const bytes = await this.options.capture(force);
      if (bytes === undefined) return;
      if (this.attachmentGeneration !== generation) return;
      if (!this.dedupe.shouldPublish(bytes, force)) return;
      this.forceRetries = 0;
      const frame: ComputerStreamFrame = {
        sequence: this.nextSequence++,
        timestampMs: this.options.now(),
        keyframe: true,
        codecConfig: false,
        data: bytes,
      };
      listener(frame);
      this.options.emit(frame);
    } catch {
      if (
        this.attachmentGeneration === generation &&
        force &&
        this.forceRetries < MAX_FORCE_RETRIES
      ) {
        this.forceRetries += 1;
        this.dedupe.deferForce();
      }
    } finally {
      this.inFlight = false;
      if (this.dedupe.forcePending && this.listener) {
        void this.publish();
      }
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
}
