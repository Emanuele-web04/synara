import { expect, readHandoffCard, test } from "./mates.ts";

test("Stop all stops a mate that is still working", async ({ mates, screen, browser, app }) => {
  const slow = await mates.mate({ name: `Slow ${Date.now() % 100000}` });
  mates.script({
    rules: [
      { match: "Mates report for work you delegated", steps: [{ say: "Recap after stop." }] },
      {
        match: `You are ${slow.name}, a mate.*Mates delegation`,
        steps: [
          { say: "Slow mate started." },
          { sleepMs: 30_000 },
          { say: "Slow mate finished late." },
        ],
      },
      {
        match: "You are SynMate, the main mate.*STOP-ALL",
        steps: [
          {
            tool: "synara_mate_delegate",
            args: { mateId: slow.id, brief: "STOP-ALL brief", requestId: "stop-all-1" },
          },
          { say: "Handed to Slow." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send("STOP-ALL start slow work");
  await mates.waitForLog(
    (e) => e.event === "prompt" && (e.text ?? "").includes(`You are ${slow.name}`),
    { timeoutMs: 60_000 },
  );
  const baton = browser.locator(".handoff").last();
  await expect(baton).toBeVisible();
  await app.screenshot("slow-working");

  // Stop all sits at the foot of the mate list: "Stop all · N running".
  await screen.getByRole("button", /^Stop all\b/).tap();
  // A mate's "finished" notice is a dialog too: pick the confirmation by its title.
  const dialog = screen.getByRole("alertdialog", "Stop every mate?");
  await expect(dialog).toBeVisible();
  await app.screenshot("stop-all-dialog");
  await dialog.getByRole("button", "Stop all").tap();

  await expect
    .poll(() => readHandoffCard(browser, baton), { timeout: 30_000 })
    .toContain("Stopped");
  // The line in the chat says so too, without opening the card.
  await expect(baton.getByRole("button", /^Asked /)).toContainText("Stopped");
  await app.screenshot("stopped");
  // Stop must reach the engine: session/cancel or the process ends, and the turn never finishes.
  await new Promise((resolve) => setTimeout(resolve, 40_000));
  const log = mates.log();
  const cancelled = log.some((e) => e.event === "cancel" || e.event === "process_signal");
  const kept = log.some(
    (e) => e.event === "step" && (e as { say?: string }).say === "Slow mate finished late.",
  );
  await mates.open(slow);
  await app.screenshot("slow-mate-after-stop");
  expect({ cancelled, keptRunning: kept }).toEqual({ cancelled: true, keptRunning: false });
});

test("A mate whose engine fails shows the hand-off as failed", async ({
  mates,
  browser,
  screen,
  app,
}) => {
  const broken = await mates.mate({ name: `Broken ${Date.now() % 100000}` });
  mates.script({
    rules: [
      { match: "Mates report for work you delegated", steps: [{ say: "Recap: Broken failed." }] },
      {
        match: `You are ${broken.name}, a mate.*Mates delegation`,
        steps: [{ say: "Starting..." }, { error: "scripted engine failure" }],
      },
      {
        match: "You are SynMate, the main mate.*FAIL-1",
        steps: [
          {
            tool: "synara_mate_delegate",
            args: { mateId: broken.id, brief: "FAIL-1 brief", requestId: "fail-1" },
          },
          { say: "Handed to Broken." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send("FAIL-1 please");
  const baton = browser.locator(".handoff").last();
  await expect(baton).toBeVisible({ timeout: 90_000 });
  await expect.poll(() => readHandoffCard(browser, baton), { timeout: 90_000 }).toContain("Failed");
  // The line in the chat says so too, without opening the card.
  await expect(baton.getByRole("button", /^Asked /)).toContainText("Failed");
  // The report still answers for the mate that failed: it said nothing back.
  const report = browser.locator(".report-reply").filter({ hasText: broken.name }).last();
  await expect(report).toContainText("No reply", { timeout: 90_000 });
  await expect(screen.getByText("Recap: Broken failed.").last()).toBeVisible({ timeout: 60_000 });
  await app.screenshot("failed-handoff");

  await mates.open(broken);
  await app.screenshot("broken-mate-chat");
});
