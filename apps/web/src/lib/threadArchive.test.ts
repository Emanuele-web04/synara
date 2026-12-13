// FILE: threadArchive.test.ts
// Purpose: Verifies archive receipts and recognition of the already-unarchived invariant.
// Layer: Web lib test
// Exports: Vitest cases for threadArchive helpers

import { ThreadId } from "@synara/contracts";
import { THREAD_NOT_ARCHIVED_INVARIANT_MARKER } from "@synara/shared/errorMessages";
import { assert, describe, expect, it, vi } from "vitest";

import { archiveThreadFromClient, isThreadAlreadyUnarchivedError } from "./threadArchive";

const THREAD_ID = ThreadId.makeUnsafe("thread-archive");

describe("threadArchive client helpers", () => {
  it("returns the archive event sequence used by delayed cleanup", async () => {
    const dispatchCommand = vi.fn(async () => ({ sequence: 42 }));
    await expect(archiveThreadFromClient({ dispatchCommand }, THREAD_ID)).resolves.toBe(42);
    expect(dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({ type: "thread.archive", threadId: THREAD_ID }),
    );
    expect(dispatchCommand.mock.calls[0]).not.toHaveProperty([0, "includeAgentCreatedChildren"]);
  });
  it("asks the server to take agent-created children along only when requested", async () => {
    const dispatchCommand = vi.fn(async () => ({ sequence: 7 }));
    await archiveThreadFromClient({ dispatchCommand }, THREAD_ID, {
      includeAgentCreatedChildren: true,
    });
    expect(dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: THREAD_ID, includeAgentCreatedChildren: true }),
    );
  });
  it("recognizes the already-unarchived invariant returned by the server", () => {
    // Build the message from the shared marker so this stays coupled to the
    // exact phrase the server embeds (see commandInvariants.requireThreadArchived).
    const error = new Error(
      `Orchestration command invariant failed (thread.unarchive): Thread '${THREAD_ID}' ${THREAD_NOT_ARCHIVED_INVARIANT_MARKER} 'thread.unarchive'.`,
    );

    assert.equal(isThreadAlreadyUnarchivedError(error, THREAD_ID), true);
  });

  it("does not treat unrelated invariant errors as already restored", () => {
    const error = new Error(
      "Orchestration command invariant failed (thread.archive): Thread 'thread-archive' is already archived and cannot handle command 'thread.archive'.",
    );

    assert.equal(isThreadAlreadyUnarchivedError(error, THREAD_ID), false);
  });
});
