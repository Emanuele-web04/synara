// Stable without Synara Alto: every way in to SynMate and Inbox chat recaps is refused with
// a specific access code and no mate ever runs. Signed out, signed in on Free, after losing Alto,
// and during an Account API outage that follows a Free answer (an outage never grants). Stopping
// is never refused. Alto is the shared Synara Pro decision: a billing read the page makes
// (`account.billingStatus`) reaches the next request. The second test checks what the gate costs
// (Account API billing reads) and that a lapse or sign-out reaches running mates and open streams.
import * as nodeCrypto from "node:crypto";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";

import { test, type Browser } from "@e2e-dev/web";
import { expect, type TestFixtures } from "e2e";

import type { Script } from "../fake-agent/fakeAcpAgent.ts";
import {
  ENGINE,
  accountUrl,
  mateDraft,
  call,
  codeOf,
  loadApp,
  navigate,
  readLogAt,
  setBilling as setBillingIn,
  signIn,
  skipFirstRunSheets,
  sleep,
  startTurn,
} from "../page.ts";
import { STABLE } from "../paths.ts";

const LOG_PATH = nodePath.join(STABLE.STATE_DIR, "log.ndjson");
const SCRIPT_PATH = nodePath.join(STABLE.STATE_DIR, "script.json");
const FAKE_MATE_ID = "00000000-0000-4000-8000-00000000b075";

/**
 * Opens a fresh `mates.subscribe` stream from the page; what it delivers collects under `key`.
 * The transport shares one server stream per channel, so every other listener (earlier probes and
 * the Mates page's own live sync) is dropped first: the server sees a new subscribe.
 */
const subscribe = (browser: Browser, key: string) =>
  browser.evaluate(async (name: string) => {
    const api = (await import("/src/nativeApi.ts")).readNativeApi();
    const store = await import("/src/mates/matesStore.ts");
    const probes = window as unknown as Record<string, unknown> & {
      __mateProbeStops?: Array<() => void>;
    };
    for (const stop of probes.__mateProbeStops ?? []) stop();
    store.restartMatesLiveSync()();
    const seen: string[] = [];
    probes[name] = seen;
    const stop = api?.mates.onEvent((event: { type: string }) => seen.push(event.type));
    probes.__mateProbeStops = stop ? [stop] : [];
    return true;
  }, key as never);
const received = (browser: Browser, key: string) =>
  browser.evaluate(
    (name: string) => (window as unknown as Record<string, string[]>)[name] ?? [],
    key as never,
  ) as Promise<string[]>;

const readLog = () => readLogAt(LOG_PATH);

const setBilling = (mode: "free" | "alto" | "error") => setBillingIn(STABLE.STATE_DIR, mode);

/** A "Paid mate", made while Alto is active. */
const createPaidMate = (browser: Browser) =>
  call(browser, "mates.create", {
    requestId: `stable-${nodeCrypto.randomUUID()}`,
    ...mateDraft("Paid mate", "Made while Alto was active"),
  });

/**
 * Every SynMate and Inbox chat recap entry point a client can reach, with inputs that would act if
 * allowed.
 */
const mateCalls = (mateId: string, threadId: string) =>
  [
    ["mates.list", {}],
    ["mates.ensureMain", {}],
    [
      "mates.create",
      {
        requestId: `tamper-${nodeCrypto.randomUUID()}`,
        ...mateDraft("Tamper", "Should never exist"),
      },
    ],
    ["mates.update", { id: mateId, name: "Tampered" }],
    ["mates.remove", { id: mateId }],
    ["mates.updateSettings", { maxParallelTasks: 8 }],
    ["mates.cardAction", { threadId, cardId: "mates:card:x", optionId: "create:0" }],
    ["mates.suggest", { projectId: mateId }],
    ["mates.mergeProof", { threadId }],
    ["mates.merge", { threadId, headSha: "0000000" }],
    ["mates.updateBranch", { threadId }],
    ["inboxRecaps.list", {}],
    ["inboxRecaps.markAllRead", {}],
  ] as const;

/** Ending work never needs Alto: these answer on their merits (here: nothing to end). */
const endCalls = (threadId: string) =>
  [
    ["mates.stopAll", {}],
    ["mates.cancelDelegation", { delegationId: "dtamper" }],
    ["mates.cardAction", { threadId, cardId: "mates:card:x", optionId: "dismiss" }],
  ] as const;

async function expectAllRefused(
  browser: Browser,
  mateId: string,
  threadId: string,
  refusal = "SUBSCRIPTION_REQUIRED",
) {
  const outcomes: Record<string, string> = {};
  for (const [method, input] of mateCalls(mateId, threadId)) {
    outcomes[method] = codeOf(await call(browser, method, input));
  }
  expect(outcomes).toEqual(
    Object.fromEntries(mateCalls(mateId, threadId).map(([method]) => [method, refusal])),
  );
  const ends: string[] = [];
  for (const [method, input] of endCalls(threadId)) {
    ends.push(`${method}:${codeOf(await call(browser, method, input))}`);
  }
  expect(ends[0]).toBe("mates.stopAll:ALLOWED");
  for (const end of ends) expect(end).not.toContain(refusal);
}

async function expectGateOnRoutes(
  browser: Browser,
  screen: TestFixtures["screen"],
  mateId: string,
  title = "Mates require Synara Alto (Pro)",
) {
  for (const path of [`/mates?mate=${mateId}`, "/mates?new=mate", "/mates"]) {
    await navigate(browser, path);
    await expect(screen.getByText(title).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(screen.getByTestId("composer-editor")).toHaveCount(0);
    await expect(screen.getByRole("button", "New mate")).toHaveCount(0);
  }
}

test("Stable without Alto refuses every SynMate entry point and never runs a mate", async ({
  app,
  browser,
  screen,
}) => {
  await skipFirstRunSheets(browser, STABLE.WORKTREES_DIR);
  nodeFs.mkdirSync(STABLE.STATE_DIR, { recursive: true });
  nodeFs.rmSync(LOG_PATH, { force: true });
  nodeFs.writeFileSync(SCRIPT_PATH, JSON.stringify({ rules: [], fallback: [{ say: "SILENT" }] }));
  await loadApp(app, browser);
  const fakeThread = nodeCrypto.randomUUID();

  // 1. Signed out.
  await subscribe(browser, "signedOutStream");
  await expectAllRefused(browser, FAKE_MATE_ID, fakeThread, "SIGN_IN_REQUIRED");
  await expectGateOnRoutes(
    browser,
    screen,
    FAKE_MATE_ID,
    "Sign in to Synara on the computer running Mates.",
  );
  await app.screenshot("signed-out-gate");

  // 2. Signed in on Free.
  await signIn(browser);
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  await expectAllRefused(browser, FAKE_MATE_ID, fakeThread);
  // This probe signs in directly by RPC, bypassing the renderer account store.
  // Recheck Mates as the sign-in UI would, keeping the stream probes alive.
  await browser.evaluate(async () => {
    (await import("/src/mates/matesStore.ts")).restartMatesLiveSync();
  });
  await expectGateOnRoutes(browser, screen, FAKE_MATE_ID);
  await app.screenshot("free-gate");
  await subscribe(browser, "freeStream");
  expect(readLog().filter((e) => e.event === "process_start")).toEqual([]);

  // A refused mates.subscribe delivers nothing, not even a snapshot.
  await sleep(3_000);
  expect(await received(browser, "signedOutStream")).toEqual([]);
  expect(await received(browser, "freeStream")).toEqual([]);

  // 3. With Alto the same host works: a mate exists and its thread is real.
  await setBilling("alto");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  // The same subscription opened now does deliver, so the empty ones above were refusals.
  await subscribe(browser, "altoStream");
  await expect
    .poll(() => received(browser, "altoStream"), { timeout: 20_000 })
    .toContain("snapshot");
  const main = await call(browser, "mates.ensureMain", {});
  expect(main.ok, JSON.stringify(main)).toBe(true);
  const created = await createPaidMate(browser);
  expect(created.ok, JSON.stringify(created)).toBe(true);
  const paid = (created as { value: { id: string; threadId: string } }).value;
  const mainMate = (main as { value: { id: string; threadId: string } }).value;

  // 4. Alto lapses: the mates that exist stay locked, by RPC, by URL and through the gateway.
  await setBilling("free");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  await expectAllRefused(browser, paid.id, paid.threadId);
  // An open window keeps the SynMate it already loaded (the server refuses everything, as above);
  // the gate comes back on the next load. See the scenario report.
  await loadApp(app, browser);
  await expectGateOnRoutes(browser, screen, paid.id);
  await app.screenshot("lapsed-gate");
  await subscribe(browser, "lapsedStream");

  const script: Script = {
    rules: [
      {
        match: "TAMPER-1",
        steps: [
          { tool: "synara_mates_list", force: true },
          {
            tool: "synara_mate_delegate",
            force: true,
            args: { mateId: mainMate.id, brief: "TAMPER-1 brief", requestId: "tamper-1" },
          },
          { say: "Tamper attempt done." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  };
  nodeFs.writeFileSync(SCRIPT_PATH, JSON.stringify(script));
  // A turn in the mate's own thread, started without the mates API.
  const turn = await startTurn(browser, paid.threadId, "TAMPER-1 delegate to SynMate");
  expect(turn.ok, JSON.stringify(turn)).toBe(true);
  await expect
    .poll(() => readLog().some((e) => e.event === "step" && e.say === "Tamper attempt done."), {
      timeout: 90_000,
    })
    .toBe(true);
  const log = readLog();
  const prompt = log.find((e) => e.event === "prompt");
  // No SynMate context for a locked mate.
  expect(String(prompt?.text ?? "")).not.toContain("a mate");
  // Neither mate tool is offered, and calling them anyway is refused.
  const results = log.filter((e) => e.event === "tool_result");
  expect(results.map((e) => [e.tool, e.failed])).toEqual([
    ["synara_mates_list", true],
    ["synara_mate_delegate", true],
  ]);
  // The tools say why: the mate's chat is locked by the subscription, not "not a mate chat".
  for (const result of results) {
    expect(JSON.stringify(result.result)).toContain("SUBSCRIPTION_REQUIRED");
  }
  expect(log.filter((e) => e.event === "tool" && e.forced !== true)).toEqual([]);
  // SynMate itself never ran.
  expect(log.filter((e) => e.event === "prompt")).toHaveLength(1);

  expect(await received(browser, "lapsedStream")).toEqual([]);

  // 5. An Account API outage never unlocks a plan the host last confirmed as Free.
  await setBilling("error");
  expect((await call(browser, "account.billingStatus")).ok).toBe(false);
  await expectAllRefused(browser, paid.id, paid.threadId);

  // With Alto back, nothing was handed off while locked.
  await setBilling("alto");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  const after = await call(browser, "mates.list", {});
  expect(after.ok, JSON.stringify(after)).toBe(true);
  const snapshot = (
    after as { value: { mates: Array<{ id: string; name: string }>; delegations: unknown[] } }
  ).value;
  expect(snapshot.delegations).toEqual([]);
  expect(snapshot.mates.map((b) => b.name).toSorted()).toEqual(["Paid mate", "SynMate"]);
  expect((await call(browser, "inboxRecaps.list", {})).ok).toBe(true);
});

const billingReads = async () => {
  const response = await fetch(`${accountUrl(STABLE.STATE_DIR)}/__scenario/state`);
  return ((await response.json()) as { billingReads: number }).billingReads;
};

test("the gate costs nothing outside mate chats, and a lapse or sign-out reaches running work", async ({
  app,
  browser,
}) => {
  await loadApp(app, browser);
  // Left signed in by the first test. Make sure of it, on Alto.
  const status = await call(browser, "account.status");
  if (!status.ok || (status.value as { state?: string } | null)?.state !== "signed-in") {
    await signIn(browser);
  }
  await setBilling("alto");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  // The first test's mate, or a new one when this test runs on its own.
  expect((await call(browser, "mates.ensureMain", {})).ok).toBe(true);
  const listed = await call(browser, "mates.list", {});
  expect(listed.ok, JSON.stringify(listed)).toBe(true);
  let paid = (
    listed as { value: { mates: Array<{ id: string; name: string; threadId: string }> } }
  ).value.mates.find((mate) => mate.name === "Paid mate");
  if (!paid) {
    const made = await createPaidMate(browser);
    expect(made.ok, JSON.stringify(made)).toBe(true);
    paid = (made as { value: { id: string; name: string; threadId: string } }).value;
  }

  // A plain project chat, no mate anywhere near it.
  const projectId = nodeCrypto.randomUUID();
  expect(
    (
      await call(browser, "orchestration.dispatchCommand", {
        type: "project.create",
        commandId: nodeCrypto.randomUUID(),
        projectId,
        kind: "project",
        title: "demo-app",
        workspaceRoot: STABLE.DEMO_REPO,
        createdAt: new Date().toISOString(),
      })
    ).ok,
  ).toBe(true);
  const plainThread = nodeCrypto.randomUUID();
  const created = await call(browser, "orchestration.dispatchCommand", {
    type: "thread.create",
    commandId: nodeCrypto.randomUUID(),
    threadId: plainThread,
    projectId,
    title: "Plain chat",
    modelSelection: ENGINE,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: new Date().toISOString(),
  });
  expect(created.ok, JSON.stringify(created)).toBe(true);

  const script: Script = {
    rules: [
      { match: "PLAIN-TURN", steps: [{ say: "Plain answer." }] },
      { match: "LONG-WORK", steps: [{ sleepMs: 180_000 }, { say: "Long work done." }] },
    ],
    fallback: [{ say: "SILENT" }],
  };
  nodeFs.writeFileSync(SCRIPT_PATH, JSON.stringify(script));

  // (a) Without Alto, turns in a plain chat never ask the Account API, the chat recap each one
  // writes included. The Settings read below makes the server's Pro monitor re-read billing on its
  // own; the gate waits for that read, so once a mate call is refused the count is settled.
  await setBilling("free");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  expect(codeOf(await call(browser, "mates.list", {}))).toBe("SUBSCRIPTION_REQUIRED");
  const beforeTurns = await billingReads();
  for (let index = 1; index <= 3; index += 1) {
    const sent = await startTurn(browser, plainThread, `PLAIN-TURN ${index}`);
    expect(sent.ok, JSON.stringify(sent)).toBe(true);
    await expect
      .poll(
        () =>
          readLog().filter((e) => e.event === "step" && e.say === "Plain answer.").length >= index,
        { timeout: 60_000 },
      )
      .toBe(true);
  }
  // Each turn's recap write lands after its answer.
  await sleep(3_000);
  expect(await billingReads()).toBe(beforeTurns);

  // (b) An idle server with no open delegation makes no billing read either (the settle sweep
  // runs every 10 s; the Pro monitor's own poll every 30 min).
  const beforeIdle = await billingReads();
  await sleep(26_000);
  expect(await billingReads()).toBe(beforeIdle);

  // (c) A mate works on Alto, then Alto lapses: Stop all still stops it.
  await setBilling("alto");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  expect((await startTurn(browser, paid.threadId, "LONG-WORK please")).ok).toBe(true);
  await expect
    .poll(
      () =>
        readLog().some((e) => e.event === "prompt" && String(e.text ?? "").includes("LONG-WORK")),
      { timeout: 60_000 },
    )
    .toBe(true);
  await setBilling("free");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  const refused = await call(browser, "mates.list", {});
  expect(refused.ok ? "ALLOWED" : refused.code).toBe("SUBSCRIPTION_REQUIRED");
  const stopped = await call(browser, "mates.stopAll", {});
  expect(stopped.ok, JSON.stringify(stopped)).toBe(true);
  expect(
    (stopped as { value: { interruptedThreadIds: string[] } }).value.interruptedThreadIds,
  ).toContain(paid.threadId);
  // Stop reaches the engine: session/cancel, or the mate's process ends.
  await expect
    .poll(() => readLog().some((e) => e.event === "cancel" || e.event === "process_signal"), {
      timeout: 30_000,
    })
    .toBe(true);
  expect(readLog().some((e) => e.event === "step" && e.say === "Long work done.")).toBe(false);

  // (e) An open mates.subscribe stream ends on sign-out. Opened on Alto, it delivers; after
  // sign-out and a fresh sign-in on Alto, a change to a mate no longer reaches it, because the
  // server ended it (the web does not re-open a stream refused this way).
  await setBilling("alto");
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  await subscribe(browser, "liveStream");
  await expect
    .poll(() => received(browser, "liveStream"), { timeout: 20_000 })
    .toContain("snapshot");
  const renamed = await call(browser, "mates.update", { id: paid.id, name: "Paid mate 2" });
  expect(renamed.ok, JSON.stringify(renamed)).toBe(true);
  await expect
    .poll(() => received(browser, "liveStream"), { timeout: 20_000 })
    .toContain("mate-upserted");
  expect((await call(browser, "account.signOut")).ok).toBe(true);
  const seenAtSignOut = (await received(browser, "liveStream")).length;
  await signIn(browser);
  expect((await call(browser, "account.billingStatus")).ok).toBe(true);
  const renamedBack = await call(browser, "mates.update", { id: paid.id, name: "Paid mate" });
  expect(renamedBack.ok, JSON.stringify(renamedBack)).toBe(true);
  await sleep(3_000);
  expect((await received(browser, "liveStream")).length).toBe(seenAtSignOut);
  // A stream opened now works again.
  await subscribe(browser, "afterSignIn");
  await expect
    .poll(() => received(browser, "afterSignIn"), { timeout: 20_000 })
    .toContain("snapshot");
});
