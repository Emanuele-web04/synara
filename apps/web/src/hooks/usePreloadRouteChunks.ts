import { useEffect, useRef } from "react";
import { useRouter } from "@tanstack/react-router";

import { useStore } from "~/store";

const SETTINGS_PRELOAD_AFTER_HYDRATION_DELAY_MS = 2_500;

/** Settings (~547 KB) waits until the initial workspace snapshot has hydrated and settled. */
export function usePreloadRouteChunks() {
  const router = useRouter();

  useEffect(() => {
    const warmThreadChunk = async () => {
      try {
        // Preload the code without a speculative route match, which navigation can evict while its chunk is still loading.
        await router.loadRouteChunk(router.routesById["/_chat/$threadId"]);
      } catch {}
    };

    void warmThreadChunk();
  }, [router]);

  useWarmAfterHydration(() => {
    void Promise.resolve(router.loadRouteChunk(router.routesById["/_chat/settings"])).catch(
      () => undefined,
    );
  });
}

export function useWarmAfterHydration(warm: () => void) {
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const warmRef = useRef(warm);
  useEffect(() => {
    warmRef.current = warm;
  }, [warm]);

  useEffect(() => {
    if (!threadsHydrated) {
      return;
    }
    let idleCallbackId: number | null = null;
    const runWarm = () => {
      try {
        warmRef.current();
      } catch {
        // Warming is best-effort; the chunk still loads on demand.
      }
    };
    const timeoutId = setTimeout(() => {
      if (typeof requestIdleCallback === "function") {
        idleCallbackId = requestIdleCallback(runWarm, { timeout: 5000 });
        return;
      }
      runWarm();
    }, SETTINGS_PRELOAD_AFTER_HYDRATION_DELAY_MS);
    return () => {
      clearTimeout(timeoutId);
      if (idleCallbackId !== null && typeof cancelIdleCallback === "function") {
        cancelIdleCallback(idleCallbackId);
      }
    };
  }, [threadsHydrated]);
}
