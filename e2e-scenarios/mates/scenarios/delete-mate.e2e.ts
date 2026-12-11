import { ENGINE, expect, test } from "./mates.ts";

interface ShellThread {
  readonly id: string;
  readonly projectId: string;
  readonly deletedAt?: string | null;
}

test("Removing a mate deletes its chat and keeps the project threads it worked in", async ({
  mates,
  screen,
  app,
}) => {
  const doomed = await mates.mate({ name: `Gone ${Date.now() % 100000}` });
  mates.script({
    rules: [
      { match: "Mates report for work you delegated", steps: [{ say: "Recap: DELETE-1 done." }] },
      {
        match: "Synara Hub delegation.*DELETE-1 worker brief",
        steps: [{ say: "Worker: DELETE-1 done in the project." }],
      },
      { match: `You are ${doomed.name}, a mate.*Watch this hub`, steps: [{ say: "SILENT" }] },
      {
        match: `You are ${doomed.name}, a mate.*Mates delegation`,
        steps: [
          {
            tool: "synara_create_threads",
            args: {
              requestId: "delete-1",
              threads: [
                {
                  prompt: "DELETE-1 worker brief: one line.",
                  target: ENGINE,
                  title: "DELETE-1 project task",
                  projectId: mates.projectId,
                },
              ],
            },
          },
          { say: "Started DELETE-1." },
        ],
      },
      {
        match: "You are SynMate, the main mate.*DELETE-1",
        steps: [
          {
            tool: "synara_mate_delegate",
            args: { mateId: doomed.id, brief: "Do DELETE-1.", requestId: "delete-1-deleg" },
          },
          { say: "Handed DELETE-1." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  const threads = async () =>
    (await mates.rpc<{ threads: ShellThread[] }>("orchestration.getShellSnapshot")).threads.filter(
      (thread) => !thread.deletedAt,
    );

  await mates.open();
  await mates.send("DELETE-1 please");
  await mates.waitForLog(
    (e) =>
      e.event === "step" && (e as { say?: string }).say === "Worker: DELETE-1 done in the project.",
    { timeoutMs: 120_000 },
  );
  const tasks = (await mates.mates()).tasks as Array<{
    mateId: string;
    task: { title: string; workerThreadId: string | null };
  }>;
  const worker = tasks.find((entry) => entry.mateId === doomed.id)?.task.workerThreadId;
  expect(worker).toBeTruthy();
  const beforeIds = (await threads()).map((thread) => thread.id);
  expect(beforeIds).toContain(doomed.threadId);
  expect(beforeIds).toContain(worker);

  await mates.open(doomed);
  // The name pill in the chat header opens the mate's info panel; its Settings opens the sheet.
  await screen.getByRole("button", doomed.name).tap();
  await screen
    .getByRole("complementary", `About ${doomed.name}`)
    .getByRole("button", "Settings")
    .tap();
  const remove = screen.getByRole("button", "Remove mate");
  await expect(remove).toBeVisible();
  await remove.tap();
  const confirm = screen.getByRole("alertdialog", `Remove ${doomed.name}?`);
  await expect(confirm).toBeVisible();
  // The warning says what goes (the chat) and what stays (project threads), as checked below.
  await expect(confirm).toContainText(
    "Deletes the mate, its chat and its memory. Projects it worked in and their threads are untouched.",
  );
  await app.screenshot("remove-confirm");
  await confirm.getByRole("button", "Remove mate").tap();

  await expect
    .poll(async () => (await mates.mates()).mates.some((b) => b.id === doomed.id), {
      timeout: 30_000,
    })
    .toBe(false);
  await expect(screen.getByRole("navigation", "My mates").getByText(doomed.name)).toHaveCount(0);
  await app.screenshot("removed");

  const after = await threads();
  const afterIds = after.map((thread) => thread.id);
  // Its chat is gone; the project thread it started stays, in the project.
  expect(afterIds).not.toContain(doomed.threadId);
  expect(afterIds).toContain(worker);
  expect(after.find((thread) => thread.id === worker)?.projectId).toBe(mates.projectId);
});
