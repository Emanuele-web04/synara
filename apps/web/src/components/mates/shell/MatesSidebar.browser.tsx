// FILE: MatesSidebar.browser.tsx
// Purpose: Browser coverage for the Mates sidebar's foot: one Connectors row in place of Stop all,
//          reading "MCP connected" only while a connector is connected, and opening Settings ›
//          Connectors on this computer from a click or the keyboard.
// Layer: Browser UI test

import "../../../index.css";

import { ProjectId, type McpConnector } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import { EMPTY_MATES_DATA } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";
import { makeMate } from "~/mates/matesTestFixtures";

import { MatesSidebar } from "./MatesSidebar";

const mocks = vi.hoisted(() => ({ listMcpConnectors: vi.fn(), navigate: vi.fn() }));

vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../nativeApi")>()),
  ensureNativeApi: () => ({ server: { listMcpConnectors: mocks.listMcpConnectors } }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useLocation: (options?: { select?: (location: unknown) => unknown }) => {
    const location = { pathname: "/mates", searchStr: "" };
    return options?.select ? options.select(location) : location;
  },
  useSearch: () => ({}),
  useNavigate: () => mocks.navigate,
}));

const connector = (status: McpConnector["status"]): McpConnector => ({
  connectorId: `notion-${status}`,
  presetId: "notion",
  name: "Notion",
  url: "https://mcp.notion.com/mcp",
  serverName: "notion_connector",
  authKind: "oauth",
  status,
  createdAt: "2026-10-14T10:00:00Z",
  updatedAt: "2026-10-14T10:00:00Z",
});

const CONNECTORS_ROUTE = { to: "/settings", search: { section: "connectors", computer: "local" } };

async function renderSidebar(options: {
  readonly working: number;
  readonly connectors: ReadonlyArray<McpConnector>;
}) {
  mocks.listMcpConnectors.mockResolvedValue(options.connectors);
  useMatesStore.setState({
    status: "ready",
    data: {
      ...EMPTY_MATES_DATA,
      mates: [
        makeMate({ id: ProjectId.makeUnsafe("main"), kind: "main", name: "SynMate" }),
        ...Array.from({ length: options.working }, (_, index) =>
          makeMate({ id: ProjectId.makeUnsafe(`mate-${index}`), status: "working" }),
        ),
      ],
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <div style={{ width: 300, height: 480, overflow: "auto" }}>
        <MatesSidebar />
      </div>
    </QueryClientProvider>,
  );
  return { screen, client };
}

describe("MatesSidebar foot", () => {
  let cleanup: (() => Promise<void>) | null = null;

  beforeEach(() => {
    mocks.listMcpConnectors.mockReset();
    mocks.navigate.mockReset();
  });

  afterEach(async () => {
    await cleanup?.();
    cleanup = null;
    useMatesStore.setState(useMatesStore.getInitialState(), true);
  });

  it.each([0, 2])(
    "shows the Connectors row and no Stop all with %i mates working",
    async (working) => {
      const { screen, client } = await renderSidebar({ working, connectors: [] });
      cleanup = async () => {
        await screen.unmount();
        client.clear();
      };
      await expect.poll(() => mocks.listMcpConnectors.mock.calls.length).toBeGreaterThan(0);
      await expect
        .element(screen.getByRole("button", { name: "Connectors", exact: true }))
        .toBeVisible();
      expect(screen.getByText("Stop all").query()).toBeNull();
      expect(screen.getByText("MCP connected").query()).toBeNull();
    },
  );

  it("says MCP connected only while a connector is connected", async () => {
    const first = await renderSidebar({ working: 1, connectors: [connector("needs-auth")] });
    await expect.poll(() => mocks.listMcpConnectors.mock.calls.length).toBeGreaterThan(0);
    await expect
      .element(first.screen.getByRole("button", { name: "Connectors", exact: true }))
      .toBeVisible();
    await first.screen.unmount();
    first.client.clear();

    const second = await renderSidebar({
      working: 1,
      connectors: [connector("unreachable"), connector("connected")],
    });
    cleanup = async () => {
      await second.screen.unmount();
      second.client.clear();
    };
    await expect
      .element(second.screen.getByRole("button", { name: "MCP connected", exact: true }))
      .toBeVisible();
  });

  it("opens Settings › Connectors on this computer from a click and from the keyboard", async () => {
    const { screen, client } = await renderSidebar({
      working: 0,
      connectors: [connector("connected")],
    });
    cleanup = async () => {
      await screen.unmount();
      client.clear();
    };
    const row = screen.getByRole("button", { name: "MCP connected", exact: true });
    await row.click();
    expect(mocks.navigate).toHaveBeenLastCalledWith(CONNECTORS_ROUTE);

    mocks.navigate.mockReset();
    (row.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(mocks.navigate).toHaveBeenLastCalledWith(CONNECTORS_ROUTE);
    mocks.navigate.mockReset();
    await userEvent.keyboard(" ");
    expect(mocks.navigate).toHaveBeenLastCalledWith(CONNECTORS_ROUTE);
  });
});
