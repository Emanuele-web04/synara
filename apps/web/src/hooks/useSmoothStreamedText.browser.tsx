import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "vitest-browser-react";

import { useSmoothStreamedText } from "~/hooks/useSmoothStreamedText";

interface SmoothTextProps {
  readonly text: string;
  readonly isStreaming: boolean;
}

const LONG_DELTA = "x".repeat(1_200);

function renderSmoothText(initialProps: SmoothTextProps) {
  return renderHook(
    (props?: SmoothTextProps) =>
      useSmoothStreamedText(
        props?.text ?? initialProps.text,
        props?.isStreaming ?? initialProps.isStreaming,
      ),
    { initialProps },
  );
}

describe("useSmoothStreamedText", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows mount text immediately and reveals appended deltas gradually", async () => {
    const mountText = "Hello ";
    const hook = await renderSmoothText({ text: mountText, isStreaming: true });
    expect(hook.result.current).toBe(mountText);

    const full = mountText + LONG_DELTA;
    await hook.rerender({ text: full, isStreaming: true });
    expect(hook.result.current.length).toBeLessThan(full.length);
    expect(full.startsWith(hook.result.current)).toBe(true);

    let intermediate = "";
    await expect
      .poll(
        () => {
          const value = hook.result.current;
          if (value.length > mountText.length && value.length < full.length) {
            intermediate = value;
          }
          return intermediate.length > 0;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(full.startsWith(intermediate)).toBe(true);

    await expect.poll(() => hook.result.current, { timeout: 10_000 }).toBe(full);

    await hook.unmount();
  });

  it("snaps to the full text the instant streaming ends", async () => {
    const mountText = "Partial ";
    const hook = await renderSmoothText({ text: mountText, isStreaming: true });

    const full = mountText + LONG_DELTA;
    await hook.rerender({ text: full, isStreaming: true });
    expect(hook.result.current.length).toBeLessThan(full.length);

    await hook.rerender({ text: full, isStreaming: false });
    expect(hook.result.current).toBe(full);

    await hook.unmount();
  });

  it("resets instantly on a non-append replacement while streaming", async () => {
    const hook = await renderSmoothText({ text: "Original draft", isStreaming: true });
    expect(hook.result.current).toBe("Original draft");

    await hook.rerender({ text: "Rewritten from scratch", isStreaming: true });
    expect(hook.result.current).toBe("Rewritten from scratch");

    await hook.unmount();
  });

  it("returns the raw text under prefers-reduced-motion even while streaming", async () => {
    const originalMatchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) =>
      query === "(prefers-reduced-motion: reduce)"
        ? ({
            matches: true,
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          } as unknown as MediaQueryList)
        : originalMatchMedia(query),
    );

    const mountText = "Hello ";
    const hook = await renderSmoothText({ text: mountText, isStreaming: true });
    expect(hook.result.current).toBe(mountText);

    const full = mountText + LONG_DELTA;
    await hook.rerender({ text: full, isStreaming: true });
    expect(hook.result.current).toBe(full);

    await hook.unmount();
  });
});
