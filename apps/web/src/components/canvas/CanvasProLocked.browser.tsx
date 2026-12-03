import "../../index.css";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  canvas: { onEvent: vi.fn(() => () => {}), list: vi.fn(), get: vi.fn() },
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("../../nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../nativeApi")>()),
  ensureNativeApi: () => native,
  readNativeApi: () => undefined,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
// The host offers the canvas library; access alone decides.
vi.mock("~/wsNativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/wsNativeApi")>()),
  readWsServerCapabilities: () => ["canvas.library"],
  onWsServerCapabilitiesChange: () => () => {},
}));
// The route chrome (window controls, sidebar toggles, computer picker) is not under test.
vi.mock("../RouteSurface", () => ({
  RouteSurface: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  RouteSurfaceHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>,
}));
vi.mock("../RouteInsetSurface", () => ({
  RouteInsetSurface: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("../hosts/ComputerPicker", () => ({ WorkspaceSurfaceComputerPicker: () => null }));

import { ThreadId, type ServerConfig } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { serverQueryKeys } from "~/lib/serverReactQuery";
import { selectRightDockState, useRightDockStore } from "~/rightDockStore";

import { CanvasDockPaneLocked, CanvasRouteGate } from "./CanvasProLocked";
import { CanvasTurnCard } from "./CanvasTurnCard";
import { useCanvasPaneRequestStore } from "./canvasStores";
import { CanvasEventBridge } from "./useCanvasLibrary";

type Access = "granted" | "locked" | "pending";

/** A host config as `server.getConfig` answers it; "pending" leaves the config unloaded. */
function clientFor(access: Access) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  if (access !== "pending")
    client.setQueryData(serverQueryKeys.config(), {
      designCanvas: { access },
    } as unknown as ServerConfig);
  return client;
}

async function renderWith(access: Access, ui: ReactNode) {
  const client = clientFor(access);
  const screen = await render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return { client, screen };
}

const thread = ThreadId.makeUnsafe("chat-locked");

describe("design canvas without Synara Pro", () => {
  beforeEach(() => {
    navigate.mockReset();
    native.canvas.onEvent.mockClear();
    native.canvas.list.mockReset();
    native.canvas.get.mockReset();
    useCanvasPaneRequestStore.setState({ surfaced: {}, pending: [] });
    useRightDockStore.getState().clearThreadDockState(thread);
  });
  afterEach(() => {
    useRightDockStore.getState().clearThreadDockState(thread);
  });

  it("shows the locked view on /canvas and deep links, with Upgrade to Alto (Pro) opening the plan in Settings", async () => {
    const library = vi.fn(() => <p>library</p>);
    const { screen } = await renderWith(
      "locked",
      <CanvasRouteGate>
        <Library render={library} />
      </CanvasRouteGate>,
    );
    try {
      await expect
        .element(page.getByText("Synara Design is part of Synara Alto (Pro)"))
        .toBeVisible();
      expect(document.querySelector("[data-canvas-pro-locked]")).toBeTruthy();
      // Nothing of the canvas mounts or asks the host for data.
      expect(library).not.toHaveBeenCalled();
      expect(native.canvas.list).not.toHaveBeenCalled();
      await userEvent.click(page.getByRole("button", { name: "Upgrade to Alto (Pro)" }));
      expect(navigate).toHaveBeenCalledWith({
        to: "/settings",
        search: { section: "usage", target: "settings-synara-plan" },
      });
    } finally {
      await screen.unmount();
    }
  });

  it("mounts the canvas only once access is granted, and nothing while the host is unknown", async () => {
    const library = vi.fn(() => <p>library</p>);
    const pending = await renderWith(
      "pending",
      <CanvasRouteGate>
        <Library render={library} />
      </CanvasRouteGate>,
    );
    try {
      await expect.element(page.getByText("Loading canvas…")).toBeVisible();
      expect(document.querySelector("[data-canvas-pro-locked]")).toBeNull();
      expect(library).not.toHaveBeenCalled();
    } finally {
      await pending.screen.unmount();
    }
    const granted = await renderWith(
      "granted",
      <CanvasRouteGate>
        <Library render={library} />
      </CanvasRouteGate>,
    );
    try {
      await expect.element(page.getByText("library")).toBeVisible();
      expect(document.querySelector("[data-canvas-pro-locked]")).toBeNull();
    } finally {
      await granted.screen.unmount();
    }
  });

  it("opens a chat card's work as the locked pane, and the pane closes", async () => {
    const { screen } = await renderWith(
      "locked",
      <CanvasTurnCard
        threadId={thread}
        turnId="turn1"
        workId="work1"
        workTitle="Landing page"
        pageId="page1"
      />,
    );
    try {
      await expect.element(page.getByText("Landing page")).toBeVisible();
      await expect.element(page.getByText("Requires Synara Alto (Pro)")).toBeVisible();
      expect(native.canvas.get).not.toHaveBeenCalled();
      await userEvent.click(page.getByRole("button", { name: "Open", exact: true }));
      const pane = selectRightDockState(thread)(useRightDockStore.getState()).panes.find(
        (item) => item.kind === "canvas",
      );
      expect(pane?.canvasWorkId).toBe("work1");
    } finally {
      await screen.unmount();
    }
    const pane = selectRightDockState(thread)(useRightDockStore.getState()).panes.find(
      (item) => item.kind === "canvas",
    )!;
    const locked = await renderWith(
      "locked",
      <CanvasDockPaneLocked hostThreadId={thread} paneId={pane.id} pending={false} />,
    );
    try {
      await expect
        .element(page.getByText("Synara Design is part of Synara Alto (Pro)"))
        .toBeVisible();
      await userEvent.click(page.getByRole("button", { name: "Close panel" }));
      expect(
        selectRightDockState(thread)(useRightDockStore.getState()).panes.some(
          (item) => item.kind === "canvas",
        ),
      ).toBe(false);
    } finally {
      await locked.screen.unmount();
    }
  });

  it("never subscribes to canvas events and drops agent pane requests while locked", async () => {
    useCanvasPaneRequestStore.setState({
      surfaced: {},
      pending: [{ threadId: thread, workId: "work1", pageId: "page1" }],
    });
    const locked = await renderWith("locked", <CanvasEventBridge />);
    try {
      await vi.waitFor(() => expect(useCanvasPaneRequestStore.getState().pending).toEqual([]));
      expect(native.canvas.onEvent).not.toHaveBeenCalled();
    } finally {
      await locked.screen.unmount();
    }
    const granted = await renderWith("granted", <CanvasEventBridge />);
    try {
      await vi.waitFor(() => expect(native.canvas.onEvent).toHaveBeenCalledTimes(1));
    } finally {
      await granted.screen.unmount();
    }
  });
});

/** Stands in for the library or a work: records whether the gate mounted it. */
function Library({ render: renderLibrary }: { render: () => ReactNode }) {
  return <>{renderLibrary()}</>;
}
