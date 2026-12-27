import { type TerminalEvent, WsRpcError } from "@synara/contracts";
import { Effect, Queue, Stream } from "effect";

import type { TerminalManagerShape } from "./terminal/Services/Manager";
import { bufferLiveUiStream } from "./wsStreamBackpressure";

// Terminals flush about 60 times a second each, so the byte limit has to trip before the event count.
const TERMINAL_EVENT_BUFFER_CAPACITY = 16_384;
const TERMINAL_EVENT_BUFFER_MAX_BYTES = 16 * 1024 * 1024;
const TERMINAL_EVENT_OVERHEAD_BYTES = 256;

function terminalEventBytes(event: TerminalEvent): number {
  return event.type === "output"
    ? TERMINAL_EVENT_OVERHEAD_BYTES + (event.byteLength ?? Buffer.byteLength(event.data))
    : Buffer.byteLength(JSON.stringify(event));
}

export function terminalEventStream(
  subscribe: TerminalManagerShape["subscribe"],
): Stream.Stream<TerminalEvent, WsRpcError> {
  return bufferLiveUiStream(
    Stream.callback<TerminalEvent>((queue) =>
      Effect.gen(function* () {
        const unsubscribe = yield* subscribe((event) => {
          Queue.offerUnsafe(queue, event);
        });
        yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      }),
    ),
    {
      label: "terminal.events",
      capacity: TERMINAL_EVENT_BUFFER_CAPACITY,
      maxSerializedBytes: TERMINAL_EVENT_BUFFER_MAX_BYTES,
      overflowStrategy: "fail",
      serializedBytes: terminalEventBytes,
    },
  ).pipe(
    // The overflow code restarts only this stream, but terminals reload their history only when the socket reconnects.
    Stream.mapError(({ message }) => new WsRpcError({ message })),
  );
}
