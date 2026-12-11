// Verifies the current Synara ACP boundary against an official-SDK subprocess.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Schema, Stream } from "effect";
import { afterEach, describe, expect } from "vitest";

import { AcpSessionRuntime } from "./AcpSessionRuntime.ts";

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../scripts/acp-conformance-agent.ts",
);
const temporaryDirectories: string[] = [];

interface FixtureLogEntry {
  readonly type: string;
  readonly payload: unknown;
}

function createFixtureLog(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "synara-acp-conformance-"));
  temporaryDirectories.push(directory);
  return path.join(directory, "fixture.jsonl");
}

function readFixtureLog(logPath: string): ReadonlyArray<FixtureLogEntry> {
  try {
    return readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as FixtureLogEntry);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

function runtimeLayer(logPath: string, env: Record<string, string> = {}) {
  return AcpSessionRuntime.layer({
    spawn: {
      command: process.execPath,
      args: [fixturePath],
      env: {
        VITEST: "true",
        SYNARA_ACP_CONFORMANCE_LOG_PATH: logPath,
        ...env,
      },
    },
    cwd: process.cwd(),
    clientCapabilities: {
      _meta: {
        primitive: "client-meta",
        nested: { source: "synara" },
      },
    },
    clientInfo: { name: "synara-conformance-test", version: "0.0.0" },
    authMethodId: "test",
    authenticateMeta: {
      primitive: 11,
      nested: { source: "synara-auth" },
    },
  });
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("official ACP SDK conformance at the current Synara boundary", () => {
  it.effect("negotiates initialize and authentication using official SDK handlers", () => {
    const logPath = createFixtureLog();
    return Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;
      const started = yield* runtime.start();

      expect(started).toMatchObject({
        sessionId: "official-sdk-session-1",
        sessionSetupMethod: "new",
        initializeResult: {
          protocolVersion: 1,
          authMethods: [{ id: "test", name: "Test authentication" }],
        },
      });
      expect(started.initializeResult._meta).toEqual({
        primitive: "initialize-meta",
        nested: { source: "official-sdk" },
      });
      expect(started.sessionSetupResult._meta).toEqual({
        primitive: 7,
        nested: { phase: "new" },
      });

      const entries = readFixtureLog(logPath);
      expect(entries.map((entry) => entry.type)).toEqual([
        "initialize",
        "authenticate",
        "session/new",
      ]);
      expect(entries[0]?.payload).toMatchObject({
        protocolVersion: 1,
        clientInfo: { name: "synara-conformance-test", version: "0.0.0" },
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          _meta: {
            primitive: "client-meta",
            nested: { source: "synara" },
          },
        },
      });
      expect(entries[1]?.payload).toEqual({
        methodId: "test",
        _meta: {
          primitive: 11,
          nested: { source: "synara-auth" },
        },
      });
    }).pipe(
      Effect.provide(runtimeLayer(logPath)),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("preserves early session updates and prompt update ordering", () => {
    const logPath = createFixtureLog();
    return Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;
      yield* runtime.start();

      const result = yield* runtime.prompt({
        prompt: [{ type: "text", text: "continue" }],
      });
      const events = Array.from(yield* Stream.runCollect(Stream.take(runtime.getEvents(), 7)));

      expect(result).toEqual({ stopReason: "end_turn" });
      expect(events.map((event) => event._tag)).toEqual([
        "AssistantItemStarted",
        "ContentDelta",
        "AssistantItemCompleted",
        "AssistantItemStarted",
        "ContentDelta",
        "ContentDelta",
        "AssistantItemCompleted",
      ]);
      expect(
        events.flatMap((event) => (event._tag === "ContentDelta" ? [event.text] : [])),
      ).toEqual(["early-new", "prompt-one", "prompt-two"]);
    }).pipe(
      Effect.provide(runtimeLayer(logPath)),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("fails pending work when the official-SDK subprocess exits", () => {
    const logPath = createFixtureLog();
    return Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;
      yield* runtime.start();
      const exit = yield* runtime
        .request("conformance/exit", {})
        .pipe(Effect.timeout("2 seconds"), Effect.exit);

      expect(Exit.isFailure(exit)).toBe(true);
      expect(readFixtureLog(logPath).some((entry) => entry.type === "conformance/exit")).toBe(true);
    }).pipe(
      Effect.provide(runtimeLayer(logPath)),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("uses the official SDK malformed-line policy without a second parser", () => {
    const logPath = createFixtureLog();
    return Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;
      const started = yield* runtime.start().pipe(Effect.timeout("2 seconds"));
      expect(started.sessionId).toBe("official-sdk-session-1");
    }).pipe(
      Effect.provide(
        runtimeLayer(logPath, {
          SYNARA_ACP_CONFORMANCE_MALFORMED_PREFIX: "1",
        }),
      ),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("round-trips extension requests and delivers extension notifications", () => {
    const logPath = createFixtureLog();
    return Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;
      yield* runtime.start();

      yield* runtime.notify("conformance/notice", {
        primitive: false,
        nested: { source: "synara-notice" },
      });
      const response = yield* runtime.request("conformance/echo", {
        primitive: 42,
        nested: { source: "synara-request" },
      });

      expect(response).toEqual({
        echo: {
          primitive: 42,
          nested: { source: "synara-request" },
        },
        _meta: {
          primitive: true,
          nested: { source: "official-sdk" },
        },
      });
      expect(
        readFixtureLog(logPath)
          .filter((entry) => entry.type.startsWith("conformance/"))
          .map((entry) => entry.type),
      ).toEqual(["conformance/notice", "conformance/echo"]);
    }).pipe(
      Effect.provide(runtimeLayer(logPath)),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("cancels an in-flight official-SDK prompt with session/cancel", () => {
    const logPath = createFixtureLog();
    return Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;
      yield* runtime.start();
      const ready = yield* runtime.getEvents().pipe(
        Stream.filter((event) => event._tag === "ContentDelta" && event.text === "cancel-ready"),
        Stream.runHead,
        Effect.forkChild,
      );
      const prompt = yield* runtime
        .prompt({ prompt: [{ type: "text", text: "wait-for-cancel" }] })
        .pipe(Effect.forkChild);

      expect(yield* Fiber.join(ready)).toBeDefined();
      yield* runtime.cancel;
      expect(yield* Fiber.join(prompt)).toEqual({ stopReason: "cancelled" });
      expect(readFixtureLog(logPath).map((entry) => entry.type)).toEqual([
        "initialize",
        "authenticate",
        "session/new",
        "session/prompt",
        "session/cancel",
      ]);
    }).pipe(
      Effect.provide(runtimeLayer(logPath)),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("cancels an extension request through official-SDK $/cancel_request", () => {
    const logPath = createFixtureLog();
    return Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;
      const ready = yield* Deferred.make<void>();
      const observed = yield* Deferred.make<void>();
      yield* runtime.handleExtNotification("conformance/generic-cancel-ready", Schema.Unknown, () =>
        Deferred.succeed(ready, undefined).pipe(Effect.asVoid),
      );
      yield* runtime.handleExtNotification(
        "conformance/generic-cancel-observed",
        Schema.Unknown,
        () => Deferred.succeed(observed, undefined).pipe(Effect.asVoid),
      );
      yield* runtime.start();
      const request = yield* runtime
        .request("conformance/wait-for-generic-cancel", { source: "synara" })
        .pipe(Effect.forkChild);

      yield* Deferred.await(ready);
      yield* Fiber.interrupt(request);
      yield* Deferred.await(observed);
      expect(
        readFixtureLog(logPath)
          .filter((entry) => entry.type.startsWith("conformance/"))
          .map((entry) => entry.type),
      ).toEqual(["conformance/wait-for-generic-cancel", "conformance/generic-cancel-observed"]);
    }).pipe(
      Effect.provide(runtimeLayer(logPath)),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    );
  });
});
