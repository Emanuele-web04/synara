import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@synara/contracts";
import { Effect, Layer } from "effect";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { ServerConfig } from "../../config.ts";
import { resolveDevinBinaryPath } from "../acp/DevinAcpSupport.ts";
import { DEVIN_RESUME_VERSION, parseDevinResumeCursor } from "../devinResumeCursor.ts";
import { DevinAdapter } from "../Services/DevinAdapter.ts";
import { makeDevinAdapterLive } from "./DevinAdapter.ts";

afterEach(() => vi.unstubAllEnvs());

it.runIf(process.env.SYNARA_DEVIN_ACP_PROBE === "1")(
  "preserves a locked Devin CLI session and resumes it after the owner stops",
  async () => {
    const binaryPath = resolveDevinBinaryPath();
    const home = await mkdtemp(join(tmpdir(), "synara-devin-lock-"));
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
      const layer = makeDevinAdapterLive({ binaryPath, processModel: "in-process" }).pipe(
        Layer.provideMerge(ServerConfig.layerTest(cwd, { prefix: "devin-lock-" })),
        Layer.provideMerge(NodeServices.layer),
      );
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
            cause: { code: -32016, data: { "cognition.ai/errorKind": "session_not_found" } },
          });
          expect(yield* adapter.hasSession(threadId)).toBe(false);
          const resume = () =>
            adapter.startSession({ ...input, threadId, resumeCursor: session.resumeCursor });
          const busy = yield* Effect.flip(resume());
          expect(busy).toMatchObject({
            _tag: "ProviderAdapterProcessError",
            cause: {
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
        }).pipe(Effect.scoped, Effect.provide(layer)),
      );
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
