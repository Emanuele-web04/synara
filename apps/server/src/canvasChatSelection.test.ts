import type { CanvasChatSelectionInput } from "@synara/contracts";
import { ThreadId } from "@synara/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readCanvasChatSelection, setCanvasChatSelection } from "./canvasChatSelection";
import { probeMapEntries } from "./testing/mapEntryProbe";

const TTL_MS = 30 * 60 * 1000;

function selection(threadId: string, items = [{ frameId: "frame", layerId: null }]) {
  return {
    threadId: ThreadId.makeUnsafe(threadId),
    pageId: "page",
    items,
  } as unknown as CanvasChatSelectionInput;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("drops expired selections of other threads on the next write", () => {
  const abandoned = probeMapEntries((key) => key === "canvas-abandoned");
  try {
    setCanvasChatSelection(selection("canvas-abandoned"));
    vi.advanceTimersByTime(TTL_MS);
    setCanvasChatSelection(selection("canvas-recent"));
    expect(abandoned.retained()).toBe(1);

    vi.advanceTimersByTime(1);
    setCanvasChatSelection(selection("canvas-other", []));
    expect(abandoned.retained()).toBe(0);
    expect(readCanvasChatSelection(ThreadId.makeUnsafe("canvas-recent"))).toMatchObject({
      pageId: "page",
    });
  } finally {
    abandoned.restore();
    setCanvasChatSelection(selection("canvas-recent", []));
  }
});
