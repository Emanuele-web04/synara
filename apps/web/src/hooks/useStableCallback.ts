import { useCallback, useLayoutEffect, useRef } from "react";

/** The latest closure is stored in a layout effect, so a child calling the result during render or its own layout effect sees the previous one. */
export function useStableCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result {
  const callbackRef = useRef(callback);
  useLayoutEffect(() => {
    callbackRef.current = callback;
  });
  return useCallback((...args: Args) => callbackRef.current(...args), []);
}
