export function exponentialBackoffMs(failures: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.min(Math.max(0, failures - 1), 30));
}

export function jitterMs(
  ms: number,
  options: { readonly spread?: number; readonly towards?: "both" | "shorter" } = {},
  random: () => number = Math.random,
): number {
  const spread = options.spread ?? 0.1;
  return options.towards === "shorter"
    ? ms * (1 - spread * random())
    : ms * (1 - spread + 2 * spread * random());
}
