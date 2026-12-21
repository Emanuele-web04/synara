import "../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isBetaFeatureEnabled } from "@synara/shared/betaFeatures";
import { useState } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useFeatureTourStore } from "~/featureTour/store";
import { useOnboardingDialogStore } from "~/onboarding/onboardingDialogStore";
import { useProjectImportDialogStore } from "~/projectImport/projectImportDialogStore";
import { useAnnouncementSheetSlotStore } from "./announcementSheetSlot";
import { FeatureTourDialog } from "./FeatureTourDialog";
import { Button } from "./ui/button";
import { Dialog, DialogPopup, DialogTitle } from "./ui/dialog";

let installation = "/first/worktrees";
let flavor: "production" | "canary" = "production";
vi.mock("../lib/serverReactQuery", () => ({
  serverConfigQueryOptions: () => ({
    queryKey: ["server", "config", installation],
    queryFn: async () => ({ worktreesDir: installation }),
    staleTime: Infinity,
  }),
}));
vi.mock("../betaFeatures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../betaFeatures")>()),
  isBetaFeatureOn: (feature: string) => isBetaFeatureEnabled(feature, flavor),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useParams: () => null,
  useSearch: () => ({}),
}));

const clients: QueryClient[] = [];
const screens: Awaited<ReturnType<typeof render>>[] = [];
const originalBridge = window.desktopBridge;

beforeEach(async () => {
  await page.viewport(1280, 900);
  installation = "/first/worktrees";
  flavor = "production";
  navigate.mockReset();
  useOnboardingDialogStore.setState({
    isOpen: false,
    startupGateSettled: true,
  });
  useProjectImportDialogStore.setState({ isOpen: false });
  useAnnouncementSheetSlotStore.setState(useAnnouncementSheetSlotStore.getInitialState(), true);
  useFeatureTourStore.setState(useFeatureTourStore.getInitialState(), true);
});
afterEach(async () => {
  for (const screen of screens.splice(0)) await screen.unmount();
  for (const client of clients.splice(0)) client.clear();
  if (originalBridge) window.desktopBridge = originalBridge;
  else delete window.desktopBridge;
});
async function show(children = <FeatureTourDialog />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const screen = await render(
    <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  );
  screens.push(screen);
  return screen;
}

it("never starts by itself and walks the steps in order when replayed", async () => {
  await show();
  await new Promise((resolve) => setTimeout(resolve, 500));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  useAnnouncementSheetSlotStore.setState({ handedOff: true });
  useFeatureTourStore.getState().open();
  await expect
    .element(page.getByRole("dialog", { name: "Start a chat with any agent" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect
    .element(page.getByRole("dialog", { name: "See what your agents are doing" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect
    .element(page.getByRole("dialog", { name: "Start a chat with any agent" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Show Start the day in Inbox" }).click();
  await expect.element(page.getByRole("dialog", { name: "Start the day in Inbox" })).toBeVisible();
  await page.getByRole("button", { name: "Show Review pull requests and issues" }).click();
  await expect
    .element(page.getByRole("dialog", { name: "Review pull requests and issues" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  useFeatureTourStore.getState().open();
  await expect
    .element(page.getByRole("dialog", { name: "Start a chat with any agent" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Close tour" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

const tourAnchorButton = (id: string) => (
  <button type="button" data-app-tour={id} style={{ width: 40, height: 40 }}>
    {id}
  </button>
);

it("skips controls in a collapsed sidebar or under the rail and rings the visible ones", async () => {
  await show(
    <>
      <div
        style={{ position: "fixed", left: 0, top: 0, width: 260, transform: "translateX(-100%)" }}
      >
        {tourAnchorButton("newThread")}
      </div>
      <div style={{ position: "fixed", left: 0, top: 100 }}>{tourAnchorButton("tasks")}</div>
      <div
        style={{ position: "fixed", left: 0, top: 80, width: 60, height: 80, background: "white" }}
      />
      <div style={{ position: "fixed", left: 200, top: 200 }}>
        {tourAnchorButton("activity")}
        {tourAnchorButton("inbox")}
      </div>
      <FeatureTourDialog />
    </>,
  );
  useFeatureTourStore.getState().open();
  const tour = page.getByRole("dialog", { name: "See what your agents are doing" });
  await expect.element(tour).toBeVisible();
  expect(tour.element().getAttribute("data-tour-side")).toBe("right");
  expect(page.getByRole("button", { name: /^Show / }).all()).toHaveLength(2);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect.element(page.getByRole("dialog", { name: "Start the day in Inbox" })).toBeVisible();
});

const infinityRail = () => (
  <>
    <div style={{ position: "fixed", left: 8, top: 120 }}>{tourAnchorButton("infinity")}</div>
    <FeatureTourDialog />
  </>
);

it("keeps the Infinity button ringed through its tour and opens Infinity at the end", async () => {
  useAnnouncementSheetSlotStore.setState({ handedOff: true });
  await show(infinityRail());
  useFeatureTourStore.getState().open("infinity");
  for (const name of ["Infinity lives here", "Add your chats"]) {
    await expect.element(page.getByRole("dialog", { name })).toBeVisible();
    const ring = document.querySelector("[data-tour-spotlight]")!.getBoundingClientRect();
    expect([Math.round(ring.left), Math.round(ring.top)]).toEqual([3, 115]);
    await page.getByRole("button", { name: "Next", exact: true }).click();
  }
  await page.getByRole("button", { name: "Open Infinity" }).click();
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: "/infinity" });
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("opens Infinity from a press on the ringed button, but not from the backdrop", async () => {
  await show(infinityRail());
  const tour = page.getByRole("dialog", { name: "Infinity lives here" });
  useFeatureTourStore.getState().open("infinity");
  await expect.element(tour).toBeVisible();
  await userEvent.click(document.body, { position: { x: 1000, y: 700 }, force: true });
  await expect.element(tour).not.toBeInTheDocument();
  expect(navigate).not.toHaveBeenCalled();

  useFeatureTourStore.getState().open("infinity");
  await expect.element(tour).toBeVisible();
  await userEvent.click(document.body, { position: { x: 28, y: 140 }, force: true });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: "/infinity" });
  await expect.element(tour).not.toBeInTheDocument();
});

function ExistingSetupFlow() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <Dialog open={open}>
        <DialogPopup>
          <DialogTitle>Existing setup</DialogTitle>
          <Button onClick={() => setOpen(false)}>Finish setup</Button>
        </DialogPopup>
      </Dialog>
      <FeatureTourDialog />
    </>
  );
}

it("holds a replay until onboarding and other modal flows close on Canary", async () => {
  flavor = "canary";
  useOnboardingDialogStore.setState({ startupGateSettled: false });
  await show(<ExistingSetupFlow />);
  useFeatureTourStore.getState().open();
  useOnboardingDialogStore.getState().markStartupGateSettled();
  await expect.element(page.getByRole("dialog", { name: "Existing setup" })).toBeVisible();
  expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
  await page.getByRole("button", { name: "Finish setup" }).click();
  await page.getByRole("button", { name: "Show Review pull requests and issues" }).click();
  await expect
    .element(page.getByRole("dialog", { name: "Review pull requests and issues" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("restores manual replay focus after keyboard navigation and Escape", async () => {
  await show(
    <>
      <Button onClick={() => useFeatureTourStore.getState().open()}>Replay highlights</Button>
      <FeatureTourDialog />
    </>,
  );
  await page.getByRole("button", { name: "Replay highlights" }).click();
  const tour = page.getByRole("dialog", { name: "Start a chat with any agent" });
  await expect.element(tour).toBeVisible();
  await expect.poll(() => tour.element().contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("{ArrowRight}");
  await expect
    .element(page.getByRole("dialog", { name: "See what your agents are doing" }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(
      page.getByRole("button", { name: "Replay highlights" }).element(),
    ),
  );
});
