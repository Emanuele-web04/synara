import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const codeToHtmlMock = vi.fn((code: string, options: { lang: string; theme: string }) => {
  return `<pre class="shiki" data-lang="${options.lang}"><code>${code}</code></pre>`;
});

vi.mock("@pierre/diffs", () => ({
  getSharedHighlighter: vi.fn(async () => ({
    codeToHtml: codeToHtmlMock,
  })),
}));

import { resolveDiffThemeName } from "./diffTheme";
import {
  createSyntaxHighlightCacheKey,
  getCachedSyntaxHighlightedHtml,
  resetSyntaxHighlightingSchedulerForTest,
  scheduleSyntaxHighlight,
} from "./syntaxHighlighting";

const DARK_THEME = resolveDiffThemeName("dark");

describe("scheduleSyntaxHighlight", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    codeToHtmlMock.mockClear();
    resetSyntaxHighlightingSchedulerForTest();
  });

  afterEach(() => {
    resetSyntaxHighlightingSchedulerForTest();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("highlights asynchronously outside render and caches settled results", async () => {
    const cacheKey = createSyntaxHighlightCacheKey("const x = 1;", "ts", DARK_THEME);
    const onHighlighted = vi.fn();

    scheduleSyntaxHighlight({
      cacheKey,
      code: "const x = 1;",
      language: "ts",
      themeName: DARK_THEME,
      cacheResult: true,
      onHighlighted,
    });

    // Never runs synchronously during render.
    expect(onHighlighted).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();

    expect(onHighlighted).toHaveBeenCalledTimes(1);
    expect(onHighlighted.mock.calls[0]?.[0]).toContain("const x = 1;");
    expect(getCachedSyntaxHighlightedHtml(cacheKey)).toContain("const x = 1;");
  });

  it("yields when user input is pending and resumes once input clears", async () => {
    let inputPending = true;
    vi.stubGlobal("navigator", {
      scheduling: {
        isInputPending: () => inputPending,
      },
    });

    const onHighlighted = vi.fn();
    scheduleSyntaxHighlight({
      cacheKey: createSyntaxHighlightCacheKey("let y = 2;", "ts", DARK_THEME),
      code: "let y = 2;",
      language: "ts",
      themeName: DARK_THEME,
      cacheResult: true,
      onHighlighted,
    });

    await vi.advanceTimersByTimeAsync(16);
    expect(onHighlighted).not.toHaveBeenCalled();

    inputPending = false;
    await vi.runAllTimersAsync();

    expect(onHighlighted).toHaveBeenCalledTimes(1);
  });

  it("skips cancelled jobs without invoking Shiki", async () => {
    const onHighlighted = vi.fn();
    const cancel = scheduleSyntaxHighlight({
      cacheKey: createSyntaxHighlightCacheKey("let z = 3;", "ts", DARK_THEME),
      code: "let z = 3;",
      language: "ts",
      themeName: DARK_THEME,
      cacheResult: false,
      onHighlighted,
    });

    cancel();
    await vi.runAllTimersAsync();

    expect(onHighlighted).not.toHaveBeenCalled();
    expect(codeToHtmlMock).not.toHaveBeenCalled();
  });
});
