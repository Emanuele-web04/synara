import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type AnyRoute,
} from "@tanstack/react-router";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

vi.mock("~/betaFeatures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/betaFeatures")>()),
  INFINITY_ON: false,
}));

import { buildRailItemOrder, normalizeRailItemOrder } from "~/appRail.logic";
import { INFINITY_ON } from "~/betaFeatures";
import { INFINITY_LAYOUT_STORAGE_KEY, useInfinityStore } from "~/infinityStore";
import { Route as infinityRoute } from "~/routes/_chat.infinity";

it("sends a deep link to Home when gated off", async () => {
  const mounted = vi.fn();
  const root = createRootRoute();
  const home = createRoute({ getParentRoute: () => root, path: "/", component: () => <p>Home</p> });
  const infinity = createRoute({
    getParentRoute: () => root,
    path: "/infinity",
    // The production guard, in a small router without the app layout.
    beforeLoad: (infinityRoute as AnyRoute).options.beforeLoad,
    component: () => {
      mounted();
      return <p>Infinity mounted</p>;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([home, infinity]),
    history: createMemoryHistory({ initialEntries: ["/infinity"] }),
  });
  const view = await render(<RouterProvider router={router} />);
  try {
    await expect.poll(() => router.state.location.pathname).toBe("/");
    expect(mounted).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("keeps Infinity off the rail when gated off, while a saved order keeps its place", () => {
  // A saved placement survives the gate: the item is only left off the rail.
  const order = normalizeRailItemOrder(["home", "inbox", "kanban", "infinity", "mates"]);
  expect(order.slice(0, 4)).toEqual(["home", "inbox", "kanban", "infinity"]);
  expect(
    buildRailItemOrder({
      order,
      hidden: new Set(),
      activeItem: "home",
      studioAvailable: false,
      inboxAvailable: false,
      matesAvailable: false,
      infinityAvailable: INFINITY_ON,
    }),
  ).not.toContain("infinity");
});

it("never hydrates or rewrites a stored layout when gated off", () => {
  const stored = JSON.stringify({
    version: 1,
    state: { activeDesktopId: "d", desktops: [{ id: "d", name: "Saved desktop", panes: [] }] },
  });
  localStorage.setItem(INFINITY_LAYOUT_STORAGE_KEY, stored);
  try {
    expect(useInfinityStore.getState().hasHydrated).toBe(false);
    expect(useInfinityStore.getState().desktops.map((desktop) => desktop.id)).not.toContain("d");
    expect(localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)).toBe(stored);
  } finally {
    localStorage.removeItem(INFINITY_LAYOUT_STORAGE_KEY);
  }
});
