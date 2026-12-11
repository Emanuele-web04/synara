import { afterEach, expect, it, vi } from "vitest";
import { getCachedSyntaxHighlightedHtml, scheduleSyntaxHighlight } from "./syntaxHighlighting";

vi.mock("@pierre/diffs", () => ({
  resolveLanguages: async () => [],
  resolveThemes: async () => [],
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("drops superseded work and caches only delivered settled blocks", async () => {
  vi.useFakeTimers();
  const worker = {
    postMessage: vi.fn(),
    terminate: vi.fn(),
    onmessage: (_: { data: string }) => {},
  };
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        return worker;
      }
    },
  );
  const createJob = (code: string) => ({
    code,
    cacheKey: code,
    language: "js",
    themeName: "github-dark" as const,
    cacheResult: true,
    onHighlighted: vi.fn(),
  });
  const first = createJob("first");
  const superseded = createJob("superseded");
  const latest = createJob("latest");
  const cancelFirst = scheduleSyntaxHighlight(first);
  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledTimes(1));
  const cancelQueued = scheduleSyntaxHighlight(superseded);
  scheduleSyntaxHighlight(latest);
  cancelFirst();
  cancelQueued();
  worker.onmessage({ data: "stale" });
  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledTimes(2));
  expect(worker.postMessage.mock.calls.map(([job]) => job.code)).toEqual(["first", "latest"]);
  expect(first.onHighlighted).not.toHaveBeenCalled();
  expect(getCachedSyntaxHighlightedHtml(first.cacheKey)).toBeNull();
  worker.onmessage({ data: "highlighted" });
  await Promise.resolve();
  expect(latest.onHighlighted).toHaveBeenCalledWith("highlighted");
  expect(getCachedSyntaxHighlightedHtml(latest.cacheKey)).toBe("highlighted");
  await vi.runAllTimersAsync();
  expect(worker.terminate).toHaveBeenCalledOnce();
});
