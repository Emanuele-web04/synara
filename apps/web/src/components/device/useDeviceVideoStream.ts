import type { DeviceGeometry, DeviceUdid } from "@synara/contracts";
import type { DeviceFrame, DeviceFrameTouchPhase } from "@synara/shared/deviceFrame";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import {
  createDeviceFrameGateState,
  stepDeviceFrameGate,
  type DeviceFrameGateState,
} from "../DevicePanel.logic";
import { frameReconnectDelayMs, type FrameStreamStatus } from "~/lib/binaryFrameSource";
import {
  createDeviceFrameSource,
  type DeviceFrameSource,
  type DeviceFrameSourceResetReason,
} from "~/lib/deviceFrameSource";
import { runThenSettle } from "~/lib/settle";

export interface DeviceVideoDimensions {
  readonly width: number;
  readonly height: number;
}

export type DeviceVideoStatus = FrameStreamStatus;

function hexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}

/**
 * The avc1 codec string is derived from the SPS the server sends in its
 * codec-config frame: profile_idc / constraint flags / level_idc are bytes 1-3
 * of the parameter set. Hardcoding a codec string would break the moment the
 * helper picks a different profile for a larger screen.
 */
function avcCodecStringFromConfig(payload: Uint8Array): string | null {
  for (let offset = 0; offset + 4 < payload.byteLength; offset += 1) {
    const isLongStart =
      payload[offset] === 0 &&
      payload[offset + 1] === 0 &&
      payload[offset + 2] === 0 &&
      payload[offset + 3] === 1;
    const isShortStart =
      payload[offset] === 0 && payload[offset + 1] === 0 && payload[offset + 2] === 1;
    if (!isLongStart && !isShortStart) continue;

    const nalOffset = offset + (isLongStart ? 4 : 3);
    const nalHeader = payload[nalOffset];
    if (nalHeader === undefined) continue;
    if ((nalHeader & 0x1f) !== 7) continue;

    const profile = payload[nalOffset + 1];
    const constraints = payload[nalOffset + 2];
    const level = payload[nalOffset + 3];
    if (profile === undefined || constraints === undefined || level === undefined) return null;
    return `avc1.${hexByte(profile)}${hexByte(constraints)}${hexByte(level)}`;
  }
  return null;
}

function sameBytes(a: Uint8Array | null, b: Uint8Array): boolean {
  if (a === null || a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function isWebCodecsAvailable(): boolean {
  return (
    typeof globalThis.VideoDecoder === "function" &&
    typeof globalThis.EncodedVideoChunk === "function"
  );
}

const MAX_DECODE_QUEUE_SIZE = 6;

export function useDeviceVideoStream(input: {
  readonly canvasRef: React.RefObject<HTMLCanvasElement | null>;
  readonly udid: DeviceUdid | null;
  readonly enabled: boolean;
  readonly onTouchError: () => void;
}): {
  readonly status: DeviceVideoStatus;
  readonly dimensions: DeviceVideoDimensions | null;
  readonly geometry: DeviceGeometry | null;
  readonly sendTouch: (phase: DeviceFrameTouchPhase, x: number, y: number) => boolean;
} {
  const { canvasRef, udid, enabled } = input;
  const [status, setStatus] = useState<DeviceVideoStatus>({ kind: "idle" });
  const [dimensions, setDimensions] = useState<DeviceVideoDimensions | null>(null);
  const [geometry, setGeometry] = useState<{ udid: DeviceUdid; value: DeviceGeometry } | null>(
    null,
  );
  const reportTouchError = useEffectEvent(input.onTouchError);

  const generationRef = useRef(0);
  const sourceRef = useRef<DeviceFrameSource | null>(null);

  const sendTouch = useCallback((phase: DeviceFrameTouchPhase, x: number, y: number): boolean => {
    return sourceRef.current?.sendTouch?.(phase, x, y) ?? false;
  }, []);

  useEffect(() => {
    if (!enabled || udid === null) {
      sourceRef.current = null;
      setStatus({ kind: "idle" });
      setDimensions(null);
      return;
    }
    if (!isWebCodecsAvailable()) {
      sourceRef.current = null;
      setStatus({ kind: "unsupported" });
      return;
    }

    const generation = ++generationRef.current;
    const isCurrent = () => generationRef.current === generation;

    let gate: DeviceFrameGateState = createDeviceFrameGateState();
    let decoder: VideoDecoder | null = null;
    let source: DeviceFrameSource | null = null;
    let disposed = false;
    let reconnectAttempts = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingFrame: VideoFrame | null = null;
    let paintRequest: number | null = null;
    let streaming = false;
    let cachedCanvas: HTMLCanvasElement | null = null;
    let cachedContext: CanvasRenderingContext2D | null = null;

    const openFrameSource = () => {
      const next = createDeviceFrameSource({
        udid,
        handlers: {
          onFrame: handleFrame,
          onReset: handleReset,
          onControl: (message) => {
            if (!isCurrent() || disposed || paused) return;
            if (message.type === "device.frame.geometry") {
              setGeometry({ udid, value: message.geometry });
            } else {
              reportTouchError();
            }
          },
        },
      });
      sourceRef.current = next;
      return next;
    };
    // The codec-config frame is SPS/PPS only and WebCodecs rejects it as a key chunk; prepend it to the next keyframe.
    let pendingParameterSets: Uint8Array | null = null;
    let configuredParameterSets: Uint8Array | null = null;
    let paused = false;

    setStatus({ kind: "connecting" });

    const paint = () => {
      paintRequest = null;
      const videoFrame = pendingFrame;
      pendingFrame = null;
      if (!videoFrame) return;
      // VideoFrame holds a GPU buffer; failing to close it stalls the decoder within a few frames.
      runThenSettle(
        () => {
          const canvas = canvasRef.current;
          if (!canvas || !isCurrent()) return;
          const width = videoFrame.displayWidth;
          const height = videoFrame.displayHeight;
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
            setDimensions({ width, height });
          }
          if (cachedCanvas !== canvas) {
            cachedCanvas = canvas;
            // Opaque backing store skips per-frame alpha compositing in Chromium.
            cachedContext = canvas.getContext("2d", { alpha: false });
          }
          cachedContext?.drawImage(videoFrame, 0, 0);
          if (!streaming) {
            streaming = true;
            setStatus({ kind: "streaming" });
          }
        },
        () => videoFrame.close(),
      );
    };

    const teardownDecoder = () => {
      if (paintRequest !== null) cancelAnimationFrame(paintRequest);
      paintRequest = null;
      pendingFrame?.close();
      pendingFrame = null;
      pendingParameterSets = null;
      configuredParameterSets = null;
      if (!decoder) return;
      const current = decoder;
      decoder = null;
      try {
        if (current.state !== "closed") current.close();
      } catch {
        // Closing an already-errored decoder throws; nothing left to release.
      }
    };

    const failStream = (message: string) => {
      if (!isCurrent() || disposed) return;
      teardownDecoder();
      gate = createDeviceFrameGateState();
      streaming = false;
      setStatus({ kind: "error", message });
    };

    const configureDecoder = (frame: DeviceFrame) => {
      if (decoder?.state === "configured" && sameBytes(configuredParameterSets, frame.payload)) {
        pendingParameterSets = frame.payload.slice();
        return;
      }
      const codec = avcCodecStringFromConfig(frame.payload);
      if (!codec) {
        failStream("The simulator stream sent parameters Synara could not read.");
        return;
      }
      teardownDecoder();
      const next: VideoDecoder = new VideoDecoder({
        output: (videoFrame) => {
          if (decoder !== next || !isCurrent() || disposed) {
            videoFrame.close();
            return;
          }
          pendingFrame?.close();
          pendingFrame = videoFrame;
          if (paintRequest === null) paintRequest = requestAnimationFrame(paint);
        },
        error: (error) => {
          if (decoder !== next || !isCurrent() || disposed) return;
          failStream(error instanceof Error ? error.message : "The video decoder failed.");
          source?.requestResync();
        },
      });
      decoder = next;
      try {
        // No `description`: omitting it selects Annex-B, which the helper writes; supplying one switches to AVCC and every frame fails.
        next.configure({
          codec,
          optimizeForLatency: true,
          hardwareAcceleration: "prefer-hardware",
        });
      } catch (error) {
        failStream(
          error instanceof Error ? error.message : "The video decoder could not be configured.",
        );
        return;
      }
      pendingParameterSets = frame.payload.slice();
      configuredParameterSets = frame.payload.slice();
    };

    const submit = (frame: DeviceFrame, keyframe: boolean) => {
      if (!decoder || decoder.state !== "configured") return;
      if (!keyframe && decoder.decodeQueueSize > MAX_DECODE_QUEUE_SIZE) {
        gate = { ...gate, phase: "awaiting-keyframe" };
        source?.requestResync();
        return;
      }
      let data = frame.payload;
      if (keyframe && pendingParameterSets) {
        const combined = new Uint8Array(pendingParameterSets.byteLength + data.byteLength);
        combined.set(pendingParameterSets, 0);
        combined.set(data, pendingParameterSets.byteLength);
        data = combined;
        pendingParameterSets = null;
      }
      try {
        decoder.decode(
          new EncodedVideoChunk({
            type: keyframe ? "key" : "delta",
            timestamp: Math.round(frame.header.timestampMs * 1000),
            data,
          }),
        );
      } catch (error) {
        failStream(error instanceof Error ? error.message : "A video frame could not be decoded.");
        source?.requestResync();
      }
    };

    const handleFrame = (frame: DeviceFrame) => {
      reconnectAttempts = 0;
      if (!isCurrent() || disposed || paused) return;
      const step = stepDeviceFrameGate(gate, frame.header, udid);
      gate = step.state;
      if (step.requestKeyframe) source?.requestResync();

      switch (step.action.kind) {
        case "configure":
          configureDecoder(frame);
          return;
        case "decode":
          submit(frame, step.action.keyframe);
          return;
        default:
          return;
      }
    };

    const handleReset = (reason: DeviceFrameSourceResetReason) => {
      if (!isCurrent() || disposed || paused) return;
      teardownDecoder();
      gate = createDeviceFrameGateState();
      streaming = false;
      if (reason === "closed") {
        setStatus({ kind: "connecting" });
        reconnectAttempts += 1;
        const delay = frameReconnectDelayMs(reconnectAttempts);
        reconnectTimer = setTimeout(() => {
          if (disposed || !isCurrent()) return;
          source?.close();
          source = openFrameSource();
        }, delay);
        return;
      }
      setStatus({
        kind: "error",
        message:
          reason === "decode-failed"
            ? "The simulator stream sent a frame Synara could not read."
            : "The simulator stream disconnected.",
      });
    };

    const pause = () => {
      if (paused) return;
      paused = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const current = source;
      source = null;
      if (sourceRef.current === current) sourceRef.current = null;
      current?.close();
      teardownDecoder();
      gate = createDeviceFrameGateState();
    };
    const resume = () => {
      if (!paused || disposed || !isCurrent()) return;
      paused = false;
      reconnectAttempts = 0;
      source = openFrameSource();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") pause();
      else resume();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    if (document.visibilityState === "hidden") paused = true;
    else source = openFrameSource();

    return () => {
      disposed = true;
      generationRef.current += 1;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      if (sourceRef.current === source) sourceRef.current = null;
      source?.close();
      teardownDecoder();
    };
  }, [canvasRef, udid, enabled]);

  return {
    status,
    dimensions,
    geometry: geometry?.udid === udid ? geometry.value : null,
    sendTouch,
  };
}
