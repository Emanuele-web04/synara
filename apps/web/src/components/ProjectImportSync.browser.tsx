import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { renderHook } from "vitest-browser-react";
import { APP_SETTINGS_STORAGE_KEY } from "~/appSettingsStorage";
import { useEnableImportSync } from "~/projectImport/useProjectImportRun";

it("propagates failed sync writes through the real settings hook and retries them", async () => {
  const previous = localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
  localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
  const updateSettings = vi.fn().mockRejectedValue(new Error("Server refused sync"));
  vi.stubGlobal("nativeApi", { server: { updateSettings } });
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  try {
    const mounted = await renderHook(useEnableImportSync, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    try {
      await expect(mounted.result.current()).rejects.toThrow("Server refused sync");
      await expect(mounted.result.current()).rejects.toThrow("Server refused sync");
      expect(updateSettings).toHaveBeenCalledTimes(2);
    } finally {
      await mounted.unmount();
    }
  } finally {
    vi.unstubAllGlobals();
    client.clear();
    if (previous === null) localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    else localStorage.setItem(APP_SETTINGS_STORAGE_KEY, previous);
  }
});
