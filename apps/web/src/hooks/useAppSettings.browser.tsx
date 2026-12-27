import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { expect, it } from "vitest";
import { renderHook } from "vitest-browser-react";
import { useAppSettings } from "~/appSettings";
import { APP_SETTINGS_STORAGE_KEY } from "~/appSettingsStorage";

it("a late settings mount preserves the first click enabling pinned pages", async () => {
  const original = localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  localStorage.setItem(APP_SETTINGS_STORAGE_KEY, "{}");
  try {
    const mounted = await renderHook(
      () => {
        const { settings } = useAppSettings();
        // Another subscriber saves the click after render, before mount normalization.
        useLayoutEffect(() => {
          localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ pinnedSites: true }));
        }, []);
        return settings.pinnedSites;
      },
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    try {
      await expect.poll(() => mounted.result.current).toBe(true);
      expect(JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? "{}").pinnedSites).toBe(
        true,
      );
    } finally {
      await mounted.unmount();
    }
  } finally {
    client.clear();
    if (original === null) localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    else localStorage.setItem(APP_SETTINGS_STORAGE_KEY, original);
  }
});
