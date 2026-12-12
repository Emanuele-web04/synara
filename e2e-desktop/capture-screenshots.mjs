// Captures full-page screenshots of every meaningful UI state for PR documentation.
// Drives the same flows the e2e suite verifies, against the dev server.
import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:5733";
const OUT = new URL("./screenshots/", import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });

const shot = async (page, name) => {
  await page.screenshot({ path: `${OUT}${name}.png`, fullPage: false });
  console.log("captured", name);
};

const dismissChain = async (page) => {
  for (let round = 0; round < 4; round += 1) {
    let acted = false;
    for (const label of ["Skip intro", "Close tour", "Not now"]) {
      const btn = page.getByRole("button", { name: label }).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click().catch(() => {});
        acted = true;
        await page.waitForTimeout(700);
      }
    }
    if (
      await page
        .getByRole("button", { name: "Review updates" })
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await page.keyboard.press("Escape");
      acted = true;
      await page.waitForTimeout(700);
    }
    if (!acted) break;
  }
};

const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();

await page.goto(BASE);
await page.waitForTimeout(9000);
await shot(page, "01-boot-first-render");
await dismissChain(page);
await page.waitForTimeout(2500);
await shot(page, "02-home-landing-composer");

// composer interactions
const editor = page.getByTestId("composer-editor").first();
if (await editor.isVisible().catch(() => false)) {
  await editor.click();
  await page.keyboard.type("Build me a landing page for a coffee roastery");
  await page.waitForTimeout(800);
  await shot(page, "03-composer-typed");
  const picker = page.getByRole("button", { name: "Change model and reasoning" }).first();
  if (await picker.isVisible().catch(() => false)) {
    await picker.click();
    await page.waitForTimeout(1200);
    await shot(page, "04-model-picker");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(600);
  }
}

// rail surfaces
const surfaces = ["Inbox", "Spaces", "Tasks", "Code review", "Automations", "Hubs"];
let i = 5;
for (const name of surfaces) {
  const btn = page.getByRole("button", { name, exact: true }).first();
  if (await btn.isVisible().catch(() => false)) {
    await btn.click();
    await page.waitForTimeout(2800);
    await shot(
      page,
      `${String(i).padStart(2, "0")}-surface-${name.toLowerCase().replace(/ /g, "-")}`,
    );
    i += 1;
  }
}

// back home then settings
await page
  .getByRole("button", { name: "Home", exact: true })
  .first()
  .click()
  .catch(() => {});
await page.waitForTimeout(1500);
await page.goto(`${BASE}/settings`);
await page.waitForTimeout(3000);
await shot(page, `${String(i).padStart(2, "0")}-settings-providers`);
i += 1;
const accounts = page.getByRole("button", { name: "Accounts" }).first();
if (await accounts.isVisible().catch(() => false)) {
  await accounts.click();
  await page.waitForTimeout(2000);
  await shot(page, `${String(i).padStart(2, "0")}-settings-accounts`);
  i += 1;
}

await browser.close();
console.log("DONE");
