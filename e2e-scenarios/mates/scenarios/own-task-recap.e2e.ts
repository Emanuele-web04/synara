// A mate's own task (started from its chat, not handed to it) never ends in silence: when the
// Hub's wake answers SILENT, or never runs because the mate's events automation is off, the
// server starts one recap turn after the settle grace and the mate tells the user. When both
// recap turns stay silent too, Synara writes the message in the mate's chat itself, once.
import { ENGINE, expect, sleep, test, type LogEntry, type Mate, type Mates } from "./mates.ts";

/** How the server's recap turn for a mate's own tasks opens. */
const OWN_RECAP = "Mates report: tasks you started have ended";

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
 * Scripts `mate` to start one task for the user's `token` request, its worker to finish at once,
 * the Hub's wake to stay silent and the recap turn to say `recap`, then sends the request.
 */
async function startOwnTask(mates: Mates, mate: Mate, token: string, recap: string) {
  mates.script({
    rules: [
      // Workers first: their brief carries the user's message, which names the token.
      {
        match: `Synara Hub delegation.*${token} worker brief`,
        steps: [{ say: `Worker: ${token} done.` }],
      },
      { match: all(own(mate), OWN_RECAP), steps: [{ say: recap }] },
      { match: all(own(mate), "Watch this hub"), steps: [{ say: "SILENT" }] },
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
  const [done] = await mates.waitForLog((e) => said(e, `Worker: ${token} done.`), {
    timeoutMs: 120_000,
  });
  return done!;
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
        isPrompt(e, own(mate), "Watch this hub", "Finished work (") &&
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
    expect(report!.text).not.toContain("Watch this hub");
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
    expect(mates.log().some((e) => isPrompt(e, own(mate), "Watch this hub"))).toBe(false);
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
