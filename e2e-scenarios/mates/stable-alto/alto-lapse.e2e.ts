// Stable after Alto ends, and while the Account API is gone. The server's Alto decision is the
// shared Synara Pro monitor's: a gate check never reads billing itself, so a cancellation reaches
// SynMate on the next billing read (Settings, sign-in, the monitor's own poll), and the next
// request after it is refused. Sign-out locks at once. An Account API outage keeps a confirmed plan
// unlocked (until its paid period ends plus 72 h), so SynMate keeps working offline, and sign-out
// still locks it.
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { STABLE } from "../paths.ts";
import {
  matesAccess,
  call,
  navigate,
  openApp,
  reload,
  reset,
  setBilling,
  setNetwork,
  signIn,
  sleep,
  switchState,
} from "./alto.ts";

const GATE = "Mates require Synara Alto (Pro)";

async function onAlto(browser: Parameters<typeof matesAccess>[0]) {
  await setBilling("alto");
  await signIn(browser);
  // The page's billing read reaches the server's Pro decision, as checkout's Refresh does.
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  await expect.poll(() => matesAccess(browser), { timeout: 20_000 }).toBe("ok");
}

test("Stable: a cancelled plan locks SynMate on the next billing read, and sign-out locks it at once", async ({
  app,
  browser,
  screen,
}) => {
  await openApp(app, browser);
  await reset(browser);
  await onAlto(browser);
  expect((await call(browser, "mates.ensureMain", {})).ok).toBe(true);

  // Cancelled at the Account API; Settings reads the subscription. The very next request is
  // refused, with no wait.
  await setBilling("free");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  expect(await matesAccess(browser)).toBe("SUBSCRIPTION_REQUIRED");
  // Locked for good, and the next load shows the gate.
  await sleep(3_000);
  expect(await matesAccess(browser)).toBe("SUBSCRIPTION_REQUIRED");
  await reload(app, browser);
  await navigate(browser, "/mates");
  await expect(screen.getByText(GATE).first()).toBeVisible({ timeout: 30_000 });
  await app.screenshot("cancelled-gate");

  // Renewed: the next request after the billing read is allowed again, without a restart.
  await setBilling("alto");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  expect(await matesAccess(browser)).toBe("ok");
  // Sign-out locks at once.
  expect((await call(browser, "account.signOut")).ok).toBe(true);
  expect(await matesAccess(browser)).toBe("SUBSCRIPTION_REQUIRED");

  await reset(browser);
});

test("Stable: with the Account API offline a confirmed Alto plan keeps SynMate unlocked and working, and sign-out still locks it", async ({
  app,
  browser,
  screen,
}) => {
  nodeFs.mkdirSync(STABLE.STATE_DIR, { recursive: true });
  nodeFs.writeFileSync(
    nodePath.join(STABLE.STATE_DIR, "script.json"),
    JSON.stringify({
      rules: [{ match: "OFFLINE-PING", steps: [{ say: "PONG from SynMate offline." }] }],
      fallback: [{ say: "SILENT" }],
    }),
  );
  await openApp(app, browser);
  await reset(browser);
  await onAlto(browser);

  // The Account API drops off the network. A billing read now fails and changes nothing: the plan
  // the host confirmed stays granted.
  await setNetwork(false);
  expect((await call(browser, "account.billingStatus")).ok).toBe(false);
  expect((await switchState()).dropped).toBeGreaterThan(0);
  for (let check = 0; check < 5; check += 1) {
    expect(await matesAccess(browser)).toBe("ok");
    await sleep(2_000);
  }

  // A new window load still opens SynMate, and the main SynMate answers.
  await reload(app, browser);
  await navigate(browser, "/mates");
  const composer = screen.getByTestId("composer-editor");
  await expect(composer).toBeVisible({ timeout: 30_000 });
  await expect(screen.getByText(GATE)).toHaveCount(0);
  await composer.tap();
  await composer.pressSequentially("OFFLINE-PING are you there");
  await browser.keyboard.press("Enter");
  await expect(screen.getByText("PONG from SynMate offline.").last()).toBeVisible({
    timeout: 60_000,
  });
  expect(await matesAccess(browser)).toBe("ok");
  await app.screenshot("offline-unlocked");

  // Signing out while offline still locks at once.
  expect((await call(browser, "account.signOut")).ok).toBe(true);
  expect(await matesAccess(browser)).toBe("SUBSCRIPTION_REQUIRED");
  await reload(app, browser);
  await navigate(browser, "/mates");
  await expect(screen.getByText(GATE).first()).toBeVisible({ timeout: 30_000 });
  await app.screenshot("offline-signed-out-gate");

  // The network returns: signing in on Alto unlocks SynMate again.
  await setNetwork(true);
  await onAlto(browser);

  await reset(browser);
});
