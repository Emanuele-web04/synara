import { performance } from "node:perf_hooks";

const MAX_TICK_MS = 250;

/** After a stall, expired timers run before poll-phase I/O, so a plain setTimeout expires healthy work; each tick charges at most one interval. */
export function startEventLoopDeadline(
  budgetMs: number,
  onExpire: () => void,
  now: () => number = () => performance.now(),
): () => void {
  const tickMs = Math.max(1, Math.min(MAX_TICK_MS, Math.ceil(budgetMs / 4)));
  let spentMs = 0;
  let lastTickAt = now();
  const timer = setInterval(() => {
    const tickAt = now();
    spentMs += Math.min(Math.max(0, tickAt - lastTickAt), tickMs);
    lastTickAt = tickAt;
    if (spentMs < budgetMs) return;
    clearInterval(timer);
    onExpire();
  }, tickMs);
  timer.unref();
  return () => clearInterval(timer);
}
