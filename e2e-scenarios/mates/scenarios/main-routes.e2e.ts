// A named hand-off gets one status and one recap in SynMate. The original answer lives in
// the specialist's chat, and its report reaches SynMate as internal context.
import { REPORT, expect, test } from "./mates.ts";

test("The main SynMate hands the work to a mate, posts a one-line status, then one recap", async ({
  mates,
  browser,
  screen,
  app,
}) => {
  const frontend = await mates.mate({
    name: `Pixel ${Date.now() % 100000}`,
    role: "Builds the web UI",
  });
  mates.script({
    rules: [
      { match: REPORT, steps: [{ say: "Recap: ROUTE-1 button added, ready for review." }] },
      {
        match: `You are ${frontend.name}, a mate.*Mates delegation`,
        steps: [{ say: "ROUTE-1 result: the button is in place." }],
      },
      {
        match: "You are SynMate, the main mate.*ROUTE-1",
        steps: [
          { say: `${frontend.name} is on it.` },
          {
            tool: "synara_mate_delegate",
            args: { mateId: frontend.id, brief: "Add the ROUTE-1 button.", requestId: "route-1" },
          },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send(`ROUTE-1 add a button to the web app. Ask ${frontend.name} to do it.`);
  const recap = screen.getByText("Recap: ROUTE-1 button added, ready for review.").last();
  await expect(recap).toBeVisible({ timeout: 120_000 });
  await app.screenshot("main-routes");

  // What the main SynMate was told when the request came in.
  const request = mates
    .log()
    .find(
      (e) =>
        e.event === "prompt" &&
        (e.text ?? "").includes("You are SynMate, the main mate") &&
        (e.text ?? "").includes("ROUTE-1 add a button"),
    );
  expect(request, "the main SynMate never saw the request").toBeTruthy();
  const contract = request!.text ?? "";
  expect(contract).toContain("Act in this chat by default");
  expect(contract).toContain("Delegate with synara_mate_delegate");
  expect(contract).toContain("Say who is on it in one line");
  expect(contract).toContain(`${frontend.id} · ${frontend.name} · Builds the web UI`);

  // Its own turn only routed: no task of its own, one hand-off.
  const mainTools = mates
    .log()
    .filter((e) => e.event === "tool" && e.sessionId === request!.sessionId)
    .map((e) => e.tool);
  expect(mainTools).toEqual(["synara_mate_delegate"]);

  // One report, carrying the mate's result and asking for one short recap.
  const reports = mates
    .log()
    .filter(
      (e) =>
        e.event === "prompt" &&
        (e.text ?? "").includes("You are SynMate, the main mate") &&
        (e.text ?? "").includes(REPORT),
    );
  expect(reports).toHaveLength(1);
  expect(reports[0]!.text).toContain(`${frontend.name} finished`);
  expect(reports[0]!.text).toContain("ROUTE-1 result: the button is in place.");
  expect(reports[0]!.text).toContain("one short recap of the outcome (at most 3 lines");

  // SynMate shows the hand-off and recap. The report itself is internal.
  const status = screen.getByText(`${frontend.name} is on it.`).last();
  const baton = browser.locator(".handoff").filter({ hasText: frontend.name }).last();
  const answer = browser
    .locator(".thread [data-message]")
    .filter({ hasText: "ROUTE-1 result: the button is in place." });
  await expect(answer).toHaveCount(0);
  // Document order of the first element matching each [selector, text]; a null selector means
  // the innermost element holding the text (a mate's name is its own element inside the line).
  const [statusAt, batonAt, recapAt] = (await browser.evaluate(
    (targets: Array<[string | null, string]>) => {
      const all = [...document.querySelectorAll("body *")];
      return targets.map(([selector, text]) =>
        all.findIndex(
          (el) =>
            (el.textContent ?? "").includes(text) &&
            (selector
              ? el.matches(selector)
              : ![...el.children].some((child) => (child.textContent ?? "").includes(text))),
        ),
      );
    },
    [
      [null, `${frontend.name} is on it.`],
      [".handoff", frontend.name],
      [null, "Recap: ROUTE-1 button added"],
    ] as never,
  )) as number[];
  const order = { status: statusAt!, baton: batonAt!, recap: recapAt! };
  await expect(status).toBeVisible();
  await expect(baton).toBeVisible();
  expect(order.status).toBeGreaterThanOrEqual(0);
  expect(order.status).toBeLessThan(order.baton);
  expect(order.baton).toBeLessThan(order.recap);
  // The recap is the last thing SynMate said, and it said it once.
  await expect(screen.getByText("Recap: ROUTE-1 button added, ready for review.")).toHaveCount(1);
  await mates.open(frontend);
  await expect(answer).toBeVisible();
});
