// A server with no desktop flavor (the `npx synara` CLI, a headless server) requires Synara Alto
// for SynBot, like Stable: before, an unknown flavor got SynBot free.
import * as nodeCrypto from "node:crypto";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import {
  botDraft,
  call,
  codeOf,
  loadApp,
  setBilling,
  signIn,
  skipFirstRunSheets,
} from "../page.ts";
import { CLI } from "../paths.ts";

test("a server with no desktop flavor requires Alto for SynBot", async ({
  app,
  browser,
  screen,
}) => {
  await skipFirstRunSheets(browser, CLI.WORKTREES_DIR);
  await loadApp(app, browser);

  // Signed out: refused, and the SynBot page shows the Alto gate.
  expect(codeOf(await call(browser, "bots.list", {}))).toBe("SUBSCRIPTION_REQUIRED");
  expect(codeOf(await call(browser, "bots.ensureMain", {}))).toBe("SUBSCRIPTION_REQUIRED");
  // Stopping still answers.
  expect(codeOf(await call(browser, "bots.stopAll", {}))).toBe("ALLOWED");
  await loadApp(app, browser, "/synbot");
  await expect(screen.getByText("SynBot requires Synara Alto (Pro)").first()).toBeVisible({
    timeout: 30_000,
  });
  await app.screenshot("cli-signed-out-gate");

  // Signed in on Free: still refused. The CLI's web app can sign in to a Synara account.
  await signIn(browser);
  expect(codeOf(await call(browser, "bots.list", {}))).toBe("SUBSCRIPTION_REQUIRED");
  await loadApp(app, browser, "/synbot");
  await expect(screen.getByText("SynBot requires Synara Alto (Pro)").first()).toBeVisible({
    timeout: 30_000,
  });
  await app.screenshot("cli-free-gate");

  // With Alto the same server works.
  await setBilling(CLI.STATE_DIR, "alto");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  const main = await call(browser, "bots.ensureMain", {});
  expect(main.ok, JSON.stringify(main)).toBe(true);
  const created = await call(browser, "bots.create", {
    requestId: `cli-${nodeCrypto.randomUUID()}`,
    ...botDraft("CLI bot", "Made with Alto on the CLI"),
  });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  // A page opened now shows SynBot, not the gate.
  await loadApp(app, browser, "/synbot");
  await expect(screen.getByTestId("composer-editor").first()).toBeVisible({ timeout: 30_000 });
  await app.screenshot("cli-alto-synbot");
});
