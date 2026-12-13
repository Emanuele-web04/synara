// A mate's own task (started from its chat, not handed to it) never ends in silence: when the
// Hub's wake answers SILENT, or never runs because the mate's events automation is off, the
// server starts one recap turn after the settle grace and the mate tells the user. When both
// recap turns stay silent too, Synara writes the message in the mate's chat itself, once.
import { ENGINE, expect, sleep, test, type LogEntry, type Mate, type Mates } from "./mates.ts";

/** How the server's recap turn for a mate's own tasks opens. */
const OWN_RECAP = "Mates report: tasks you started have ended";

/** Mate wakes have their own prompt, distinct from an ordinary Hub heartbeat. */
const MATE_WAKE = "A task you started has ended";

/** A regex that matches when every part is somewhere in the prompt, in any order. */
const all = (...parts: string[]) => `^${parts.map((part) => `(?=.*${part})`).join("")}`;
const own = (mate: Mate) => `You are ${mate.name}, a mate`;

const isPrompt = (entry: LogEntry, ...parts: string[]) =>
  entry.event === "prompt" && parts.every((part) => (entry.text ?? "").includes(part));
const said = (entry: LogEntry, text: string) =>
  entry.event === "step" && (entry as { say?: string }).say === text;

/** Synara's own message when every recap turn stayed silent (`mates:recap:<source>:<digest>`). */
const FALLBACK_ID = /^mates:recap:/u;

/** The messages of the mate's chat, as the server keeps them. */
const chatOf = async (mates: Mates, mate: Mate) =>
  (
    await mates.rpc<{
      thread: { messages: Array<{ id: string; role: string; text: string }> };
    } | null>("orchestration.getThreadDetailSnapshot", { threadId: mate.threadId })
  )?.thread.messages ?? [];

/**
 * Scripts `mate` to start one task for the user's `token` request, its worker to finish after an optional delay,
 * the Hub's wake to stay silent and the recap turn to say `recap`, then sends the request.
 */
async function startOwnTask(
  mates: Mates,
  mate: Mate,
  token: string,
  recap: string,
  workerDelayMs = 0,
) {
  mates.script({
    rules: [
      // Workers first: their brief carries the user's message, which names the token.
      {
        match: `Synara Hub delegation.*${token} worker brief`,
        steps: [
          ...(workerDelayMs
            ? [{ say: `Worker: ${token} started.` }, { sleepMs: workerDelayMs }]
            : []),
          { say: `Worker: ${token} done.` },
        ],
      },
      { match: all(own(mate), OWN_RECAP), steps: [{ say: recap }] },
      { match: all(own(mate), MATE_WAKE), steps: [{ say: "SILENT" }] },
      {
        match: all(own(mate), `${token} please`),
        steps: [
          {
            tool: "synara_create_threads",
            args: {
              requestId: `${token}-task`,
              threads: [
                {
                  prompt: `${token} worker brief: one line.`,
                  target: ENGINE,
                  title: `${token} task`,
                  projectId: mates.projectId,
                },
              ],
            },
          },
          { say: `Started ${token}.` },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  await mates.open(mate);
  await mates.send(`${token} please run one task`);
  const [created] = await mates.waitForLog(
    (e) => e.event === "tool_result" && e.tool === "synara_create_threads",
    { timeoutMs: 60_000 },
  );
  expect(created!.failed, JSON.stringify(created!.result)).toBe(false);
  const [worker] = await mates.waitForLog(
    (e) => said(e, `Worker: ${token} ${workerDelayMs ? "started" : "done"}.`),
    {
      timeoutMs: 120_000,
    },
  );
  return worker!;
}

/**
 * After more reactor sweeps (every 10 s), the mate's recap is still the only one, and Synara wrote
 * no message of its own over it.
 */
async function expectOneRecap(mates: Mates, mate: Mate, recap: string) {
  await sleep(25_000);
  const recaps = mates.log().filter((e) => isPrompt(e, own(mate), OWN_RECAP));
  expect(recaps.length, JSON.stringify(recaps.map((e) => e.t))).toBe(1);
  expect(mates.log().filter((e) => said(e, recap))).toHaveLength(1);
  const chat = await chatOf(mates, mate);
  expect(chat.filter((message) => message.text === recap)).toHaveLength(1);
  expect(chat.filter((message) => FALLBACK_ID.test(message.id))).toHaveLength(0);
}

test(
  "A mate's own task that the Hub's wake leaves silent gets one recap from the mate",
  { timeout: 420_000 },
  async ({ mates, screen, app }) => {
    const mate = await mates.mate({ name: `Recap ${Date.now() % 100000}` });
    const recap = "Recap: OWNRECAP-W finished; nothing needs your call.";
    const done = await startOwnTask(mates, mate, "OWNRECAP-W", recap);

    // The Hub's wake runs once the task ends, knows it owes the user a word, and stays silent.
    const [wake] = await mates.waitForLog(
      (e) =>
        isPrompt(e, own(mate), MATE_WAKE, "Finished work (") &&
        Date.parse(e.t) >= Date.parse(done.t),
      { timeoutMs: 120_000 },
    );
    expect(wake!.text).toContain('Task "OWNRECAP-W task"');
    expect(wake!.text).toContain("You have not told the user yet");

    // The server's backstop starts the recap turn after the settle grace, and the mate speaks.
    const [report] = await mates.waitForLog((e) => isPrompt(e, own(mate), OWN_RECAP), {
      timeoutMs: 180_000,
    });
    expect(Date.parse(report!.t)).toBeGreaterThan(Date.parse(wake!.t));
    expect(report!.text).toContain('Task "OWNRECAP-W task"');
    // The recap turn is Synara's own, not another automation run.
    expect(report!.text).not.toContain(MATE_WAKE);
    const bubble = screen.getByText(recap);
    await expect(bubble.last()).toBeVisible({ timeout: 30_000 });
    // The recap turn's own prompt stays hidden.
    await expect(screen.getByText(OWN_RECAP, { exact: false })).toHaveCount(0);
    await app.screenshot("own-task-recap");

    await expectOneRecap(mates, mate, recap);
  },
);

test(
  "With the mate's Hub events automation off, the server still starts the recap",
  { timeout: 420_000 },
  async ({ mates, screen, app }) => {
    const mate = await mates.mate({ name: `Nowake ${Date.now() % 100000}` });
    const { definitions } = await mates.rpc<{
      definitions: Array<{ id: string; enabled: boolean; schedule: { type: string } }>;
    }>("automation.list", { projectId: mate.id });
    const events = definitions.find((definition) => definition.schedule.type === "project-event");
    expect(events, JSON.stringify(definitions)).toBeDefined();
    await mates.rpc("automation.update", { id: events!.id, enabled: false });

    const recap = "Recap: OWNRECAP-N finished without a wake.";
    const done = await startOwnTask(mates, mate, "OWNRECAP-N", recap);
    const [report] = await mates.waitForLog((e) => isPrompt(e, own(mate), OWN_RECAP), {
      timeoutMs: 180_000,
    });
    // Not before the settle grace (60 s) that gives the Hub's wake the first word.
    expect(Date.parse(report!.t) - Date.parse(done.t)).toBeGreaterThanOrEqual(55_000);
    const bubble = screen.getByText(recap);
    await expect(bubble.last()).toBeVisible({ timeout: 30_000 });
    await app.screenshot("own-task-recap-no-wake");

    await expectOneRecap(mates, mate, recap);
    // The disabled automation never woke the mate.
    expect(mates.log().some((e) => isPrompt(e, own(mate), MATE_WAKE))).toBe(false);
  },
);

test(
  "When the wake and both recap turns stay silent, Synara writes the recap itself, once",
  { timeout: 420_000 },
  async ({ mates, screen, app }) => {
    const mate = await mates.mate({ name: `Fallback ${Date.now() % 100000}` });
    const done = await startOwnTask(mates, mate, "OWNRECAP-F", "SILENT");

    // Two recap turns, and the mate stays silent in both.
    const recaps = await mates.waitForLog((e) => isPrompt(e, own(mate), OWN_RECAP), {
      count: 2,
      timeoutMs: 240_000,
    });
    expect(Date.parse(recaps[0]!.t) - Date.parse(done.t)).toBeGreaterThanOrEqual(55_000);

    // Synara writes what it saw: the task ended on its branch, with no PR.
    const fallbackOf = async () =>
      (await chatOf(mates, mate)).filter((message) => FALLBACK_ID.test(message.id));
    await expect.poll(async () => (await fallbackOf()).length, { timeout: 60_000 }).toBe(1);
    const [fallback] = await fallbackOf();
    expect(fallback!.role).toBe("assistant");
    expect(fallback!.text).toMatch(/^OWNRECAP-F task ended on branch `[^`]+`, no PR yet\.$/u);
    await expect(
      screen.getByText("OWNRECAP-F task ended on branch", { exact: false }).last(),
    ).toBeVisible({
      timeout: 30_000,
    });
    // The recap turns' own prompts stay hidden.
    await expect(screen.getByText(OWN_RECAP, { exact: false })).toHaveCount(0);
    await app.screenshot("own-task-recap-fallback");

    // Written once: later sweeps start no third recap turn and write nothing more.
    await sleep(25_000);
    expect(mates.log().filter((e) => isPrompt(e, own(mate), OWN_RECAP))).toHaveLength(2);
    expect(await fallbackOf()).toHaveLength(1);
  },
);

test("SynMate handles a PR and a queued follow-up on the original task", async ({ mates }) => {
  const builder = await mates.mate({ name: `Builder ${Date.now() % 100000}` });
  await startOwnTask(mates, builder, "DIRECT-1", "SILENT");
  const tasks = async () =>
    (
      (await mates.mates()).tasks as Array<{
        mateId: string;
        task: { state: string; workerThreadId: string | null };
      }>
    ).filter((entry) => entry.mateId === builder.id);
  await expect
    .poll(async () => (await tasks())[0]?.task.state, { timeout: 60_000 })
    .toMatch(/^(idle|completed)$/);
  const threadId = (await tasks())[0]!.task.workerThreadId!;
  const before = await mates.mates();
  mates.script({
    rules: [
      {
        match: "Synara Hub delegation.*DIRECT-2 tests",
        steps: [{ say: "Tests ran on the original worker." }],
      },
      {
        match: "You are SynMate, the main mate.*DIRECT-2 please",
        steps: [
          { tool: "synara_mate_request_pr", args: { threadId } },
          {
            tool: "synara_send_message",
            args: { threadId, mode: "queue", message: "DIRECT-2 tests" },
          },
          { say: "No remote. Sent the tests to the original task." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  await mates.open();
  await mates.send("DIRECT-2 please open the PR yourself and queue tests on the same task");
  const [pr] = await mates.waitForLog(
    (e) => e.event === "tool_result" && e.tool === "synara_mate_request_pr",
  );
  // The disposable demo repo has no remote. Refusal must not create another worker.
  expect(pr!.failed).toBe(true);
  expect(JSON.stringify(pr!.result)).toContain("no Git remote");
  const [sent] = await mates.waitForLog(
    (e) => e.event === "tool_result" && e.tool === "synara_send_message",
  );
  expect(sent!.result).toMatchObject({ threadId, dispatched: "queue" });
  await mates.waitForLog((e) => said(e, "Tests ran on the original worker."));
  const after = await mates.mates();
  expect(after.tasks).toHaveLength(before.tasks.length);
  expect(after.delegations).toHaveLength(before.delegations.length);
  expect((await tasks())[0]!.task.workerThreadId).toBe(threadId);
});

test("SynMate queues a follow-up while the worker is busy without interrupting it", async ({
  mates,
}) => {
  const builder = await mates.mate({ name: `Busy ${Date.now() % 100000}` });
  await startOwnTask(mates, builder, "BUSY-1", "SILENT", 15_000);
  const before = await mates.mates();
  const task = (before.tasks as Array<{ mateId: string; task: { workerThreadId: string } }>).find(
    (entry) => entry.mateId === builder.id,
  )!.task;
  const threadId = task.workerThreadId;
  mates.script({
    rules: [
      {
        match: "Synara Hub delegation.*BUSY-2 tests",
        steps: [{ say: "BUSY-2 ran after the original turn." }],
      },
      {
        match: "You are SynMate, the main mate.*BUSY-2 please",
        steps: [
          {
            tool: "synara_send_message",
            args: { threadId, mode: "queue", message: "BUSY-2 tests" },
          },
          { say: "Tests queued." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  await mates.open();
  await mates.send("BUSY-2 please queue tests after this task");
  const [sent] = await mates.waitForLog(
    (e) => e.event === "tool_result" && e.tool === "synara_send_message",
  );
  expect(sent!.result).toMatchObject({ threadId, dispatched: "queue" });
  const [done] = await mates.waitForLog((e) => said(e, "Worker: BUSY-1 done."));
  const [next] = await mates.waitForLog((e) => said(e, "BUSY-2 ran after the original turn."));
  expect(Date.parse(sent!.t)).toBeLessThan(Date.parse(done!.t));
  expect(Date.parse(next!.t)).toBeGreaterThan(Date.parse(done!.t));
  const after = await mates.mates();
  expect(after.tasks).toHaveLength(before.tasks.length);
  expect(after.delegations).toHaveLength(before.delegations.length);
});
