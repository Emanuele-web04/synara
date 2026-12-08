// FILE: product/signIn.e2e.test.ts
// Purpose: Product-level sign-in through the real web client, host RPC and
// account API (fake WorkOS only), including session persistence across reload.
// Layer: E2E product suite.
import { afterAll, beforeAll, expect, it } from "vitest";

import { launchBrowser, openPage, openWorkspace, type TestPage } from "./browser";
import { startProductStack, type ProductStack } from "./stack";

let stack: ProductStack;
let browser: Awaited<ReturnType<typeof launchBrowser>>;
let testPage: TestPage;
const email = "product-e2e@example.com";

beforeAll(async () => {
  stack = await startProductStack();
  browser = await launchBrowser();
  testPage = await openPage(browser, "sign-in", {
    worktreesDir: stack.worktreesDir,
  });
});

afterAll(async () => {
  await testPage?.finish(false).catch(() => undefined);
  try {
    await browser?.close();
  } finally {
    await stack?.close();
  }
});

it("signs in with an emailed code and keeps the session across reload", async () => {
  const { page } = testPage;
  try {
    await openWorkspace(page, stack.webOrigin);

    await page.getByLabel("Sign in").click();
    await page.getByText("Sign in", { exact: true }).last().click();

    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send code", exact: true }).click();

    let code = "";
    await expect
      .poll(
        async () => {
          code = stack.workos.currentMagicAuth(email)?.code ?? "";
          return code;
        },
        { timeout: 30_000 },
      )
      .toBeTruthy();

    await page.getByLabel("Sign-in code").fill(code);
    // The sixth digit submits on its own; Verify is only there for a paste +
    // click path, so click it when it is still present.
    await page
      .getByRole("button", { name: "Verify", exact: true })
      .click({ timeout: 5_000 })
      .catch(() => undefined);

    const account = page.getByRole("button", { name: /^Account: / });
    await account.waitFor({ timeout: 60_000 });

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByLabel("Toggle thread sidebar").waitFor({ timeout: 60_000 });
    await account.click({ timeout: 60_000 });
    // The fixture can use the email as both the account name and address.
    await page.getByRole("menu").getByText(email, { exact: true }).first().waitFor({
      timeout: 60_000,
    });
  } catch (error) {
    await testPage.finish(true).catch(() => undefined);
    throw error;
  }
});
