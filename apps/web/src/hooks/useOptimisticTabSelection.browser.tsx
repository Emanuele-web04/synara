// FILE: useOptimisticTabSelection.browser.tsx
// Purpose: Covers optimistic tab selection when no route tab is active yet.

import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { renderHook } from "vitest-browser-react";

import { useOptimisticTabSelection } from "./useOptimisticTabSelection";

it("selects a tab optimistically when the active key is null", async () => {
  const activate = vi.fn().mockResolvedValue(undefined);
  const hook = await renderHook(() =>
    useOptimisticTabSelection({
      activeKey: null,
      hasTab: (key) => key === "thread-a",
      activate,
    }),
  );
  try {
    expect(hook.result.current.shownKey).toBeNull();
    flushSync(() => hook.result.current.select("thread-a"));
    expect(hook.result.current.shownKey).toBe("thread-a");
    await vi.waitFor(() => expect(activate).toHaveBeenCalledWith("thread-a"));
    await vi.waitFor(() => expect(hook.result.current.shownKey).toBeNull());
  } finally {
    await hook.unmount();
  }
});
