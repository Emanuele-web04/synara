/**
 * Device-specific adapter for the shared bounded frame fan-out transport.
 * Keeping this small wrapper preserves the old device names and API while
 * allowing computer and future display streams to use the same backpressure
 * and keyframe rules.
 */
import { encodeDeviceFrame } from "@synara/shared/deviceFrame";
import {
  classifyByFrameFlags,
  FrameTransport,
  type FrameSink,
  type FrameSubscriberStats,
} from "@synara/shared/frameTransport";

import type { DeviceStreamFrame } from "./DeviceBackend.ts";

/**
 * The encoder runs at up to 12 Mbps (1.5 MB/s), so the former 2 MB socket
 * budget let a slow pane fall more than a second behind before anything was
 * dropped. A smaller budget sheds stale frames sooner; the client asks for a
 * keyframe once it notices the gap, so recovery stays quick.
 */
export const DEVICE_FRAME_QUEUE_LIMIT = 4;
export const DEVICE_FRAME_SOCKET_BUDGET_BYTES = 512 * 1024;

export type DeviceFrameSink = FrameSink;
export type DeviceFrameSubscriberStats = FrameSubscriberStats;

export interface DeviceFrameTransportOptions {
  readonly queueLimit?: number;
  readonly socketBudgetBytes?: number;
}

export class DeviceFrameTransport extends FrameTransport<string, DeviceStreamFrame> {
  constructor(options: DeviceFrameTransportOptions = {}) {
    super({
      encode: (deviceId, frame) =>
        frame.encodedEnvelope ??
        encodeDeviceFrame({
          header: {
            deviceId,
            sequence: frame.sequence,
            timestampMs: frame.timestampMs,
            keyframe: frame.keyframe,
            codecConfig: frame.codecConfig,
          },
          payload: frame.data,
        }),
      classify: classifyByFrameFlags,
      queueLimit: options.queueLimit ?? DEVICE_FRAME_QUEUE_LIMIT,
      socketBudgetBytes: options.socketBudgetBytes ?? DEVICE_FRAME_SOCKET_BUDGET_BYTES,
      subscriberIdPrefix: "device-frame-subscriber",
    });
  }

  deviceSubscriberCount(deviceId: string): number {
    return this.streamSubscriberCount(deviceId);
  }

  resetDevice(deviceId: string): void {
    this.reset(deviceId);
  }
}
