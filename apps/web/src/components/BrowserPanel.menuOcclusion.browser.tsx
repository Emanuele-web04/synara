import "../index.css";

import {
  ThreadId,
  type BrowserSetPanelBoundsInput,
  type ThreadBrowserState,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { registerPinnedSiteLinks } from "../pinnedSites";
import { InlineLinkChip } from "./InlineLinkChip";
import { useBrowserStateStore } from "../browserStateStore";
import { BrowserPanel } from "./BrowserPanel";
import { RightDock } from "./chat/RightDock";
import {
  Menu,
  MenuItem,
  MenuPopupBase,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./ui/menu";
import { SidebarProvider } from "./ui/sidebar";

const api = vi.hoisted(() => ({
  browser: {
    open: vi.fn<() => Promise<ThreadBrowserState>>(),
    hide: vi.fn(async () => {}),
    setPanelBounds: vi.fn<(input: BrowserSetPanelBoundsInput) => Promise<void>>(async () => {}),
    onState: vi.fn(() => () => {}),
    onCopyLink: vi.fn(() => () => {}),
    detachWebview: vi.fn(async () => {}),
    attachWebview: vi.fn(async () => {}),
    navigate: vi.fn<() => Promise<ThreadBrowserState>>(),
    capturePreview: vi.fn<() => Promise<string | null>>(),
  },
}));

vi.mock("../nativeApi", () => ({ readNativeApi: () => api, ensureNativeApi: () => api }));

const SYNTHETIC_WEBVIEW_TAG = "synthetic-browser-webview";

// A positive webContents id gives the attach path a real lease to hold, so the
// no-detach assertions below can actually catch a stale Electron lease.
class SyntheticBrowserWebview extends HTMLElement {
  getWebContentsId(): number {
    return 4242;
  }
}
if (!customElements.get(SYNTHETIC_WEBVIEW_TAG)) {
  customElements.define(SYNTHETIC_WEBVIEW_TAG, SyntheticBrowserWebview);
}

const originalCreateElement = document.createElement.bind(document);
document.createElement = (tagName: string, options?: ElementCreationOptions) =>
  originalCreateElement(tagName === "webview" ? SYNTHETIC_WEBVIEW_TAG : tagName, options);

const threadId = ThreadId.makeUnsafe("menu-occlusion-fixture");
const previewSrc = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="600"><rect width="640" height="600" fill="#227755"/></svg>')}`;
const state: ThreadBrowserState = {
  threadId,
  version: 1,
  open: true,
  activeTabId: "synthetic-tab",
  lastError: null,
  tabs: [
    {
      id: "synthetic-tab",
      url: "https://example.test/fixture",
      title: "Synthetic page",
      lastCommittedUrl: "https://example.test/fixture",
      runtimeSurface: "native",
      status: "live",
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      faviconUrl: null,
      lastError: null,
    },
  ],
};

function lastBounds() {
  return api.browser.setPanelBounds.mock.lastCall?.[0].bounds;
}

function DockFixture({ onAdd }: { onAdd: (kind: string) => void }) {
  return (
    <SidebarProvider className="h-screen w-screen">
      <button className="flex-1" type="button">
        Outside menu
      </button>
      <RightDock
        state={{
          open: true,
          activePaneId: "browser",
          panes: [
            {
              id: "browser",
              kind: "browser",
              threadId,
              diffTurnId: null,
              diffFilePath: null,
              filePath: null,
              pullRequestProjectId: null,
              pullRequestRepository: null,
              pullRequestNumber: null,
              pullRequestInitialTab: null,
            },
          ],
        }}
        minWidth={320}
        defaultWidth="50vw"
        shouldAcceptWidth={() => true}
        addMenuKinds={["terminal", "browser", "explorer", "sidechat"]}
        onClosePane={() => {}}
        onCollapse={() => {}}
        onOpenChange={() => {}}
        onAddPane={onAdd}
        renderPane={() => (
          <BrowserPanel mode="sidebar" threadId={threadId} onClosePanel={() => {}} />
        )}
      />
    </SidebarProvider>
  );
}

function FloatingFixture({ showMenu = true }: { showMenu?: boolean }) {
  const [selected, setSelected] = useState(false);
  return (
    <>
      <div style={{ position: "fixed", left: 240, top: 120, width: 420, height: 380 }}>
        <BrowserPanel mode="floating" threadId={threadId} onClosePanel={() => {}} />
      </div>
      {showMenu && (
        <div style={{ position: "fixed", left: 560, top: 170 }}>
          <Menu modal={false}>
            <MenuTrigger>Panel menu</MenuTrigger>
            <MenuPopupBase align="end">
              <MenuItem>Primary action</MenuItem>
              <MenuSub>
                <MenuSubTrigger>More panels</MenuSubTrigger>
                <MenuSubPopup>
                  <MenuItem onClick={() => setSelected(true)}>Explorer</MenuItem>
                </MenuSubPopup>
              </MenuSub>
            </MenuPopupBase>
          </Menu>
        </div>
      )}
      <output>{selected ? "Selected explorer" : "No selection"}</output>
    </>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.browser.open.mockResolvedValue(state);
  api.browser.navigate.mockResolvedValue(state);
  api.browser.capturePreview.mockResolvedValue(previewSrc);
  useBrowserStateStore.setState({
    threadStatesByThreadId: { [threadId]: state },
    recentHistoryByThreadId: {},
  });
});

afterEach(() => {
  useBrowserStateStore.setState(useBrowserStateStore.getInitialState(), true);
  document.body.innerHTML = "";
});

describe("native browser menu occlusion", () => {
  it("hosts the pinned page in its own native scope and routes both link styles", async () => {
    const scope = ThreadId.makeUnsafe("pinned-site:linear");
    const href = "https://linear.app/example/issue/ENG-42?view=all#comment";
    const pinned = {
      ...state,
      threadId: scope,
      tabs: [{ ...state.tabs[0]!, url: href, lastCommittedUrl: href }],
    };
    api.browser.open.mockResolvedValue(pinned);
    const controlsSlot = document.createElement("div");
    document.body.appendChild(controlsSlot);
    const open = vi.fn();
    const client = new QueryClient();
    const mounted = await render(
      <QueryClientProvider client={client}>
        <a href={href}>Issue</a>
        <InlineLinkChip url={href} interactive />
        <div style={{ width: 640, height: 500 }}>
          <BrowserPanel
            mode="sidebar"
            siteId="linear"
            controlsSlot={controlsSlot}
            onClosePanel={() => {}}
          />
        </div>
      </QueryClientProvider>,
    );
    const unregister = registerPinnedSiteLinks(open);
    try {
      await vi.waitFor(() => expect(api.browser.open).toHaveBeenCalledWith({ threadId: scope }));
      expect(api.browser.setPanelBounds).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: scope, surface: "native" }),
      );
      const controls = page.getByRole("button", { name: "Browser controls" });
      const address = page.getByPlaceholder("Search or enter a URL");
      await expect.element(controls).toBeVisible();
      await expect.element(address).not.toBeInTheDocument();
      // The shell owns the inset. The native view fills its slot and clips its own corners.
      await vi.waitFor(() => expect(lastBounds()).toMatchObject({ width: 640, height: 500 }));
      expect(lastBounds()?.cornerRadius).toBeGreaterThan(0);
      await controls.click();
      await expect.element(address).toHaveValue(href);
      await expect.element(page.getByRole("button", { name: "Close tab" })).toBeVisible();
      await controls.click();
      await expect.element(address).not.toBeInTheDocument();
      await vi.waitFor(() => expect(lastBounds()).toMatchObject({ width: 640, height: 500 }));
      expect(api.browser.open).toHaveBeenCalledOnce();
      expect(api.browser.hide).not.toHaveBeenCalled();
      // Leaving the pinned origin must restore the address even with controls collapsed.
      useBrowserStateStore.getState().upsertThreadState({ ...state, threadId: scope, version: 2 });
      await expect.element(address).toHaveValue(state.tabs[0]!.url);
      await expect.element(controls).not.toBeInTheDocument();
      await page.getByRole("link", { name: "Issue" }).click();
      await page.getByRole("button", { name: /linear.app\/example/ }).click();
      expect(open.mock.calls).toEqual([
        ["linear", href],
        ["linear", href],
      ]);
    } finally {
      unregister();
      await mounted.unmount();
      controlsSlot.remove();
      client.clear();
    }
  });

  it("restores the same docked native tab after address suggestions close", async () => {
    await page.viewport(1280, 900);
    const mounted = await render(
      <QueryClientProvider client={new QueryClient()}>
        <div style={{ width: 640, height: 600 }}>
          <BrowserPanel mode="sidebar" threadId={threadId} onClosePanel={() => {}} />
        </div>
        <button type="button">Outside suggestions</button>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(lastBounds()?.width).toBeGreaterThan(0));
    const original = lastBounds();
    const address = page.getByPlaceholder("Search or enter a URL");
    const suggestion = page.getByRole("button", { name: /Open https:\/\/example.test\/next/ });

    for (const dismissal of ["blur", "selection", "submit"]) {
      await address.fill("https://example.test/next");
      await expect.element(suggestion).toBeVisible();
      await vi.waitFor(() => expect(lastBounds()).toBeNull());
      expect(api.browser.setPanelBounds.mock.lastCall?.[0].occluded).toBe(true);
      await expect.element(page.getByAltText("Browser preview")).toBeVisible();
      expect(document.querySelector<HTMLImageElement>('img[alt="Browser preview"]')?.src).toBe(
        previewSrc,
      );
      if (dismissal === "blur")
        await page.getByRole("button", { name: "Outside suggestions" }).click();
      if (dismissal === "selection") await suggestion.click();
      if (dismissal === "submit") await userEvent.keyboard("{Enter}");
      await expect.element(suggestion).not.toBeInTheDocument();
      await vi.waitFor(() => expect(lastBounds()).toEqual(original));
      expect(api.browser.setPanelBounds.mock.lastCall?.[0].occluded).toBe(false);
      await expect.element(page.getByAltText("Browser preview")).not.toBeInTheDocument();
      await page.getByRole("button", { name: "Outside suggestions" }).click();
    }
    expect(api.browser.navigate).toHaveBeenCalledTimes(2);
    expect(api.browser.navigate).toHaveBeenLastCalledWith({
      threadId,
      tabId: state.activeTabId,
      url: "https://example.test/next",
    });
    expect(api.browser.open).toHaveBeenCalledOnce();
    expect(api.browser.hide).not.toHaveBeenCalled();
    expect(api.browser.detachWebview).not.toHaveBeenCalled();
    await mounted.unmount();
  });

  it("keeps the page visible behind browser actions and restores it without reloading", async () => {
    const mounted = await render(
      <QueryClientProvider client={new QueryClient()}>
        <div style={{ width: 640, height: 600 }}>
          <BrowserPanel mode="sidebar" threadId={threadId} onClosePanel={() => {}} />
        </div>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(lastBounds()?.width).toBeGreaterThan(0));
    const original = lastBounds();
    api.browser.capturePreview.mockClear();
    await page.getByRole("button", { name: "Browser actions" }).click();
    await expect.element(page.getByRole("menuitem", { name: "New tab" })).toBeVisible();
    await expect.element(page.getByAltText("Browser preview")).toBeVisible();
    expect(api.browser.capturePreview).toHaveBeenCalledWith({ threadId, tabId: state.activeTabId });
    await vi.waitFor(() => expect(lastBounds()).toBeNull());
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(lastBounds()).toEqual(original));
    await expect.element(page.getByAltText("Browser preview")).not.toBeInTheDocument();
    expect(api.browser.open).toHaveBeenCalledOnce();
    expect(api.browser.navigate).not.toHaveBeenCalled();
    expect(api.browser.hide).not.toHaveBeenCalled();
    await mounted.unmount();
  });

  it("retains a renderer opener while its native popup is active and restores the same webview", async () => {
    await page.viewport(1280, 900);
    const openerState: ThreadBrowserState = {
      ...state,
      tabs: [{ ...state.tabs[0]!, runtimeSurface: "renderer" }],
    };
    api.browser.open.mockResolvedValue(openerState);
    useBrowserStateStore.setState({ threadStatesByThreadId: { [threadId]: openerState } });
    const mounted = await render(
      <QueryClientProvider client={new QueryClient()}>
        <DockFixture onAdd={() => {}} />
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(document.querySelector(SYNTHETIC_WEBVIEW_TAG)).not.toBeNull());
    const webview = document.querySelector(SYNTHETIC_WEBVIEW_TAG)!;
    const stage = webview.parentElement!;
    const sourceUrl = webview.getAttribute("src");
    useBrowserStateStore.getState().upsertThreadState({
      ...openerState,
      version: 2,
      activeTabId: "popup",
      tabs: [
        ...openerState.tabs,
        {
          ...state.tabs[0]!,
          id: "popup",
          openerTabId: state.activeTabId!,
          title: "Synthetic sign-in",
        },
      ],
    });
    await vi.waitFor(() => expect(stage.style.visibility).toBe("hidden"));
    expect(webview.isConnected).toBe(true);
    expect(webview.getAttribute("src")).toBe(sourceUrl);
    expect(api.browser.detachWebview).not.toHaveBeenCalled();
    useBrowserStateStore.getState().upsertThreadState({ ...openerState, version: 3 });
    await vi.waitFor(() => expect(stage.style.visibility).toBe("visible"));
    expect(document.querySelector(SYNTHETIC_WEBVIEW_TAG)).toBe(webview);
    expect(webview.getAttribute("src")).toBe(sourceUrl);
    expect(api.browser.detachWebview).not.toHaveBeenCalled();
    await mounted.unmount();
  });

  it.each([1280, 800])(
    "restores the same docked tab after every Add panel dismissal at %ipx",
    async (width) => {
      await page.viewport(width, 900);
      const onAdd = vi.fn();
      const mounted = await render(
        <QueryClientProvider client={new QueryClient()}>
          <DockFixture onAdd={onAdd} />
        </QueryClientProvider>,
      );
      await vi.waitFor(() => expect(lastBounds()?.width).toBeGreaterThan(0));
      const original = lastBounds();
      const trigger = page.getByRole("button", { name: "Add panel", exact: true });
      for (const dismissal of ["escape", "outside", "trigger", "selection"]) {
        await trigger.click();
        await expect
          .element(page.getByRole("menuitem", { name: "Explorer", exact: true }))
          .toBeVisible();
        await vi.waitFor(() => expect(lastBounds()).toBeNull());
        expect(api.browser.setPanelBounds.mock.lastCall?.[0].occluded).toBe(true);
        if (dismissal === "escape") await userEvent.keyboard("{Escape}");
        if (dismissal === "outside")
          await page.getByRole("button", { name: "Outside menu" }).click();
        if (dismissal === "trigger") await trigger.click();
        if (dismissal === "selection")
          await page.getByRole("menuitem", { name: "Explorer", exact: true }).click();
        await vi.waitFor(() => expect(lastBounds()).toEqual(original));
        expect(api.browser.setPanelBounds.mock.lastCall?.[0].occluded).toBe(false);
      }
      expect(onAdd).toHaveBeenCalledExactlyOnceWith("explorer");
      expect(api.browser.open).toHaveBeenCalledOnce();
      expect(api.browser.hide).not.toHaveBeenCalled();
      expect(api.browser.detachWebview).not.toHaveBeenCalled();
      expect(useBrowserStateStore.getState().threadStatesByThreadId[threadId]).toEqual(state);
      await mounted.unmount();
    },
  );

  it("keeps floating native content hidden through submenu interaction and restores on unmount", async () => {
    await page.viewport(1000, 800);
    const client = new QueryClient();
    const mounted = await render(
      <QueryClientProvider client={client}>
        <FloatingFixture />
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(lastBounds()?.width).toBeGreaterThan(0));
    const original = lastBounds();
    await page.getByRole("button", { name: "Panel menu" }).click();
    await vi.waitFor(() => expect(lastBounds()).toBeNull());
    await page.getByText("More panels", { exact: true }).hover();
    await expect
      .element(page.getByRole("menuitem", { name: "Explorer", exact: true }))
      .toBeVisible();
    await page.getByRole("menuitem", { name: "Explorer", exact: true }).hover();
    expect(lastBounds()).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(lastBounds()).toBeNull();
    await page.getByText("More panels", { exact: true }).hover();
    await page.getByRole("menuitem", { name: "Explorer", exact: true }).click();
    await expect.element(page.getByText("Selected explorer", { exact: true })).toBeVisible();
    await vi.waitFor(() => expect(lastBounds()).toEqual(original));
    await page.getByRole("button", { name: "Panel menu" }).click();
    await vi.waitFor(() => expect(lastBounds()).toBeNull());
    await mounted.rerender(
      <QueryClientProvider client={client}>
        <FloatingFixture showMenu={false} />
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(lastBounds()).toEqual(original));
    expect(api.browser.open).toHaveBeenCalledOnce();
    expect(api.browser.detachWebview).not.toHaveBeenCalled();
    await mounted.unmount();
  });
});
