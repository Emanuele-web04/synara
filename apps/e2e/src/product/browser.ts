// FILE: product/browser.ts
// Purpose: Browser page helpers for the product e2e suite — headless/headed
// launch, first-run dialog dismissal, app-ready conditions, and failure
// artifacts (screenshot, page HTML, console log, Playwright trace).
// Layer: E2E test support (product suite).
import fs from "node:fs/promises";
import path from "node:path";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

export const ARTIFACTS_DIR =
  process.env.E2E_ARTIFACTS_DIR ?? path.resolve(import.meta.dirname, "../../artifacts");

export const HEADED = process.env.E2E_HEADED === "1";

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({ headless: !HEADED });
}

export type TestPage = {
  readonly page: Page;
  readonly context: BrowserContext;
  /** Console and page errors, persisted with a failure artifact. */
  readonly consoleLines: string[];
  finish(failed: boolean): Promise<void>;
};

/**
 * A fresh context and page with dialogs that the product shows once per
 * profile dismissed as they appear. Nothing here waits on wall-clock time:
 * every condition is a locator or an app-visible state.
 */
export async function openPage(
  browser: Browser,
  name: string,
  options: { worktreesDir?: string } = {},
): Promise<TestPage> {
  await using resources = new AsyncDisposableStack();
  const context = await browser.newContext({
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 1000 },
  });
  resources.defer(() => context.close());
  await context.tracing.start({ screenshots: true, snapshots: true });
  if (options.worktreesDir) {
    // The import announcement is a localStorage-gated one-time sheet that
    // appears after startup settles. Mark it seen for this installation
    // before the app boots instead of racing a dialog in every test.
    await context.addInitScript((installation: string) => {
      const storage = (
        globalThis as unknown as { localStorage: { setItem(key: string, value: string): void } }
      ).localStorage;
      // One-time startup surfaces keyed by installation: import announcement
      // and the five-step feature tour. Mark both seen before the app boots.
      storage.setItem("synara:project-import-announcement:v1", JSON.stringify([installation]));
      storage.setItem("synara:app-tour:v1", JSON.stringify([installation]));
    }, options.worktreesDir);
  }
  const page = await context.newPage();
  const consoleLines: string[] = [];
  page.on("console", (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
  page.on("pageerror", (error) => consoleLines.push(`pageerror: ${error.message}`));

  // First-run surfaces can appear after the shell renders; a locator handler
  // dismisses them whenever they show up rather than racing a fixed delay.
  for (const namePattern of [/^Skip intro$/, /^Get started/, /^Close tour$/, /^Skip tour$/]) {
    await page.addLocatorHandler(
      page.getByRole("button", { name: namePattern }),
      async (button) => {
        await button.click({ timeout: 2_000 }).catch(() => undefined);
      },
    );
  }

  const cleanup = resources.move();
  return {
    page,
    context,
    consoleLines,
    async finish(failed) {
      try {
        if (failed) {
          const dir = path.join(ARTIFACTS_DIR, name.replaceAll(/[^a-zA-Z0-9._-]+/g, "-"));
          await fs.mkdir(dir, { recursive: true });
          await Promise.allSettled([
            page.screenshot({ path: path.join(dir, "failure.png"), fullPage: true }),
            page.content().then((html) => fs.writeFile(path.join(dir, "page.html"), html)),
            fs.writeFile(path.join(dir, "console.log"), consoleLines.join("\n")),
          ]);
          await context.tracing.stop({ path: path.join(dir, "trace.zip") }).catch(() => undefined);
        } else {
          await context.tracing.stop().catch(() => undefined);
        }
      } finally {
        await cleanup.disposeAsync();
      }
    },
  };
}

/** Waits for the workspace shell to finish its first bootstrap. */
export async function waitForApp(page: Page): Promise<void> {
  await page.getByLabel("Toggle thread sidebar").waitFor({ timeout: 60_000 });
}

/**
 * Dismisses the one-time first-run surfaces that are not part of the flow under
 * test. Only called before a flow opens its own dialogs: the sign-in dialog has
 * its own "Not now", so a global locator handler for that name would close the
 * dialog a spec is trying to drive.
 */
export async function dismissFirstRun(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const dismiss = page.getByRole("button", {
      name: /^(Not now|Skip intro|Get started|Close tour|Skip tour)$/,
    });
    const appeared = await dismiss
      .first()
      .waitFor({ state: "visible", timeout: 500 })
      .then(() => true)
      .catch(() => false);
    if (!appeared) return;
    await dismiss
      .first()
      .click({ timeout: 5_000 })
      .catch(() => undefined);
  }
}

export async function openWorkspace(page: Page, webOrigin: string): Promise<void> {
  await page.goto(webOrigin, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await waitForApp(page);
  await dismissFirstRun(page);
}

export function composer(page: Page) {
  return page.locator('[data-testid="composer-editor"]');
}

/** Types into the composer and submits with Enter (the product's own path). */
export async function sendMessage(page: Page, text: string): Promise<void> {
  const editor = composer(page);
  await editor.waitFor({ timeout: 30_000 });
  await editor.click();
  await editor.fill(text);
  await editor.press("Enter");
}

/** Creates a thread from the sidebar's primary new-thread control. */
export async function newThread(page: Page): Promise<void> {
  await page.getByLabel("New thread in this workspace").click();
  await composer(page).waitFor({ timeout: 30_000 });
}
