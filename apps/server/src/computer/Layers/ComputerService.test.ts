import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { FakeComputerBackend } from "../FakeComputerBackend.ts";
import { ComputerService, type ComputerServiceShape } from "../Services/ComputerService.ts";
import { makeComputerServiceLayer } from "./ComputerService.ts";

async function withComputerService(
  backend: FakeComputerBackend,
  body: (service: ComputerServiceShape) => Promise<void>,
): Promise<void> {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const service = yield* ComputerService;
        yield* Effect.promise(() => body(service));
      }).pipe(Effect.provide(makeComputerServiceLayer({ backend }))),
    ),
  );
}

describe("ComputerServiceLive", () => {
  it("boots and seeds a thread without ever asking the backend for the desktop", async () => {
    const backend = new FakeComputerBackend();

    await withComputerService(backend, async (service) => {
      expect(service.supported).toBe(true);
      expect(service.availability).toEqual({
        kind: "available",
        backend: "fake",
      });
      expect(backend.calls.map((call) => call.method)).toEqual(["probeAvailability"]);

      const seeded = await service.manager.getThreadState("thread-boot");
      expect(seeded.availability).toEqual({
        kind: "available",
        backend: "fake",
      });
      expect(seeded.windows).toEqual([]);
      expect(backend.calls.map((call) => call.method)).toEqual([
        "probeAvailability",
        "probeAvailability",
      ]);
    });
  });

  it("stays supported when the boot probe merely reports the backend unavailable", async () => {
    const backend = new FakeComputerBackend();
    backend.setAvailability({
      kind: "backend-unavailable",
      message: "The backend is not available yet.",
    });

    await withComputerService(backend, async (service) => {
      expect(service.supported).toBe(true);
      expect(service.availability).toMatchObject({
        kind: "backend-unavailable",
      });
    });
  });

  it("keeps the configured override ahead of both reads", async () => {
    const backend = new FakeComputerBackend();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* ComputerService;
          expect(service.supported).toBe(false);
          expect(service.availability).toMatchObject({
            kind: "backend-unavailable",
          });
          expect(backend.calls).toEqual([]);
        }).pipe(Effect.provide(makeComputerServiceLayer({ backend, supported: false }))),
      ),
    );
  });

  it("reports an unsupported platform instead of a fake desktop on Windows", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* ComputerService;
          expect(service.supported).toBe(false);
          expect(service.availability).toEqual({
            kind: "unsupported-platform",
            platform: "win32",
          });
          const state = yield* Effect.promise(() =>
            service.manager.getThreadState("thread-windows"),
          );
          expect(state.availability).toEqual({
            kind: "unsupported-platform",
            platform: "win32",
          });
        }).pipe(Effect.provide(makeComputerServiceLayer({ platform: "win32" }))),
      ),
    );
  });

  it("routes a real backend on Windows when a host endpoint is configured", async () => {
    vi.stubEnv("SYNARA_CUA_HOST_SOCKET", "\\\\.\\pipe\\synara-cua-test");
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const service = yield* ComputerService;
            expect(service.supported).toBe(true);
            expect(service.availability).not.toMatchObject({
              kind: "unsupported-platform",
            });
          }).pipe(Effect.provide(makeComputerServiceLayer({ platform: "win32" }))),
        ),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("selects the fake backend only when explicitly requested", async () => {
    vi.stubEnv("SYNARA_COMPUTER_BACKEND", "fake");
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const service = yield* ComputerService;
            expect(service.supported).toBe(true);
            expect(service.availability).toEqual({
              kind: "available",
              backend: "fake",
            });
          }).pipe(Effect.provide(makeComputerServiceLayer({ platform: "darwin" }))),
        ),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
