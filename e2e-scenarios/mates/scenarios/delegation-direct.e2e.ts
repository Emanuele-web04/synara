import { expect, test } from "./mates.ts";

test("SynMate hands a request to a mate, which answers directly, and recaps once", async ({
  mates,
  screen,
  browser,
  app,
}) => {
  const frontend = await mates.mate({ name: `Frontend ${Date.now() % 100000}` });
  mates.script({
    rules: [
      {
        match: "Mates report for work you delegated",
        steps: [{ say: "Recap: Frontend could not verify DELEG-1." }],
      },
      {
        match: `You are ${frontend.name}, a mate.*Mates delegation`,
        steps: [{ say: "Frontend result: I could not verify DELEG-1." }],
      },
      {
        match: "You are SynMate, the main mate.*DELEG-1",
        steps: [
          { say: "Handing this to Frontend." },
          {
            tool: "synara_mate_delegate",
            args: { mateId: frontend.id, brief: "Answer DELEG-1 briefly.", requestId: "deleg-1" },
            saveAs: "delegation",
          },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send("DELEG-1 please ask the frontend mate");

  const [delegated] = await mates.waitForLog(
    (e) => e.event === "tool_result" && e.tool === "synara_mate_delegate",
    { timeoutMs: 60_000 },
  );
  expect(delegated!.failed).toBe(false);

  const baton = browser.locator(".handoff").filter({ hasText: frontend.name });
  await expect(baton).toBeVisible({ timeout: 30_000 });
  await expect(baton).toContainText(frontend.name);
  await app.screenshot("baton-working");

  // The target mate's turn ran on the delegation message.
  await mates.waitForLog(
    (e) => e.event === "prompt" && (e.text ?? "").includes("Mates delegation"),
    { timeoutMs: 60_000 },
  );

  // One reply from Frontend and one recap in SynMate's chat.
  const report = browser.locator(".report-reply").filter({ hasText: frontend.name });
  await expect(report.first()).toBeVisible({ timeout: 90_000 });
  await expect(report.first()).toContainText("I could not verify DELEG-1.");
  await expect(report.first()).not.toContainText("All done");
  await expect(screen.getByText("Recap: Frontend could not verify DELEG-1.").last()).toBeVisible({
    timeout: 60_000,
  });
  await app.screenshot("report-and-recap");
  await expect(report).toHaveCount(1);

  const reportPrompts = mates
    .log()
    .filter(
      (e) => e.event === "prompt" && (e.text ?? "").includes("Mates report for work you delegated"),
    );
  expect(reportPrompts).toHaveLength(1);

  // The frontend mate's own chat shows its answer.
  await mates.open(frontend);
  await expect(
    screen.getByText("Frontend result: I could not verify DELEG-1.").last(),
  ).toBeVisible();
  await app.screenshot("frontend-chat");
});
