// Helpers for the Stable Alto lifecycle scenarios (e2e.stable-alto.config.ts): the Stable flavor
// with its billing UI, a fake Account API (fake-account.ts) behind fake-account-switch.ts.
import type { Browser } from "@e2e-dev/web";
import type { TestFixtures } from "e2e";

import {
  accountUrl,
  call,
  loadApp,
  postToAccount,
  recordSockets,
  setBilling as setBillingIn,
  skipFirstRunSheets,
} from "../page.ts";
import { STABLE } from "../paths.ts";

export { call, navigate, recordMatesStatuses, signIn, sleep, type Outcome } from "../page.ts";

/** `mates.list` as the server answers it now: "ok" or the refusal code. */
export const matesAccess = async (browser: Browser) => {
  const outcome = await call(browser, "mates.list", {});
  return outcome.ok ? "ok" : (outcome.code ?? outcome.message);
};

/** What the fake Account API answers for billing from now on. */
export const setBilling = (mode: "free" | "alto" | "error") => setBillingIn(STABLE.STATE_DIR, mode);

/** Takes the Account API off the network (every call dropped) or puts it back. */
export const setNetwork = (up: boolean) =>
  postToAccount(STABLE.STATE_DIR, "/__scenario/network", { up });

export const switchState = async () =>
  (await (await fetch(`${accountUrl(STABLE.STATE_DIR)}/__scenario/network`)).json()) as {
    up: boolean;
    dropped: number;
    checkouts: number;
  };

/** Opens the app with first-run sheets dismissed; records opened sockets and popups. */
export async function openApp(app: TestFixtures["app"], browser: Browser) {
  await skipFirstRunSheets(browser, STABLE.WORKTREES_DIR);
  await recordSockets(browser);
  // Checkout opens Polar in the browser: record it, never load it.
  await browser.addInitScript(() => {
    localStorage.setItem("synara:mates-intro:v1", JSON.stringify({ seen: true }));
    const opened: string[] = [];
    (window as unknown as { __opened: string[] }).__opened = opened;
    window.open = ((url?: string | URL) => {
      opened.push(String(url ?? ""));
      return null;
    }) as typeof window.open;
  });
  await reload(app, browser);
}

/** Loads the app again in the same tab (a new window load, not a server restart). */
export const reload = (app: TestFixtures["app"], browser: Browser) => loadApp(app, browser);

export const probe = (browser: Browser) =>
  browser.evaluate(() => {
    const window_ = window as unknown as {
      __sockets?: string[];
      __opened?: string[];
      __matesStatuses?: string[];
    };
    return {
      sockets: window_.__sockets?.length ?? 0,
      opened: [...(window_.__opened ?? [])],
      statuses: [...(window_.__matesStatuses ?? [])],
    };
  }) as Promise<{ sockets: number; opened: string[]; statuses: string[] }>;

/** Back to a signed-out Free host with the network up, whatever a test left behind. */
export async function reset(browser: Browser) {
  await setNetwork(true);
  await setBilling("free");
  const status = await call(browser, "account.status");
  if (status.ok && (status.value as { state?: string }).state === "signed-in") {
    await call(browser, "account.signOut");
  }
}
