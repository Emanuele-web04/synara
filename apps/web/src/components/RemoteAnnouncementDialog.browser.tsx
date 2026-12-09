import "../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { useAnnouncementSheetSlotStore } from "./announcementSheetSlot";
import { useOnboardingDialogStore } from "../onboarding/onboardingDialogStore";
import { RemoteAnnouncementDialog } from "../remoteAnnouncements/RemoteAnnouncementDialog";

vi.mock("@synara/shared/betaFeatures", async (original) => ({
  ...(await original<typeof import("@synara/shared/betaFeatures")>()),
  desktopFlavorFromProtocol: () => "production",
}));

let client: QueryClient;
const key = "synara:remote-announcements:seen:v1";
const notice = {
  id: "notice-one",
  title: "Important update",
  message: "Check the update instructions.",
  url: "https://trysynara.com/install",
  expiresAt: "2099-01-01T00:00:00Z",
  channels: ["production"],
};

beforeEach(() => {
  localStorage.removeItem(key);
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ schemaVersion: 1, announcements: [notice] })),
      ),
  );
  useOnboardingDialogStore.setState({
    isOpen: false,
    startupGateSettled: true,
    betaWelcomePending: false,
  });
  useAnnouncementSheetSlotStore.setState({
    owner: null,
    handedOff: false,
    startupSettled: true,
    pending: [],
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await cleanup();
  client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.removeItem(key);
  useOnboardingDialogStore.setState(useOnboardingDialogStore.getInitialState(), true);
  useAnnouncementSheetSlotStore.setState(useAnnouncementSheetSlotStore.getInitialState(), true);
});

it("shows a remote notice and remembers dismissal across remounts", async () => {
  const first = await render(
    <QueryClientProvider client={client}>
      <RemoteAnnouncementDialog />
    </QueryClientProvider>,
  );
  await expect.element(page.getByRole("dialog", { name: "Important update" })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect
    .element(page.getByRole("dialog", { name: "Important update" }))
    .not.toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual(["notice-one"]);
  await first.unmount();
  await render(
    <QueryClientProvider client={client}>
      <RemoteAnnouncementDialog />
    </QueryClientProvider>,
  );
  await expect
    .element(page.getByRole("dialog", { name: "Important update" }))
    .not.toBeInTheDocument();
});
