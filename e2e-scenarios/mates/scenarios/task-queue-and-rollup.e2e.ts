import { ENGINE, expect, sleep, test, type Mate, type Mates } from "./mates.ts";

interface Task {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly workerThreadId: string | null;
}
interface Settings {
  readonly maxParallelTasks: number;
}

const tasksOf = async (mates: Mates, mate: Mate) =>
  ((await mates.mates()).tasks as Array<{ mateId: string; task: Task }>)
    .filter((entry) => entry.mateId === mate.id)
    .map((entry) => entry.task);

const thread = (mates: Mates, title: string, brief: string) => ({
  prompt: brief,
  target: ENGINE,
  title,
  projectId: mates.projectId,
});

test("With one parallel task, the queued task stops on its own and the running one keeps going", async ({
  mates,
  browser,
  app,
}) => {
  const builder = await mates.mate({ name: `Queue ${Date.now() % 100000}` });
  const before = ((await mates.mates()).settings as Settings).maxParallelTasks;
  await mates.rpc("mates.updateSettings", { maxParallelTasks: 1 });
  try {
    mates.script({
      rules: [
        { match: "Mates report for work you delegated", steps: [{ say: "SILENT" }] },
        {
          match: "Synara Hub delegation.*QSTOP-A worker brief",
          steps: [{ say: "Worker A started." }, { sleepMs: 120_000 }, { say: "Worker A late." }],
        },
        {
          match: "Synara Hub delegation.*QSTOP-B worker brief",
          steps: [{ say: "Worker B ran (must not happen)." }],
        },
        {
          match: `You are ${builder.name}, a mate.*Watch this hub`,
          steps: [{ say: "SILENT" }],
        },
        {
          match: `You are ${builder.name}, a mate.*Mates delegation`,
          steps: [
            {
              tool: "synara_create_threads",
              args: {
                requestId: "qstop",
                threads: [
                  thread(mates, "QSTOP-A running task", "QSTOP-A worker brief: wait."),
                  thread(mates, "QSTOP-B queued task", "QSTOP-B worker brief: never start."),
                ],
              },
            },
            { say: "Started two tasks." },
          ],
        },
        {
          match: "You are SynMate, the main mate.*QSTOP-GO",
          steps: [
            {
              tool: "synara_mate_delegate",
              args: { mateId: builder.id, brief: "Run QSTOP.", requestId: "qstop-deleg" },
            },
            { say: "Handed QSTOP to the builder." },
          ],
        },
      ],
      fallback: [{ say: "SILENT" }],
    });

    await mates.open();
    await mates.send("QSTOP-GO run two tasks");
    const [created] = await mates.waitForLog(
      (e) => e.event === "tool_result" && e.tool === "synara_create_threads",
      { timeoutMs: 60_000 },
    );
    expect(created!.failed, JSON.stringify(created!.result)).toBe(false);
    const [workerA] = await mates.waitForLog(
      (e) => e.event === "prompt" && (e.text ?? "").includes("QSTOP-A worker brief"),
      { timeoutMs: 90_000 },
    );
    await expect
      .poll(
        async () => (await tasksOf(mates, builder)).map((t) => `${t.title}: ${t.state}`).toSorted(),
        {
          timeout: 30_000,
        },
      )
      .toEqual(["QSTOP-A running task: working", "QSTOP-B queued task: queued"]);

    await mates.open(builder);
    const queued = browser.locator("article.task-card").filter({ hasText: "QSTOP-B queued task" });
    await expect(queued.last()).toBeVisible({ timeout: 30_000 });
    await app.screenshot("queued-task");
    await queued.last().getByRole("button", "Stop").tap();

    await expect
      .poll(
        async () => (await tasksOf(mates, builder)).map((t) => `${t.title}: ${t.state}`).toSorted(),
        {
          timeout: 30_000,
        },
      )
      .toEqual(["QSTOP-A running task: working", "QSTOP-B queued task: cancelled"]);
    await sleep(5_000);
    await app.screenshot("queued-task-stopped");
    const log = mates.log();
    expect(log.some((e) => e.event === "cancel" && e.sessionId === workerA!.sessionId)).toBe(false);
    expect(
      log.some((e) => e.event === "prompt" && (e.text ?? "").includes("QSTOP-B worker brief")),
    ).toBe(false);
    expect(
      (await tasksOf(mates, builder)).find((t) => t.title === "QSTOP-A running task")?.state,
    ).toBe("working");
  } finally {
    await mates.rpc("mates.stopAll", {}).catch(() => undefined);
    await mates.rpc("mates.updateSettings", { maxParallelTasks: before });
  }
});

test("Once the Hub's roll-up turn ends after the task, the hand-off reports well before the 60 s grace", async ({
  mates,
  screen,
  app,
}) => {
  const builder = await mates.mate({ name: `Rollup ${Date.now() % 100000}` });
  mates.script({
    rules: [
      {
        match: "Mates report for work you delegated",
        steps: [{ say: "Recap: ROLLUP-1 shipped." }],
      },
      {
        match: "Synara Hub delegation.*ROLLUP-1 worker brief",
        steps: [{ say: "Worker: ROLLUP-1 done." }],
      },
      {
        match: `You are ${builder.name}, a mate.*Watch this hub`,
        steps: [{ say: "Rolled up: ROLLUP-1 task finished." }],
      },
      {
        match: `You are ${builder.name}, a mate.*Mates delegation`,
        steps: [
          {
            tool: "synara_create_threads",
            args: {
              requestId: "rollup-1",
              threads: [thread(mates, "ROLLUP-1 task", "ROLLUP-1 worker brief: one line.")],
            },
          },
          { say: "Started ROLLUP-1." },
        ],
      },
      {
        match: "You are SynMate, the main mate.*ROLLUP-1",
        steps: [
          {
            tool: "synara_mate_delegate",
            args: { mateId: builder.id, brief: "Ship ROLLUP-1.", requestId: "rollup-1-deleg" },
          },
          { say: "Handed ROLLUP-1 to the builder." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await mates.open();
  await mates.send("ROLLUP-1 please");
  await mates.waitForLog(
    (e) => e.event === "step" && (e as { say?: string }).say === "Worker: ROLLUP-1 done.",
    { timeoutMs: 120_000 },
  );
  const [rollup] = await mates.waitForLog(
    (e) =>
      e.event === "step" && (e as { say?: string }).say === "Rolled up: ROLLUP-1 task finished.",
    { timeoutMs: 120_000 },
  );
  const [report] = await mates.waitForLog(
    (e) =>
      e.event === "prompt" &&
      (e.text ?? "").includes("You are SynMate, the main mate") &&
      (e.text ?? "").includes("Mates report for work you delegated"),
    { timeoutMs: 120_000 },
  );
  const afterRollupMs = Date.parse(report!.t) - Date.parse(rollup!.t);
  await expect(screen.getByText("Recap: ROLLUP-1 shipped.").last()).toBeVisible({
    timeout: 30_000,
  });
  await app.screenshot("rollup-report");
  // The sweep runs every 10 s; the old rule waited 60 s after the roll-up.
  expect(afterRollupMs).toBeLessThan(25_000);
});
