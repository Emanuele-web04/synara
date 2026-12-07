import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { DesktopWindowButtonLayout } from "@synara/contracts";

const harness = vi.hoisted(() => ({
  toastAdd: vi.fn(),
  windowButtonLayout: null as DesktopWindowButtonLayout | null,
}));
vi.mock("~/env", () => ({ isElectron: true }));
vi.mock("~/hooks/useDesktopCustomTitleBar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/hooks/useDesktopCustomTitleBar")>();
  return {
    ...actual,
    useDesktopCustomTitleBarState: () => ({
      supported: true,
      preference: true,
      active: true,
      roundedCornersPreference: true,
      roundedCornersActive: true,
      restartRequired: false,
      windowButtonLayout: harness.windowButtonLayout,
    }),
  };
});
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: harness.toastAdd } }));

import { DesktopWindowControls } from "./DesktopWindowControls";

const originalBridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
afterEach(() => {
  harness.toastAdd.mockReset();
  harness.windowButtonLayout = null;
  if (originalBridge) Object.defineProperty(window, "desktopBridge", originalBridge);
  else Reflect.deleteProperty(window, "desktopBridge");
});

it("reports a failed maximize request and lets the user retry", async () => {
  const toggleMaximize = vi
    .fn()
    .mockRejectedValueOnce(new Error("Window is unavailable."))
    .mockResolvedValue({ isMaximized: true, isFullscreen: false });
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      windowControls: {
        getState: vi.fn().mockResolvedValue({ isMaximized: false, isFullscreen: false }),
        onState: vi.fn(() => () => undefined),
        toggleMaximize,
      },
    },
  });
  const view = await render(<DesktopWindowControls />);
  try {
    await page.getByRole("button", { name: "Maximize", exact: true }).click();
    await vi.waitFor(() =>
      expect(harness.toastAdd).toHaveBeenCalledWith({
        type: "error",
        title: "Could not resize window",
        description: "Window is unavailable.",
      }),
    );
    await page.getByRole("button", { name: "Maximize", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  } finally {
    await view.unmount();
  }
});

it.each([
  ["Minimize", "minimize", "Could not minimize window"],
  ["Close", "close", "Could not close window"],
])("reports a failed %s request and allows retry", async (button, method, title) => {
  const action = vi
    .fn()
    .mockRejectedValueOnce(new Error("Window is unavailable."))
    .mockResolvedValue(undefined);
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      windowControls: {
        getState: vi.fn().mockResolvedValue({ isMaximized: false, isFullscreen: false }),
        onState: vi.fn(() => () => undefined),
        [method]: action,
      },
    },
  });
  const view = await render(<DesktopWindowControls />);
  try {
    await page.getByRole("button", { name: button, exact: true }).click();
    await vi.waitFor(() =>
      expect(harness.toastAdd).toHaveBeenCalledWith({
        type: "error",
        title,
        description: "Window is unavailable.",
      }),
    );
    await page.getByRole("button", { name: button, exact: true }).click();
    expect(action).toHaveBeenCalledTimes(2);
  } finally {
    await view.unmount();
  }
});

it("contains failed initial state reads while keeping native state updates", async () => {
  let publishState!: (state: { isMaximized: boolean; isFullscreen: boolean }) => void;
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      windowControls: {
        getState: vi.fn().mockRejectedValue(new Error("Initial window state is unavailable.")),
        onState: vi.fn((listener) => {
          publishState = listener;
          return () => undefined;
        }),
      },
    },
  });
  const view = await render(<DesktopWindowControls />);
  try {
    await vi.waitFor(() =>
      expect(harness.toastAdd).toHaveBeenCalledWith({
        type: "error",
        title: "Could not read window state",
        description: "Initial window state is unavailable.",
      }),
    );
    publishState({ isMaximized: true, isFullscreen: false });
    await expect.element(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  } finally {
    await view.unmount();
  }
});

function installWindowControlsBridge() {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      windowControls: {
        getState: vi.fn().mockResolvedValue({ isMaximized: false, isFullscreen: false }),
        onState: vi.fn(() => () => undefined),
      },
    },
  });
}

function clusterButtons(container: HTMLElement, side: "left" | "right"): string[] | null {
  const cluster = container.querySelector(`[data-window-controls-side="${side}"]`);
  if (!cluster) return null;
  return Array.from(cluster.querySelectorAll("button"), (button) =>
    button.getAttribute("aria-label"),
  ).filter((label): label is string => label !== null);
}

it.each<[string, DesktopWindowButtonLayout | null, string[] | null, string[] | null]>([
  ["no desktop layout keeps all three on the right", null, null, ["Minimize", "Maximize", "Close"]],
  ["appmenu:close shows only Close on the right", { left: [], right: ["close"] }, null, ["Close"]],
  [
    "close,minimize,maximize: moves every button to the left",
    { left: ["close", "minimize", "maximize"], right: [] },
    ["Close", "Minimize", "Maximize"],
    null,
  ],
  [
    "close:maximize splits the buttons across both sides",
    { left: ["close"], right: ["maximize"] },
    ["Close"],
    ["Maximize"],
  ],
])("follows the window button layout: %s", async (_name, layout, left, right) => {
  harness.windowButtonLayout = layout;
  installWindowControlsBridge();
  const view = await render(<DesktopWindowControls />);
  try {
    await vi.waitFor(() => {
      expect(clusterButtons(view.container, "left")).toEqual(left);
      expect(clusterButtons(view.container, "right")).toEqual(right);
    });
    const shown = new Set([...(left ?? []), ...(right ?? [])]);
    for (const name of ["Minimize", "Maximize", "Close"]) {
      if (shown.has(name)) continue;
      await expect.element(page.getByRole("button", { name, exact: true })).not.toBeInTheDocument();
    }
  } finally {
    await view.unmount();
  }
});

it("pins each cluster to its own side of the window", async () => {
  harness.windowButtonLayout = { left: ["close"], right: ["minimize"] };
  installWindowControlsBridge();
  const view = await render(<DesktopWindowControls className="fixed top-0" />);
  try {
    await vi.waitFor(() => {
      const left = view.container.querySelector<HTMLElement>('[data-window-controls-side="left"]');
      const right = view.container.querySelector<HTMLElement>(
        '[data-window-controls-side="right"]',
      );
      expect(left?.getBoundingClientRect().left).toBe(0);
      expect(right?.getBoundingClientRect().right).toBe(document.documentElement.clientWidth);
    });
  } finally {
    await view.unmount();
  }
});
