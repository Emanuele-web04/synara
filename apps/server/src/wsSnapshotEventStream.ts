import type { WsRpcError } from "@synara/contracts";
import type { Stream } from "effect";

import { bufferLiveUiStream } from "./wsStreamBackpressure";

/** For streams that begin with a full snapshot: a stalled client is dropped and reloads it on resubscribe. */
export function snapshotEventStream<A, E, R>(
  label: string,
  stream: Stream.Stream<A, E, R>,
): Stream.Stream<A, E | WsRpcError, R> {
  return bufferLiveUiStream(stream, {
    label,
    // A sliding buffer keeps its source subscribed after an overflow until the client reads again.
    overflowStrategy: "fail",
    // Count events only: a first snapshot above the byte limit would fail every resubscribe.
    serializedBytes: () => 0,
  });
}
