import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Scope } from "effect";
import { expect, it, vi } from "vitest";
import { makeEditorDiscovery } from "./editorDiscovery";

it("refreshes completed discovery for concurrent config readers", async () => {
  const directory = mkdtempSync(join(tmpdir(), "synara-editor-discovery-"));
  const command =
    process.platform === "win32"
      ? "explorer.EXE"
      : process.platform === "darwin"
        ? "open"
        : "xdg-open";
  vi.stubEnv("PATH", directory);
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const discover = yield* makeEditorDiscovery;
          expect(yield* discover).not.toContain("file-manager");
          writeFileSync(join(directory, command), "", { mode: 0o755 });
          const snapshots = yield* Effect.all([discover, discover], { concurrency: "unbounded" });
          for (const editors of snapshots) expect(editors).toContain("file-manager");
        }),
      ),
    );
  } finally {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("bounds cold config reads and retires a timed-out scan before retrying", async () => {
  const scope = Effect.runSync(Scope.make());
  vi.stubEnv("PATH", "");
  try {
    const discover = Effect.runSync(Scope.provide(makeEditorDiscovery, scope));
    // Advance the main-thread deadline before the real worker can deliver a reply.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const readFailure = Effect.flip(discover);
    const first = Effect.runPromise(readFailure);
    const concurrent = Effect.runPromise(readFailure);
    vi.advanceTimersByTime(15_000);
    // The worker's exit event has not run yet. A retry must fail immediately.
    expect(Effect.runSync(readFailure).message).toContain("timed out");
    vi.useRealTimers();
    for (const error of await Promise.all([first, concurrent])) {
      expect(error.message).toContain("timed out");
    }
    await vi.waitFor(
      async () => {
        expect(await Effect.runPromise(discover)).toEqual(expect.any(Array));
      },
      { timeout: 10_000 },
    );
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});
