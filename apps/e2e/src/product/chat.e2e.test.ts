// FILE: product/chat.e2e.test.ts
// Purpose: Product-level critical paths over the real web client, host server,
// account API and database, with only the provider CLI process faked:
// create a thread, send to the provider, steer and queue while running, switch
// model, toggle the sidebar, and recover after a provider failure.
// Layer: E2E product suite.
import fs from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";

import {
  ARTIFACTS_DIR,
  composer,
  launchBrowser,
  newThread,
  openPage,
  openWorkspace,
  sendMessage,
} from "./browser";
import { startProductStack, type ProductStack } from "./stack";

async function threadWithMessage(text: string) {
  const threads = await stack.readThreads();
  return threads.find((thread) => thread.messages.some((message) => message.text.includes(text)));
}

type PersistedThread = NonNullable<Awaited<ReturnType<typeof threadWithMessage>>>;

async function expectPersisted(text: string, check: (thread: PersistedThread) => boolean) {
  await expect
    .poll(
      async () => {
        const thread = await threadWithMessage(text);
        return thread ? check(thread) : false;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

let stack: ProductStack;
let browser: Browser;

beforeAll(async () => {
  stack = await startProductStack();
  browser = await launchBrowser();
});

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    await stack?.close();
  }
});

async function withPage(name: string, run: (page: Page) => Promise<void>) {
  const testPage = await openPage(browser, name, { worktreesDir: stack.worktreesDir });
  try {
    await openWorkspace(testPage.page, stack.webOrigin);
    await run(testPage.page);
  } catch (error) {
    const entries = await stack.readProviderLog().catch(() => []);
    const dir = path.join(ARTIFACTS_DIR, name);
    await fs
      .mkdir(dir, { recursive: true })
      .then(() =>
        Promise.allSettled([
          fs.writeFile(
            path.join(dir, "provider.jsonl"),
            entries.map((entry) => JSON.stringify(entry)).join("\n"),
          ),
          fs.copyFile(
            path.join(stack.workspace.baseDir, "workspace.log"),
            path.join(dir, "workspace.log"),
          ),
        ]),
      )
      .catch(() => undefined);
    await testPage.finish(true).catch(() => undefined);
    throw error;
  }
  await testPage.finish(false);
}

describe("product chat critical paths", () => {
  it("creates a thread and streams a provider reply", async () => {
    await withPage("create-thread", async (page) => {
      await newThread(page);
      const text = "Hello fixture";
      await sendMessage(page, text);

      await page.getByText(`Fixture reply to: ${text}`, { exact: false }).waitFor({
        timeout: 60_000,
      });
      await expect
        .poll(async () => stack.readProviderLog(), { timeout: 30_000 })
        .toContainEqual(expect.objectContaining({ kind: "turn-start", text }));
      await expectPersisted(
        text,
        (thread) =>
          thread.messages.some((message) => message.role === "user" && message.text === text) &&
          thread.messages.some(
            (message) =>
              message.role === "assistant" && message.text.includes(`Fixture reply to: ${text}`),
          ),
      );
    });
  });

  it("queues a follow-up while running and steers it into the live turn", async () => {
    await withPage("steer-and-queue", async (page) => {
      await newThread(page);
      await sendMessage(page, "HOLD steer fixture");
      await page.getByText(/Fixture reply to: HOLD steer fixture/).waitFor({
        timeout: 60_000,
      });

      await sendMessage(page, "first follow-up");
      const steer = page.getByRole("button", { name: "Steer", exact: true });
      await steer.waitFor({ timeout: 30_000 });
      await steer.click();

      await expect
        .poll(async () => stack.readProviderLog(), { timeout: 30_000 })
        .toContainEqual(expect.objectContaining({ kind: "turn-steer", text: "first follow-up" }));

      await sendMessage(page, "second follow-up");
      await page.getByRole("button", { name: "Steer", exact: true }).waitFor({
        timeout: 30_000,
      });

      // Finish the held turn; the queued follow-up must start a new turn.
      await fs.writeFile(stack.workspace.finishTurnPath, "finish");
      await expect
        .poll(
          async () => {
            const entries = await stack.readProviderLog();
            return entries.filter(
              (entry) => entry.kind === "turn-start" && entry.text === "second follow-up",
            ).length;
          },
          { timeout: 60_000 },
        )
        .toBe(1);
      await page.getByText(/Fixture reply to: second follow-up/).waitFor({ timeout: 60_000 });
      await expectPersisted(
        "HOLD steer fixture",
        (thread) =>
          ["first follow-up", "second follow-up"].every((text) =>
            thread.messages.some((message) => message.role === "user" && message.text === text),
          ) &&
          thread.messages.some(
            (message) =>
              message.role === "assistant" && message.text.includes("steered: first follow-up"),
          ) &&
          thread.messages.some(
            (message) =>
              message.role === "assistant" &&
              message.text.includes("Fixture reply to: second follow-up"),
          ),
      );
    });
  });

  it("switches the model and sends the new turn with it", async () => {
    await withPage("switch-model", async (page) => {
      await newThread(page);
      await page.getByLabel("Change model and reasoning").click();
      await page.getByText("6 Nova", { exact: true }).first().click();

      await expect
        .poll(async () => (await composer(page).isVisible()) && page.getByText(/6 Nova/).count())
        .toBeGreaterThan(0);

      await sendMessage(page, "Nova fixture");
      await page.getByText(/Fixture reply to: Nova fixture/).waitFor({ timeout: 60_000 });
      await expect
        .poll(async () => stack.readProviderLog(), { timeout: 30_000 })
        .toContainEqual(
          expect.objectContaining({
            kind: "turn-start",
            text: "Nova fixture",
            model: "gpt-6-nova",
          }),
        );
      await expectPersisted(
        "Nova fixture",
        (thread) => thread.modelSelection.model === "gpt-6-nova",
      );
    });
  });

  it("toggles the thread sidebar without losing the thread", async () => {
    await withPage("toggle-sidebar", async (page) => {
      await newThread(page);
      await sendMessage(page, "sidebar fixture");
      await page.getByText(/Fixture reply to: sidebar fixture/).waitFor({ timeout: 60_000 });

      const toggle = page.getByLabel("Toggle thread sidebar");
      const projects = page.getByText("Projects", { exact: true }).first();
      await projects.waitFor({ timeout: 30_000 });

      await toggle.click();
      await expect.poll(async () => projects.isVisible(), { timeout: 10_000 }).toBe(false);
      await toggle.click();
      await expect.poll(async () => projects.isVisible(), { timeout: 10_000 }).toBe(true);
      await expectPersisted("sidebar fixture", (thread) =>
        thread.messages.some(
          (message) => message.role === "assistant" && message.text.includes("Fixture reply"),
        ),
      );
    });
  });

  it("surfaces a provider failure and recovers on the next message", async () => {
    await withPage("provider-recovery", async (page) => {
      const failureText = "fixture provider failure: FAIL_FIXTURE";
      await newThread(page);
      await sendMessage(page, "FAIL_FIXTURE");

      await page.getByText(failureText, { exact: false }).first().waitFor({ timeout: 60_000 });
      await expect
        .poll(async () => stack.readProviderLog(), { timeout: 30_000 })
        .toContainEqual(
          expect.objectContaining({ kind: "provider-failure", text: "FAIL_FIXTURE" }),
        );
      // The failed turn leaves a durable trace: the user message is journaled,
      // no assistant message exists, and the session is not stuck running.
      await expectPersisted(
        "FAIL_FIXTURE",
        (thread) =>
          thread.messages.some(
            (message) => message.role === "user" && message.text === "FAIL_FIXTURE",
          ) &&
          !thread.messages.some((message) => message.role === "assistant") &&
          thread.session?.status === "ready",
      );

      await sendMessage(page, "recovered fixture");
      await page.getByText(/Fixture reply to: recovered fixture/).waitFor({ timeout: 60_000 });
      await expectPersisted(
        "recovered fixture",
        (thread) =>
          thread.messages.some(
            (message) => message.role === "user" && message.text === "FAIL_FIXTURE",
          ) &&
          thread.messages.some(
            (message) =>
              message.role === "assistant" &&
              message.text.includes("Fixture reply to: recovered fixture"),
          ),
      );
    });
  });
});
