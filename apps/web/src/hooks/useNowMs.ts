import { useEffect, useState } from "react";
import { startVisibleInterval } from "../lib/visibleInterval";

/** Pauses with the page unless `whileHidden` says something outside it shows the time. */
export function useNowMs(
  enabled: boolean,
  intervalMs = 1_000,
  options?: { whileHidden?: boolean },
): number {
  const whileHidden = options?.whileHidden ?? false;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const tick = () => {
      setNowMs(Date.now());
    };
    if (!whileHidden) return startVisibleInterval(tick, intervalMs);
    const refreshId = window.setTimeout(tick, 0);
    const intervalId = window.setInterval(tick, intervalMs);
    return () => {
      window.clearTimeout(refreshId);
      window.clearInterval(intervalId);
    };
  }, [enabled, intervalMs, whileHidden]);

  return nowMs;
}
