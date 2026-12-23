import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { scheduleAfterNextPaint } from "../components/chat/deferredChatMount";
import { useStableCallback } from "./useStableCallback";

export function useOptimisticTabSelection<Key extends string>(input: {
  activeKey: Key;
  hasTab: (key: Key) => boolean;
  activate: (key: Key) => Promise<unknown>;
}): { shownKey: Key; select: (key: Key) => void; cancel: () => void } {
  const { activeKey, hasTab, activate } = input;
  const [pending, setPending] = useState<{ from: Key; to: Key } | null>(null);
  const cancelPendingRef = useRef<(() => void) | null>(null);
  const activationRef = useRef<Promise<unknown> | null>(null);

  const cancel = useCallback(() => {
    cancelPendingRef.current?.();
    cancelPendingRef.current = null;
    setPending(null);
  }, []);

  useLayoutEffect(() => {
    if (cancelPendingRef.current) cancel();
    return () => cancelPendingRef.current?.();
  }, [activeKey, cancel]);

  const shownKey = pending?.from === activeKey && hasTab(pending.to) ? pending.to : activeKey;

  const activatePending = useStableCallback((from: Key, key: Key) => {
    if (activeKey !== from || !hasTab(key)) {
      cancel();
      return;
    }
    const activation = activate(key);
    activationRef.current = activation;
    void activation.finally(() => {
      if (activationRef.current !== activation) return;
      activationRef.current = null;
      setPending((current) => (current?.from === from && current.to === key ? null : current));
    });
  });

  const select = (key: Key) => {
    cancelPendingRef.current?.();
    cancelPendingRef.current = null;
    // Give the router the latest click before an earlier navigation can commit and cancel a newer after-paint callback.
    if (activationRef.current) {
      setPending({ from: activeKey, to: key });
      activatePending(activeKey, key);
      return;
    }
    if (key === activeKey) {
      setPending(null);
      return;
    }
    setPending({ from: activeKey, to: key });
    cancelPendingRef.current = scheduleAfterNextPaint(window, () => {
      cancelPendingRef.current = null;
      activatePending(activeKey, key);
    });
  };

  return { shownKey, select, cancel };
}
