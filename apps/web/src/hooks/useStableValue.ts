import { useRef } from "react";

/** The cache ref is read and written during render on purpose; React Compiler cannot verify it and skips this hook, so it is isolated here. */
export function useStableValue<T>(value: T, isEqual: (previous: T, next: T) => boolean): T {
  const cacheRef = useRef(value);
  if (cacheRef.current !== value && !isEqual(cacheRef.current, value)) {
    cacheRef.current = value;
  }
  return cacheRef.current;
}

export function setsEqual<T>(previous: ReadonlySet<T>, next: ReadonlySet<T>): boolean {
  if (previous.size !== next.size) return false;
  for (const value of next) {
    if (!previous.has(value)) return false;
  }
  return true;
}

export function mapsEqual<K, V>(previous: ReadonlyMap<K, V>, next: ReadonlyMap<K, V>): boolean {
  if (previous.size !== next.size) return false;
  for (const [key, value] of next) {
    if (previous.get(key) !== value || (value === undefined && !previous.has(key))) return false;
  }
  return true;
}
