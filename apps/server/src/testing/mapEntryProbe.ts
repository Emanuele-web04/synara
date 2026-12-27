/** Finds private per-thread maps by what is written to them, so a leak test needs no accessor in production code. */
export function probeMapEntries(matches: (key: unknown, value: unknown) => boolean) {
  const descriptor = Object.getOwnPropertyDescriptor(Map.prototype, "set")!;
  const originalSet = descriptor.value as Map<unknown, unknown>["set"];
  const written = new Set<Map<unknown, unknown>>();
  const replaceSet = (set: Map<unknown, unknown>["set"]) => {
    // eslint-disable-next-line no-extend-native -- Tests restore it, and each test file has its own worker.
    Object.defineProperty(Map.prototype, "set", { ...descriptor, value: set });
  };
  replaceSet(function (this: Map<unknown, unknown>, key, value) {
    if (matches(key, value)) written.add(this);
    return originalSet.call(this, key, value);
  });
  return {
    written: () => written.size,
    retained: () =>
      [...written].filter((map) => [...map].some(([key, value]) => matches(key, value))).length,
    restore: () => replaceSet(originalSet),
  };
}
