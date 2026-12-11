// A mate chains the steps of one user request on its own: each ended task's wake or recap turn
// starts the next step from the finished task's branch, for the user's message, and the server
// stops it after two such steps (the user's own turn is never counted).
import { ENGINE, expect, test, type LogEntry, type Mates } from "./mates.ts";

const OWN_RECAP = "Mates report: tasks you started have ended";
const REFUSAL = "You already started 2 steps on your own for this request.";

/** A regex that matches when every part is somewhere in the prompt, in any order. */
const all = (...parts: string[]) => `^${parts.map((part) => `(?=.*${part})`).join("")}`;
/** Captures the branch Synara observed on a finished task, from the "Finished work" note. */
const branchOf = (title: string) => `Task "${title}": [^\\n]*?branch ([^;\\s]+?)[;.]\\s`;
/** Captures the user's message a group of finished tasks answers. */
const REQUEST_ID = "For the user's message ([^\\s(]+) ";

const step = (mates: Mates, name: string, extra: Record<string, unknown> = {}) => ({
  requestId: `chain-${name}`,
  threads: [
    {
      prompt: `CHAIN-${name} worker brief: one line.`,
      target: ENGINE,
      title: `CHAIN-${name} step`,
      projectId: mates.projectId,
      taskKey: `chain-${name.toLowerCase()}`,
      ...extra,
    },
  ],
});

const isPrompt = (entry: LogEntry, ...parts: string[]) =>
  entry.event === "prompt" && parts.every((part) => (entry.text ?? "").includes(part));

/** The result of the first `synara_create_threads` call whose arguments name `token`. */
async function createdFor(mates: Mates, token: string, timeoutMs: number) {
  const [call] = await mates.waitForLog(
    (e) =>
      e.event === "tool" &&
      e.tool === "synara_create_threads" &&
      JSON.stringify(e.args).includes(token),
    { timeoutMs },
  );
  const [result] = await mates.waitForLog(
    (e) =>
      e.event === "tool_result" &&
      e.sessionId === call!.sessionId &&
      Date.parse(e.t) >= Date.parse(call!.t),
    { timeoutMs: 60_000 },
  );
  const spec = (call!.args as { threads: Array<Record<string, unknown>> }).threads[0]!;
  return { call: call!, spec, result: result! };
}

test(
  "A mate starts the next step from a finished task's branch, recaps, and stops after two steps of its own",
  { timeout: 720_000 },
  async ({ mates, screen, app }) => {
    const mate = await mates.mate({ name: `Chain ${Date.now() % 100000}` });
    const own = `You are ${mate.name}, a mate`;
    const recap = "Recap: CHAIN-A and CHAIN-B are done; started CHAIN-C on CHAIN-B's branch.";
    const stopped = "CHAIN-A, CHAIN-B and CHAIN-C are done. Shall I start CHAIN-D?";
    mates.script({
      rules: [
        // Workers first: their brief carries the user's message.
        ...["A", "B", "C", "D"].map((name) => ({
          match: `Synara Hub delegation.*CHAIN-${name} worker brief`,
          steps: [{ say: `Worker: CHAIN-${name} done.` }],
        })),
        // Third step on its own, from whichever turn learns that CHAIN-C ended: refused.
        {
          match: all(own, 'Task "CHAIN-C step"', REQUEST_ID),
          steps: [
            {
              tool: "synara_create_threads",
              args: step(mates, "D", { contextMessageIds: ["{{match.1}}"] }),
            },
            { say: stopped },
          ],
        },
        // CHAIN-B ended and the wake stayed silent: the server's recap turn speaks and starts
        // CHAIN-C (its second step) with no contextMessageIds, on the recap's own authority.
        {
          match: all(own, OWN_RECAP, branchOf("CHAIN-B step")),
          steps: [
            { tool: "synara_create_threads", args: step(mates, "C", { baseRef: "{{match.1}}" }) },
            { say: recap },
          ],
        },
        { match: all(own, "Watch this hub", 'Task "CHAIN-B step"'), steps: [{ say: "SILENT" }] },
        // CHAIN-A ended: the wake starts CHAIN-B (its first step) from CHAIN-A's branch.
        {
          match: all(
            own,
            "Watch this hub",
            'contextMessageIds \\["([^"]+)"\\]',
            branchOf("CHAIN-A step"),
          ),
          steps: [
            {
              tool: "synara_create_threads",
              args: step(mates, "B", {
                contextMessageIds: ["{{match.1}}"],
                baseRef: "{{match.2}}",
              }),
            },
            { say: "CHAIN-A is done; started CHAIN-B on its branch." },
          ],
        },
        { match: all(own, "Watch this hub"), steps: [{ say: "SILENT" }] },
        { match: all(own, OWN_RECAP), steps: [{ say: "SILENT" }] },
        {
          match: all(own, "CHAIN-GO please"),
          steps: [
            { tool: "synara_create_threads", args: step(mates, "A") },
            { say: "Started CHAIN-A." },
          ],
        },
      ],
      fallback: [{ say: "SILENT" }],
    });

    await mates.open(mate);
    await mates.send("CHAIN-GO please run A, then B, then C");
    const a = await createdFor(mates, "CHAIN-A worker brief", 60_000);
    expect(a.result.failed, JSON.stringify(a.result.result)).toBe(false);

    // The wake after CHAIN-A starts CHAIN-B from CHAIN-A's branch, for the user's message.
    const b = await createdFor(mates, "CHAIN-B worker brief", 180_000);
    expect(b.result.failed, JSON.stringify(b.result.result)).toBe(false);
    const requestId = (b.spec.contextMessageIds as string[])[0]!;
    expect(b.spec.baseRef).toEqual(expect.stringMatching(/\S/u));
    const [workerB] = await mates.waitForLog(
      (e) => isPrompt(e, "CHAIN-B worker brief", "Synara Hub delegation"),
      { timeoutMs: 90_000 },
    );
    expect(workerB!.text).toContain(`"messageId":"${requestId}"`);
    expect(workerB!.text).toContain("CHAIN-GO please run A, then B, then C");

    // CHAIN-B ends, the wake stays silent, and the recap turn speaks and starts CHAIN-C.
    const [report] = await mates.waitForLog((e) => isPrompt(e, own, OWN_RECAP), {
      timeoutMs: 240_000,
    });
    expect(report!.text).toContain('Task "CHAIN-A step"');
    expect(report!.text).toContain("1 of 2 steps you may start on your own are left");
    const c = await createdFor(mates, "CHAIN-C worker brief", 60_000);
    expect(c.result.failed, JSON.stringify(c.result.result)).toBe(false);
    expect(c.spec.contextMessageIds).toBeUndefined();
    expect(c.spec.baseRef).toEqual(expect.stringMatching(/\S/u));
    expect(c.spec.baseRef).not.toBe(b.spec.baseRef);
    const [workerC] = await mates.waitForLog(
      (e) => isPrompt(e, "CHAIN-C worker brief", "Synara Hub delegation"),
      { timeoutMs: 90_000 },
    );
    expect(workerC!.text).toContain(`"messageId":"${requestId}"`);
    await expect(screen.getByText(recap).last()).toBeVisible({ timeout: 30_000 });
    await app.screenshot("own-task-chain-recap");

    // CHAIN-C ends: a third step of its own is refused, and the mate asks instead.
    const d = await createdFor(mates, "CHAIN-D worker brief", 240_000);
    expect(d.result.failed).toBe(true);
    expect(JSON.stringify(d.result.result)).toContain(REFUSAL);
    const [third] = mates
      .log()
      .filter(
        (e) =>
          e.event === "prompt" &&
          e.sessionId === d.call.sessionId &&
          Date.parse(e.t) <= Date.parse(d.call.t),
      )
      .slice(-1);
    expect(third!.text).toContain("You have started the 2 steps you may start on your own");
    await expect(screen.getByText(stopped).last()).toBeVisible({ timeout: 30_000 });
    expect(
      mates.log().some((e) => isPrompt(e, "CHAIN-D worker brief", "Synara Hub delegation")),
    ).toBe(false);
    await app.screenshot("own-task-chain-capped");
  },
);
