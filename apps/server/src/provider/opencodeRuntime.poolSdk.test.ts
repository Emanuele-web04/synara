// FILE: opencodeRuntime.poolSdk.test.ts
// Purpose: Covers managed server ownership while the OpenCode SDK loads.
// Layer: Provider runtime tests

import { Cause, Deferred, Effect, Exit, Fiber, Layer, Scope, Sink, Stream } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { expect, it, vi } from "vitest";

it.each(["SDK failure", "connection interruption"] as const)(
  "releases the acquired private server after %s during SDK loading",
  async (failure) => {
    vi.resetModules();
    const sdkLoading = Promise.withResolvers<Record<string, never>>();
    const sdkLoadStarted = Promise.withResolvers<void>();
    vi.doMock("@opencode-ai/sdk/v2", () => {
      sdkLoadStarted.resolve();
      return sdkLoading.promise;
    });

    try {
      const { makeOpenCodeRuntimeLive, OpenCodeRuntime, OPENCODE_CLI_SPEC } =
        await import("./opencodeRuntime.ts");
      const { ServerSettingsService } = await import("../serverSettings.ts");
      const serverUrl = "http://127.0.0.1:59000";
      const encoder = new TextEncoder();
      const spawned = vi.fn();
      const teardownProcessTree = vi.fn(async () => ({ escalated: false, signalErrors: [] }));
      const pooled = Effect.runSync(Deferred.make<void>());
      let exitObservers = 0;
      const exitCode = Effect.gen(function* () {
        // The startup observer subscribes first. The persistent observer only
        // starts after the managed process has entered the pool with a held ref.
        if (++exitObservers === 2) {
          yield* Deferred.succeed(pooled, undefined);
        }
        return yield* Effect.never;
      });
      const spawner = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.sync(() => {
            spawned();
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(59_000),
              exitCode,
              isRunning: Effect.succeed(true),
              kill: () => Effect.void,
              stdin: Sink.drain,
              stdout: Stream.make(
                encoder.encode(`${OPENCODE_CLI_SPEC.serverReadyPrefix} on ${serverUrl}\n`),
              ),
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }),
        ),
      );
      const runtime = makeOpenCodeRuntimeLive({
        netService: {
          canListenOnHost: () => Effect.succeed(true),
          isPortAvailableOnLoopback: () => Effect.succeed(true),
          reserveLoopbackPort: () => Effect.succeed(59_000),
          findAvailablePort: () => Effect.succeed(59_000),
        },
        fetchImpl: async (url) =>
          String(url).endsWith("/api/info")
            ? new Response(null, { status: 404 })
            : Response.json({ all: [], connected: [], default: {} }),
        createWindowsTeardownObserver: () => ({
          capture: async () => null,
          captureWithin: async () => null,
          retryDelayMs: () => 0,
          dispose: () => undefined,
        }),
        teardownProcessTree,
      }).pipe(Layer.provide(spawner));

      await Effect.runPromise(
        Effect.gen(function* () {
          const openCode = yield* OpenCodeRuntime;
          const callerScope = yield* Scope.make();
          const connecting = yield* openCode
            .connectToOpenCodeServer({ binaryPath: "opencode", poolIsolationKey: "private" })
            .pipe(Effect.provideService(Scope.Scope, callerScope), Effect.forkChild);
          yield* Effect.promise(() => sdkLoadStarted.promise);
          yield* Deferred.await(pooled);
          expect(spawned).toHaveBeenCalledOnce();
          if (failure === "SDK failure") {
            sdkLoading.reject(new Error("Synthetic SDK load failure"));
          } else {
            yield* Fiber.interrupt(connecting);
          }
          const outcome = yield* Fiber.await(connecting);
          if (!Exit.isFailure(outcome)) {
            throw new Error("The connection unexpectedly succeeded.");
          }
          if (failure === "SDK failure") {
            expect(Cause.squash(outcome.cause)).toMatchObject({
              operation: "loadOpenCodeSdk",
            });
          } else {
            expect(Cause.hasInterruptsOnly(outcome.cause)).toBe(true);
          }
          yield* Scope.close(callerScope, Exit.void);
          expect(teardownProcessTree).toHaveBeenCalledOnce();
        }).pipe(
          Effect.provide(runtime),
          Effect.provide(ServerSettingsService.layerTest({ lowerProviderProcessPriority: false })),
          Effect.scoped,
        ),
      );
      expect(teardownProcessTree).toHaveBeenCalledOnce();
    } finally {
      // Let any interrupted SDK wait settle before restoring the mock registry.
      sdkLoading.resolve({});
      vi.doUnmock("@opencode-ai/sdk/v2");
    }
  },
);
