import {
  REPORT,
  closeHandoffCard,
  expect,
  openHandoffCard,
  readHandoffCard,
  sleep,
  test,
  type Mate,
  type LogEntry,
  type Mates,
} from "./mates.ts";

// SynMate → Frontend → QA: work handed on belongs to the hand-off that handed it on, so SynMate
// hears the end of the chain (QA reported to Frontend and Frontend answered), once.

const isPrompt = (mate: string, text: string) => (e: LogEntry) =>
  e.event === "prompt" &&
  (e.text ?? "").includes(`You are ${mate}`) &&
  (e.text ?? "").includes(text);
const mainReports = (mates: Mates) =>
  mates.log().filter(isPrompt("SynMate, the main mate", REPORT));
const stepSaid = (mates: Mates, text: string) =>
  mates.log().find((e) => e.event === "step" && (e as { say?: string }).say === text);

interface Delegation {
  readonly id: string;
  readonly brief: string;
  readonly state: string;
  readonly toMateId: string;
}
const delegationTo = async (mates: Mates, mate: Mate, brief: string) =>
  ((await mates.mates()).delegations as Delegation[]).find(
    (d) => d.toMateId === mate.id && d.brief.includes(brief),
  );

async function chainMates(mates: Mates) {
  const stamp = Date.now() % 100000;
  const frontend = await mates.mate({ name: `Front ${stamp}` });
  const qa = await mates.mate({ name: `Qa ${stamp}` });
  return { frontend, qa };
}

const handOn = (to: Mate, brief: string, requestId: string) => ({
  tool: "synara_mate_delegate",
  args: { mateId: to.id, brief, requestId },
});

test("SynMate recaps a SynMate → Frontend → QA chain once, after Frontend answered QA", async ({
  mates,
  browser,
  screen,
  app,
}) => {
  const { frontend, qa } = await chainMates(mates);
  mates.script({
    rules: [
      {
        match: `You are ${frontend.name}, a mate.*${REPORT}`,
        // Slow enough that a recap sent on QA's report alone would come first.
        steps: [{ sleepMs: 4_000 }, { say: "FE-FINAL: QA passed, CHAIN-1 is done." }],
      },
      {
        match: `You are ${qa.name}, a mate.*Mates delegation`,
        steps: [{ say: "QA-RESULT: CHAIN-1 passes." }],
      },
      {
        match: `You are ${frontend.name}, a mate.*Mates delegation`,
        steps: [handOn(qa, "Test CHAIN-1.", "chain-1-qa"), { say: "Passed CHAIN-1 to QA." }],
      },
      { match: REPORT, steps: [{ say: "Recap: CHAIN-1 done end to end." }] },
      {
        match: "You are SynMate, the main mate.*CHAIN-1",
        steps: [handOn(frontend, "Build CHAIN-1.", "chain-1-fe"), { say: "Handed to Frontend." }],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send("CHAIN-1 build and test it");
  await expect(screen.getByText("Recap: CHAIN-1 done end to end.").last()).toBeVisible({
    timeout: 120_000,
  });
  await app.screenshot("chain-recap");

  const qaSaid = stepSaid(mates, "QA-RESULT: CHAIN-1 passes.");
  const feWake = mates.log().find(isPrompt(frontend.name, REPORT));
  const feSaid = stepSaid(mates, "FE-FINAL: QA passed, CHAIN-1 is done.");
  const [mainWake] = mainReports(mates);
  expect({ qa: !!qaSaid, feWake: !!feWake, fe: !!feSaid, main: !!mainWake }).toEqual({
    qa: true,
    feWake: true,
    fe: true,
    main: true,
  });
  // QA reported to Frontend, Frontend answered, and only then SynMate was woken.
  expect(Date.parse(feWake!.t)).toBeGreaterThanOrEqual(Date.parse(qaSaid!.t));
  expect(Date.parse(mainWake!.t)).toBeGreaterThan(Date.parse(feSaid!.t));
  expect(mainWake!.text).toContain("FE-FINAL");

  // Exactly one recap: no second wake and one report card for the request.
  await sleep(15_000);
  expect(mainReports(mates)).toHaveLength(1);
  await expect(browser.locator(".report-reply").filter({ hasText: frontend.name })).toHaveCount(1);
  expect((await delegationTo(mates, frontend, "Build CHAIN-1."))?.state).toBe("completed");
  expect((await delegationTo(mates, qa, "Test CHAIN-1."))?.state).toBe("completed");
});

test("Stopping Frontend's hand-off also stops the QA hand-off it made, and QA never wakes Frontend", async ({
  mates,
  browser,
  app,
}) => {
  const { frontend, qa } = await chainMates(mates);
  mates.script({
    rules: [
      {
        match: `You are ${frontend.name}, a mate.*${REPORT}`,
        steps: [{ say: "FE woke after stop (must not happen)." }],
      },
      {
        match: `You are ${qa.name}, a mate.*Mates delegation`,
        steps: [{ say: "QA started CASCADE-1." }, { sleepMs: 60_000 }, { say: "QA late." }],
      },
      {
        match: `You are ${frontend.name}, a mate.*Mates delegation`,
        steps: [handOn(qa, "Test CASCADE-1.", "cascade-qa"), { say: "Passed CASCADE-1 to QA." }],
      },
      { match: REPORT, steps: [{ say: "Recap after cascade (must not happen)." }] },
      {
        match: "You are SynMate, the main mate.*CASCADE-1",
        steps: [handOn(frontend, "Build CASCADE-1.", "cascade-fe"), { say: "Handed to Frontend." }],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send("CASCADE-1 build and test it");
  const [qaPrompt] = await mates.waitForLog(isPrompt(qa.name, "Mates delegation"), {
    timeoutMs: 90_000,
  });
  // Frontend's own turn is over; its hand-off stays open on QA's work.
  await mates.waitForLog(
    (e) => e.event === "step" && (e as { say?: string }).say === "Passed CASCADE-1 to QA.",
    { timeoutMs: 30_000 },
  );
  await sleep(2_000);

  const baton = browser.locator(".handoff").filter({ hasText: frontend.name }).last();
  await expect(baton).toBeVisible({ timeout: 30_000 });
  await app.screenshot("cascade-working");
  // Stop sits on the hand-off's card, which its line opens.
  const card = await openHandoffCard(browser, baton);
  await card.getByRole("button", "Stop").tap();
  await closeHandoffCard(browser);
  await expect
    .poll(() => readHandoffCard(browser, baton), { timeout: 30_000 })
    .toContain("Stopped");

  await expect
    .poll(async () => (await delegationTo(mates, qa, "Test CASCADE-1."))?.state, {
      timeout: 30_000,
    })
    .toBe("cancelled");
  expect((await delegationTo(mates, frontend, "Build CASCADE-1."))?.state).toBe("cancelled");
  // The stop reaches QA's engine.
  await mates.waitForLog(
    (e) =>
      (e.event === "cancel" && e.sessionId === qaPrompt!.sessionId) || e.event === "process_signal",
    { timeoutMs: 30_000 },
  );

  // Past the sweep: QA's stopped turn wakes nobody.
  await sleep(20_000);
  await app.screenshot("cascade-stopped");
  expect(mates.log().filter(isPrompt(frontend.name, REPORT))).toHaveLength(0);
  expect(mainReports(mates)).toHaveLength(0);
  expect(stepSaid(mates, "QA late.")).toBeUndefined();
});

test("A Frontend wake turn that fails after QA reported fails Frontend's hand-off", async ({
  mates,
  browser,
  screen,
  app,
}) => {
  const { frontend, qa } = await chainMates(mates);
  mates.script({
    rules: [
      {
        match: `You are ${frontend.name}, a mate.*${REPORT}`,
        steps: [{ say: "FE rolling up WAKEFAIL-1." }, { error: "scripted wake failure" }],
      },
      {
        match: `You are ${qa.name}, a mate.*Mates delegation`,
        steps: [{ say: "QA-RESULT: WAKEFAIL-1 passes." }],
      },
      {
        match: `You are ${frontend.name}, a mate.*Mates delegation`,
        steps: [handOn(qa, "Test WAKEFAIL-1.", "wakefail-qa"), { say: "Passed WAKEFAIL-1 to QA." }],
      },
      { match: REPORT, steps: [{ say: "Recap: WAKEFAIL-1 reported." }] },
      {
        match: "You are SynMate, the main mate.*WAKEFAIL-1",
        steps: [
          handOn(frontend, "Build WAKEFAIL-1.", "wakefail-fe"),
          { say: "Handed to Frontend." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send("WAKEFAIL-1 build and test it");
  await mates.waitForLog((e) => e.event === "scripted_error", { timeoutMs: 120_000 });
  await expect
    .poll(async () => (await delegationTo(mates, frontend, "Build WAKEFAIL-1."))?.state, {
      timeout: 60_000,
    })
    .toBe("failed");
  expect((await delegationTo(mates, qa, "Test WAKEFAIL-1."))?.state).toBe("completed");

  const baton = browser.locator(".handoff").filter({ hasText: frontend.name }).last();
  await expect.poll(() => readHandoffCard(browser, baton), { timeout: 30_000 }).toContain("Failed");
  await expect(screen.getByText("Recap: WAKEFAIL-1 reported.").last()).toBeVisible({
    timeout: 60_000,
  });
  await app.screenshot("wake-failed");
  expect(mainReports(mates)).toHaveLength(1);
});
