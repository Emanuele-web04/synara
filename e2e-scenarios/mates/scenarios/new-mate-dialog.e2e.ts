import { expect, test } from "./mates.ts";

test("New mate: the dialog validates the name and creates a working mate", async ({
  mates,
  screen,
  app,
}) => {
  await mates.open();
  await screen.getByRole("button", "New mate").tap();
  const dialog = screen.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await app.screenshot("new-mate-step-1");

  const name = dialog.getByLabel("Name");
  const proceed = dialog.getByRole("button", "Continue");
  await name.fill("   ");
  await app.screenshot("new-mate-blank-name");
  await expect(proceed).toBeDisabled();

  const mateName = `Dialog ${Date.now() % 100000}`;
  await name.fill(mateName);
  await dialog.getByLabel("Role").fill("Checks the dialog flow");
  await expect(proceed).toBeEnabled();
  await proceed.tap();
  await app.screenshot("new-mate-step-2");

  const createButton = dialog.getByRole("button", `Create ${mateName}`);
  await expect(createButton).toBeVisible();
  await createButton.tap();
  await app.screenshot("new-mate-after-create");

  await expect
    .poll(async () => (await mates.mates()).mates.map((b) => b.name), { timeout: 30_000 })
    .toContain(mateName);
  const created = (await mates.mates()).mates.find((b) => b.name === mateName)!;
  await app.screenshot("new-mate-created");
  // The dialog picks an engine the server can actually run.
  const full = (
    await mates.rpc<{ mates: Array<{ id: string; modelSelection: { provider: string } }> }>(
      "mates.list",
    )
  ).mates.find((b) => b.id === created.id)!;
  expect(full.modelSelection.provider).toBe("grok");
});

test("New mate: a name at the 80-character limit keeps the sidebar and header readable", async ({
  mates,
  browser,
  app,
}) => {
  const longName = `Very long mate name ${"x".repeat(200)}`.slice(0, 80);
  const mate = await mates.mate({ name: longName });
  await mates.open(mate);
  await app.screenshot("long-name");
  const overflow = await browser.evaluate(() => ({
    page: document.documentElement.scrollWidth - window.innerWidth,
    nav: (() => {
      const nav = document.querySelector('nav[aria-label="My mates"]');
      return nav ? nav.scrollWidth - nav.clientWidth : 0;
    })(),
  }));
  expect(overflow.page).toBeLessThanOrEqual(0);
  expect(overflow.nav).toBeLessThanOrEqual(0);
});
