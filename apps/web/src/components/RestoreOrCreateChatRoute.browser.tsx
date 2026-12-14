import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { useStore } from "../store";
import { useSplitViewStore } from "../splitViewStore";
import { RestoreOrCreateChatRoute } from "./RestoreOrCreateChatRoute";

vi.mock("./Sidebar.uiState", () => ({ readSidebarUiState: () => ({ lastThreadRoute: null }) }));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

afterEach(() => {
  cleanup();
  useStore.setState(useStore.getInitialState(), true);
  useSplitViewStore.setState(useSplitViewStore.getInitialState(), true);
});

it("keeps a pending creation across renders and retries a failure only on request", async () => {
  useStore.setState({ threadsHydrated: true });
  useSplitViewStore.setState({ hasHydrated: true });
  let fail!: () => void;
  const pending = new Promise<{ ok: false; error: string }>((resolve) => {
    fail = () => resolve({ ok: false, error: "Missing workspace" });
  });
  const create = vi.fn(() => pending);
  const route = () => (
    <RestoreOrCreateChatRoute resolveRestoreRoute={() => null} createFreshChat={create} />
  );
  const screen = await render(route());
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  await screen.rerender(route());
  fail();
  await expect.element(page.getByText("Missing workspace")).toBeVisible();
  expect(create).toHaveBeenCalledOnce();
  await page.getByRole("button", { name: "Retry" }).click();
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
});
