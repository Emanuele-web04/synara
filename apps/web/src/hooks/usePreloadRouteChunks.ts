import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";

import { useStore } from "~/store";

const SETTINGS_PRELOAD_AFTER_HYDRATION_DELAY_MS = 2_500;

/** Warms the programmatic routes that do not get Link intent preloading.
 *  New chat needs its chunk immediately. Settings (~547 KB) waits until after
 *  the initial workspace snapshot has hydrated and settled. */
export function usePreloadRouteChunks() {
  const router = useRouter();
  const threadsHydrated = useStore((store) => store.threadsHydrated);

  useEffect(() => {
    const warmThreadChunk = async () => {
      try {
        // Preload the code without a speculative route match. Navigation can
        // evict a component-only match while its chunk is still loading.
        await router.loadRouteChunk(router.routesById["/_chat/$threadId"]);
      } catch {
        // Warming is best-effort; navigation loads the route on demand.
      }
    };

    // Start before idle callbacks so the first New chat can reuse this load.
    void warmThreadChunk();
  }, [router]);

  useEffect(() => {
    if (!threadsHydrated) {
      return;
    }
    let idleCallbackId: number | null = null;
    const warmSettingsChunk = () => {
      void Promise.resolve(router.loadRouteChunk(router.routesById["/_chat/settings"])).catch(
        () => undefined,
      );
    };
    const timeoutId = setTimeout(() => {
      if (typeof requestIdleCallback === "function") {
        idleCallbackId = requestIdleCallback(warmSettingsChunk, { timeout: 5000 });
        return;
      }
      warmSettingsChunk();
    }, SETTINGS_PRELOAD_AFTER_HYDRATION_DELAY_MS);
    return () => {
      clearTimeout(timeoutId);
      if (idleCallbackId !== null && typeof cancelIdleCallback === "function") {
        cancelIdleCallback(idleCallbackId);
      }
    };
  }, [router, threadsHydrated]);
}
