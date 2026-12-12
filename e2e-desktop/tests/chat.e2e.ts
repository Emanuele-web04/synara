import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { openWorkspace } from "./helpers";

test.describe("chat creation and composer", () => {
  test("send is disabled with an empty composer", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    const send = screen.getByRole("button", "Send message", { exact: false }).first();
    await expect(send).toBeVisible({ timeout: 15000 });
    await expect(send).toBeDisabled({ timeout: 5000 });
  });

  test("typing in the composer enables send", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    const editor = screen.getByTestId("composer-editor").first();
    await expect(editor).toBeVisible({ timeout: 15000 });
    await editor.tap();
    await browser.keyboard.type("e2e probe message");
    const send = screen.getByRole("button", "Send message", { exact: false }).first();
    await expect(send).toBeEnabled({ timeout: 5000 });
  });

  test("model picker opens from the composer", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    const picker = screen
      .getByRole("button", "Change model and reasoning", { exact: false })
      .first();
    await expect(picker).toBeVisible({ timeout: 15000 });
    await picker.tap();
    await new Promise((r) => setTimeout(r, 1500));
    // a menu or dialog with model choices must appear
    await expect(screen.getByRole("menu", "", { exact: false }).first()).toBeVisible({
      timeout: 5000,
    });
  });

  test("sending creates a thread in the sidebar", async ({ app, screen, browser }) => {
    await openWorkspace(app, screen, browser);
    const editor = screen.getByTestId("composer-editor").first();
    await expect(editor).toBeVisible({ timeout: 15000 });
    await editor.tap();
    await browser.keyboard.type("Reply with the single word: ok");
    const send = screen.getByRole("button", "Send message", { exact: false }).first();
    await expect(send).toBeEnabled({ timeout: 5000 });
    await send.tap();
    await new Promise((r) => setTimeout(r, 4000));
    // after sending, the composer empty-landing gives way to a thread view
    await expect(screen.getByTestId("empty-landing-heading").first()).not.toBeVisible({
      timeout: 10000,
    });
  });
});
