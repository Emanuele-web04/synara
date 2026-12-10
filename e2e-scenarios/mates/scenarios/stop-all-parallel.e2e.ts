import { REPORT, expect, readHandoffCard, sleep, test } from "./mates.ts";

// One request, three hand-offs: one finishes first (settled, its recap held for the others), two
// are still working when the user presses Stop all. Both stop, and the held recap never wakes
// SynMate afterwards, not even on a later settle sweep (every 10 s).

const handOff = (mateId: string, requestId: string) => ({
  tool: "synara_mate_delegate",
  args: { mateId, brief: `PARALLEL ${requestId}`, requestId },
});

test("Stop all with two hand-offs in flight stops both and wakes nobody afterwards", async ({
  mates,
  screen,
  browser,
  app,
}) => {
  const stamp = Date.now() % 100000;
  const [quick, slowA, slowB] = await Promise.all(
    ["Quick", "SlowA", "SlowB"].map((name) => mates.mate({ name: `${name} ${stamp}` })),
  );
  mates.script({
    rules: [
      { match: REPORT, steps: [{ say: "Recap after Stop all (must not happen)." }] },
      {
        match: `You are ${quick!.name}, a mate.*Mates delegation`,
        steps: [{ say: "Quick done." }],
      },
      {
        match: "Mates delegation.*PARALLEL slow-",
        steps: [{ say: "Slow started." }, { sleepMs: 90_000 }, { say: "Slow finished late." }],
      },
      {
        match: "You are SynMate, the main mate.*PARALLEL-GO",
        steps: [
          handOff(quick!.id, "quick"),
          handOff(slowA!.id, "slow-a"),
          handOff(slowB!.id, "slow-b"),
          { say: "Split it three ways." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  const states = async () =>
    Object.fromEntries(
      ((await mates.mates()).delegations as Array<{ brief: string; state: string }>)
        .filter((d) => d.brief.startsWith("PARALLEL "))
        .map((d) => [d.brief.slice("PARALLEL ".length), d.state]),
    );

  await mates.open();
  await mates.send("PARALLEL-GO split this");
  await mates.waitForLog(
    (e) => e.event === "step" && (e as { say?: string }).say === "Slow started.",
    { count: 2, timeoutMs: 90_000 },
  );
  // The quick hand-off settles; its recap waits for the two slow ones.
  await expect.poll(states, { timeout: 60_000 }).toEqual({
    quick: "completed",
    "slow-a": "working",
    "slow-b": "working",
  });
  await app.screenshot("parallel-working");

  // Stop all sits at the foot of the mate list: "Stop all · N running".
  await screen.getByRole("button", /^Stop all\b/).tap();
  // A "finished" notice is a dialog too: pick the confirmation by its title.
  const dialog = screen.getByRole("alertdialog", "Stop every mate?");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", "Stop all").tap();
  const stoppedAt = Date.now();

  await expect.poll(states, { timeout: 30_000 }).toEqual({
    quick: "completed",
    "slow-a": "cancelled",
    "slow-b": "cancelled",
  });
  for (const mate of [slowA!, slowB!]) {
    const line = browser.locator(".handoff").filter({ hasText: mate.name }).last();
    await expect
      .poll(() => readHandoffCard(browser, line), { timeout: 30_000 })
      .toContain("Stopped");
  }

  // Wait out more than one settle sweep.
  await sleep(20_000);
  await app.screenshot("parallel-after-stop");
  const log = mates.log();
  const lateWakes = log.filter(
    (e) =>
      e.event === "prompt" &&
      Date.parse(e.t) >= stoppedAt &&
      (e.text ?? "").includes("You are SynMate, the main mate"),
  );
  expect(lateWakes.map((e) => (e.text ?? "").slice(-200))).toEqual([]);
  expect(log.some((e) => e.event === "prompt" && (e.text ?? "").includes(REPORT))).toBe(false);
  expect(
    log.some((e) => e.event === "step" && (e as { say?: string }).say === "Slow finished late."),
  ).toBe(false);
});
