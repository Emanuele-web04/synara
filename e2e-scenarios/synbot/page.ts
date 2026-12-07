// What every SynBot scenario does to the page and the scenario's fake services, whichever flavor
// it runs against: call the app's RPC API from the page, open the app past its first-run sheets,
// navigate in-app, record sockets and SynBot statuses, read the fake agent's log and switch the
// fake Account API's billing.
import * as nodeCrypto from "node:crypto";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";

import type { Browser } from "@e2e-dev/web";
import { expect, type TestFixtures } from "e2e";

export type Outcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly code: string | null; readonly message: string };

/** The fake engine every scenario bot runs on. */
export const ENGINE = { provider: "grok", model: "grok-4.6" } as const;

/** What `bots.create` needs for a plain bot on the fake engine, but its `requestId`. */
export const botDraft = (name: string, role: string) => ({
  name,
  role,
  mascot: { shape: "circle", color: "#1a80fa" },
  scope: { projects: "all", paths: [] },
  modelSelection: ENGINE,
  autonomy: "auto" as "auto" | "ask",
});

/** A user message in `threadId`, sent as the app's own composer sends it. */
export const startTurn = (browser: Browser, threadId: string, text: string) =>
  call(browser, "orchestration.dispatchCommand", {
    type: "thread.turn.start",
    commandId: nodeCrypto.randomUUID(),
    threadId,
    message: { messageId: nodeCrypto.randomUUID(), role: "user", text, attachments: [] },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdAt: new Date().toISOString(),
  });

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `api.<namespace>.<method>(input)` in the page; a refusal throws. */
export const rpc = (browser: Browser, method: string, input: unknown) =>
  browser.evaluate(
    async (call: { method: string; input: unknown }) => {
      const api = (await import("/src/nativeApi.ts")).readNativeApi();
      if (!api) throw new Error("native API is not ready");
      const [namespace, name] = call.method.split(".");
      const result = await api[namespace][name](call.input);
      return result === undefined ? null : JSON.parse(JSON.stringify(result));
    },
    { method, input } as never,
  );

/** `api.<namespace>.<method>(input)` in the page; a refusal comes back as an outcome. */
export const call = (browser: Browser, method: string, input?: unknown) =>
  browser.evaluate(
    async (request: { method: string; input: unknown }) => {
      const api = (await import("/src/nativeApi.ts")).readNativeApi();
      if (!api) throw new Error("native API is not ready");
      const [namespace, name] = request.method.split(".");
      try {
        const value = await api[namespace][name](request.input ?? undefined);
        return { ok: true, value: value === undefined ? null : JSON.parse(JSON.stringify(value)) };
      } catch (cause) {
        const error = cause as { code?: unknown; message?: unknown };
        return {
          ok: false,
          code: typeof error?.code === "string" ? error.code : null,
          message: typeof error?.message === "string" ? error.message : String(cause),
        };
      }
    },
    { method, input: input ?? null } as never,
  ) as Promise<Outcome>;

/** "ALLOWED", or the refusal's code (its message when it has none). */
export const codeOf = (outcome: Outcome) =>
  outcome.ok ? "ALLOWED" : (outcome.code ?? outcome.message);

/** Goes to `path` in-app (no window load). */
export const navigate = (browser: Browser, path: string) =>
  browser.evaluate(async (target: string) => {
    (await import("/src/appNavigation.ts")).appHistory.push(target);
  }, path as never);

/** Marks the first-run sheets seen on every load; they are keyed by the installation's worktrees
 * folder. */
export const skipFirstRunSheets = (browser: Browser, worktreesDir: string) =>
  browser.addInitScript((worktrees: string) => {
    const seen = JSON.stringify([worktrees]);
    localStorage.setItem("synara:app-tour:v1", seen);
    localStorage.setItem("synara:project-import-announcement:v1", seen);
    localStorage.setItem("synara:activity-onboarding:v1", "seen");
    localStorage.setItem("synara:tasks-onboarding:v1", "seen");
  }, worktreesDir as never);

/** Records every socket the page opens from its next load on, under `window.__sockets`: a
 * reconnect loop shows there. */
export const recordSockets = (browser: Browser) =>
  browser.addInitScript(() => {
    const Native = window.WebSocket;
    const opened: string[] = [];
    (window as unknown as { __sockets: string[] }).__sockets = opened;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        opened.push(String(url).split("?")[0] ?? "");
      }
    } as typeof WebSocket;
  });

/** Loads the app at `path` (a new window load, not a server restart) and waits for its API. */
export async function loadApp(app: TestFixtures["app"], browser: Browser, path = "/") {
  await app.open(path);
  await expect
    .poll(
      () =>
        browser.evaluate(async () => Boolean((await import("/src/nativeApi.ts")).readNativeApi())),
      { timeout: 60_000 },
    )
    .toBe(true);
}

/** From now on, every SynBot status the page goes through, under `window.__synbotStatuses`. */
export const recordSynbotStatuses = (browser: Browser) =>
  browser.evaluate(async () => {
    const { useSynbotStore } = await import("/src/synbot/synbotStore.ts");
    const seen = [useSynbotStore.getState().status];
    (window as unknown as { __synbotStatuses: string[] }).__synbotStatuses = seen;
    useSynbotStore.subscribe((state: { status: string }) => {
      if (seen.at(-1) !== state.status) seen.push(state.status);
    });
  });

/** The fake agent's log at `logPath`, one entry per line; empty before the first entry. */
export const readLogAt = <Entry = Record<string, unknown>>(logPath: string): Entry[] => {
  try {
    return nodeFs
      .readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Entry);
  } catch {
    return [];
  }
};

/** Where the run that keeps its state in `stateDir` serves its fake Account API. */
export const accountUrl = (stateDir: string) =>
  (
    JSON.parse(nodeFs.readFileSync(nodePath.join(stateDir, "account.json"), "utf8")) as {
      url: string;
    }
  ).url;

/** Posts `body` to a `/__scenario/...` switch of that fake Account API. */
export const postToAccount = async (stateDir: string, path: string, body: unknown) => {
  const response = await fetch(`${accountUrl(stateDir)}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
};

/** What that fake Account API answers for billing from now on. */
export const setBilling = (stateDir: string, mode: "free" | "alto" | "error") =>
  postToAccount(stateDir, "/__scenario/billing", { mode });

/** Signs the page in to the scenario's Synara account. */
export async function signIn(browser: Browser) {
  expect((await call(browser, "account.sendOtp", { email: "scenario@example.invalid" })).ok).toBe(
    true,
  );
  const outcome = await call(browser, "account.authenticateOtp", {
    email: "scenario@example.invalid",
    code: "123456",
  });
  expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
}
