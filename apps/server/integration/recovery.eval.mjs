import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  symlinkSync,
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { Database } from "bun:sqlite";

// Run with bun --no-env-file integration/recovery.eval.mjs from apps/server.
// Start a child with a fresh HOME before loading the server and its settings.

if (!process.argv.includes("--isolated-worker")) {
  const mode = process.argv[2] ?? "--both";
  assert(["--both", "--resume", "--retry", "--exhaust"].includes(mode));
  const node = Bun.which("node");
  assert(node, "Install Node.js to run the ACP fixture");
  const home = realpathSync(mkdtempSync(join(tmpdir(), "synara-recovery-")));
  try {
    symlinkSync(node, join(home, "node"));
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-install",
        "--no-env-file",
        import.meta.path,
        "--isolated-worker",
        mode,
      ],
      {
        env: {
          HOME: home,
          TMPDIR: home,
          PATH: home + ":/usr/bin:/bin",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CEILING_DIRECTORIES: home,
        },
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    process.exitCode = await child.exited;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  process.exit(process.exitCode);
}
const rootDir = realpathSync(process.env.HOME);
assert.match(basename(rootDir), /^synara-recovery-[a-zA-Z0-9_-]+$/);
assert.equal(realpathSync(process.env.TMPDIR), rootDir);
const NodeServices = await import("@effect/platform-node/NodeServices");
const { DEFAULT_MODEL_BY_PROVIDER, DEFAULT_PROVIDER_INTERACTION_MODE } =
  await import("@synara/contracts");
const { resolveTurnResumeTarget } = await import("@synara/shared/turnResume");
const { Effect, Stream } = await import("effect");
const { ProviderAdapterRequestError } = await import("../src/provider/Errors.ts");
const { makeOrchestrationIntegrationHarness } =
  await import("./OrchestrationEngineHarness.integration.ts");
const { makeAntigravityAdapter } = await import("../src/provider/Layers/AntigravityAdapter.ts");
const { makeAntigravityAcpRuntime } = await import("../src/provider/acp/AntigravityAcpSupport.ts");
const file = (name) => join(rootDir, name);
const make = (name, content = "") => writeFileSync(file(name), content);
const modelSelection = { provider: "antigravity", model: DEFAULT_MODEL_BY_PROVIDER.antigravity };
const wire = () =>
  existsSync(file("wire"))
    ? readFileSync(file("wire"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((row) => JSON.parse(row))
    : [];
const prompts = () =>
  wire()
    .filter((row) => row.method === "session/prompt")
    .map((row) => row.key);
const run = (effect) => Effect.runPromise(effect);
const now = () => new Date().toISOString();
const until = async (label, check, timeout = 12000) => {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timeout waiting for " + label);
    await delay(60);
  }
};
copyFileSync(new URL("./recoveryAcp.mjs", import.meta.url), file("agy.mjs"));
chmodSync(file("agy.mjs"), 0o700);
make("model", modelSelection.model);

const adapter = makeAntigravityAdapter({
  makeRuntime: (input) =>
    makeAntigravityAcpRuntime({
      ...input,
      antigravitySettings: { ...input.antigravitySettings, binaryPath: file("agy.mjs") },
    }),
  runHelper: async () => {
    throw new Error("unexpected CLI discovery");
  },
}).pipe(
  Effect.map((live) => ({
    ...live,
    sendTurn: (input, options) =>
      live.sendTurn(input, options).pipe(
        Effect.tap(() =>
          input.input?.endsWith("EVAL_ambiguous")
            ? Effect.promise(() =>
                until("wire acceptance", () => prompts().includes("ambiguous")),
              ).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ProviderAdapterRequestError({
                      provider: "antigravity",
                      method: "session/prompt",
                      detail: "ack lost after dispatch",
                    }),
                  ),
                ),
              )
            : Effect.void,
        ),
      ),
  })),
);

let h;
const projectId = "recovery-fixture";
let threadId = "recovery-chat";
const mode = {
  runtimeMode: "approval-required",
  interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
};
const dispatch = (command) =>
  run(
    h.engine.dispatch(
      process.argv.includes("--both")
        ? { ...command, commandId: threadId + "-" + command.commandId }
        : command,
    ),
  );
const start = (key) => ({
  type: "thread.turn.start",
  threadId,
  commandId: "send-" + key,
  createdAt: now(),
  message: { messageId: "msg-" + key, role: "user", text: "EVAL_" + key, attachments: [] },
  dispatchMode: "queue",
  ...mode,
});
const thread = async () =>
  (await run(h.snapshotQuery.getSnapshot())).threads.find((t) => t.id === threadId);
const events = () => run(Stream.runCollect(h.engine.readEvents(0)));
const drain = () => run(h.commands.drain.pipe(Effect.timeout("54 seconds")));
const blocks = () => run(h.commands.listBlockingDeliveries({ threadId, limit: 10 }));
const done = (key) =>
  until("assistant " + key, async () => {
    const t = await thread();
    return (
      t.session?.status === "ready" &&
      t.messages.some(
        (m) => m.role === "assistant" && !m.streaming && m.text.includes("done " + key),
      )
    );
  });
const boot = async () => {
  if (h) {
    await run(h.dispose);
    h = undefined;
  }
  h = await run(
    Effect.scoped(
      makeOrchestrationIntegrationHarness({
        provider: "antigravity",
        recoveryEval: { rootDir, adapter },
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );
};
const trace = async (step) => {
  const t = await thread();
  console.log(
    JSON.stringify({
      step,
      time: Date.now(),
      wire: wire(),
      status: t?.session?.status,
      lastError: t?.session?.lastError?.slice(0, 250),
      state: t?.latestTurn?.state,
      messages: t?.messages.map((m) => [m.id, m.text]),
      failures: t?.activities
        ?.filter((a) => a.kind === "provider.turn.start.failed")
        .map((a) => [
          a.payload.messageId,
          a.payload.settlementStatus,
          a.payload.detail.slice(0, 160),
        ]),
      blockers: (await blocks()).map((b) => [b.eventSequence, b.state, b.lastError?.slice(0, 250)]),
      events: (await events())
        .filter(
          (e) =>
            e.payload.threadId === threadId &&
            (e.type.startsWith("thread.turn-") || e.type === "thread.goal-continuation-requested"),
        )
        .map((e) => [
          e.sequence,
          e.type,
          e.payload.expectedMessageId,
          e.payload.expectedRejectionSequence,
        ]),
    }),
  );
};

async function checkResume(first) {
  const starts = () => wire().filter((row) => row.method === "session/new").length;
  const pair = async () => {
    const detail = await run(h.snapshotQuery.getThreadDetailSnapshotById(threadId));
    assert.equal(detail._tag, "Some");
    const current = detail.value.thread;
    const target = resolveTurnResumeTarget(current);
    const rejection = current.activities.findLast((a) => a.kind === "provider.turn.start.failed");
    console.log(
      "resume snapshot",
      JSON.stringify({
        messageId: current.messages.at(-1)?.id,
        turnId: current.messages.at(-1)?.turnId,
        pending: current.latestTurn?.pendingMessageId,
        sequence: rejection?.sequence,
        source: rejection?.sequenceSource,
        target,
        starts: starts(),
        prompts: prompts(),
      }),
    );
    assert.equal(target?.kind, "resend");
    assert.equal(target.messageId, first.message.messageId);
    return {
      expectedModelSelection: current.modelSelection,
      expectedMessageId: target.messageId,
      expectedRejectionSequence: target.rejectionSequence,
    };
  };
  const resume = (commandId, confirmation) => ({
    type: "thread.turn.resume",
    threadId,
    commandId,
    createdAt: now(),
    ...confirmation,
  });
  await drain();
  const original = await pair();
  for (const command of [
    resume("legacy", {}),
    resume("wrong-account", {
      ...original,
      expectedModelSelection: { ...original.expectedModelSelection, instanceId: "other" },
    }),
    resume("wrong-model", {
      ...original,
      expectedModelSelection: { ...original.expectedModelSelection, model: "other-model" },
    }),
    resume("wrong-id", { ...original, expectedMessageId: "wrong" }),
    resume("wrong-seq", {
      ...original,
      expectedRejectionSequence: original.expectedRejectionSequence - 1,
    }),
  ]) {
    await dispatch(command);
    await drain();
    console.log("resume ignored", command.commandId, starts(), prompts().length);
    assert.equal(starts(), 1);
  }
  await dispatch(resume("first-confirmation", original));
  await drain();
  const current = await pair();
  console.log("resume evidence", JSON.stringify({ original, current }));
  assert(current.expectedRejectionSequence > original.expectedRejectionSequence);
  assert.equal(starts(), 2);
  await dispatch(resume("stale-confirmation", original));
  await drain();
  console.log("resume ignored", "stale-confirmation", starts(), prompts().length);
  assert.equal(starts(), 2);
  assert.deepEqual(prompts(), []);
  const confirmed = resume("second-confirmation", current);
  const receipt = await dispatch(confirmed);
  await done("timeout");
  assert.deepEqual(await dispatch(confirmed), receipt);
  await dispatch(resume("stale-after-success", current));
  await drain();
  await trace("confirmed resend");
  assert.equal(starts(), 3);
  assert.deepEqual(prompts(), ["timeout"]);
  assert.equal((await thread()).messages.filter((m) => m.role === "user").length, 1);
}

async function seed() {
  if (process.argv.includes("--resume")) make("rejectTwice");
  else make("stall");
  if (process.argv.includes("--cancel-start")) make("watchTree");
  if (process.argv.includes("--exhaust") || process.argv.includes("--second")) make("stallAgain");
  if (!h) await boot();
  if (threadId === "recovery-chat")
    await dispatch({
      type: "project.create",
      commandId: "create-project",
      projectId,
      title: "Disposable project",
      workspaceRoot: h.workspaceDir,
      defaultModelSelection: modelSelection,
      createdAt: now(),
    });
  await dispatch({
    type: "thread.create",
    commandId: "create-chat",
    threadId,
    projectId,
    title: "Recovery eval",
    modelSelection,
    ...mode,
    branch: null,
    worktreePath: null,
    createdAt: now(),
  });
  const first = start("timeout");
  const queueStop = process.argv.includes("--queue-stop");
  if (queueStop) {
    // A persisted running session with no live owner queues both sends, then the
    // durable recovery drain promotes the first one for a fresh startup.
    const createdAt = now();
    await dispatch({
      type: "thread.session.set",
      commandId: "before-recovery",
      threadId,
      createdAt,
      session: {
        threadId,
        providerName: "antigravity",
        runtimeMode: mode.runtimeMode,
        status: "running",
        activeTurnId: "prior-turn",
        lastError: null,
        updatedAt: createdAt,
      },
    });
  }
  const result = queueStop
    ? (await Promise.all([dispatch(first), dispatch(start("held"))]))[0]
    : await dispatch(first);
  if (process.argv.includes("--resume")) {
    await checkResume(first);
    return { first, result };
  }
  await until("session/new", () => existsSync(file("stalled")));
  if (process.argv.includes("--cancel-start")) {
    const second = process.argv.includes("--second");
    if (second) await until("second stall", () => existsSync(file("stalledAgain")), 41000);
    const beforeStop = (await events()).filter((e) => e.payload.threadId === threadId);
    const started = Date.now();
    const stop = await dispatch({
      type: "thread.turn.interrupt",
      threadId,
      commandId: "stop-before-prompt",
      requestedBy: "user",
      createdAt: now(),
    });
    const committed = Date.now();
    await drain();
    const settled = Date.now();
    const helpers = wire().filter((row) => row.method === "session/new");
    const children = wire().filter((row) => row.method === "fixture/descendant");
    const pids = [...helpers.map((row) => row.pid), ...children.map((row) => row.childPid)];
    const alive = pids.filter((pid) => {
      try {
        return process.kill(pid, 0);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
        return false;
      }
    });
    const sessions = (await run(h.providerService.listSessions())).filter(
      (s) => s.threadId === threadId,
    );
    console.log(
      "stop evidence",
      JSON.stringify({
        attempt: second ? 2 : 1,
        stopSequence: stop.sequence,
        committedMs: committed - started,
        settledMs: settled - started,
        pids,
        alive,
        sessions: sessions.map((s) => s.status),
      }),
    );
    const afterStop = (await events()).filter((e) => e.payload.threadId === threadId);
    const final = await thread();
    const queued = beforeStop.filter((e) => e.type === "thread.turn-queued");
    const requests = afterStop.filter((e) => e.type === "thread.turn-start-requested");
    const failed = final.activities.filter((a) => a.kind === "provider.turn.start.failed");
    console.log(
      "stop projection",
      JSON.stringify({
        threadId,
        queued: queued.map((e) => [e.sequence, e.payload.messageId]),
        requests: requests.map((e) => [e.sequence, e.payload.messageId]),
        status: final.session?.status,
        error: final.session?.lastError,
        rejected: failed.length,
      }),
    );
    await trace("stop during startup");
    assert.deepEqual(prompts(), [], "sent a prompt after the user cancelled during startup");
    assert.equal(helpers.length, second ? 2 : 1);
    assert.equal(children.length, helpers.length);
    assert.deepEqual(alive, []);
    assert.deepEqual(sessions, []);
    assert.equal(queued.length, queueStop ? 2 : 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].payload.messageId, first.message.messageId);
    assert.equal(failed.length, 0);
    assert.equal(final.session?.lastError ?? null, null);
    assert(["stopped", "interrupted"].includes(final.session?.status));
    if (queueStop) assert(final.messages.some((m) => m.text === "EVAL_held"));
    assert.equal((await thread()).session?.activeTurnId ?? null, null);
    assert.equal((await thread()).messages.filter((m) => m.text === first.message.text).length, 1);
    assert.deepEqual(await blocks(), []);
    assert(settled - started < 5000, "Stop exceeded the 5s cancellation grace period");
    if (queueStop || !process.argv.includes("--both")) await boot();
    await drain();
    assert.deepEqual(await dispatch(first), result);
    await drain();
    if (queueStop) await trace("queue after restart");
    assert.deepEqual(prompts(), []);
    assert.equal(wire().filter((r) => r.method === "session/new").length, helpers.length);
    assert.deepEqual(await blocks(), []);
    if (queueStop) {
      const { dbPath } = h;
      await run(h.dispose);
      h = undefined;
      const db = new Database(dbPath, { readonly: true });
      try {
        const queue = db
          .query(
            "SELECT message_id, state, attempt_count FROM queued_turn_promotions WHERE thread_id = ? ORDER BY queued_event_sequence",
          )
          .values(threadId);
        assert.deepEqual(queue, [
          ["msg-timeout", "promoted", 1],
          ["msg-held", "cancelled", 0],
        ]);
      } finally {
        db.close();
      }
      await boot();
      const userDrafts = async () =>
        (await thread()).messages.filter((m) => m.role === "user").map((m) => m.text);
      assert.deepEqual(await userDrafts(), ["EVAL_timeout", "EVAL_held"]);
      const later = start("later");
      const receipt = await dispatch(later);
      await done("later");
      assert.deepEqual(await dispatch(later), receipt);
      await drain();
      await trace("later message");
      assert.deepEqual(await userDrafts(), ["EVAL_timeout", "EVAL_held", "EVAL_later"]);
      assert.deepEqual(prompts(), ["later"]);
      assert.deepEqual(wire().find((r) => r.method === "session/prompt").keys, ["later"]);
      assert.deepEqual(await blocks(), []);
    }
    return { first, result };
  }
  await drain();
  await trace("timeout");
  const attempts = wire().filter((row) => row.method === "session/new");
  const [setup] = attempts;
  assert(setup && Date.now() - setup.time >= 29_900, "session/new did not reach its 30s deadline");
  const stalledPid = Number(readFileSync(file("stalled"), "utf8"));
  assert.throws(() => process.kill(stalledPid, 0), { code: "ESRCH" });
  if (process.argv.includes("--retry")) {
    await done("timeout");
    assert.equal(attempts.length, 2);
    assert.notEqual(attempts[1].pid, stalledPid);
    assert(attempts[1].time - setup.time >= 29_900);
    assert.equal(wire().find((row) => row.method === "session/prompt").pid, attempts[1].pid);
    assert.deepEqual(await blocks(), []);
    assert.deepEqual(await dispatch(first), result);
    await dispatch(start("next"));
    await done("next");
    await drain();
    assert.deepEqual(prompts(), ["timeout", "next"]);
    assert.equal((await thread()).messages.filter((m) => m.text === first.message.text).length, 1);
    await trace("retry completed");
    return { first, result };
  }
  assert.deepEqual(prompts(), []);
  if (process.argv.includes("--exhaust")) {
    assert.equal(attempts.length, 2);
    assert.throws(() => process.kill(attempts[1].pid, 0), { code: "ESRCH" });
  }
  return { first, result };
}

async function evaluate() {
  const { first, result } = await seed();
  if (process.argv.some((arg) => ["--retry", "--cancel-start", "--resume"].includes(arg))) return;
  assert.equal((await blocks()).length, 0);
  assert.equal((await thread()).messages.filter((m) => m.text === first.message.text).length, 1);
  assert(
    (await thread()).activities.some(
      (a) =>
        a.kind === "provider.turn.start.failed" && a.payload.messageId === first.message.messageId,
    ),
  );
  assert.equal((await thread()).session.activeTurnId, null);
  assert.deepEqual(await dispatch(first), result);
  await dispatch(start("next"));
  await done("next");
  assert.deepEqual(prompts(), ["next"]);
  await trace("same chat");

  await dispatch(start("wait"));
  await until(
    "waiting",
    async () => prompts().includes("wait") && (await thread()).session?.activeTurnId,
  );
  const queued = start("queued");
  await dispatch(queued);
  await drain();
  assert(
    (await events()).some(
      (e) => e.type === "thread.turn-queued" && e.commandId === queued.commandId,
    ),
  );
  assert(!prompts().includes("queued"));
  make("release");
  await done("queued");
  assert.deepEqual(prompts(), ["next", "wait", "queued"]);
  await trace("queue");

  await dispatch(start("cancel"));
  await until(
    "active cancel",
    async () => prompts().includes("cancel") && (await thread()).session?.activeTurnId,
  );
  await dispatch({
    type: "thread.turn.interrupt",
    threadId,
    commandId: "interrupt",
    requestedBy: "user",
    turnId: (await thread()).session.activeTurnId,
    createdAt: now(),
  });
  await until("cancelled", async () => (await thread()).latestTurn?.state === "interrupted");
  assert(wire().some((row) => row.method === "session/cancel"));
  await trace("cancel");

  await dispatch(start("lost"));
  await until(
    "transport loss",
    async () => prompts().includes("lost") && (await thread()).latestTurn?.state === "error",
  );
  await drain();
  await trace("lost transport");
  await boot();
  await drain();
  assert.deepEqual(prompts(), ["next", "wait", "queued", "cancel", "lost"]);
  await dispatch(start("ambiguous"));
  await until("ack loss", async () => (await blocks()).length === 1);
  await drain();
  const [block] = await blocks();
  assert.match(block.lastError, /ack lost after dispatch/);
  await dispatch(start("skipped"));
  await drain();
  await trace("skipped");
  assert(
    (await thread()).activities.some(
      (a) =>
        a.kind === "provider.turn.start.failed" &&
        a.payload.messageId === "msg-skipped" &&
        a.payload.settlementStatus === "retryable",
    ),
  );
  const expected = ["next", "wait", "queued", "cancel", "lost", "ambiguous"];
  assert.deepEqual(prompts(), expected);
  await boot();
  await drain();
  assert.deepEqual(prompts(), expected);
  assert.equal((await blocks())[0]?.eventSequence, block.eventSequence);
  const abandon = () =>
    run(
      h.commands.reconcileDelivery({
        eventSequence: block.eventSequence,
        threadId,
        expectedState: block.state,
        expectedAttemptCount: block.attemptCount,
        outcome: "abandon",
        reconciledBy: "local:eval",
        replaySkipped: false,
      }),
    );
  assert.equal((await abandon())?.state, "succeeded");
  assert.equal(await abandon(), null);
  await drain();
  await trace("abandon");
  assert.deepEqual(prompts(), expected);
  assert((await thread()).messages.some((m) => m.text === "EVAL_skipped"));
  await boot();
  await drain();
  assert.deepEqual(prompts(), expected);
  assert.deepEqual(await dispatch(first), result);
  await dispatch(start("final"));
  await done("final");
  await trace("restart");
  assert.deepEqual(prompts(), [...expected, "final"]);
  assert.deepEqual(await blocks(), []);
  const messages = (await thread()).messages;
  for (const key of [...expected, "timeout", "skipped", "final"]) {
    assert.equal(messages.filter((m) => m.text === "EVAL_" + key).length, 1, key);
  }
}
try {
  if (!process.argv.includes("--both")) await evaluate();
  else {
    const failed = [];
    for (const flag of ["--first", "--queue-stop", "--resume", "--second"]) {
      for (const name of [
        "wire",
        "stall",
        "stalled",
        "stallAgain",
        "stalledAgain",
        "watchTree",
        "rejectTwice",
      ]) {
        if (existsSync(file(name))) renameSync(file(name), file(threadId + "-" + name));
      }
      if (flag !== "--first") threadId = "recovery" + flag;
      process.argv = [...process.argv.slice(0, 2), "--both", flag];
      if (flag !== "--resume") process.argv.push("--cancel-start");
      try {
        await evaluate();
        console.log("PASS", flag);
      } catch (error) {
        console.error("FAIL", flag, error);
        await trace("failure " + flag);
        failed.push(flag);
      }
    }
    assert.deepEqual(failed, []);
  }
} catch (error) {
  if (h) await trace("failure");
  throw error;
} finally {
  if (h) await run(h.dispose);
}
