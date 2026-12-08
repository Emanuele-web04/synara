import { expect, readHandoffCard, test } from "./synbot.ts";

test("A bot that asks first waits for Start, and Not now wakes nobody", async ({
  synbot,
  screen,
  browser,
  app,
}) => {
  const careful = await synbot.bot({ name: `Careful ${Date.now() % 100000}`, autonomy: "ask" });
  const ranOn = (brief: string) =>
    synbot
      .log()
      .some(
        (e) =>
          e.event === "prompt" &&
          (e.text ?? "").includes(brief) &&
          (e.text ?? "").includes(`You are ${careful.name}`),
      );
  synbot.script({
    rules: [
      { match: "SynBot report for work you delegated", steps: [{ say: "Recap: ASK done." }] },
      {
        match: `You are ${careful.name}, a SynBot bot.*SynBot delegation`,
        steps: [{ say: "Careful bot ran ASK work." }],
      },
      {
        match: "You are SynBot, the main SynBot bot.*ASK-ONE",
        steps: [
          {
            tool: "synara_bot_delegate",
            args: { botId: careful.id, brief: "ASK-ONE brief", requestId: "ask-one" },
          },
          { say: "Asked Careful (one)." },
        ],
      },
      {
        match: "You are SynBot, the main SynBot bot.*ASK-TWO",
        steps: [
          {
            tool: "synara_bot_delegate",
            args: { botId: careful.id, brief: "ASK-TWO brief", requestId: "ask-two" },
          },
          { say: "Asked Careful (two)." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await synbot.open();
  await synbot.send("ASK-ONE please");
  // A hand-off is one line, "→ Asked <bot>"; where it stands shows on the card the line opens.
  // The first one to the careful bot is ASK-ONE's, the last ASK-TWO's.
  const sent = browser.locator(".handoff").filter({ hasText: careful.name }).first();
  await expect(sent).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(() => readHandoffCard(browser, sent), { timeout: 60_000 })
    .toContain("Waiting for your Start");
  await app.screenshot("synbot-side-waiting");

  // Start / Not now sit on the receiving bot's copy of the card.
  await synbot.open(careful);
  const received = browser.locator(".handoff").filter({ hasText: "SynBot" }).first();
  await expect(received).toBeVisible({ timeout: 30_000 });
  await app.screenshot("careful-side-waiting");
  await received.getByRole("button", "Not now").tap();
  await new Promise((resolve) => setTimeout(resolve, 15_000));
  expect(ranOn("ASK-ONE brief")).toBe(false);
  expect(
    synbot
      .log()
      .some(
        (e) =>
          e.event === "prompt" && (e.text ?? "").includes("SynBot report for work you delegated"),
      ),
  ).toBe(false);
  await app.screenshot("after-not-now");

  await synbot.open();
  await expect
    .poll(() => readHandoffCard(browser, sent), { timeout: 30_000 })
    .not.toContain("Waiting for your Start");
  await app.screenshot("synbot-side-after-not-now");

  // Start: the careful bot runs and SynBot recaps.
  await synbot.send("ASK-TWO please");
  const second = browser.locator(".handoff").filter({ hasText: careful.name }).last();
  await expect(second).toContainText("Asked", { timeout: 60_000 });
  await expect
    .poll(() => readHandoffCard(browser, second), { timeout: 60_000 })
    .toContain("Waiting for your Start");
  await synbot.open(careful);
  await browser
    .locator(".handoff")
    .filter({ hasText: "SynBot" })
    .last()
    .getByRole("button", "Start")
    .tap();
  await expect.poll(() => ranOn("ASK-TWO brief"), { timeout: 60_000 }).toBe(true);
  await synbot.open();
  await expect(screen.getByText("Recap: ASK done.").last()).toBeVisible({ timeout: 60_000 });
  await app.screenshot("after-start");
});
