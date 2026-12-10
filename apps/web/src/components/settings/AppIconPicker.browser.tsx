// FILE: AppIconPicker.browser.tsx
// Purpose: Verify the visual app-icon picker exposes and applies platform-supported choices.
// Layer: Browser UI test

import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { render, renderHook } from "vitest-browser-react";
import { desktopFlavorFromProtocol } from "@synara/shared/betaFeatures";

vi.mock("@synara/shared/betaFeatures", { spy: true });

import { useAppSettings } from "~/appSettings";
import { APP_SETTINGS_STORAGE_KEY } from "~/appSettingsStorage";
import { DIFF_RENDER_MODE_STORAGE_KEY } from "~/diffRenderMode";
import { useSettingsRestoreDefaults } from "~/hooks/useSettingsRestoreDefaults";
import { AppIconPicker } from "./AppIconPicker";

it("shows a loading state and ignores extra clicks while an apply is in flight", async () => {
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const onValueChange = vi.fn(() => pending);
  const mounted = await render(
    <AppIconPicker platform="Win32" value="default" onValueChange={onValueChange} />,
  );

  const iconButton = mounted.getByRole("button", { name: "Icon", exact: true });
  const defaultIconButton = mounted.getByRole("button", { name: "Light icon" });
  await iconButton.click();
  await expect.element(mounted.getByRole("status", { name: "Updating app icon" })).toBeVisible();
  await expect.element(defaultIconButton).toBeDisabled();
  await expect.element(iconButton).toBeDisabled();
  expect(onValueChange).toHaveBeenCalledTimes(1);

  release?.();
  await vi.waitFor(() => expect.element(defaultIconButton).toBeEnabled());
  expect(onValueChange).toHaveBeenCalledTimes(1);
});

it("clears the loading state without leaking a rejected apply", async () => {
  const applyError = new Error("native icon apply failed");
  const unhandledRejections: unknown[] = [];
  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    unhandledRejections.push(event.reason);
  };
  window.addEventListener("unhandledrejection", onUnhandledRejection);

  try {
    const mounted = await render(
      <AppIconPicker
        platform="Win32"
        value="default"
        onValueChange={() => Promise.reject(applyError)}
      />,
    );
    const iconButton = mounted.getByRole("button", { name: "Icon", exact: true });

    await iconButton.click();
    await vi.waitFor(() => expect.element(iconButton).toBeEnabled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(unhandledRejections).toEqual([]);
  } finally {
    window.removeEventListener("unhandledrejection", onUnhandledRejection);
  }
});

it("offers only the default, icon and dark choices on macOS", async () => {
  const onValueChange = vi.fn();
  const mounted = await render(
    <AppIconPicker platform="MacIntel" value="default" onValueChange={onValueChange} />,
  );
  await expect.element(mounted.getByRole("button", { name: "Light icon" })).toBeVisible();
  await expect.element(mounted.getByRole("button", { name: "Icon", exact: true })).toBeVisible();
  const darkButton = mounted.getByRole("button", { name: "Dark icon" });
  await expect.element(darkButton).toBeVisible();
  await expect.element(mounted.getByRole("button", { name: "Beta icon" })).not.toBeInTheDocument();
  await darkButton.click();
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith("dark");
});

it("restores the Stable macOS icon through the global settings reset", async () => {
  const keys = [APP_SETTINGS_STORAGE_KEY, DIFF_RENDER_MODE_STORAGE_KEY, "synara:theme"];
  const previousStorage = keys.map((key) => [key, localStorage.getItem(key)] as const);
  const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  const flavor = vi.mocked(desktopFlavorFromProtocol);
  flavor.mockReturnValue("production");
  vi.stubGlobal("nativeApi", { dialogs: { confirm: async () => true } });
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const mounted = await renderHook(
    () => {
      const binding = useAppSettings();
      return { ...binding, ...useSettingsRestoreDefaults(binding) };
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  try {
    await mounted.result.current.updateSettingsAndWait({ desktopAppIcon: "icon" });
    await expect.poll(() => mounted.result.current.settings.desktopAppIcon).toBe("icon");

    await mounted.result.current.restoreDefaults();

    await expect.poll(() => mounted.result.current.settings.desktopAppIcon).toBe("dark");
  } finally {
    await mounted.unmount();
    client.clear();
    platform.mockRestore();
    flavor.mockRestore();
    vi.unstubAllGlobals();
    for (const [key, value] of previousStorage) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
  }
});
