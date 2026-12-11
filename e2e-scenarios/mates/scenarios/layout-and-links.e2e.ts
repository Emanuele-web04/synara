import { expect, readHandoffCard, test } from "./mates.ts";

test("SynMate survives a reload on its own URL", async ({ mates, browser, app }) => {
  const mate = await mates.mate({ name: `Reload ${Date.now() % 100000}` });
  await mates.open(mate);
  const before = await browser.url();
  expect(before).toContain(`/mates?mate=${mate.id}`);
  await browser.reload();
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  await app.screenshot("after-reload");
  expect(await browser.url()).toContain("/mates");
});

test("SynMate at phone width keeps the composer usable and lets you switch mates", async ({
  mates,
  browser,
  screen,
  app,
}) => {
  const mate = await mates.mate({
    name: `Narrow mate with a fairly long name ${Date.now() % 100000}`,
  });
  await mates.open();
  await browser.setViewport({ width: 390, height: 844 });
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  await app.screenshot("phone-main");
  const overflow = await browser.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(screen.getByTestId("composer-editor")).toBeVisible();
  // Narrow, the mate list is hidden: the thread's "‹" opens it.
  await screen.getByRole("button", "Back to your mates").tap();
  const mateList = screen.getByRole("dialog", "Sidebar").getByRole("navigation", "My mates");
  await expect(mateList).toBeVisible();
  await app.screenshot("phone-mate-list");
  await mateList.getByRole("button", new RegExp(`^${mate.name} `)).tap();
  await expect(mateList).not.toBeVisible();
  await expect(browser.locator(".thread-pill__name")).toHaveText(mate.name);
  await app.screenshot("phone-mate");
  // The chat's controls (approval, engine) sit whole beside the name pill, not clipped.
  const clipped = await browser.evaluate(() => {
    const controls = document.querySelector(".thread-controls");
    return controls ? controls.scrollWidth - controls.clientWidth : -1;
  });
  expect(clipped).toBeLessThanOrEqual(0);
  await browser.setViewport({ width: 1440, height: 900 });
});

test("SynMate in dark mode with the largest UI font", async ({ mates, browser, app }) => {
  await browser.emulateMedia({ colorScheme: "dark" });
  await mates.open();
  await browser.evaluate(() => {
    document.documentElement.style.setProperty("--app-font-size-ui", "18px");
  });
  await app.screenshot("dark-large-font");
  const overflow = await browser.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("Removing a mate with a hand-off in flight fails that hand-off", async ({
  mates,
  browser,
  app,
}) => {
  const doomed = await mates.mate({ name: `Doomed ${Date.now() % 100000}` });
  mates.script({
    rules: [
      {
        match: "Mates report for work you delegated",
        steps: [{ say: "Recap: Doomed was removed." }],
      },
      {
        match: `You are ${doomed.name}, a mate.*Mates delegation`,
        steps: [{ say: "Doomed started." }, { sleepMs: 240_000 }],
      },
      {
        match: "You are SynMate, the main mate.*REMOVE-1",
        steps: [
          {
            tool: "synara_mate_delegate",
            args: { mateId: doomed.id, brief: "REMOVE-1 brief", requestId: "remove-1" },
          },
          { say: "Handed to Doomed." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  await mates.open();
  await mates.send("REMOVE-1 please");
  await mates.waitForLog(
    (e) => e.event === "prompt" && (e.text ?? "").includes(`You are ${doomed.name}`),
    { timeoutMs: 60_000 },
  );
  const latest = (await mates.mates()).mates.find((b) => b.id === doomed.id)!;
  expect(latest.id).toBe(doomed.id);
  await mates.rpc("mates.remove", { id: doomed.id });
  const baton = browser.locator(".handoff").last();
  await expect
    .poll(() => readHandoffCard(browser, baton), { timeout: 60_000 })
    .toMatch(/Failed|Stopped/);
  await app.screenshot("removed-mate-handoff");
  expect((await mates.mates()).mates.some((b) => b.id === doomed.id)).toBe(false);
});
