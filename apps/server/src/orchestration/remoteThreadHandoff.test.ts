// A provider session restarts between turns, so a settled conversation briefly
// reports its session as "starting" with no active turn. The export must wait
// that out instead of refusing a handoff that has nothing left in flight.
import { MessageId } from "@synara/contracts";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { awaitSettledTranscript, SOURCE_SETTLE_ATTEMPTS } from "./remoteThreadHandoff";
import type { ProjectionThreadHandoffRead } from "./Services/ProjectionSnapshotQuery";

const settled: ProjectionThreadHandoffRead = {
  status: "ready",
  transcript: {
    title: "Handoff source fixture",
    sourceProvider: "codex",
    messages: [
      {
        messageId: MessageId.makeUnsafe("message-1"),
        role: "user",
        text: "Finish the parser update.",
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    ],
  },
};

it("waits out a conversation that only looks busy while its session restarts", async () => {
  const reads: ReadonlyArray<ProjectionThreadHandoffRead> = [
    { status: "busy" },
    { status: "busy" },
    settled,
  ];
  let calls = 0;
  const transcript = await Effect.runPromise(
    awaitSettledTranscript(() =>
      Effect.sync(() => {
        calls += 1;
        return reads[Math.min(calls, reads.length) - 1]!;
      }),
    ),
  );
  expect(transcript).toBe(settled);
  expect(calls).toBe(3);
});

it("still reports a conversation whose turn stays in progress", async () => {
  let calls = 0;
  const transcript = await Effect.runPromise(
    awaitSettledTranscript(() =>
      Effect.sync(() => {
        calls += 1;
        return { status: "busy" } as const satisfies ProjectionThreadHandoffRead;
      }),
    ),
  );
  expect(transcript).toEqual({ status: "busy" });
  expect(calls).toBe(SOURCE_SETTLE_ATTEMPTS);
});
