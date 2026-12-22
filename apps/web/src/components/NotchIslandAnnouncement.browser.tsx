import "../index.css";

import type { AccountStatus } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { onMiniChatRequest } from "../miniChat/miniChatRequests";
import { useOnboardingDialogStore } from "../onboarding/onboardingDialogStore";
import { useAnnouncementSheetSlotStore } from "./announcementSheetSlot";
import {
  NOTCH_ISLAND_ANNOUNCEMENT_STORAGE_KEY,
  NotchIslandAnnouncement,
} from "./NotchIslandAnnouncement";

const fixture = vi.hoisted(() => ({ available: true }));
vi.mock("~/miniChat/miniChatWindow", () => ({
  isMiniChatAvailable: () => fixture.available,
}));
vi.mock("~/hooks/useAccount", () => ({
  useAccount: () => ({
    status: { state: "signed-out" } as AccountStatus,
    statusQuery: { isPending: false },
  }),
}));
vi.mock("~/lib/serverReactQuery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/serverReactQuery")>()),
  serverConfigQueryOptions: () => ({
    queryKey: ["notch-island-announcement-test"],
    queryFn: async () => ({
      keybindings: [
        {
          command: "quickChat.toggle",
          shortcut: {
            key: "space",
            metaKey: false,
            ctrlKey: false,
            shiftKey: true,
            altKey: false,
            modKey: true,
          },
        },
      ],
    }),
  }),
}));

const TITLE = "Introducing the notch island and mini chat";
const clients: QueryClient[] = [];
const acknowledged = () =>
  JSON.parse(localStorage.getItem(NOTCH_ISLAND_ANNOUNCEMENT_STORAGE_KEY) ?? "null");

async function renderAnnouncement() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <NotchIslandAnnouncement />
    </QueryClientProvider>,
  );
}

describe("NotchIslandAnnouncement", () => {
  beforeEach(() => {
    localStorage.removeItem(NOTCH_ISLAND_ANNOUNCEMENT_STORAGE_KEY);
    fixture.available = true;
    useOnboardingDialogStore.setState({ isOpen: false, startupGateSettled: true });
    useAnnouncementSheetSlotStore.setState(useAnnouncementSheetSlotStore.getInitialState(), true);
  });
  afterEach(async () => {
    await cleanup();
    for (const client of clients.splice(0)) client.clear();
    localStorage.removeItem(NOTCH_ISLAND_ANNOUNCEMENT_STORAGE_KEY);
    useOnboardingDialogStore.setState(useOnboardingDialogStore.getInitialState(), true);
    useAnnouncementSheetSlotStore.setState(useAnnouncementSheetSlotStore.getInitialState(), true);
  });

  it("shows the user's shortcut and opens a new mini chat, once", async () => {
    const requests = vi.fn();
    const unsubscribe = onMiniChatRequest(requests);
    await renderAnnouncement();
    const sheet = page.getByRole("dialog", { name: TITLE });
    await expect.element(sheet.getByText(/Press .*Space from any app/)).toBeVisible();

    await sheet.getByRole("button", { name: "Open a mini chat" }).click();
    unsubscribe();

    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "new" });
    expect(acknowledged()).toEqual({ acknowledged: true });
    await expect.element(sheet).not.toBeInTheDocument();
  });

  it("closes for good on Got it", async () => {
    await renderAnnouncement();
    await page.getByRole("button", { name: "Got it" }).click();
    expect(acknowledged()).toEqual({ acknowledged: true });
    await expect.element(page.getByRole("dialog", { name: TITLE })).not.toBeInTheDocument();
  });

  it("never greets a new installation after its onboarding", async () => {
    useOnboardingDialogStore.setState({ firstRunCompleted: true });
    await renderAnnouncement();
    await expect.poll(acknowledged).toEqual({ acknowledged: true });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("stays hidden and unacknowledged where there is no mini chat", async () => {
    fixture.available = false;
    await renderAnnouncement();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(acknowledged()).toBeNull();
  });
});
