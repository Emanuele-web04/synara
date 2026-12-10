import { expect, test } from "./mates.ts";

// Found by these scenarios: when one request hands two pieces of work to the same mate, the mate
// answers both, but the first hand-off stays "sent" forever and SynMate never gets its report.
test("Two hand-offs to the same mate in one request both settle and report once", async ({
  mates,
  browser,
  screen,
  app,
}) => {
  const worker = await mates.mate({ name: `Twice ${Date.now() % 100000}` });
  const delegate = (requestId: string) => ({
    tool: "synara_mate_delegate",
    args: { mateId: worker.id, brief: `TWICE ${requestId}`, requestId },
  });
  mates.script({
    rules: [
      { match: "Mates report for work you delegated", steps: [{ say: "Recap: TWICE done." }] },
      { match: "Mates delegation", steps: [{ say: "Done." }] },
      {
        match: "You are SynMate, the main mate.*TWICE-GO",
        steps: [delegate("part-1"), delegate("part-2"), { say: "Split it in two." }],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send("TWICE-GO split this in two");
  // The mate answers both hand-offs.
  await mates.waitForLog(
    (e) => e.event === "prompt" && (e.text ?? "").includes("Mates delegation"),
    { count: 2, timeoutMs: 60_000 },
  );

  // A hand-off is a one-line "Messaged <mate>" (its brief shows in the exchange), so match the target's name.
  const batons = browser.locator(".handoff").filter({ hasText: worker.name });
  await expect(batons).toHaveCount(2, { timeout: 30_000 });
  await new Promise((resolve) => setTimeout(resolve, 30_000));
  await app.screenshot("two-batons-after-30s");

  const { delegations } = await mates.mates();
  const states = (delegations as Array<{ brief: string; state: string }>)
    .filter((d) => d.brief.startsWith("TWICE "))
    .map((d) => `${d.brief}: ${d.state}`)
    .toSorted();
  expect(states).toEqual(["TWICE part-1: completed", "TWICE part-2: completed"]);
  await expect(screen.getByText("Recap: TWICE done.").last()).toBeVisible({ timeout: 30_000 });
});
