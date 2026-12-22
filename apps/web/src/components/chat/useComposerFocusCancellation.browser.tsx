import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "vitest-browser-react";

import {
  cancelPendingComposerFocus,
  useComposerFocusRequestStore,
} from "~/composerFocusRequestStore";
import { useComposerFocusCancellation } from "./useComposerFocusCancellation";

interface Props {
  readonly enabled: boolean;
  readonly isFocusedPane: boolean;
}

async function mountHook(initialProps: Props) {
  const pendingFocusRef = { current: true };
  const hook = await renderHook(
    (props?: Props) =>
      useComposerFocusCancellation({
        enabled: props?.enabled ?? initialProps.enabled,
        isFocusedPane: props?.isFocusedPane ?? initialProps.isFocusedPane,
        pendingFocusRef,
      }),
    { initialProps },
  );
  return { hook, pendingFocusRef };
}

describe("useComposerFocusCancellation", () => {
  beforeEach(() => {
    useComposerFocusRequestStore.setState(useComposerFocusRequestStore.getInitialState(), true);
  });

  afterEach(() => {
    useComposerFocusRequestStore.setState(useComposerFocusRequestStore.getInitialState(), true);
  });

  it("keeps an owed focus until the user leaves typing, then drops it", async () => {
    // A cancel from before the composer mounted does not drop a focus owed now.
    cancelPendingComposerFocus();
    const { hook, pendingFocusRef } = await mountHook({ enabled: true, isFocusedPane: true });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(pendingFocusRef.current).toBe(true);
      cancelPendingComposerFocus();
      await expect.poll(() => pendingFocusRef.current).toBe(false);
    } finally {
      await hook.unmount();
    }
  });

  it("drops an owed focus when its pane stops being the focused one", async () => {
    const { hook, pendingFocusRef } = await mountHook({ enabled: true, isFocusedPane: true });
    try {
      await hook.rerender({ enabled: true, isFocusedPane: false });
      await expect.poll(() => pendingFocusRef.current).toBe(false);
    } finally {
      await hook.unmount();
    }
  });

  it("leaves a default composer's focus alone", async () => {
    const { hook, pendingFocusRef } = await mountHook({ enabled: false, isFocusedPane: false });
    try {
      cancelPendingComposerFocus();
      await hook.rerender({ enabled: false, isFocusedPane: false });
      expect(pendingFocusRef.current).toBe(true);
    } finally {
      await hook.unmount();
    }
  });
});
