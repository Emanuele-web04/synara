// Synara Beta out of the box: no account and no billing, and SynMate just works. The host runs as
// the Beta desktop flavor (`start-app.ts --beta`), so this is the build the Beta channel ships.
import { BETA } from "../paths.ts";
import { expect, makeMatesTest } from "../scenarios/mates.ts";

const test = makeMatesTest(BETA);

test("Beta runs SynMate signed out: no Alto gate, a mate answers and a hand-off reports back", async ({
  mates,
  browser,
  screen,
  app,
}) => {
  const account = (await mates.rpc<{ state: string }>("account.status")).state;
  expect(account).toBe("signed-out");

  const helper = await mates.mate({ name: `Helper ${Date.now() % 100000}` });
  mates.script({
    rules: [
      { match: "Mates report for work you delegated", steps: [{ say: "Recap: BETA-1 done." }] },
      {
        match: `You are ${helper.name}, a mate.*Mates delegation`,
        steps: [{ say: "Helper: BETA-1 answered." }],
      },
      {
        match: "You are SynMate, the main mate.*BETA-1",
        steps: [
          { say: `${helper.name} is on it.` },
          {
            tool: "synara_mate_delegate",
            args: { mateId: helper.id, brief: "Answer BETA-1.", requestId: "beta-1" },
          },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await expect(screen.getByText("Mates require Synara Alto (Pro)")).toHaveCount(0);
  const rail = browser.locator(".mates-sidebar");
  await expect(rail.getByText("Beta", { exact: true })).toBeVisible();
  await expect(screen.getByRole("button", "New mate")).toBeVisible();
  await mates.send("BETA-1 please");
  await expect(screen.getByText("Recap: BETA-1 done.").last()).toBeVisible({ timeout: 120_000 });
  await expect(browser.locator(".report-reply").filter({ hasText: helper.name })).toHaveCount(1);
  await app.screenshot("beta-signed-out");

  // All of it ran with no account at all.
  expect((await mates.rpc<{ state: string }>("account.status")).state).toBe("signed-out");
});
