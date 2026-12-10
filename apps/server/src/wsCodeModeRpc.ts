// FILE: wsCodeModeRpc.ts
// Purpose: The `codeMode.*` RPC handlers and their event stream.
// Layer: server RPC handlers
//
// Code mode is a confined interpreter, not a second execution path: the handlers
// below only start, observe, cancel and resume runs. Every capability a program
// reaches goes through `hostFunctions.ts`, which adapts the same workspace file,
// git, thread and terminal services the rest of the server uses, and every
// mutating call asks for consent through the shared approval card path.
//
// The event subscription is also the approval authority: the service accepts a
// decision only from a client it has seen subscribe, so a client that never
// received a card cannot answer it.

import {
  type CodeModeStreamEvent,
  type CodeModeSubscribeInput,
  type WsRpcError,
  WS_METHODS,
} from "@synara/contracts";
import { Effect, Queue, Stream } from "effect";

import type { CodeModeService } from "./codeMode/service.ts";

export interface CodeModeRpcHandlerDeps {
  readonly service: CodeModeService;
  /** Stream admission and live-UI backpressure for `codeMode.subscribe` (wsRpc's helpers). */
  readonly guardEventStream: (
    clientId: number,
    stream: Stream.Stream<CodeModeStreamEvent>,
  ) => Stream.Stream<CodeModeStreamEvent, WsRpcError>;
  readonly toRpcError: (cause: unknown, fallbackMessage: string) => WsRpcError;
}

export function makeCodeModeRpcHandlers(deps: CodeModeRpcHandlerDeps) {
  const run = <A>(operation: () => Promise<A>, fallbackMessage: string) =>
    Effect.tryPromise({ try: operation, catch: (cause) => cause }).pipe(
      Effect.mapError((cause) => deps.toRpcError(cause, fallbackMessage)),
    );

  const eventsFor = (clientId: number, input?: CodeModeSubscribeInput) =>
    Stream.callback<CodeModeStreamEvent>((queue) =>
      Effect.gen(function* () {
        const publish = (event: CodeModeStreamEvent) => {
          Effect.runFork(Queue.offer(queue, event).pipe(Effect.asVoid));
        };
        const unsubscribe = deps.service.subscribe(publish, input);
        const stopWatching = deps.service.beginWatching(clientId, input?.threadId);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            stopWatching();
            unsubscribe();
          }),
        );
      }),
    );

  return {
    [WS_METHODS.codeModeCatalog]: () =>
      run(async () => deps.service.catalog(), "Failed to read the code-mode catalog"),
    [WS_METHODS.codeModeList]: (input: { limit?: number | undefined }) =>
      run(
        async () => ({ runs: await deps.service.list(input.limit ?? 20) }),
        "Failed to list runs",
      ),
    [WS_METHODS.codeModeGet]: (input: { runId: string }) =>
      run(async () => deps.service.get(input.runId), "Failed to read the run"),
    [WS_METHODS.codeModeStart]: (input: {
      code: string;
      title?: string | null | undefined;
      clientRunId?: string | undefined;
      workingDirectory?: string | null | undefined;
      threadId?: string | null | undefined;
    }) => run(async () => deps.service.start(input), "Failed to start the run"),
    [WS_METHODS.codeModeCancel]: (input: { runId: string }) =>
      run(async () => deps.service.cancel(input.runId), "Failed to cancel the run"),
    [WS_METHODS.codeModeResume]: (input: { runId: string }) =>
      run(async () => deps.service.resume(input.runId), "Failed to resume the run"),
    [WS_METHODS.codeModeApprove]: (
      input: {
        runId: string;
        requestId: string;
        decision: "accept" | "decline";
        threadId?: string | null | undefined;
      },
      { clientId }: { clientId: number },
    ) =>
      run(
        async () =>
          deps.service.approve(input.runId, input.requestId, input.decision, {
            threadId: input.threadId ?? null,
            clientId,
          }),
        "Failed to record the approval",
      ),
    [WS_METHODS.subscribeCodeModeEvents]: (
      input: CodeModeSubscribeInput,
      { clientId }: { clientId: number },
    ) => deps.guardEventStream(clientId, eventsFor(clientId, input)),
  };
}
