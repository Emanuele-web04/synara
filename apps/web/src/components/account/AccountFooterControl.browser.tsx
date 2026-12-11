import "../../index.css";

import type { AccountBillingStatus, AccountMe } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const fixture = vi.hoisted(() => ({
  me: null as AccountMe | null,
  navigate: vi.fn(),
  openExternalLink: vi.fn(),
  // What the account service answers for the plan; never settling models "still loading".
  billing: null as Promise<AccountBillingStatus> | null,
}));

vi.mock("~/hooks/useAccount", () => ({
  useAccount: () => ({
    me: fixture.me,
    status: fixture.me ? { state: "signed-in", me: fixture.me } : { state: "signed-out" },
  }),
}));
// A billing build; without billing the plan is never asked for, like a plan still loading.
vi.mock("~/lib/accountBillingFlag", () => ({ ACCOUNT_BILLING_ENABLED: true }));
vi.mock("~/lib/accountBilling", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/accountBilling")>()),
  runAccountBillingOperation: () => fixture.billing ?? new Promise(() => {}),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fixture.navigate,
  useRouterState: () => false,
}));
vi.mock("~/lib/linkChips", () => ({ openExternalLink: fixture.openExternalLink }));

import { AccountFooterControl } from "./AccountFooterControl";
import { publicProfileUrl } from "~/lib/accountLogic";
import { SYNARA_PLAN_SECTION_ID } from "../settings/BillingSettingsPanel";

function billingStatus(overrides: Partial<AccountBillingStatus>): AccountBillingStatus {
  return {
    provider: "polar",
    environment: "production",
    available: true,
    access: "none",
    subscriptionStatus: null,
    validUntil: null,
    cancelAtPeriodEnd: false,
    checkedAt: null,
    canCheckout: true,
    canManage: false,
    plans: [{ interval: "month", amountMinor: 1000, currency: "USD" }],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fixture.billing = null;
  fixture.me = {
    id: "user_ada",
    name: "Ada Lovelace",
    email: "ada@example.test",
    organization: { id: "org_ada", name: "Personal" },
    profile: {
      handle: "ada",
      displayName: "Ada Lovelace",
      avatarColor: "#5A8DEE",
      public: true,
    },
  };
});

async function openAccountMenu(): Promise<QueryClient> {
  // The account button carries the one-time Remote Connections hint, which reads queries.
  const client = new QueryClient();
  await render(
    <QueryClientProvider client={client}>
      <AccountFooterControl />
    </QueryClientProvider>,
  );
  await page.getByRole("button", { name: "Account: Ada Lovelace" }).click();
  return client;
}

describe("account public-profile entry", () => {
  it.each([
    { name: "lapsed Alto", published: true, available: false },
    { name: "private profile", published: false, available: false },
    { name: "missing availability from an older server", published: true, available: undefined },
    {
      name: "private profile despite a stale availability flag",
      published: false,
      available: true,
    },
  ])("opens in-app profile and Alto settings for $name", async ({ published, available }) => {
    fixture.me = {
      ...fixture.me!,
      publicProfileAvailable: available,
      profile: { ...fixture.me!.profile!, public: published },
    };
    await openAccountMenu();

    await expect
      .element(page.getByRole("menuitem", { name: "View public profile", exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("menuitem", { name: "Make your profile public", exact: true }).click();
    expect(fixture.navigate).toHaveBeenCalledWith({
      to: "/settings",
      search: { section: "profile" },
    });
    expect(fixture.openExternalLink).not.toHaveBeenCalled();
  });

  it("opens the online profile only when publication and availability are confirmed", async () => {
    fixture.me = { ...fixture.me!, publicProfileAvailable: true };
    await openAccountMenu();

    await expect
      .element(page.getByRole("menuitem", { name: "Make your profile public", exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("menuitem", { name: "View public profile", exact: true }).click();
    expect(fixture.openExternalLink).toHaveBeenCalledWith(publicProfileUrl("ada"));
    expect(fixture.navigate).not.toHaveBeenCalled();
  });
});

describe("account menu plan row", () => {
  it.each([
    { name: "with Alto on offer", canCheckout: true },
    // A lapsed subscription or an empty catalog still lands on the plan section.
    { name: "with no plan on offer", canCheckout: false },
  ])("offers Upgrade to Alto in place of Usage on the Free plan $name", async ({ canCheckout }) => {
    fixture.billing = Promise.resolve(billingStatus({ access: "none", canCheckout }));
    await openAccountMenu();

    await page.getByRole("menuitem", { name: "Upgrade to Alto", exact: true }).click();
    expect(fixture.navigate).toHaveBeenCalledWith({
      to: "/settings",
      search: { section: "usage", target: SYNARA_PLAN_SECTION_ID },
    });
    await expect
      .element(page.getByRole("menuitem", { name: "Usage", exact: true }))
      .not.toBeInTheDocument();
  });

  it.each([
    {
      name: "an Alto subscriber",
      billing: () => Promise.resolve(billingStatus({ access: "granted", canCheckout: false })),
    },
    { name: "a plan still loading", billing: () => null },
    { name: "a plan that failed to load", billing: () => Promise.reject(new Error("offline")) },
  ])("keeps Usage for $name", async ({ billing }) => {
    fixture.billing = billing();
    fixture.billing?.catch(() => {});
    const client = await openAccountMenu();
    // Judge the row once the plan answer has landed, not before it.
    if (fixture.billing) await expect.poll(() => client.isFetching()).toBe(0);

    await expect
      .element(page.getByRole("menuitem", { name: "Upgrade to Alto", exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("menuitem", { name: "Usage", exact: true }).click();
    expect(fixture.navigate).toHaveBeenCalledWith({
      to: "/settings",
      search: { section: "usage" },
    });
  });
});
