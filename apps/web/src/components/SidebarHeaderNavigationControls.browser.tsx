import "../index.css";

import type { DesktopCustomTitleBarState, DesktopWindowState } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { useSyncDesktopTopBarTrafficLightGutterZoom } from "~/hooks/useDesktopTopBarGutter";
import { deferred } from "~/lib/pullRequestReactQuery.testUtils";
import { createDefaultRightDockState, openPaneInState } from "~/rightDockStore.logic";
import { RightDock } from "./chat/RightDock";
import { AppShellTopStrip } from "./AppShellTopStrip";
import {
  SidebarHeaderNavigationControls,
  SidebarLeadingControlsDock,
  SidebarLeadingControlsSlot,
} from "./SidebarHeaderNavigationControls";
import { InboxChatView } from "./inbox/InboxChatView";
import { RouteSurfaceHeader } from "./RouteSurface";
import { SurfaceContentTabs } from "./chat/SurfaceContentTabs";
import { SidebarProvider, useSidebar } from "./ui/sidebar";

vi.mock("~/env", () => ({ isElectron: true }));

function nativeDragRegionAt(container: HTMLElement, x: number, y: number) {
  // Electron folds border-box drag/no-drag rectangles in document order, even
  // when an ancestor clips a placeholder with overflow: hidden.
  let region = "";
  for (const element of container.querySelectorAll<HTMLElement>("*")) {
    const appRegion = getComputedStyle(element).getPropertyValue("app-region");
    if (appRegion !== "drag" && appRegion !== "no-drag") continue;
    const bounds = element.getBoundingClientRect();
    if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) {
      region = appRegion;
    }
  }
  return region;
}

function Shell({ vertical = false }: { vertical?: boolean }) {
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [route, setRoute] = useState<HTMLElement | null>(null);
  const { open } = useSidebar();
  return (
    <SidebarLeadingControlsDock railSlot={rail} routeColumn={route}>
      <div ref={setRail} style={{ width: 48, flexShrink: 0 }} />
      {open ? (
        <header style={{ position: "absolute", left: 60, top: 12 }}>
          <SidebarLeadingControlsSlot />
        </header>
      ) : null}
      <main ref={setRoute} style={{ display: "flex", flexDirection: vertical ? "column" : "row" }}>
        {["Leading", "Other"].map((name) => (
          <section key={name} aria-label={`${name} pane`} style={{ width: 400, height: 200 }}>
            <header style={{ display: "flex", padding: 12 }}>
              <SidebarHeaderNavigationControls />
            </header>
            <input aria-label={`${name} composer`} />
          </section>
        ))}
      </main>
    </SidebarLeadingControlsDock>
  );
}

function RailShell({ threadTabs }: { threadTabs?: ReactNode }) {
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [route, setRoute] = useState<HTMLElement | null>(null);
  const { open, isMobile } = useSidebar();
  return (
    <SidebarLeadingControlsDock railSlot={rail} routeColumn={route}>
      <div ref={setRail} style={{ width: 48, flexShrink: 0 }} />
      <div
        className="app-rail-panel"
        aria-label="Thread panel"
        style={{ width: open ? 272 : 0, flexShrink: 0 }}
      >
        <div data-slot="sidebar" data-side="left" data-state={open ? "expanded" : "collapsed"} />
      </div>
      {open && !isMobile ? (
        <header
          className="drag-region"
          style={{
            position: "absolute",
            left: 90,
            top: 12,
            width: 200,
            height: 44,
            display: "flex",
            alignItems: "center",
          }}
        >
          <SidebarLeadingControlsSlot />
        </header>
      ) : null}
      <main ref={setRoute} className="chat-content-card relative min-w-0 flex-1">
        <RouteSurfaceHeader
          className={isMobile || !open ? "desktop-top-bar-traffic-light-gutter" : undefined}
        >
          {threadTabs ?? <span>Inbox</span>}
        </RouteSurfaceHeader>
      </main>
    </SidebarLeadingControlsDock>
  );
}

async function renderShell(vertical = false) {
  await page.viewport(1280, 800);
  return render(
    <SidebarProvider defaultOpen={false}>
      <Shell vertical={vertical} />
    </SidebarProvider>,
  );
}

describe("sidebar leading controls dock", () => {
  it("keeps clipped thread tabs from excluding the chrome beside their scroll viewport", async () => {
    await page.viewport(1280, 800);
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const screen = await render(
      <SidebarProvider defaultOpen={false} data-sidebar-layout="rail">
        <RailShell
          threadTabs={
            <SurfaceContentTabs
              ariaLabel="Open threads"
              activeKey="0"
              onMove={vi.fn()}
              tabs={Array.from({ length: 18 }, (_, index) => ({
                key: String(index),
                title: `Thread ${index + 1}`,
                icon: <span>T</span>,
                onSelect,
                onClose,
              }))}
            />
          }
        />
      </SidebarProvider>,
    );
    try {
      const strip = screen.container.querySelector<HTMLElement>(".scroll-fade-x")!;
      expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
      for (const position of [1, 0, 0.5]) {
        strip.scrollLeft = position * (strip.scrollWidth - strip.clientWidth);
        await expect
          .poll(() => {
            const rect = strip.getBoundingClientRect();
            const y = rect.top + rect.height / 2;
            // Clipped tabs add the overflow menu button right after the strip; the chrome
            // past that control must stay draggable.
            const trailing =
              screen.container.querySelector<HTMLElement>("[aria-label$='more tabs']") ?? strip;
            return [
              nativeDragRegionAt(screen.container, rect.left - 6, y),
              nativeDragRegionAt(screen.container, trailing.getBoundingClientRect().right + 6, y),
            ];
          })
          .toEqual(["drag", "drag"]);
      }
      const rect = strip.getBoundingClientRect();
      const visibleTab = Array.from(strip.querySelectorAll<HTMLElement>("[data-surface-tab]")).find(
        (tab) => {
          const bounds = tab.getBoundingClientRect();
          return bounds.left >= rect.left && bounds.right <= rect.right;
        },
      )!;
      const bounds = visibleTab.getBoundingClientRect();
      expect(
        nativeDragRegionAt(
          screen.container,
          bounds.left + bounds.width / 2,
          bounds.top + bounds.height / 2,
        ),
      ).toBe("no-drag");
      await userEvent.click(visibleTab.querySelector("button")!);
      expect(onSelect).toHaveBeenCalledOnce();
      await userEvent.click(visibleTab.querySelectorAll("button")[1]!);
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      await screen.unmount();
    }
  });

  it.each([1, 3])("keeps unused header space draggable with %s thread tabs", async (count) => {
    await page.viewport(1280, 800);
    const screen = await render(
      <SidebarProvider defaultOpen={false} data-sidebar-layout="rail">
        <RailShell
          threadTabs={
            <SurfaceContentTabs
              ariaLabel="Open threads"
              activeKey="0"
              tabs={Array.from({ length: count }, (_, index) => ({
                key: String(index),
                title: `Thread ${index + 1}`,
                icon: <span>T</span>,
                onSelect: () => {},
              }))}
            />
          }
        />
      </SidebarProvider>,
    );
    try {
      const last = screen.container.querySelector<HTMLElement>("[data-surface-tab]:last-child")!;
      const rect = last.getBoundingClientRect();
      expect(rect.width).toBeCloseTo(Number.parseFloat(getComputedStyle(last).flexBasis), 0);
      expect(nativeDragRegionAt(screen.container, rect.right + 8, rect.top + rect.height / 2)).toBe(
        "drag",
      );
    } finally {
      await screen.unmount();
    }
  });

  it("keeps the empty space after the navigation arrows draggable with either panel state", async () => {
    await page.viewport(1280, 800);
    const screen = await render(
      <SidebarProvider defaultOpen data-sidebar-layout="rail">
        <RailShell />
      </SidebarProvider>,
    );
    try {
      const toggle = page.getByRole("button", { name: "Toggle thread sidebar" });
      for (let count = 0; count < 3; count += 1) {
        await expect
          .poll(() => {
            const forward = page.getByRole("button", { name: "Forward" }).element();
            const rect = forward.getBoundingClientRect();
            return {
              after: nativeDragRegionAt(
                screen.container,
                rect.right + 6,
                rect.top + rect.height / 2,
              ),
              below: nativeDragRegionAt(
                screen.container,
                rect.left + rect.width / 2,
                rect.bottom + 2,
              ),
            };
          })
          .toEqual({ after: "drag", below: "drag" });
        for (const name of ["Toggle thread sidebar", "Back", "Forward"]) {
          const rect = page
            .getByRole("button", { name, exact: true })
            .element()
            .getBoundingClientRect();
          expect(
            nativeDragRegionAt(
              screen.container,
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            ),
          ).toBe("no-drag");
        }
        await toggle.click();
        await expect
          .element(screen.container.querySelector<HTMLElement>('[data-slot="sidebar"]')!)
          .toHaveAttribute("data-state", count % 2 === 0 ? "collapsed" : "expanded");
      }
    } finally {
      await screen.unmount();
    }
  });

  it("does not exclude the clipped route-header placeholder when the panel is open", async () => {
    await page.viewport(1280, 800);
    const screen = await render(
      <SidebarProvider defaultOpen data-sidebar-layout="rail">
        <RailShell />
      </SidebarProvider>,
    );
    try {
      const header = screen.container.querySelector<HTMLElement>(".app-top-bar")!;
      const rect = header.getBoundingClientRect();
      expect(nativeDragRegionAt(screen.container, rect.left + 60, rect.top + rect.height / 2)).toBe(
        "drag",
      );
    } finally {
      await screen.unmount();
    }
  });

  it("settles header controls, corners, and panel edges immediately with reduced motion", async () => {
    // Vitest's provider-neutral CDP type is empty; type only the Playwright
    // protocol operation used here without loading its global DOM augmentation.
    const protocol = cdp() as {
      send(
        method: "Emulation.setEmulatedMedia",
        params: {
          features: { name: string; value: string }[];
        },
      ): Promise<void>;
    };
    await protocol.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    await page.viewport(1280, 800);
    const previousRuntime = document.documentElement.dataset.runtime;
    document.documentElement.dataset.runtime = "electron";
    const screen = await render(
      <SidebarProvider defaultOpen data-sidebar-layout="rail">
        <RailShell />
      </SidebarProvider>,
    );
    try {
      expect(matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
      const toggle = page.getByRole("button", { name: "Toggle thread sidebar" }).element();
      await page.getByRole("button", { name: "Toggle thread sidebar" }).click();
      const topBar = screen.container.querySelector<HTMLElement>(".app-top-bar")!;
      const card = screen.container.querySelector<HTMLElement>(".chat-content-card")!;
      const panel = screen.container.querySelector<HTMLElement>(".app-rail-panel")!;
      expect(topBar.getAnimations()).toHaveLength(0);
      expect(card.getAnimations({ subtree: true })).toHaveLength(0);
      expect(panel.getAnimations()).toHaveLength(0);
      const reserved = topBar.querySelector<HTMLElement>("[aria-hidden]")!;
      expect(
        Math.abs(toggle.getBoundingClientRect().left - reserved.getBoundingClientRect().left),
      ).toBeLessThan(1);
      await page.getByRole("button", { name: "Toggle thread sidebar" }).click();
      expect(topBar.getAnimations()).toHaveLength(0);
      expect(card.getAnimations({ subtree: true })).toHaveLength(0);
      expect(panel.getAnimations()).toHaveLength(0);
      expect(page.getByRole("button", { name: "Toggle thread sidebar" }).element()).toBe(toggle);
    } finally {
      await screen.unmount();
      if (previousRuntime === undefined) delete document.documentElement.dataset.runtime;
      else document.documentElement.dataset.runtime = previousRuntime;
      await protocol.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });

  it.each([false, true])("stays over the leading split header (vertical=%s)", async (vertical) => {
    const screen = await renderShell(vertical);
    try {
      const leading = page
        .getByRole("region", { name: "Leading pane" })
        .element()
        .getBoundingClientRect();
      await expect
        .poll(() => {
          const cluster = page
            .getByRole("button", { name: "Toggle thread sidebar" })
            .element()
            .parentElement!.getBoundingClientRect();
          return (
            Math.abs(cluster.left - (leading.left + 12)) +
            Math.abs(cluster.top - (leading.top + 12))
          );
        })
        .toBeLessThan(1);
      expect(page.getByRole("button", { name: "Toggle thread sidebar" }).all()).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it("reaches the visible leading controls before the pane composers with Tab", async () => {
    const screen = await renderShell();
    try {
      document.body.tabIndex = -1;
      document.body.focus();
      await userEvent.tab();
      expect(document.activeElement).toBe(
        page.getByRole("button", { name: "Toggle thread sidebar" }).element(),
      );
      await userEvent.tab();
      expect(document.activeElement).toBe(
        page.getByRole("textbox", { name: "Leading composer" }).element(),
      );
    } finally {
      document.body.removeAttribute("tabindex");
      await screen.unmount();
    }
  });

  it("keeps the same focused controls and settled position across panel toggles", async () => {
    const screen = await renderShell();
    try {
      const toggle = page.getByRole("button", { name: "Toggle thread sidebar" }).element();
      for (let count = 0; count < 4; count += 1) {
        await page.getByRole("button", { name: "Toggle thread sidebar" }).click();
        expect(page.getByRole("button", { name: "Toggle thread sidebar" }).element()).toBe(toggle);
        expect(document.activeElement).toBe(toggle);
        await expect.poll(() => toggle.getBoundingClientRect().left).toBeCloseTo(60, 0);
      }
    } finally {
      await screen.unmount();
    }
  });
});

function centerX(element: Element): number {
  const { left, width } = element.getBoundingClientRect();
  return left + width / 2;
}

// Drive the shell strip and route header with the same rail geometry as the app.
function DesktopGutterShell({
  children = (
    <RouteSurfaceHeader windowControlsGutter>
      <span>Route title</span>
    </RouteSurfaceHeader>
  ),
}: {
  children?: ReactNode;
}) {
  useSyncDesktopTopBarTrafficLightGutterZoom();
  return (
    <SidebarProvider defaultOpen data-sidebar-layout="rail">
      <DesktopGutterLayout>{children}</DesktopGutterLayout>
    </SidebarProvider>
  );
}

function DesktopGutterLayout({ children }: { children: ReactNode }) {
  const { open } = useSidebar();
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [route, setRoute] = useState<HTMLElement | null>(null);
  return (
    <SidebarLeadingControlsDock routeColumn={route} railSlot={rail}>
      <div style={{ width: open ? 350 : "var(--app-rail-width)" }}>
        <AppShellTopStrip />
        <div ref={setRail} data-testid="app-rail" style={{ width: "var(--app-rail-width)" }} />
      </div>
      <main ref={setRoute} className="flex-1">
        {children}
      </main>
    </SidebarLeadingControlsDock>
  );
}

it("moves the docked toggle when the GNOME caption gutter arrives", async () => {
  await page.viewport(1280, 800);
  const titleBar = deferred<DesktopCustomTitleBarState>();
  const root = document.documentElement;
  const previousRuntime = root.getAttribute("data-runtime");
  const originalBridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  const navigatorPlatform = vi
    .spyOn(window.navigator, "platform", "get")
    .mockReturnValue("Linux x86_64");

  root.setAttribute("data-runtime", "electron");
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { customTitleBar: { getState: () => titleBar.promise } },
  });
  const view = await render(<DesktopGutterShell />);
  try {
    const strip = view.container.querySelector<HTMLElement>(".app-shell-top-strip")!;
    const anchor = strip.querySelector<HTMLElement>("[aria-hidden='true']")!;
    const toggle = page.getByRole("button", { name: "Toggle thread sidebar" });
    await expect.element(toggle).toBeVisible();
    const initialX = anchor.getBoundingClientRect().left;
    expect(toggle.element().getBoundingClientRect().left).toBeCloseTo(initialX);

    titleBar.resolve({
      supported: true,
      preference: true,
      active: true,
      roundedCornersPreference: true,
      roundedCornersActive: true,
      restartRequired: false,
      windowButtonLayout: { left: ["close", "minimize", "maximize"], right: [] },
    });
    await expect.poll(() => getComputedStyle(strip).paddingLeft).toBe("138px");
    const gutterX = anchor.getBoundingClientRect().left;
    expect(gutterX).toBeGreaterThan(initialX);
    await expect.poll(() => toggle.element().getBoundingClientRect().left).toBeCloseTo(gutterX);
  } finally {
    await view.unmount();
    navigatorPlatform.mockRestore();
    if (previousRuntime === null) root.removeAttribute("data-runtime");
    else root.setAttribute("data-runtime", previousRuntime);
    if (originalBridge) Object.defineProperty(window, "desktopBridge", originalBridge);
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it.each([true, false])(
  "tracks macOS fullscreen from %s startup snapshot and live events without resizing",
  async (snapshotFirst) => {
    await page.viewport(1280, 800);
    const initial = deferred<DesktopWindowState>();
    const root = document.documentElement;
    const previousRuntime = root.getAttribute("data-runtime");
    const originalBridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
    const navigatorPlatform = vi
      .spyOn(window.navigator, "platform", "get")
      .mockReturnValue("MacIntel");
    const unsubscribe = vi.fn();
    let publish!: (state: DesktopWindowState) => void;
    let updateZoom!: (factor: number) => void;
    root.setAttribute("data-runtime", "electron");
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: {
        onZoomFactorChange: (listener: typeof updateZoom) => {
          updateZoom = listener;
          return () => {};
        },
        windowControls: {
          getState: () => initial.promise,
          onState: (listener: typeof publish) => {
            publish = listener;
            return unsubscribe;
          },
        },
      },
    });
    const view = await render(<DesktopGutterShell />);
    try {
      const strip = view.container.querySelector<HTMLElement>(".app-shell-top-strip")!;
      const header = view.container.querySelector<HTMLElement>("main header")!;
      const anchor = strip.querySelector<HTMLElement>("[aria-hidden='true']")!;
      const toggle = page.getByRole("button", { name: "Toggle thread sidebar" });
      const rail = view.container.querySelector<HTMLElement>("[data-testid='app-rail']")!;
      const offsetFromRailCenter = () => centerX(toggle.element()) - centerX(rail);
      await expect.element(toggle).toBeVisible();
      expect(getComputedStyle(strip).paddingLeft).toBe("90px");
      const windowedX = anchor.getBoundingClientRect().left;

      const fullscreen = { isMaximized: false, isFullscreen: true };
      const maximized = { isMaximized: true, isFullscreen: false };
      if (snapshotFirst) initial.resolve(fullscreen);
      else {
        publish(fullscreen);
        initial.resolve(maximized);
      }
      await expect.poll(() => anchor.getBoundingClientRect().left).toBeLessThan(windowedX);
      await expect.poll(offsetFromRailCenter).toBeCloseTo(0);
      const toggleX = () => toggle.element().getBoundingClientRect().left;

      await userEvent.click(toggle.element());
      await expect.poll(() => !!header.querySelector("[data-docked]")).toBe(true);
      await expect.poll(offsetFromRailCenter).toBeCloseTo(0);
      const forward = page.getByRole("button", { name: "Forward", exact: true });
      const title = page.getByText("Route title");
      await expect
        .poll(
          () =>
            title.element().getBoundingClientRect().left -
            forward.element().getBoundingClientRect().right,
        )
        .toBeGreaterThan(0);

      updateZoom(1.25);
      await expect.poll(offsetFromRailCenter).toBeCloseTo(0);
      publish(maximized);
      await expect.poll(() => getComputedStyle(strip).paddingLeft).toBe("72px");
      await expect.poll(toggleX).toBeCloseTo(72, 1);
      publish(fullscreen);
      await expect.poll(offsetFromRailCenter).toBeCloseTo(0);
    } finally {
      await view.unmount();
      navigatorPlatform.mockRestore();
      if (previousRuntime === null) root.removeAttribute("data-runtime");
      else root.setAttribute("data-runtime", previousRuntime);
      if (originalBridge) Object.defineProperty(window, "desktopBridge", originalBridge);
      else Reflect.deleteProperty(window, "desktopBridge");
    }
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(root.hasAttribute("data-macos-fullscreen")).toBe(false);
  },
);

it.each(["Inbox chat", "maximized panel"])(
  "keeps the collapsed sidebar controls clear of the %s on macOS",
  async (surface) => {
    await page.viewport(1440, 900);
    const root = document.documentElement;
    const previousRuntime = root.getAttribute("data-runtime");
    const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    root.setAttribute("data-runtime", "electron");
    const view = await render(
      <QueryClientProvider client={client}>
        <DesktopGutterShell>
          {surface === "Inbox chat" ? (
            <InboxChatView
              rows={[]}
              running={[]}
              waiting={[]}
              nowMs={0}
              placeholder={<div />}
              hasEarlier={false}
              loadingEarlier={false}
              replyTarget={null}
              onLoadEarlier={vi.fn()}
              onOpen={vi.fn()}
              onOpenPage={vi.fn()}
              onReply={vi.fn()}
              onClearReply={vi.fn()}
              onSend={vi.fn()}
            />
          ) : (
            <div className="flex h-full">
              <div className="flex-1">
                <RouteSurfaceHeader>Chat</RouteSurfaceHeader>
              </div>
              <RightDock
                state={openPaneInState(createDefaultRightDockState(), {
                  paneId: "browser",
                  kind: "browser",
                })}
                minWidth={300}
                defaultWidth="500px"
                shouldAcceptWidth={() => true}
                addMenuKinds={[]}
                onClosePane={vi.fn()}
                onCollapse={vi.fn()}
                onOpenChange={vi.fn()}
                onAddPane={vi.fn()}
                renderPane={() => null}
              />
            </div>
          )}
        </DesktopGutterShell>
      </QueryClientProvider>,
    );
    try {
      const toggle = page.getByRole("button", { name: "Toggle thread sidebar" });
      const forward = page.getByRole("button", { name: "Forward", exact: true });
      await userEvent.click(toggle.element());
      if (surface === "maximized panel") {
        await page.getByRole("button", { name: "Maximize panel", exact: true }).click();
      }
      const firstItem = view.container.querySelector(
        surface === "Inbox chat" ? "header .inbox-chat__face" : "[data-surface-tab]",
      )!;
      const clearance = () =>
        firstItem.getBoundingClientRect().left - forward.element().getBoundingClientRect().right;
      await expect.poll(clearance).toBeGreaterThan(0);
      root.setAttribute("data-macos-fullscreen", "");
      const rail = view.container.querySelector("[data-testid='app-rail']")!;
      await expect.poll(() => centerX(toggle.element()) - centerX(rail)).toBeCloseTo(0);
      await expect.poll(clearance).toBeGreaterThan(0);
    } finally {
      await view.unmount();
      client.clear();
      platform.mockRestore();
      if (previousRuntime === null) root.removeAttribute("data-runtime");
      else root.setAttribute("data-runtime", previousRuntime);
    }
  },
);

it("keeps controls reachable when leaving fullscreen on a route with no header", async () => {
  await page.viewport(1280, 800);
  const root = document.documentElement;
  const previousRuntime = root.getAttribute("data-runtime");
  const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  root.setAttribute("data-runtime", "electron");
  const view = await render(<DesktopGutterShell>{null}</DesktopGutterShell>);
  try {
    root.setAttribute("data-macos-fullscreen", "");
    const toggle = page.getByRole("button", { name: "Toggle thread sidebar" });
    const back = page.getByRole("button", { name: "Back", exact: true });
    await expect.element(toggle).toBeVisible();
    const originalX = toggle.element().getBoundingClientRect().left;
    await userEvent.click(toggle.element());
    await expect.element(toggle).toBeVisible();
    await expect.element(back).toBeVisible();
    expect(toggle.element().getBoundingClientRect().left).toBeCloseTo(originalX);
    root.removeAttribute("data-macos-fullscreen");
    const positions = () =>
      Array.from(view.container.querySelectorAll("button[data-sidebar='trigger']"), (button) =>
        Math.round(button.getBoundingClientRect().left),
      );
    await expect.poll(positions).toEqual([90]);
    await expect.element(back).toBeVisible();
    await userEvent.click(toggle.element());
    await expect.element(toggle).toBeVisible();
  } finally {
    await view.unmount();
    platform.mockRestore();
    root.removeAttribute("data-macos-fullscreen");
    if (previousRuntime === null) root.removeAttribute("data-runtime");
    else root.setAttribute("data-runtime", previousRuntime);
  }
});

it("leaves Windows caption clearance alone even if the bridge reports fullscreen", async () => {
  await page.viewport(1280, 800);
  const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Win32");
  const originalBridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  const getState = vi.fn().mockResolvedValue({ isMaximized: false, isFullscreen: true });
  const onState = vi.fn(() => () => {});
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      windowControls: { getState, onState },
      customTitleBar: {
        getState: async () => ({
          supported: true,
          preference: true,
          active: true,
          roundedCornersPreference: true,
          roundedCornersActive: true,
          restartRequired: false,
          windowButtonLayout: { left: [], right: ["minimize", "maximize", "close"] },
        }),
      },
    },
  });
  const view = await render(<DesktopGutterShell />);
  try {
    const header = view.container.querySelector<HTMLElement>("main header")!;
    await expect.poll(() => getComputedStyle(header).paddingRight).toBe("138px");
    expect(document.documentElement.hasAttribute("data-macos-fullscreen")).toBe(false);
    expect(getState).not.toHaveBeenCalled();
    expect(onState).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    platform.mockRestore();
    if (originalBridge) Object.defineProperty(window, "desktopBridge", originalBridge);
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});
