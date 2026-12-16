import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "vitest-browser-react";

import { useThrottledPublish } from "./useThrottledPublish";

const INTERVAL_MS = 200;

describe("useThrottledPublish", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const render = (publish: (value: { text: string }) => void) =>
    renderHook(
      (props?: { text: string }) =>
        useThrottledPublish({ text: props?.text ?? "a" }, INTERVAL_MS, publish),
      { initialProps: { text: "a" } },
    );

  it("sends the first value at once and only the latest of a burst after it", async () => {
    const publish = vi.fn();
    const hook = await render(publish);
    expect(publish.mock.calls).toEqual([[{ text: "a" }]]);
    await hook.rerender({ text: "ab" });
    await hook.rerender({ text: "abc" });
    expect(publish).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2), { timeout: INTERVAL_MS * 4 });
    expect(publish).toHaveBeenLastCalledWith({ text: "abc" });
    await hook.unmount();
  });

  it("skips an equal value and sends the next change without waiting", async () => {
    const publish = vi.fn();
    const hook = await render(publish);
    await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS + 50));
    await hook.rerender({ text: "a" });
    expect(publish).toHaveBeenCalledTimes(1);
    await hook.rerender({ text: "b" });
    expect(publish).toHaveBeenCalledTimes(2);
    await hook.unmount();
  });

  it("sends nothing after it unmounts", async () => {
    const publish = vi.fn();
    const hook = await render(publish);
    await hook.rerender({ text: "ab" });
    await hook.unmount();
    await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS + 50));
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
