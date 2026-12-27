import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { openWorkspace } from "./helpers";

const RAIL = ["Home", "Inbox", "Spaces", "Tasks", "Code review", "Automations", "Hubs"] as const;

test.describe("primary navigation rail", () => {
  test("all rail entries render", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    for (const name of RAIL) {
      await expect(screen.getByRole("button", name, { exact: true }).first()).toBeVisible({
        timeout: 15000,
      });
    }
  });

  for (const name of RAIL) {
    test(`${name} surface loads without error`, async ({ app, screen, browser }) => {
      await openWorkspace(app, screen, browser);
      const btn = screen.getByRole("button", name, { exact: true }).first();
      await expect(btn).toBeVisible({ timeout: 15000 });
      await btn.tap();
      await new Promise((r) => setTimeout(r, 3000));
      // after navigation the shell must still be alive and the rail present
      await expect(screen.getByRole("navigation", "Primary", { exact: false }).first()).toBeVisible(
        { timeout: 10000 },
      );
      // and no fatal error surface may appear
      await expect(
        screen.getByRole("button", "Return to this computer", { exact: false }).first(),
      ).not.toBeVisible({ timeout: 2000 });
    });
  }
});
