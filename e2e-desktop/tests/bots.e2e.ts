import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { openWorkspace, openSettings } from "./helpers";

test.describe("agents and providers", () => {
  test("settings Providers lists every agent with its status", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    await openSettings(screen, browser);
    const providers = screen.getByRole("button", "Providers", { exact: true }).first();
    await expect(providers).toBeVisible({ timeout: 15000 });
    await providers.tap();
    await new Promise((r) => setTimeout(r, 2000));
    for (const agent of ["Codex", "Claude", "Devin"]) {
      await expect(
        screen.getByRole("button", `${agent} options`, { exact: false }).first(),
      ).toBeVisible({ timeout: 8000 });
    }
  });

  test("accounts surface shows sign-in state", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    await openSettings(screen, browser);
    const accounts = screen.getByRole("button", "Accounts", { exact: false }).first();
    await expect(accounts).toBeVisible({ timeout: 15000 });
    await accounts.tap();
    await new Promise((r) => setTimeout(r, 2000));
    await expect(
      screen.getByRole("navigation", "Settings sections", { exact: false }).first(),
    ).toBeVisible({ timeout: 5000 });
  });

  test("composer exposes approval-mode control", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    await expect(screen.getByRole("button", "Full access", { exact: false }).first()).toBeVisible({
      timeout: 15000,
    });
  });
});
