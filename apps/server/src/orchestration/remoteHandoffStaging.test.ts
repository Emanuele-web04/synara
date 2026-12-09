// Verifies the disk offset that lets a replacement controller connection
// continue a partially transferred artifact without duplicating bytes.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  REMOTE_THREAD_HANDOFF_GIT_CHUNK_BYTES,
  REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE,
  ThreadId,
} from "@synara/contracts";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { makeRemoteHandoffStaging } from "./remoteHandoffStaging";

it("resumes a binary handoff after a process restart and rejects a duplicate chunk", async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "synara-handoff-staging-"));
  const root = path.join(directory, "staging");
  const worktreesDir = path.join(directory, "worktrees");
  const key = "a".repeat(64);
  const first = randomBytes(REMOTE_THREAD_HANDOFF_GIT_CHUNK_BYTES);
  const second = randomBytes(23);
  const bytes = first.length + second.length;
  const threadId = ThreadId.makeUnsafe("destination-thread");
  const sha = "b".repeat(40);
  try {
    const original = makeRemoteHandoffStaging(root, worktreesDir);
    const initialStage = original.paths("destination", key);
    await Effect.runPromise(original.reserve(initialStage));
    await Effect.runPromise(
      original.write(initialStage, {
        kind: "destination",
        commandId: CommandId.makeUnsafe("handoff-operation"),
        threadId,
        workspaceRoot: directory,
        snapshot: {
          artifact: {
            baseCommit: sha,
            headCommit: sha,
            indexCommit: sha,
            worktreeCommit: sha,
            bytes,
            sha256: "c".repeat(64),
          },
          destinationHead: sha,
          relativeDirectory: "",
          transcript: {
            source: {
              environmentId: EnvironmentId.makeUnsafe("source"),
              threadId: ThreadId.makeUnsafe("original"),
            },
            sourceProvider: "codex",
            title: "Handoff",
            messages: [
              {
                messageId: MessageId.makeUnsafe("message"),
                role: "user",
                text: "Continue",
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
        },
      }),
    );
    await Effect.runPromise(original.appendChunk(initialStage, 0, bytes, first.toString("base64")));

    const restarted = makeRemoteHandoffStaging(root, worktreesDir);
    const resumedStage = restarted.paths("destination", key);
    await expect(
      Effect.runPromise(
        restarted.readDestination(resumedStage, ThreadId.makeUnsafe("changed-intent")),
      ),
    ).rejects.toMatchObject({ code: REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE });
    expect(
      await Effect.runPromise(restarted.readDestination(resumedStage, threadId)),
    ).toMatchObject({ threadId });
    await expect(
      Effect.runPromise(restarted.appendChunk(resumedStage, 0, bytes, first.toString("base64"))),
    ).rejects.toThrow("offset changed");
    const offset = await Effect.runPromise(restarted.artifactSize(resumedStage));
    expect(offset).toBe(first.length);
    await Effect.runPromise(
      restarted.appendChunk(resumedStage, offset, bytes, second.toString("base64")),
    );
    expect(await fs.readFile(resumedStage.artifactPath)).toEqual(Buffer.concat([first, second]));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
