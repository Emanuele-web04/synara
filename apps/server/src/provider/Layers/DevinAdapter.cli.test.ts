import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@synara/contracts";
import { execProcessFile } from "@synara/shared/processRuntime";
import { Deferred, Effect, Fiber, Layer, Schema } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { ServerConfig } from "../../config.ts";
import {
  buildDevinCliEnvironment,
  makeDevinAcpRuntime,
  resolveDevinBinaryPath,
} from "../acp/DevinAcpSupport.ts";
import { DEVIN_RESUME_VERSION, parseDevinResumeCursor } from "../devinResumeCursor.ts";
import { DevinAdapter } from "../Services/DevinAdapter.ts";
import { makeDevinAdapterLive } from "./DevinAdapter.ts";

afterEach(() => vi.unstubAllEnvs());

async function withDevinProfile(run: (cwd: string, binaryPath: string) => Promise<void>) {
  const binaryPath = resolveDevinBinaryPath();
  const home = await mkdtemp(join(tmpdir(), "synara-devin-cli-"));
  try {
    const cwd = join(home, "project");
    await mkdir(cwd);
    for (const key of Object.keys(process.env)) {
      if (/^(DEVIN|WINDSURF|CODEIUM|COGNITION)_/iu.test(key)) vi.stubEnv(key, undefined);
    }
    for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) vi.stubEnv(key, home);
    for (const key of ["XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]) {
      vi.stubEnv(key, join(home, key));
    }
    await run(cwd, binaryPath);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function cliLayer(cwd: string, binaryPath: string, makeAcpRuntime = makeDevinAcpRuntime) {
  return makeDevinAdapterLive({ binaryPath, processModel: "in-process" }, { makeAcpRuntime }).pipe(
    Layer.provideMerge(ServerConfig.layerTest(cwd, { prefix: "devin-cli-" })),
    Layer.provideMerge(NodeServices.layer),
  );
}

it.runIf(process.env.SYNARA_DEVIN_ACP_PROBE === "1")(
  "preserves a locked Devin CLI session and resumes it after the owner stops",
  () =>
    withDevinProfile(async (cwd, binaryPath) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const owner = ThreadId.makeUnsafe("devin-lock-owner");
          const threadId = ThreadId.makeUnsafe("devin-lock-resume");
          const input = { provider: "devin", cwd, runtimeMode: "approval-required" } as const;
          const session = yield* adapter.startSession({ ...input, threadId: owner });
          const cursor = parseDevinResumeCursor(session.resumeCursor);
          if (!cursor) throw new Error("Devin did not return a resume cursor");
          const missing = yield* Effect.flip(
            adapter.startSession({
              ...input,
              threadId,
              resumeCursor: { schemaVersion: DEVIN_RESUME_VERSION, sessionId: crypto.randomUUID() },
            }),
          );
          expect(missing).toMatchObject({
            reason: "resume-state-unavailable",
            cause: {
              requestMethod: "session/load",
              code: -32016,
              data: { "cognition.ai/errorKind": "session_not_found" },
            },
          });
          expect(yield* adapter.hasSession(threadId)).toBe(false);
          const resume = () =>
            adapter.startSession({ ...input, threadId, resumeCursor: session.resumeCursor });
          const busy = yield* Effect.flip(resume());
          expect(busy).toMatchObject({
            _tag: "ProviderAdapterProcessError",
            cause: {
              requestMethod: "session/load",
              code: -32015,
              data: { "cognition.ai/errorKind": "session_locked", "cognition.ai/retryable": true },
            },
          });
          expect(busy).not.toMatchObject({ reason: "resume-state-unavailable" });
          expect(yield* adapter.hasSession(threadId)).toBe(false);
          expect(yield* adapter.hasSession(owner)).toBe(true);
          yield* adapter.stopSession(owner);
          const resumed = yield* resume();
          expect(parseDevinResumeCursor(resumed.resumeCursor)?.sessionId).toBe(cursor.sessionId);
          yield* adapter.stopSession(threadId);
          expect(yield* adapter.hasSession(threadId)).toBe(false);
        }).pipe(Effect.scoped, Effect.provide(cliLayer(cwd, binaryPath))),
      );
    }),
);

it.runIf(process.env.SYNARA_DEVIN_COMPACT_PROBE === "1")(
  "reopens the original CLI session after interrupting /compact at the native response",
  () =>
    withDevinProfile(async (cwd, binaryPath) => {
      const answered = Effect.runSync(Deferred.make<string>());
      const layer = cliLayer(cwd, binaryPath, (input) =>
        makeDevinAcpRuntime(input).pipe(
          Effect.map((runtime) => ({
            ...runtime,
            prompt: (request) =>
              runtime
                .prompt(request)
                .pipe(Effect.tap((response) => Deferred.succeed(answered, response.stopReason))),
          })),
        ),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("devin-compact-resume");
          const input = {
            provider: "devin",
            cwd,
            threadId,
            runtimeMode: "approval-required",
          } as const;
          const session = yield* adapter.startSession(input);
          const cursor = parseDevinResumeCursor(session.resumeCursor);
          if (!cursor) throw new Error("Devin did not return a resume cursor");
          const compacting = yield* adapter.compactThread!(threadId).pipe(Effect.forkScoped);
          const reason = yield* Deferred.await(answered).pipe(
            Effect.raceFirst(Fiber.join(compacting)),
          );
          expect(reason).toBe("end_turn");
          expect(compacting.pollUnsafe()).toBeUndefined();
          yield* Fiber.interrupt(compacting);
          expect(yield* adapter.hasSession(threadId)).toBe(false);
          const resumed = yield* adapter.startSession({
            ...input,
            resumeCursor: session.resumeCursor,
          });
          expect(parseDevinResumeCursor(resumed.resumeCursor)?.sessionId).toBe(cursor.sessionId);
          yield* adapter.stopSession(threadId);
        }).pipe(Effect.scoped, Effect.provide(layer)),
      );
    }),
);

function inventoryRuntime(binaryPath: string, cwd: string, resumeSessionId?: string) {
  return Effect.gen(function* () {
    const runtime = yield* makeDevinAcpRuntime({
      childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
      devinSettings: { binaryPath, processModel: "in-process" },
      runtimeMode: "approval-required",
      cwd,
      clientInfo: { name: "Synara inventory probe", version: "0.0.0" },
      newSessionMeta: { "cognition.ai/persistOnCreate": true },
      ...(resumeSessionId ? { resumeSessionId } : {}),
    });
    const { sessionId } = yield* runtime.start();
    if (resumeSessionId) expect(sessionId).toBe(resumeSessionId);
    return { runtime, sessionId };
  });
}

it.runIf(process.env.SYNARA_DEVIN_INVENTORY_PROBE === "1")(
  "replaces workspace roots on native resume without moving or duplicating the session",
  () =>
    withDevinProfile(async (project, binaryPath) => {
      const cwd = await realpath(project);
      const first = join(cwd, "extra café");
      const second = join(cwd, "other");
      const observer = join(cwd, "observer");
      for (const directory of [first, second, observer]) await mkdir(directory);
      const decodeInventory = Schema.decodeUnknownSync(
        Schema.Struct({
          sessions: Schema.Array(
            Schema.Struct({
              sessionId: Schema.String,
              cwd: Schema.String,
              additionalDirectories: Schema.optional(Schema.Array(Schema.String)),
              _meta: Schema.Struct({ "cognition.ai/isLocked": Schema.Boolean }),
            }),
          ),
        }),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("devin-inventory-roots");
          const input = {
            provider: "devin",
            threadId,
            cwd,
            runtimeMode: "approval-required",
          } as const;
          // Observe the adapter from a separate CLI process, including after it releases the lock.
          const { runtime } = yield* inventoryRuntime(binaryPath, observer);
          const list = (directory: string) =>
            runtime.request("session/list", { cwd: directory }).pipe(Effect.map(decodeInventory));
          const created = yield* adapter.startSession({
            ...input,
            additionalDirectories: [first, second],
          });
          const cursor = parseDevinResumeCursor(created.resumeCursor);
          if (!cursor) throw new Error("Devin did not return a resume cursor");
          const verify = (roots: readonly string[], locked: boolean) =>
            Effect.gen(function* () {
              const { sessions } = yield* list(cwd);
              expect(sessions).toMatchObject([
                { sessionId: cursor.sessionId, cwd, _meta: { "cognition.ai/isLocked": locked } },
              ]);
              expect(sessions[0]?.additionalDirectories ?? []).toEqual(roots);
            });
          yield* verify([first, second], true);
          for (const directory of [first, second])
            expect((yield* list(directory)).sessions).toEqual([]);
          yield* adapter.stopSession(threadId);
          yield* verify([first, second], false);
          for (const roots of [[second], []]) {
            const resumed = yield* adapter.startSession({
              ...input,
              resumeCursor: created.resumeCursor,
              ...(roots.length ? { additionalDirectories: roots } : {}),
            });
            expect(parseDevinResumeCursor(resumed.resumeCursor)?.sessionId).toBe(cursor.sessionId);
            yield* verify(roots, true);
            yield* adapter.stopSession(threadId);
            yield* verify(roots, false);
          }
        }).pipe(Effect.scoped, Effect.provide(cliLayer(cwd, binaryPath))),
      );
    }),
);

it.runIf(process.env.SYNARA_DEVIN_INVENTORY_PROBE === "1")(
  "reopens the correct native session when nested workspaces share a session title",
  () =>
    withDevinProfile(async (project, binaryPath) => {
      const cwd = await realpath(project);
      const nested = join(cwd, "projeto café");
      await mkdir(nested);
      const list = (directory: string) =>
        Effect.promise(async (signal) => {
          const stdout = await new Promise<string>((resolve, reject) => {
            execProcessFile(
              binaryPath,
              ["list", "--format", "json", "--process-model", "in-process"],
              {
                cwd: directory,
                signal,
                encoding: "utf8",
                env: buildDevinCliEnvironment(process.env),
              },
              (error, text) => (error ? reject(error) : resolve(text)),
            );
          });
          return JSON.parse(stdout) as unknown;
        });
      await Effect.runPromise(
        Effect.gen(function* () {
          const title = "Revisão do café";
          const create = (directory: string) =>
            Effect.scoped(
              Effect.gen(function* () {
                const { runtime, sessionId } = yield* inventoryRuntime(binaryPath, directory);
                const renamed = yield* runtime.prompt({
                  prompt: [{ type: "text", text: `/rename ${title}` }],
                });
                expect(renamed.stopReason).toBe("end_turn");
                const inventory = yield* runtime.request("session/list", { cwd: directory });
                expect(inventory).toMatchObject({
                  sessions: [{ sessionId, cwd: directory, title }],
                });
                return sessionId;
              }),
            );
          const childId = yield* create(nested);
          const id = yield* create(cwd);
          expect(id).not.toBe(childId);
          expect(yield* list(cwd)).toMatchObject([{ id, working_directory: cwd, title }]);
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("devin-native-reopen");
          const resumed = yield* adapter.startSession({
            threadId,
            cwd,
            provider: "devin",
            runtimeMode: "approval-required",
            resumeCursor: { schemaVersion: DEVIN_RESUME_VERSION, sessionId: id },
          });
          expect(parseDevinResumeCursor(resumed.resumeCursor)?.sessionId).toBe(id);
          yield* adapter.stopSession(threadId);
          expect(yield* list(cwd)).toMatchObject([{ id, working_directory: cwd, title }]);
          expect(yield* list(nested)).toMatchObject([
            { id: childId, working_directory: nested, title },
          ]);
        }).pipe(Effect.scoped, Effect.provide(cliLayer(cwd, binaryPath))),
      );
    }),
);

it.runIf(process.env.SYNARA_DEVIN_INVENTORY_PROBE === "1")(
  "reopens a session beyond the first ACP page without crossing workspace boundaries",
  () =>
    withDevinProfile(async (project, binaryPath) => {
      const cwd = await realpath(project);
      const nested = join(cwd, "nested");
      await mkdir(nested);
      const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ sessionId: Schema.String }));
      const decodePage = Schema.decodeUnknownSync(
        Schema.Struct({
          sessions: Schema.Array(Schema.Struct({ sessionId: Schema.String, cwd: Schema.String })),
          nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const expected = new Set<string>();
          // session/close can leave the ID locked until the creating process exits.
          const childId = yield* Effect.scoped(
            Effect.gen(function* () {
              const { runtime, sessionId: nestedId } = yield* inventoryRuntime(binaryPath, nested);
              for (let index = 0; index < 51; index++) {
                const { sessionId } = decodeSession(
                  yield* runtime.request("session/new", {
                    cwd,
                    mcpServers: [],
                    _meta: { "cognition.ai/persistOnCreate": true },
                  }),
                );
                expected.add(sessionId);
                yield* runtime.request("session/close", { sessionId });
              }
              expect(expected.size).toBe(51);
              return nestedId;
            }),
          );
          const inventory = Effect.scoped(
            Effect.gen(function* () {
              const { runtime } = yield* inventoryRuntime(binaryPath, nested, childId);
              expect(yield* runtime.request("session/list", { cwd: nested })).toMatchObject({
                sessions: [{ sessionId: childId, cwd: nested }],
              });
              const ids = new Set<string>();
              let cursor: string | undefined;
              let laterId: string | undefined;
              do {
                const page = decodePage(
                  yield* runtime.request("session/list", {
                    cwd,
                    ...(cursor !== undefined ? { cursor } : {}),
                  }),
                );
                // Require forward progress even if the provider repeats a cursor.
                expect(page.sessions.length).toBeGreaterThan(0);
                for (const row of page.sessions) {
                  expect(row.cwd).toBe(cwd);
                  expect(expected.has(row.sessionId)).toBe(true);
                  expect(ids.has(row.sessionId)).toBe(false);
                  ids.add(row.sessionId);
                  if (cursor !== undefined) laterId = row.sessionId;
                }
                cursor = page.nextCursor ?? undefined;
              } while (cursor !== undefined);
              expect(ids).toEqual(expected);
              if (!laterId) throw new Error("Expected a session on a later ACP page");
              return laterId;
            }),
          );
          const sessionId = yield* inventory;
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("devin-paged-reopen");
          const resumed = yield* adapter.startSession({
            threadId,
            cwd,
            provider: "devin",
            runtimeMode: "approval-required",
            resumeCursor: { schemaVersion: DEVIN_RESUME_VERSION, sessionId },
          });
          expect(parseDevinResumeCursor(resumed.resumeCursor)?.sessionId).toBe(sessionId);
          yield* adapter.stopSession(threadId);
          yield* inventory;
        }).pipe(Effect.scoped, Effect.provide(cliLayer(cwd, binaryPath))),
      );
    }),
);
