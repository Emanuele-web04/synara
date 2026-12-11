import { expect, readHandoffCard, test } from "./mates.ts";

test("A mate that asks first waits for Start, and Not now wakes nobody", async ({
  mates,
  screen,
  browser,
  app,
}) => {
  const careful = await mates.mate({ name: `Careful ${Date.now() % 100000}`, autonomy: "ask" });
  const ranOn = (brief: string) =>
    mates
      .log()
      .some(
        (e) =>
          e.event === "prompt" &&
          (e.text ?? "").includes(brief) &&
          (e.text ?? "").includes(`You are ${careful.name}`),
      );
  mates.script({
    rules: [
      { match: "Mates report for work you delegated", steps: [{ say: "Recap: ASK done." }] },
      {
        match: `You are ${careful.name}, a mate.*Mates delegation`,
        steps: [{ say: "Careful mate ran ASK work." }],
      },
      {
        match: "You are SynMate, the main mate.*ASK-ONE",
        steps: [
          {
            tool: "synara_mate_delegate",
            args: { mateId: careful.id, brief: "ASK-ONE brief", requestId: "ask-one" },
          },
          { say: "Asked Careful (one)." },
        ],
      },
      {
        match: "You are SynMate, the main mate.*ASK-TWO",
        steps: [
          {
            tool: "synara_mate_delegate",
            args: { mateId: careful.id, brief: "ASK-TWO brief", requestId: "ask-two" },
          },
          { say: "Asked Careful (two)." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send("ASK-ONE please");
  // A hand-off is one line, "→ Asked <mate>"; where it stands shows on the card the line opens.
  // The first one to the careful mate is ASK-ONE's, the last ASK-TWO's.
  const sent = browser.locator(".handoff").filter({ hasText: careful.name }).first();
  await expect(sent).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(() => readHandoffCard(browser, sent), { timeout: 60_000 })
    .toContain("Waiting for your Start");
  await app.screenshot("mates-side-waiting");

  // Start / Not now sit on the receiving mate's copy of the card.
  await mates.open(careful);
  const received = browser.locator(".handoff").filter({ hasText: "SynMate" }).first();
  await expect(received).toBeVisible({ timeout: 30_000 });
  await app.screenshot("careful-side-waiting");
  await received.getByRole("button", "Not now").tap();
  await new Promise((resolve) => setTimeout(resolve, 15_000));
  expect(ranOn("ASK-ONE brief")).toBe(false);
  expect(
    mates
      .log()
      .some(
        (e) =>
          e.event === "prompt" && (e.text ?? "").includes("Mates report for work you delegated"),
      ),
  ).toBe(false);
  await app.screenshot("after-not-now");

  await mates.open();
  await expect
    .poll(() => readHandoffCard(browser, sent), { timeout: 30_000 })
    .not.toContain("Waiting for your Start");
  await app.screenshot("mates-side-after-not-now");

  // Start: the careful mate runs and SynMate recaps.
  await mates.send("ASK-TWO please");
  const second = browser.locator(".handoff").filter({ hasText: careful.name }).last();
  await expect(second).toContainText("Asked", { timeout: 60_000 });
  await expect
    .poll(() => readHandoffCard(browser, second), { timeout: 60_000 })
    .toContain("Waiting for your Start");
  await mates.open(careful);
  await browser
    .locator(".handoff")
    .filter({ hasText: "SynMate" })
    .last()
    .getByRole("button", "Start")
    .tap();
  await expect.poll(() => ranOn("ASK-TWO brief"), { timeout: 60_000 }).toBe(true);
  await mates.open();
  await expect(screen.getByText("Recap: ASK done.").last()).toBeVisible({ timeout: 60_000 });
  await app.screenshot("after-start");
});
