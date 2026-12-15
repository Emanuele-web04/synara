import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ResolvedKeybindingRule, SpaceId } from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { MAX_CHAT_FONT_SIZE_PX, useAppSettings } from "~/appSettings";
import { APP_SETTINGS_STORAGE_KEY } from "~/appSettingsStorage";
import { useStore } from "~/store";
import { LayoutSettingsView } from "./views/LayoutSettingsView";
import { getAppTypographyScale } from "~/lib/appTypography";
import { serverQueryKeys } from "~/lib/serverReactQuery";
import { TooltipProvider } from "~/components/ui/tooltip";

vi.mock("~/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/utils")>()),
  getNavigatorPlatform: () => "Win32",
}));

import {
  KeyboardShortcutsSettingsPanel,
  KeyboardShortcutsResetButton,
} from "./KeyboardShortcutsSettingsPanel";

const binding: ResolvedKeybindingRule = {
  command: "sidebar.toggle",
  shortcut: {
    key: "pagedown",
    modKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: true,
    altKey: false,
  },
};

const typographyVariables = ["--app-font-size-ui", "--app-font-size-ui-sm"] as const;
afterEach(() => {
  vi.restoreAllMocks();
  for (const name of typographyVariables) document.documentElement.style.removeProperty(name);
});

it("opens controller settings instead of editing or resetting a remote computer's shortcuts", async () => {
  const navigate = vi.fn();
  const frame = Object.assign(document.createElement("iframe"), {
    synaraWorkspace: { controller: { navigate } },
  });
  vi.spyOn(window, "frameElement", "get").mockReturnValue(frame);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(serverQueryKeys.config(), {
    keybindings: [binding],
    defaultKeybindings: [],
  });
  const screen = await render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <KeyboardShortcutsResetButton />
        <KeyboardShortcutsSettingsPanel />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  try {
    await expect.poll(() => navigate.mock.calls).toEqual([["/settings?section=shortcuts"]]);
    await expect
      .element(page.getByRole("button", { name: "Reset all to defaults" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByPlaceholder("Search shortcuts")).not.toBeInTheDocument();
    // Back can reveal this persistent frame again after opening controller settings.
    await page.getByRole("button", { name: "Edit keybindings on this computer" }).click();
    expect(navigate).toHaveBeenCalledTimes(2);
  } finally {
    await screen.unmount();
    client.clear();
  }
});

it.each([360])(
  "keeps a long shortcut and every action reachable at width %i and the largest UI font",
  async (width) => {
    const scale = getAppTypographyScale(MAX_CHAT_FONT_SIZE_PX);
    document.documentElement.style.setProperty("--app-font-size-ui", `${scale.uiPx}px`);
    document.documentElement.style.setProperty("--app-font-size-ui-sm", `${scale.uiSmPx}px`);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(serverQueryKeys.config(), {
      keybindings: [binding],
      defaultKeybindings: [binding],
    });
    await render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <div style={{ width }}>
            <KeyboardShortcutsSettingsPanel />
          </div>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const change = page.getByRole("button", {
      name: /^Change the shortcut .* for Toggle sidebar$/,
    });
    const add = page.getByRole("button", { name: "Add another shortcut for Toggle sidebar" });
    await expect.element(change).toBeVisible();
    // Browser hit-testing must reach the actual edit button, rather than an off-card control.
    await change.click();
    await expect.element(page.getByRole("dialog")).toHaveTextContent("Toggle sidebar");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await add.click();
    await expect
      .element(page.getByRole("dialog"))
      .toHaveTextContent("Choose the keys that run it.");
  },
);

function SidebarPreferences() {
  const binding = useAppSettings();
  return (
    <>
      <LayoutSettingsView {...binding} />
      <KeyboardShortcutsSettingsPanel />
    </>
  );
}

it("shows space shortcuts only when enabled and respects existing spaces on reset", async () => {
  const previous = localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
  const previousSpaces = useStore.getState().spaces;
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(serverQueryKeys.config(), {
    keybindings: [binding],
    defaultKeybindings: [binding],
  });
  localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
  useStore.setState({ spaces: [] });
  const screen = await render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <SidebarPreferences />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  try {
    const toggle = page.getByRole("switch", { name: "Enable spaces" });
    const shortcut = page.getByText("Next space", { exact: true });
    await expect.element(toggle).not.toBeChecked();
    await expect.element(shortcut).not.toBeInTheDocument();
    const timestamp = new Date().toISOString();
    useStore.setState({
      spaces: [
        {
          id: SpaceId.makeUnsafe("work"),
          name: "Work",
          icon: "bag",
          sortOrder: 0,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
    });
    await expect.element(toggle).toBeChecked();
    await expect.element(shortcut).toBeVisible();
    await toggle.click();
    await expect.element(shortcut).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? "{}").spacesEnabled).toBe(
      false,
    );
    await page.getByRole("button", { name: "Reset Enable spaces to default" }).click();
    await expect.element(toggle).toBeChecked();
    await expect.element(shortcut).toBeVisible();
    expect(
      JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? "{}").spacesEnabled,
    ).toBeUndefined();
  } finally {
    await screen.unmount();
    client.clear();
    useStore.setState({ spaces: previousSpaces });
    if (previous === null) localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    else localStorage.setItem(APP_SETTINGS_STORAGE_KEY, previous);
  }
});
