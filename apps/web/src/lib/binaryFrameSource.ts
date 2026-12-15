import { makeSocketUrl } from "../wsTransport";

export type FrameSourceResetReason = "closed" | "error" | "decode-failed";

export type FrameStreamStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "connecting" }
  | { readonly kind: "streaming" }
  | { readonly kind: "error"; readonly message: string };

/** Long enough not to hammer a server that stays down, short enough that a restart is picked up without reopening the pane. */
const FRAME_RECONNECT_MAX_DELAY_MS = 5_000;

export function frameReconnectDelayMs(attempt: number): number {
  return Math.min(500 * 2 ** (attempt - 1), FRAME_RECONNECT_MAX_DELAY_MS);
}

export interface WebSocketLike {
  binaryType: string;
  readonly readyState?: number;
  readonly send: (data: string) => void;
  readonly close: () => void;
  readonly addEventListener: (
    type: "message" | "close" | "error" | "open",
    listener: (event: never) => void,
  ) => void;
}

interface BinaryFrameSourceOptions<Frame> {
  readonly streamId: string;
  readonly streamIdParam: string;
  readonly wsPath: string;
  readonly resyncMessage: string;
  readonly handlers: {
    readonly onFrame: (frame: Frame) => void;
    readonly onText?: (text: string) => void;
    /** On socket drop the pane resets its decoder: the next connection starts a new stream generation with its own parameter sets. */
    readonly onReset: (reason: FrameSourceResetReason) => void;
  };
  readonly createSocket?: (url: string) => WebSocketLike;
  readonly explicitUrl?: string | null;
  readonly decode: (
    bytes: Uint8Array,
  ) =>
    | { readonly ok: true; readonly frame: Frame }
    | { readonly ok: false; readonly reason: unknown };
  readonly now?: () => number;
  /** Rebuilding a capture session is expensive (VideoToolbox encoder, compositor capture), so extra resync requests are dropped, not queued. */
  readonly resyncCooldownMs: number;
}

export interface BinaryFrameSource {
  readonly requestResync: () => boolean;
  readonly sendJson: (payload: unknown) => boolean;
  readonly close: () => void;
}

/** Frames use a dedicated binary WebSocket so a burst never delays an RPC response or event push; a slow consumer drops frames. */
export function binaryFrameSocketUrl(input: {
  readonly streamId: string;
  readonly streamIdParam: string;
  readonly wsPath: string;
  readonly explicitUrl?: string | null;
}): string {
  const url = new URL(makeSocketUrl(input.explicitUrl ?? null, input.wsPath));
  url.searchParams.set(input.streamIdParam, input.streamId);
  return url.toString();
}

export function createBinaryFrameSource<Frame>(
  options: BinaryFrameSourceOptions<Frame>,
): BinaryFrameSource {
  const url = binaryFrameSocketUrl({
    streamId: options.streamId,
    streamIdParam: options.streamIdParam,
    wsPath: options.wsPath,
    ...(options.explicitUrl !== undefined ? { explicitUrl: options.explicitUrl } : {}),
  });
  const socket = (options.createSocket ?? defaultCreateSocket)(url);
  socket.binaryType = "arraybuffer";

  const now = options.now ?? (() => Date.now());
  // A pre-open gap needs one keyframe on open; closing either end discards that intent permanently, even if a late open arrives.
  let phase: "connecting" | "resync-pending" | "open" | "closed" = "connecting";
  let lastResyncAt: number | null = null;

  const reset = (reason: FrameSourceResetReason) => {
    if (phase === "closed") return;
    if (reason === "closed") phase = "closed";
    options.handlers.onReset(reason);
  };

  const sendJson = (payload: unknown): boolean => {
    if (phase !== "open") return false;
    // A browser can silently discard sends after closing starts.
    if (socket.readyState !== undefined && socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(payload));
      return true;
    } catch {
      // A socket that dropped between the readyState check and the send; the close handler already resets the decoder.
      return false;
    }
  };

  const sendResync = () => sendJson({ type: options.resyncMessage });

  socket.addEventListener("open", (() => {
    if (phase === "closed") return;
    const pending = phase === "resync-pending";
    phase = "open";
    if (pending) sendResync();
  }) as (event: never) => void);

  socket.addEventListener("message", ((event: { data: unknown }) => {
    if (phase === "closed") return;
    if (typeof event.data === "string") {
      options.handlers.onText?.(event.data);
      return;
    }
    const bytes = frameBytes(event.data);
    if (!bytes) return;

    const result = options.decode(bytes);
    if (!result.ok) {
      // A malformed envelope means the sides disagree on the wire format; reset the decoder, since the payload after a bad header cannot be trusted.
      reset("decode-failed");
      return;
    }
    options.handlers.onFrame(result.frame);
  }) as (event: never) => void);

  socket.addEventListener("close", (() => reset("closed")) as (event: never) => void);
  socket.addEventListener("error", (() => reset("error")) as (event: never) => void);

  return {
    requestResync: () => {
      if (phase === "closed") return false;
      const at = now();
      if (lastResyncAt !== null && at - lastResyncAt < options.resyncCooldownMs) {
        return false;
      }
      lastResyncAt = at;
      if (phase !== "open") {
        phase = "resync-pending";
        return false;
      }
      return sendResync();
    },
    sendJson,
    close: () => {
      if (phase === "closed") return;
      phase = "closed";
      try {
        socket.close();
      } catch {
        // Some browsers throw when closing a socket that never opened.
      }
    },
  };
}

/** Blob delivery is async and would reorder frames against ArrayBuffer, so the socket is pinned to arraybuffer; a Blob means misconfiguration. */
function frameBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function defaultCreateSocket(url: string): WebSocketLike {
  return new WebSocket(url) as unknown as WebSocketLike;
}
