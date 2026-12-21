import "../../index.css";

import type { AccountStatus } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { useFeatureTourStore } from "~/featureTour/store";
import { useOnboardingDialogStore } from "~/onboarding/onboardingDialogStore";
import { AnnouncementSheet } from "../AnnouncementSheet";
import { useAnnouncementSheetSlotStore } from "../announcementSheetSlot";
import { INFINITY_ANNOUNCEMENT_STORAGE_KEY, InfinityAnnouncement } from "./InfinityAnnouncement";

const account = vi.hoisted(() => ({ isPending: false }));
vi.mock("~/hooks/useAccount", () => ({
  useAccount: () => ({
    status: { state: "signed-out" } as AccountStatus,
    statusQuery: { isPending: account.isPending },
  }),
}));

const TITLE = /Meet Synara Infinity/;
const clients: QueryClient[] = [];
const acknowledged = () =>
  JSON.parse(localStorage.getItem(INFINITY_ANNOUNCEMENT_STORAGE_KEY) ?? "null");

function announcements() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return (
    <QueryClientProvider client={client}>
      <InfinityAnnouncement />
      <AnnouncementSheet
        open
        hero={null}
        title="Another announcement"
        description="Waits for its turn"
        confirmLabel="Continue"
        onDismiss={() => {}}
        onConfirm={() => {}}
      />
    </QueryClientProvider>
  );
}

function reset() {
  account.isPending = false;
  localStorage.removeItem(INFINITY_ANNOUNCEMENT_STORAGE_KEY);
  useOnboardingDialogStore.setState(useOnboardingDialogStore.getInitialState(), true);
  useAnnouncementSheetSlotStore.setState(useAnnouncementSheetSlotStore.getInitialState(), true);
  useFeatureTourStore.setState(useFeatureTourStore.getInitialState(), true);
}

describe("InfinityAnnouncement", () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    reset();
    useOnboardingDialogStore.setState({ startupGateSettled: true });
  });
  afterEach(async () => {
    await cleanup();
    for (const client of clients.splice(0)) client.clear();
    reset();
  });

  it("starts the Infinity tour once and leaves other announcements for a later launch", async () => {
    await render(announcements());
    const sheet = page.getByRole("dialog", { name: TITLE });
    await expect.element(sheet).toBeVisible();
    expect(page.getByRole("dialog").all()).toHaveLength(1);

    await sheet.getByRole("button", { name: "Show me how" }).click();

    expect(useFeatureTourStore.getState().tour).toBe("infinity");
    expect(acknowledged()).toEqual({ acknowledged: true });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes for good on Not now without a tour or another announcement", async () => {
    await render(announcements());
    await page.getByRole("button", { name: "Not now" }).click();
    expect(acknowledged()).toEqual({ acknowledged: true });
    expect(useFeatureTourStore.getState().tour).toBeNull();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps its turn while it waits for the account status", async () => {
    account.isPending = true;
    const screen = await render(announcements());
    await expect.poll(() => useAnnouncementSheetSlotStore.getState().owner).not.toBeNull();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    account.isPending = false;
    await screen.rerender(announcements());
    await expect.element(page.getByRole("dialog", { name: TITLE })).toBeVisible();
  });

  it("never greets a new installation after its onboarding", async () => {
    useOnboardingDialogStore.setState({ firstRunCompleted: true });
    await render(announcements());
    await expect.poll(acknowledged).toEqual({ acknowledged: true });
    await expect.element(page.getByRole("dialog", { name: TITLE })).not.toBeInTheDocument();
  });

  it("stays hidden and unacknowledged at phone width, where the rail is out of view", async () => {
    await page.viewport(390, 800);
    await render(announcements());
    await expect.element(page.getByRole("dialog", { name: "Another announcement" })).toBeVisible();
    expect(acknowledged()).toBeNull();
  });
});
