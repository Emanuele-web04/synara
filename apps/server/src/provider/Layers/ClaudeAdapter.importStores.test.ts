// Imports from a Claude account whose session store is not the server's own must
// read, copy and re-date inside that account's store, never the default one.
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId, type ProviderStartOptions } from "@synara/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, vi } from "vitest";

import { ServerConfig } from "../../config.ts";
import { publishPreparedClaudeImportCopy } from "../claudeImportCopy.ts";
import { claudeIsolatedHomePath } from "../claudeEnvironment.ts";
import { ProviderAdapterValidationError } from "../Errors.ts";
import { ClaudeAdapter } from "../Services/ClaudeAdapter.ts";
import { makeClaudeAdapterLive } from "./ClaudeAdapter.ts";

const COPY_THREAD_ID = ThreadId.makeUnsafe("thread-claude-import-copy");
const CREATED_AT = "2026-08-01T10:00:00.000Z";
const ANSWERED_AT = "2026-08-01T10:00:05.000Z";

let root: string;
let ambientStore: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "synara-claude-import-stores-")));
  ambientStore = path.join(root, "ambient", ".claude");
  mkdirSync(ambientStore, { recursive: true });
  vi.stubEnv("CLAUDE_CONFIG_DIR", ambientStore);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function writeTranscript(configDir: string, cwd: string) {
  const sessionId = randomUUID();
  const userUuid = randomUUID();
  const assistantUuid = randomUUID();
  const directory = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(directory, { recursive: true });
  const base = { sessionId, cwd, isSidechain: false, userType: "external", version: "2.1.0" };
  const rows = [
    {
      ...base,
      type: "user",
      uuid: userUuid,
      parentUuid: null,
      timestamp: CREATED_AT,
      message: { role: "user", content: "Explain the fixture" },
    },
    {
      ...base,
      type: "assistant",
      uuid: assistantUuid,
      parentUuid: userUuid,
      timestamp: ANSWERED_AT,
      message: {
        id: "msg_fixture",
        type: "message",
        role: "assistant",
        model: "claude-fixture",
        content: [{ type: "text", text: "Done" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
  ];
  const file = path.join(directory, `${sessionId}.jsonl`);
  const contents = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  writeFileSync(file, contents);
  return { sessionId, file, contents };
}

function transcriptFiles(configDir: string): string[] {
  const projects = path.join(configDir, "projects");
  if (!existsSync(projects)) return [];
  return readdirSync(projects, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(".jsonl"))
    .map((entry) => path.join(projects, entry));
}

function adapterLayer(baseDir: string) {
  const forkNativeSession = vi.fn(async () => {
    throw new Error("The server's default SDK store must not be used.");
  });
  const readNativeSessionMessages = vi.fn(async () => {
    throw new Error("The server's default SDK store must not be read.");
  });
  const layer = makeClaudeAdapterLive({ forkNativeSession, readNativeSessionMessages }).pipe(
    Layer.provideMerge(
      ServerConfig.layerTest(path.join(root, "cwd"), baseDir, {
        homeDir: path.join(root, "server-home"),
      }),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
  return { layer, forkNativeSession, readNativeSessionMessages };
}

describe("ClaudeAdapterLive forkThread imports from account-scoped stores", () => {
  it.effect.each([
    {
      name: "a non-default account",
      instanceId: "claude_work",
      claudeOptions: (): NonNullable<ProviderStartOptions["claudeAgent"]> => ({}),
      store: (stateDir: string) =>
        path.join(
          claudeIsolatedHomePath({ isolationRootDir: stateDir, providerInstanceId: "claude_work" }),
          ".claude",
        ),
    },
    {
      name: "the default account with a home path",
      instanceId: "claudeAgent",
      claudeOptions: () => ({ homePath: path.join(root, "work-home") }),
      store: () => path.join(root, "work-home", ".claude"),
    },
    {
      name: "the default account with an environment",
      instanceId: "claudeAgent",
      claudeOptions: () => ({ environment: { CLAUDE_CONFIG_DIR: path.join(root, "env-store") } }),
      store: () => path.join(root, "env-store"),
    },
  ])("copies inside the source store for $name", ({ instanceId, claudeOptions, store }) => {
    const baseDir = path.join(root, "synara");
    const { layer, forkNativeSession, readNativeSessionMessages } = adapterLayer(baseDir);
    return Effect.gen(function* () {
      const config = yield* ServerConfig;
      const accountStore = store(config.stateDir);
      const cwd = path.join(root, "project");
      mkdirSync(cwd, { recursive: true });
      const source = writeTranscript(accountStore, cwd);
      const adapter = yield* ClaudeAdapter;

      const copied = yield* adapter.forkThread!({
        threadId: COPY_THREAD_ID,
        sourceThreadId: ThreadId.makeUnsafe(source.sessionId),
        sourceResumeCursor: { resume: source.sessionId },
        sourceCwd: cwd,
        runtimeMode: "approval-required",
        modelSelection: { provider: "claudeAgent", instanceId, model: "claude-sonnet-5" },
        providerOptions: { claudeAgent: claudeOptions() },
        providerInstanceId: instanceId,
        requireCompletedSource: true,
      });

      const copyId = (copied.resumeCursor as { resume: string }).resume;
      yield* Effect.promise(() =>
        publishPreparedClaudeImportCopy({
          stateDir: config.stateDir,
          threadId: COPY_THREAD_ID,
          sourceConfigDir: accountStore,
          sourceSessionId: source.sessionId,
          sessionId: copyId,
        }),
      );
      assert.notEqual(copyId, source.sessionId);
      const copy = transcriptFiles(accountStore).find((file) => file.endsWith(`${copyId}.jsonl`));
      assert.ok(copy, "the copy lives in the account's own store");
      const copyRows = readFileSync(copy, "utf8")
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as { type?: string; timestamp?: string });
      assert.deepEqual(
        copyRows
          .filter((row) => row.type === "user" || row.type === "assistant")
          .map((row) => row.timestamp),
        [CREATED_AT, ANSWERED_AT],
      );
      assert.equal(readFileSync(source.file, "utf8"), source.contents);
      assert.deepEqual(transcriptFiles(ambientStore), []);
      assert.equal(forkNativeSession.mock.calls.length, 0);
      assert.equal(readNativeSessionMessages.mock.calls.length, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps the copy private and recovers its ID when binding has not committed", () => {
    const { layer } = adapterLayer(path.join(root, "synara"));
    return Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig;
      const cwd = path.join(root, "project");
      const store = path.join(root, "work-home", ".claude");
      mkdirSync(cwd, { recursive: true });
      const source = writeTranscript(store, cwd);
      const adapter = yield* ClaudeAdapter;
      const input = {
        threadId: COPY_THREAD_ID,
        sourceThreadId: ThreadId.makeUnsafe(source.sessionId),
        sourceResumeCursor: { resume: source.sessionId },
        sourceCwd: cwd,
        runtimeMode: "approval-required",
        providerOptions: { claudeAgent: { homePath: path.join(root, "work-home") } },
        requireCompletedSource: true,
      } as const;

      const first = yield* adapter.forkThread!(input);
      // A caller whose binding failed is allowed to retry without another SDK fork.
      const retried = yield* adapter.forkThread!(input);
      assert.deepEqual(retried.resumeCursor, first.resumeCursor);
      assert.deepEqual(transcriptFiles(store), [source.file]);
      const publish = () =>
        publishPreparedClaudeImportCopy({
          stateDir,
          threadId: COPY_THREAD_ID,
          sourceConfigDir: store,
          sourceSessionId: source.sessionId,
          sessionId: (retried.resumeCursor as { resume: string }).resume,
        });
      yield* Effect.promise(publish);
      yield* Effect.promise(publish);
      assert.lengthOf(transcriptFiles(store), 2);
      assert.equal(readFileSync(source.file, "utf8"), source.contents);
    }).pipe(Effect.provide(layer));
  });

  it.effect("copies inside the source account's store when the copy continues elsewhere", () => {
    const baseDir = path.join(root, "synara");
    const { layer, forkNativeSession, readNativeSessionMessages } = adapterLayer(baseDir);
    return Effect.gen(function* () {
      const config = yield* ServerConfig;
      const sourceStore = path.join(root, "home-account", ".claude");
      const destinationStore = path.join(
        claudeIsolatedHomePath({
          isolationRootDir: config.stateDir,
          providerInstanceId: "claude_work",
        }),
        ".claude",
      );
      const cwd = path.join(root, "project");
      mkdirSync(cwd, { recursive: true });
      const source = writeTranscript(sourceStore, cwd);
      const adapter = yield* ClaudeAdapter;

      const copied = yield* adapter.forkThread!({
        threadId: COPY_THREAD_ID,
        sourceThreadId: ThreadId.makeUnsafe(source.sessionId),
        sourceResumeCursor: { resume: source.sessionId },
        sourceCwd: cwd,
        runtimeMode: "approval-required",
        modelSelection: {
          provider: "claudeAgent",
          instanceId: "claude_work",
          model: "claude-sonnet-5",
        },
        providerOptions: { claudeAgent: {} },
        providerInstanceId: "claude_work",
        importSource: {
          providerInstanceId: "claude_home",
          providerOptions: { claudeAgent: { homePath: path.join(root, "home-account") } },
        },
        requireCompletedSource: true,
      });

      const copyId = (copied.resumeCursor as { resume: string }).resume;
      yield* Effect.promise(() =>
        publishPreparedClaudeImportCopy({
          stateDir: config.stateDir,
          threadId: COPY_THREAD_ID,
          sourceConfigDir: sourceStore,
          sourceSessionId: source.sessionId,
          sessionId: copyId,
        }),
      );
      assert.ok(
        transcriptFiles(sourceStore).some((file) => file.endsWith(`${copyId}.jsonl`)),
        "the copy is made next to the original; the caller moves it",
      );
      assert.deepEqual(transcriptFiles(destinationStore), []);
      assert.deepEqual(transcriptFiles(ambientStore), []);
      assert.equal(readFileSync(source.file, "utf8"), source.contents);
      assert.equal(forkNativeSession.mock.calls.length, 0);
      assert.equal(readNativeSessionMessages.mock.calls.length, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps refusing ordinary forks of stopped account-scoped sessions", () => {
    const { layer, forkNativeSession } = adapterLayer(path.join(root, "synara"));
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter.forkThread!({
        threadId: COPY_THREAD_ID,
        sourceThreadId: ThreadId.makeUnsafe("stopped-source"),
        sourceResumeCursor: { resume: randomUUID() },
        runtimeMode: "approval-required",
        modelSelection: {
          provider: "claudeAgent",
          instanceId: "claude_work",
          model: "claude-sonnet-5",
        },
        providerInstanceId: "claude_work",
      }).pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.instanceOf(result.failure, ProviderAdapterValidationError);
      }
      assert.equal(forkNativeSession.mock.calls.length, 0);
    }).pipe(Effect.provide(layer));
  });
});
