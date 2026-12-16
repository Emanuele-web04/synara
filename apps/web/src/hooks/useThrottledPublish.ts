import { useEffect, useRef } from "react";

import { planThrottledCommit } from "./useThrottledStreamingValue";

/** Sends the first value at once, then at most one changed value per interval, always the latest. */
export function useThrottledPublish<T>(
  value: T,
  intervalMs: number,
  publish: (value: T) => void,
): void {
  const latestRef = useRef(value);
  const lastSentRef = useRef<string | null>(null);
  const lastSentAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    latestRef.current = value;
    if (timerRef.current) return;
    const send = () => {
      timerRef.current = null;
      const serialized = JSON.stringify(latestRef.current);
      if (serialized === lastSentRef.current) return;
      lastSentRef.current = serialized;
      lastSentAtRef.current = performance.now();
      publish(latestRef.current);
    };
    const plan = planThrottledCommit(lastSentAtRef.current, performance.now(), intervalMs);
    if (plan.immediate) send();
    else timerRef.current = setTimeout(send, plan.delayMs);
  }, [intervalMs, publish, value]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
    },
    [],
  );
}
