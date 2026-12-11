import { expect, test, type LogEntry } from "./mates.ts";

const delegateResults = (log: LogEntry[]) =>
  log.filter((e) => e.event === "tool_result" && e.tool === "synara_mate_delegate");

const errorText = (entry: LogEntry | undefined) => JSON.stringify(entry?.result ?? null);

test("Delegation refuses self, a fifth hand-off in one turn, and a cycle", async ({
  mates,
  browser,
  app,
}) => {
  const stamp = Date.now() % 100000;
  const [alpha, beta, gamma, delta] = await Promise.all(
    ["Alpha", "Beta", "Gamma", "Delta"].map((name) => mates.mate({ name: `${name} ${stamp}` })),
  );
  const delegate = (mateId: string, requestId: string) => ({
    tool: "synara_mate_delegate",
    args: { mateId, brief: `LIMITS ${requestId}`, requestId },
  });

  mates.script({
    rules: [
      { match: "Mates report for work you delegated", steps: [{ say: "SILENT" }] },
      // Beta, delegated by Alpha, tries to hand the work back to Alpha: a cycle.
      {
        match: `You are ${beta!.name}, a mate.*Mates delegation.*LIMITS cycle-1`,
        steps: [delegate(alpha!.id, "cycle-back"), { say: "Beta tried to hand it back." }],
      },
      {
        match: `You are ${alpha!.name}, a mate.*Mates delegation.*LIMITS cycle-1`,
        steps: [delegate(beta!.id, "cycle-1-onward"), { say: "Alpha passed it on." }],
      },
      { match: "Mates delegation", steps: [{ say: "Done." }] },
      {
        match: "You are SynMate, the main mate.*LIMITS-SELF",
        steps: [delegate(mates.main.id, "self-1"), { say: "Tried myself." }],
      },
      {
        match: "You are SynMate, the main mate.*LIMITS-FIVE",
        steps: [
          delegate(alpha!.id, "five-1"),
          delegate(beta!.id, "five-2"),
          delegate(gamma!.id, "five-3"),
          delegate(delta!.id, "five-4"),
          delegate(alpha!.id, "five-5"),
          { say: "Sent five hand-offs." },
        ],
      },
      {
        match: "You are SynMate, the main mate.*LIMITS-CYCLE",
        steps: [delegate(alpha!.id, "cycle-1"), { say: "Started the chain." }],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();

  // 1. A mate cannot delegate to itself.
  await mates.send("LIMITS-SELF delegate to yourself");
  const [self] = await mates.waitForLog(
    (e) => e.event === "tool_result" && e.tool === "synara_mate_delegate",
    { timeoutMs: 60_000 },
  );
  expect(self!.failed, errorText(self)).toBe(true);
  await app.screenshot("self-refused");

  // 2. Four hand-offs per turn; the fifth is refused; one report lists the four.
  await mates.send("LIMITS-FIVE send five hand-offs");
  await mates.waitForLog((e) => e.event === "tool_result" && e.tool === "synara_mate_delegate", {
    count: 6,
    timeoutMs: 60_000,
  });
  const five = delegateResults(mates.log()).slice(1, 6);
  expect(five.map((e) => e.failed)).toEqual([false, false, false, false, true]);
  // A hand-off is a one-line "Messaged <mate>" (its brief shows in the exchange), so count them by their target's name.
  await expect(
    browser
      .locator(".handoff")
      .filter({ hasText: new RegExp(`(Alpha|Beta|Gamma|Delta) ${stamp}`) }),
  ).toHaveCount(4, { timeout: 30_000 });
  // The report answers with one reply per mate asked.
  const fiveReport = browser.locator(".report-reply").filter({ hasText: delta!.name }).last();
  await expect(fiveReport).toBeVisible({ timeout: 90_000 });
  await app.screenshot("five-report");

  // 3. Alpha → Beta → Alpha is a cycle.
  await mates.send("LIMITS-CYCLE start a chain");
  await mates.waitForLog((e) => e.event === "tool_result" && e.tool === "synara_mate_delegate", {
    count: 9,
    timeoutMs: 90_000,
  });
  const chain = delegateResults(mates.log()).slice(6, 9);
  expect(
    chain.map((e) => e.failed),
    JSON.stringify(chain),
  ).toEqual([false, false, true]);
  expect(errorText(chain[2])).toMatch(/already in this delegation chain/i);
  await app.screenshot("cycle-refused");
});
