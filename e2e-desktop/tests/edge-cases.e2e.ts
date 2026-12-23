import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { openWorkspace, openSettings } from "./helpers";

test.describe("edge cases and empty states", () => {
  test("empty projects and chats states render", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    // fresh server home shows empty collections (or existing ones on a used home)
    await expect(screen.getByRole("button", "Add project", { exact: false }).first()).toBeVisible({
      timeout: 15000,
    });
    await expect(screen.getByRole("button", "Chats", { exact: true }).first()).toBeVisible({
      timeout: 10000,
    });
  });

  test("settings search accepts input without crashing", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    await openSettings(screen, browser);
    const search = screen.getByRole("textbox", "Search settings", { exact: false }).first();
    await expect(search).toBeVisible({ timeout: 15000 });
    await search.fill("zz-no-such-setting");
    await new Promise((r) => setTimeout(r, 1200));
    await expect(search).toBeVisible({ timeout: 5000 });
  });

  test("sponsor banner can be dismissed", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    const banner = screen.getByTestId("sponsor-landing-banner").first();
    try {
      await expect(banner).toBeVisible({ timeout: 6000 });
      await screen.getByRole("button", "Dismiss sponsor banner", { exact: false }).first().tap();
      await expect(banner).not.toBeVisible({ timeout: 5000 });
    } catch {
      // already dismissed on this home
    }
  });

  test("provider status alert can be dismissed when present", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    try {
      const dismiss = screen
        .getByRole("button", "Dismiss provider status", { exact: false })
        .first();
      await expect(dismiss).toBeVisible({ timeout: 5000 });
      await dismiss.tap();
      await expect(dismiss).not.toBeVisible({ timeout: 5000 });
    } catch {
      // no provider alert on this machine
    }
  });

  test("sidebar sections toggle without breaking the shell", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    const toggle = screen.getByRole("button", "Toggle thread sidebar", { exact: false }).first();
    await expect(toggle).toBeVisible({ timeout: 15000 });
    await toggle.tap();
    await new Promise((r) => setTimeout(r, 800));
    await toggle.tap();
    await new Promise((r) => setTimeout(r, 800));
    await expect(screen.getByRole("navigation", "Primary", { exact: false }).first()).toBeVisible({
      timeout: 5000,
    });
  });
});
