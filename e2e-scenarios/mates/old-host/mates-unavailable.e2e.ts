// A cross-version remote host without SynMate: a host built before SynMate has never heard of the
// `mates.*` methods. old-host-proxy.ts makes the current server answer them that way, so the web
// app meets the reply such a host really sends. SynMate must say it is not available, the socket
// must stay up (no reconnect loop), and plain chats must keep working.
import * as nodeCrypto from "node:crypto";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";

import { test, type Browser } from "@e2e-dev/web";
import { expect, type TestFixtures } from "e2e";

import type { Script } from "../fake-agent/fakeAcpAgent.ts";
import {
  ENGINE,
  loadApp,
  navigate,
  recordSockets,
  recordMatesStatuses,
  rpc,
  skipFirstRunSheets,
  sleep,
} from "../page.ts";
import { OLD_HOST } from "../paths.ts";

interface ProxyState {
  readonly connections: number;
  readonly mateRequests: number;
  readonly mateTags: readonly string[];
}

const UNAVAILABLE = "Mates aren't available on this computer.";
const SCRIPT_PATH = nodePath.join(OLD_HOST.STATE_DIR, "script.json");

const proxyUrl = () =>
  (
    JSON.parse(nodeFs.readFileSync(nodePath.join(OLD_HOST.STATE_DIR, "proxy.json"), "utf8")) as {
      url: string;
    }
  ).url;

const proxyState = async (): Promise<ProxyState> =>
  (await (await fetch(`${proxyUrl()}/__scenario/state`)).json()) as ProxyState;

/** Sockets the page opened and SynMate statuses it went through (see openApp). */
const pageProbe = (browser: Browser) =>
  browser.evaluate(() => {
    const probe = window as unknown as { __sockets?: string[]; __matesStatuses?: string[] };
    return { sockets: probe.__sockets?.length ?? 0, statuses: [...(probe.__matesStatuses ?? [])] };
  }) as Promise<{ sockets: number; statuses: string[] }>;

async function openApp(app: TestFixtures["app"], browser: Browser) {
  await skipFirstRunSheets(browser, OLD_HOST.WORKTREES_DIR);
  // Every socket the page opens, so a reconnect loop shows even if the proxy missed one.
  await recordSockets(browser);
  await loadApp(app, browser);
  await recordMatesStatuses(browser);
}

// A host built before SynMate answers `mates.*` with a connection-wide RPC Defect ("Unknown request
// tag"), and it does not advertise the SynMate capability. The web app checks the capability and
// refuses `mates.*` locally with FEATURE_UNAVAILABLE (apps/web/src/wsTransport.ts,
// matesRefusalForHost), so no Defect ever comes back: the page says SynMate is not available, once,
// with no reconnect and no mates.* request on the wire.
test("A host without SynMate says SynMate is not available, once, and keeps its socket", async ({
  app,
  browser,
  screen,
}) => {
  await openApp(app, browser);
  const start = await proxyState();
  const startPage = await pageProbe(browser);
  await navigate(browser, "/mates");
  // Long enough for the page to settle and for a reconnect loop's first backoff steps.
  await sleep(15_000);
  const end = await proxyState();
  const endPage = await pageProbe(browser);
  await app.screenshot("mates-on-old-host");

  const observed = {
    message: (await screen.getByText(UNAVAILABLE).count()) > 0,
    status: endPage.statuses.at(-1),
    newSockets: endPage.sockets - startPage.sockets,
    newProxyConnections: end.connections - start.connections,
    // Asked once is fine (that is how the page learns); asked again and again is a loop.
    mateRequestsAfterSettling: 0,
  };
  // The mates.* requests sent in the second half of the window, when nothing should be asking.
  const mid = await proxyState();
  await sleep(8_000);
  observed.mateRequestsAfterSettling = (await proxyState()).mateRequests - mid.mateRequests;
  expect(start.connections).toBeGreaterThan(0);
  expect(
    observed,
    `statuses ${JSON.stringify(endPage.statuses)}; mates.* requests ${JSON.stringify(end.mateTags)}`,
  ).toEqual({
    message: true,
    status: "unavailable",
    newSockets: 0,
    newProxyConnections: 0,
    mateRequestsAfterSettling: 0,
  });
  await expect(screen.getByTestId("composer-editor")).toHaveCount(0);
});

const PROJECT_PATH = nodePath.join(OLD_HOST.STATE_DIR, "project.json");

const setRenameMates = async (renameMates: boolean) => {
  const response = await fetch(`${proxyUrl()}/__scenario/mode`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ renameMates }),
  });
  expect(response.status).toBe(200);
};

/**
 * Opens a plain chat in the demo project, sends `tag`, and reports what happened within a minute:
 * whether the scripted answer arrived, and what the page said about its connection.
 */
async function plainChat(
  app: TestFixtures["app"],
  browser: Browser,
  screen: TestFixtures["screen"],
  tag: string,
) {
  nodeFs.mkdirSync(OLD_HOST.STATE_DIR, { recursive: true });
  const answer = `PONG ${tag} from a chat on this host.`;
  const script: Script = {
    rules: [{ match: tag, steps: [{ say: answer }] }],
    fallback: [{ say: "SILENT" }],
  };
  nodeFs.writeFileSync(SCRIPT_PATH, JSON.stringify(script));
  await openApp(app, browser);
  const start = await proxyState();
  const startPage = await pageProbe(browser);

  let projectId: string;
  try {
    projectId = (JSON.parse(nodeFs.readFileSync(PROJECT_PATH, "utf8")) as { projectId: string })
      .projectId;
  } catch {
    projectId = nodeCrypto.randomUUID();
    await rpc(browser, "orchestration.dispatchCommand", {
      type: "project.create",
      commandId: nodeCrypto.randomUUID(),
      projectId,
      kind: "project",
      title: "demo-app",
      workspaceRoot: OLD_HOST.DEMO_REPO,
      createdAt: new Date().toISOString(),
    });
    nodeFs.writeFileSync(PROJECT_PATH, JSON.stringify({ projectId }));
  }
  const threadId = nodeCrypto.randomUUID();
  await rpc(browser, "orchestration.dispatchCommand", {
    type: "thread.create",
    commandId: nodeCrypto.randomUUID(),
    threadId,
    projectId,
    title: `Chat ${tag}`,
    modelSelection: ENGINE,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: new Date().toISOString(),
  });
  await navigate(browser, `/${threadId}`);
  const composer = screen.getByTestId("composer-editor");
  await expect(composer).toBeVisible({ timeout: 30_000 });
  await composer.tap();
  await composer.pressSequentially(`${tag} are you there`);
  await browser.keyboard.press("Enter");
  const reply = screen.getByText(answer).last();
  const answered = await expect(reply)
    .toBeVisible({ timeout: 60_000 })
    .then(() => true)
    .catch(() => false);
  await app.screenshot(`chat-${tag.toLowerCase()}`);
  const end = await proxyState();
  const endPage = await pageProbe(browser);
  // Whether the page can still reach the server at all, and if not, what it says.
  const unary = (await browser.evaluate(async () => {
    const api = (await import("/src/nativeApi.ts")).readNativeApi();
    try {
      await Promise.race([
        api?.orchestration.getShellSnapshot(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("no answer in 10 s")), 10_000),
        ),
      ]);
      return "ok";
    } catch (cause) {
      return String((cause as Error)?.message ?? cause).slice(0, 120);
    }
  })) as string;
  return {
    answered,
    unary,
    reconnecting: (await screen.getByText("Reconnecting to Synara…").count()) > 0,
    recoveryStopped: (await screen.getByText(/Connection recovery stopped/).count()) > 0,
    newSockets: endPage.sockets - startPage.sockets,
    newProxyConnections: end.connections - start.connections,
    statuses: endPage.statuses,
  };
}

test("Control: through the same proxy with mates.* passed on, SynMate loads and a chat answers", async ({
  app,
  browser,
  screen,
}) => {
  await setRenameMates(false);
  try {
    const chat = await plainChat(app, browser, screen, "CONTROL-PING");
    expect(chat).toMatchObject({
      answered: true,
      unary: "ok",
      reconnecting: false,
      recoveryStopped: false,
      newSockets: 0,
      newProxyConnections: 0,
    });
    await navigate(browser, "/mates");
    await expect(screen.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  } finally {
    await setRenameMates(true);
  }
});

// Before the capability check, the Defect for `mates.subscribe` counted as a broken socket twice
// (startup, then the resubscribe after the reconnect) and tripped the transport's defect circuit
// breaker, so every RPC failed and chats on that host stopped working.
test("On a host without SynMate a plain chat still sends and gets its answer", async ({
  app,
  browser,
  screen,
}) => {
  await setRenameMates(true);
  const chat = await plainChat(app, browser, screen, "OLDHOST-PING");
  expect(chat, JSON.stringify(chat)).toMatchObject({
    answered: true,
    unary: "ok",
    reconnecting: false,
    recoveryStopped: false,
    newSockets: 0,
    newProxyConnections: 0,
  });
});
