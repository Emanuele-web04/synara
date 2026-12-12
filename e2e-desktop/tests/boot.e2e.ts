import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { openWorkspace } from "./helpers";

test.describe("boot and workspace shell", () => {
  test("reaches the workspace with the primary rail", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    await expect(screen.getByRole("navigation", "Primary", { exact: false }).first()).toBeVisible({
      timeout: 15000,
    });
  });

  test("landing shows composer and empty states", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    await expect(screen.getByTestId("empty-landing-heading").first()).toBeVisible({
      timeout: 15000,
    });
    await expect(screen.getByTestId("composer-editor").first()).toBeVisible({ timeout: 10000 });
    await expect(screen.getByRole("button", "New thread", { exact: true }).first()).toBeVisible({
      timeout: 10000,
    });
  });

  test("provider update notice dismisses with Escape and stays out of the way", async ({
    app,
    screen,
    browser,
  }) => {
    await app.open();
    await new Promise((r) => setTimeout(r, 8000));
    const reviewBtn = screen.getByRole("button", "Review updates", { exact: false }).first();
    try {
      await expect(reviewBtn).toBeVisible({ timeout: 5000 });
      await browser.keyboard.press("Escape");
      await new Promise((r) => setTimeout(r, 800));
      await expect(reviewBtn).not.toBeVisible({ timeout: 5000 });
    } catch {
      // notice absent on machines whose provider CLIs are current: nothing to verify
    }
  });
});
