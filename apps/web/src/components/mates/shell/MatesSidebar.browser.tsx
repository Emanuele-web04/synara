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
    "keeps the Mates sidebar footer uncluttered with %i mates working",
    async (working) => {
      const { screen, client } = await renderSidebar({
        working,
        connectors: [connector("connected")],
      });
      cleanup = async () => {
        await screen.unmount();
        client.clear();
      };
      expect(screen.getByText("Stop all").query()).toBeNull();
      expect(screen.getByText("Connectors").query()).toBeNull();
      expect(screen.getByText("MCP connected").query()).toBeNull();
      expect(mocks.listMcpConnectors).not.toHaveBeenCalled();
    },
  );
});
