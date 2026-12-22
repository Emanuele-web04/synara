import type { Socket } from "node:net";

import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import type { FrameByteStream } from "@synara/shared/frameTransport";
import { Effect } from "effect";
import type { HttpServerRequest } from "effect/unstable/http";

function frameSocketByteStream(
  request: HttpServerRequest.HttpServerRequest,
): FrameByteStream | undefined {
  let socket: Socket | undefined;
  try {
    socket = NodeHttpServerRequest.toIncomingMessage(request)?.socket;
  } catch {
    return undefined;
  }
  if (!socket || typeof socket.writableLength !== "number" || typeof socket.on !== "function") {
    return undefined;
  }
  // Disable Nagle so small H.264 delta frames and touch events flush instead of waiting on delayed ACKs.
  if (typeof socket.setNoDelay === "function") {
    socket.setNoDelay(true);
  }
  const stream = socket;
  return {
    pendingBytes: () => stream.writableLength,
    onDrain: (listener) => {
      stream.on("drain", listener);
      return () => {
        stream.off("drain", listener);
      };
    },
  };
}

/** Reads the byte stream first: the upgrade hands the TCP socket to the WebSocket layer. */
export const upgradeFrameSocket = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.suspend(() => {
    const byteStream = frameSocketByteStream(request);
    return Effect.map(request.upgrade, (socket) => ({ byteStream, socket }));
  });
