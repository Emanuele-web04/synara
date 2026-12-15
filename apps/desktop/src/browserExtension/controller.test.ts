// FILE: browserExtension/controller.test.ts
// Purpose: The controller's own guarantees, driven over a real socket: the tab guard
//          keeps an agent out of tabs it does not own, a handoff's tab is picked back
//          up by the agent's next action with no extra verb, and closing a tab ends a
//          handoff that was waiting on it.
// Layer: Desktop browser extension relay

import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

/**
 * These drive a real WebSocket and a real pairing handshake per test. Under the
 * whole desktop suite (many files in parallel) that takes longer than the 5 s
 * default, so each test states its own budget.
 */
const TEST_TIMEOUT_MS = 30_000;

import { BrowserExtensionController, BrowserExtensionError } from "./controller.ts";
import { BrowserExtensionRelay } from "./relay.ts";
import { FakeBrowser } from "./testing/fakeBrowser.ts";

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("condition never became true");
}

const runtime = {
  relays: [] as BrowserExtensionRelay[],
  controllers: [] as BrowserExtensionController[],
  browsers: [] as FakeBrowser[],
  directories: [] as string[],
};

async function start(): Promise<{
  relay: BrowserExtensionRelay;
  controller: BrowserExtensionController;
  browser: FakeBrowser;
}> {
  const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-controller-"));
  runtime.directories.push(directory);
  const relay = new BrowserExtensionRelay({ dataDir: directory, port: 0 });
  const port = await relay.start();
  runtime.relays.push(relay);
  const controller = new BrowserExtensionController(relay);
  runtime.controllers.push(controller);
  const minted = await relay.mintPairingCode();
  const browser = new FakeBrowser({ profileId: "profile-work", port, code: minted.code });
  runtime.browsers.push(browser);
  await browser.start();
  await browser.waitForAuthentication();
  return { relay, controller, browser };
}

afterEach(async () => {
  for (const controller of runtime.controllers.splice(0)) controller.dispose();
  for (const browser of runtime.browsers.splice(0)) browser.close();
  for (const relay of runtime.relays.splice(0)) await relay.stop();
  for (const directory of runtime.directories.splice(0))
    FS.rmSync(directory, { recursive: true, force: true });
});

describe("tab ownership", () => {
  it("releases a debugger announced after the previous desktop lost its thread grant", async () => {
    const { controller, browser } = await start();
    const tabId = 987;
    browser.attached.add(tabId);
    browser.tabUrls.set(tabId, "https://example.test/");
    browser.emit("debugger.attached", { tabId, agent: true });
    await waitFor(() => !browser.attached.has(tabId));
    expect(browser.tabUrls.has(tabId)).toBe(true);
    expect(controller.list({ threadId: "other" })).toEqual([]);
  });
  it("releases a mouse button off the page if cancelled during mouse-down", async () => {
    const { controller, browser } = await start();
    const abort = new AbortController();
    const context = { threadId: "thread-1", signal: abort.signal };
    const { tabId } = await controller.open({ url: "https://example.test/" }, context);
    let mouseEvents = 0;
    browser.beforeCdp = async (method) => {
      if (method === "Input.dispatchMouseEvent" && ++mouseEvents === 2) abort.abort();
    };
    await expect(controller.click({ tabId, selector: "button" }, context)).rejects.toThrow(
      /abort/i,
    );
    expect(
      browser.commands.findLast((c) => c.params.method === "Input.dispatchMouseEvent")?.params
        .params,
    ).toMatchObject({ type: "mouseReleased", x: -1, y: -1 });
  });

  it(
    "requires a profile choice when several accounts are connected and never redirects named tabs",
    async () => {
      const { controller, relay, browser } = await start();
      const second = new FakeBrowser({
        profileId: "personal",
        port: relay.port,
        code: (await relay.mintPairingCode()).code,
      });
      runtime.browsers.push(second);
      await second.start();
      await second.waitForAuthentication();
      const context = { threadId: "thread-1" };
      const input = { url: "https://example.test/", id: "inbox" };
      await expect(controller.open(input, context)).rejects.toThrow(/Several profiles/);
      await expect(
        controller.open({ ...input, profileId: "personal" }, context),
      ).resolves.toMatchObject({ profileId: "personal" });
      await expect(
        controller.open({ ...input, profileId: "profile-work" }, context),
      ).rejects.toThrow(/different profile/);
      expect(browser.commands.some((command) => command.method === "tabs.create")).toBe(false);
      const first = controller.list(context)[0]!;
      const other = await controller.open(
        { profileId: "profile-work", url: "https://example.test/work" },
        context,
      );
      expect(other.tabId).not.toBe(first.tabId);
      expect((await controller.read({ tabId: other.tabId }, context)).profileId).toBe(
        "profile-work",
      );
      await controller.close({ tabId: other.tabId }, context);
      expect(second.attached.has(first.tabId)).toBe(true);
      relay.updateSettings({
        preferredProfileId: "personal",
        profileNames: { personal: "Private" },
      });
      expect(relay.status().browsers.find((b) => b.profileId === "personal")?.name).toBe("Private");
      browser.close();
      await waitFor(() => !relay.link("profile-work"));
      await expect(controller.open({}, context)).rejects.toMatchObject({
        code: "ExtensionNotConnected",
      });
      expect((await controller.open({}, { threadId: "new" })).profileId).toBe("personal");
      relay.revoke("personal");
      expect(relay.settings.get().preferredProfileId).toBeUndefined();
    },
    TEST_TIMEOUT_MS,
  );
  it(
    "keeps an agent out of a tab it did not open",
    async () => {
      const { controller } = await start();
      await controller.open({ url: "https://example.test/" }, { threadId: "thread-1" });
      await expect(
        controller.read({ tabId: 4242 }, { threadId: "thread-1" }),
      ).rejects.toMatchObject({
        code: "TabNotOwned",
        tabId: 4242,
      });
      await expect(
        controller.close({ tabId: 4242 }, { threadId: "thread-1" }),
      ).rejects.toMatchObject({
        code: "TabNotOwned",
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "does not let one thread see or drive another thread's tab",
    async () => {
      const { controller } = await start();
      const opened = await controller.open(
        { url: "https://example.test/" },
        { threadId: "thread-1" },
      );
      expect(controller.list({ threadId: "thread-1" })).toHaveLength(1);
      expect(controller.list({ threadId: "thread-2" })).toHaveLength(0);
      await expect(
        controller.read({ tabId: opened.tabId }, { threadId: "thread-2" }),
      ).rejects.toMatchObject({ code: "TabNotOwned" });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "refuses to guess between two agent tabs",
    async () => {
      const { controller } = await start();
      await controller.open({ url: "https://example.test/one" }, { threadId: "thread-1" });
      await controller.open({ url: "https://example.test/two" }, { threadId: "thread-1" });
      await expect(controller.read({}, { threadId: "thread-1" })).rejects.toMatchObject({
        code: "TabNotFound",
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "lets any thread use a toolbar-lent tab, but never idle-closes it",
    async () => {
      const { relay, controller, browser } = await start();
      const tabId = 77;
      browser.attached.add(tabId);
      browser.tabUrls.set(tabId, "https://example.test/");
      browser.emit("debugger.attached", { tabId, agent: false });
      await waitFor(() => controller.list({ threadId: "thread-1" }).length === 1);

      expect(controller.list({ threadId: "thread-1" })[0]).toMatchObject({ tabId, lent: true });
      await expect(controller.read({ tabId }, { threadId: "thread-1" })).resolves.toMatchObject({
        tabId,
        lent: true,
      });
      await expect(controller.read({ tabId }, { threadId: "thread-2" })).resolves.toMatchObject({
        tabId,
      });

      relay.updateSettings({ idleMinutes: 1 });
      const internal = controller as unknown as {
        tabs: Map<number, { lastUsedAt: number }>;
      };
      internal.tabs.get(tabId)!.lastUsedAt = Date.now() - 60 * 60_000;
      const removals = browser.commands.filter(
        (command) => command.method === "tabs.remove",
      ).length;
      await controller.sweepIdle();
      expect(browser.commands.filter((command) => command.method === "tabs.remove")).toHaveLength(
        removals,
      );
      expect(controller.list({ threadId: "thread-1" })).toHaveLength(1);
      await expect(controller.close({ tabId }, { threadId: "thread-1" })).resolves.toMatchObject({
        closed: false,
        released: true,
      });
      expect(browser.tabUrls.has(tabId)).toBe(true);
      expect(browser.attached.has(tabId)).toBe(false);
      expect(controller.list({ threadId: "thread-2" })).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );
});

describe("handoff", () => {
  it("rejects a blank page before detaching and leaves the tab usable", async () => {
    const { browser, controller } = await start();
    const context = { threadId: "thread-1" };
    const { tabId } = await controller.open({}, context);
    await expect(controller.handoff({ tabId, wait: false }, context)).rejects.toThrow(/web page/);
    expect(browser.attached.has(tabId)).toBe(true);
    await expect(
      controller.navigate({ tabId, url: "https://example.test/" }, context),
    ).resolves.toMatchObject({ tabId });
  });

  it("cancels a waiting handoff without allowing late Continue to resume control", async () => {
    const { controller, browser } = await start();
    const { tabId } = await controller.open(
      { url: "https://example.test/" },
      { threadId: "thread-1" },
    );
    const abort = new AbortController();
    const pending = controller.handoff({ tabId }, { threadId: "thread-1", signal: abort.signal });
    await waitFor(() => browser.overlayShown.has(tabId));
    abort.abort();
    const stopped = await pending;
    expect(stopped).toMatchObject({ resumed: false, stopped: "cancelled" });
    expect(browser.overlayShown.has(tabId)).toBe(false);
    browser.emit("pageStatus", { tabId, state: "attached", handoffId: stopped.handoffId });
    await expect(controller.read({ tabId }, { threadId: "thread-1" })).rejects.toMatchObject({
      code: "HandoffRequired",
    });
    await expect(
      controller.handoff({ tabId, wait: false }, { threadId: "thread-1" }),
    ).resolves.toMatchObject({ stopped: "pending" });
  });
  it(
    "picks the tab back up on the agent's next action, with no resume verb",
    async () => {
      const { controller, browser } = await start();
      const opened = await controller.open(
        { url: "https://example.test/" },
        { threadId: "thread-1" },
      );
      const handed = await controller.handoff(
        { tabId: opened.tabId, message: "Sign in, then continue.", wait: false },
        { threadId: "thread-1" },
      );
      expect(handed.resumed).toBe(false);
      expect(browser.attached.has(opened.tabId)).toBe(false);
      expect(browser.overlayShown.has(opened.tabId)).toBe(true);
      await expect(
        controller.read({ tabId: opened.tabId }, { threadId: "thread-1" }),
      ).rejects.toMatchObject({ code: "HandoffRequired" });

      // The person presses Continue; the agent just reads again.
      browser.emit("pageStatus", {
        state: "attached",
        handoffId: handed.handoffId,
        tabId: opened.tabId,
      });
      await expect
        .poll(async () =>
          controller.read({ tabId: opened.tabId }, { threadId: "thread-1" }).catch(() => null),
        )
        .toMatchObject({ text: expect.stringContaining("hello from the fixture") });
      expect(browser.attached.has(opened.tabId)).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "refuses capture from another thread for as long as the person has the tab",
    async () => {
      const { controller, browser } = await start();
      // A lent tab is reachable by every thread, so a refusal here can only come
      // from the handoff itself, never from tab ownership.
      browser.tabUrls.set(88, "https://example.test/login");
      browser.attached.add(88);
      browser.emit("debugger.attached", { tabId: 88, agent: false });
      await waitFor(() => controller.list({ threadId: "thread-2" }).length === 1);
      const handed = await controller.handoff({ tabId: 88, wait: false }, { threadId: "thread-1" });
      expect(handed.stopped).toBe("pending");
      // The debugger is detached in Chrome, but a capture must stay refused even
      // for a browser that would still answer one.
      browser.attached.add(88);
      const before = browser.commands.length;
      for (const threadId of ["thread-2", "thread-1"]) {
        await expect(controller.screenshot({ tabId: 88 }, { threadId })).rejects.toMatchObject({
          code: "HandoffRequired",
        });
        await expect(controller.read({ tabId: 88 }, { threadId })).rejects.toMatchObject({
          code: "HandoffRequired",
        });
        await expect(
          controller.click({ tabId: 88, text: "Continue" }, { threadId }),
        ).rejects.toMatchObject({ code: "HandoffRequired" });
      }
      const cdp = browser.commands
        .slice(before)
        .filter((command) => command.method === "debugger.sendCommand");
      expect(cdp).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "stops a capture already in flight when the handoff begins",
    async () => {
      const { controller, browser } = await start();
      const opened = await controller.open(
        { url: "https://example.test/" },
        { threadId: "thread-1" },
      );
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let arrived = false;
      // The browser receives the capture command, then the person takes the tab
      // before it answers: the worker's own refusal is what must stop it.
      browser.beforeCdp = async (method) => {
        if (method !== "Page.captureScreenshot") return;
        arrived = true;
        await held;
      };
      const capture = controller.screenshot({ tabId: opened.tabId }, { threadId: "thread-1" });
      capture.catch(() => undefined);
      await waitFor(() => arrived);
      const handed = await controller.handoff(
        { tabId: opened.tabId, wait: false },
        { threadId: "thread-1" },
      );
      expect(handed.stopped).toBe("pending");
      release();
      await expect(capture).rejects.toThrow(/with the person/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "returns after Continue and tells the agent what to do next",
    async () => {
      const { controller, browser } = await start();
      const opened = await controller.open(
        { url: "https://example.test/" },
        { threadId: "thread-1" },
      );
      const pending = controller.handoff(
        { tabId: opened.tabId, timeoutMs: 20_000 },
        { threadId: "thread-1" },
      );
      await waitFor(() => browser.overlayShown.has(opened.tabId));
      browser.emit("pageStatus", {
        state: "attached",
        handoffId: `handoff-1-${opened.tabId}`,
        tabId: opened.tabId,
      });
      const handed = await pending;
      expect(handed.resumed).toBe(true);
      expect(handed.stopped).toBe("continue");
      expect(handed.note).toContain("synara_browser_read");
      await expect(
        controller.click({ tabId: opened.tabId, selector: "#next" }, { threadId: "thread-1" }),
      ).resolves.toMatchObject({ tabId: opened.tabId });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "ends a waiting handoff when the tab is closed",
    async () => {
      const { controller, browser } = await start();
      const opened = await controller.open(
        { url: "https://example.test/" },
        { threadId: "thread-1" },
      );
      const pending = controller.handoff(
        { tabId: opened.tabId, timeoutMs: 30_000 },
        { threadId: "thread-1" },
      );
      await waitFor(() => browser.overlayShown.has(opened.tabId));
      browser.emit("tabs.removed", { tabId: opened.tabId });
      const handed = await pending;
      expect(handed).toMatchObject({ resumed: false, closed: true, stopped: "closed" });
      await expect(
        controller.read({ tabId: opened.tabId }, { threadId: "thread-1" }),
      ).rejects.toBeInstanceOf(BrowserExtensionError);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "paints a close during a handoff as cancelled",
    async () => {
      const { controller, browser } = await start();
      const opened = await controller.open(
        { url: "https://example.test/" },
        { threadId: "thread-1" },
      );
      const pending = controller.handoff(
        { tabId: opened.tabId, timeoutMs: 30_000 },
        { threadId: "thread-1" },
      );
      await waitFor(() => browser.overlayShown.has(opened.tabId));

      await controller.close({ tabId: opened.tabId }, { threadId: "thread-1" });
      await expect(pending).resolves.toMatchObject({ closed: true, stopped: "closed" });
      const states = browser.commands
        .filter((command) => command.method === "pageStatus.set")
        .map((command) => command.params.state);
      expect(states).toEqual(["waiting", "cancelled"]);
    },
    TEST_TIMEOUT_MS,
  );

  it("reports a timeout instead of holding a turn open", async () => {
    const { controller } = await start();
    const opened = await controller.open(
      { url: "https://example.test/" },
      { threadId: "thread-1" },
    );
    const handed = await controller.handoff(
      { tabId: opened.tabId, timeoutMs: 1_000 },
      { threadId: "thread-1" },
    );
    expect(handed).toMatchObject({ resumed: false, timedOut: true, stopped: "timeout" });
  }, 20_000);

  it("turns the card terminal when the handoff expires", async () => {
    const { controller, browser } = await start();
    const opened = await controller.open(
      { url: "https://example.test/" },
      { threadId: "thread-1" },
    );
    await controller.handoff({ tabId: opened.tabId, timeoutMs: 1_000 }, { threadId: "thread-1" });
    const cards = browser.commands
      .filter((command) => command.method === "pageStatus.set")
      .map((command) => command.params.state);
    expect(cards).toContain("waiting");
    expect(cards.at(-1)).toBe("expired");
  }, 20_000);

  it("refuses the next action after an expired handoff, and asks for a new one", async () => {
    const { controller, browser } = await start();
    const opened = await controller.open(
      { url: "https://example.test/" },
      { threadId: "thread-1" },
    );
    await controller.handoff({ tabId: opened.tabId, timeoutMs: 1_000 }, { threadId: "thread-1" });
    const cdpBefore = browser.commands.filter(
      (command) => command.method === "debugger.sendCommand",
    ).length;

    // The person never pressed Continue, so the tab is not lent: no silent re-attach.
    await expect(
      controller.read({ tabId: opened.tabId }, { threadId: "thread-1" }),
    ).rejects.toMatchObject({ code: "HandoffRequired" });
    expect(browser.attached.has(opened.tabId)).toBe(false);
    expect(
      browser.commands.filter((command) => command.method === "debugger.sendCommand"),
    ).toHaveLength(cdpBefore);

    // Asking again is the documented next step, and it works.
    const again = controller.handoff(
      { tabId: opened.tabId, timeoutMs: 20_000 },
      { threadId: "thread-1" },
    );
    await waitFor(() => browser.overlayShown.has(opened.tabId));
    browser.emit("pageStatus", {
      state: "attached",
      handoffId: `handoff-2-${opened.tabId}`,
      tabId: opened.tabId,
    });
    expect(await again).toMatchObject({ resumed: true });
    const page = await controller.read({ tabId: opened.tabId }, { threadId: "thread-1" });
    expect(page.text).toContain("hello from the fixture");
  }, 20_000);
});

it("reuses frame discovery but always acquires a current isolated world", async () => {
  const { controller, browser } = await start();
  const context = { threadId: "thread-1" };
  const { tabId } = await controller.open({ url: "https://example.test/" }, context);
  const count = (method: string) =>
    browser.commands.filter((command) => command.params.method === method).length;
  await controller.read({ tabId }, context);
  await controller.read({ tabId }, context);
  expect(count("Page.getFrameTree")).toBe(1);
  expect(count("Page.createIsolatedWorld")).toBe(2);
  browser.mainFrameId = "replacement";
  await controller.read({ tabId }, context);
  expect(count("Page.getFrameTree")).toBe(2);
  expect(count("Page.createIsolatedWorld")).toBe(4);
});

describe("site guard", () => {
  it(
    "stops at a redirect to a blocked host before reading the new page",
    async () => {
      const { relay, controller, browser } = await start();
      const context = { threadId: "thread-1" };
      relay.updateSettings({ blockedHosts: ["blocked.test"] });
      const { tabId } = await controller.open({ url: "https://example.test/" }, context);
      const redirect = "https://example.test/redirect";
      browser.redirects.set(redirect, "https://blocked.test./account");
      const before = browser.commands.length;

      await expect(controller.navigate({ tabId, url: redirect }, context)).rejects.toMatchObject({
        code: "SiteBlocked",
      });
      const commands = browser.commands.slice(before);
      expect(
        commands
          .filter((command) => command.method === "debugger.sendCommand")
          .map((command) => command.params.method),
      ).toEqual(["Page.navigate"]);
    },
    TEST_TIMEOUT_MS,
  );

  it.each(["committed", "pending"] as const)(
    "keeps actions out of a %s page outside the allow list",
    async (address) => {
      const { relay, controller, browser } = await start();
      const context = { threadId: "thread-1" };
      relay.updateSettings({ allowedHosts: ["example.test"] });
      const { tabId } = await controller.open({ url: "https://example.test/" }, context);
      const urls = address === "committed" ? browser.tabUrls : browser.pendingTabUrls;
      urls.set(tabId, "https://elsewhere.test/");
      const before = browser.commands.length;

      for (const action of [
        () => controller.read({ tabId }, context),
        () => controller.click({ tabId, selector: "#button" }, context),
        () => controller.type({ tabId, selector: "#input", text: "fixture" }, context),
        () => controller.network({ tabId }, context),
        () => controller.screenshot({ tabId }, context),
        () => controller.handoff({ tabId, wait: false }, context),
      ]) {
        await expect(action()).rejects.toMatchObject({ code: "SiteBlocked" });
      }
      expect(browser.commands.slice(before).map((command) => command.method)).toEqual(
        Array.from({ length: 6 }, () => "tabs.inspect"),
      );
      await expect(controller.close({ tabId }, context)).resolves.toMatchObject({ closed: true });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "refuses a host the person blocked",
    async () => {
      const { relay, controller } = await start();
      relay.updateSettings({ blockedHosts: ["blocked.test"] });
      await expect(
        controller.open({ url: "https://blocked.test/page" }, { threadId: "thread-1" }),
      ).rejects.toMatchObject({ code: "SiteBlocked" });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "drives only listed hosts once an allow list exists",
    async () => {
      const { relay, controller } = await start();
      relay.updateSettings({ allowedHosts: ["example.test"] });
      await expect(
        controller.open({ url: "https://other.test/" }, { threadId: "thread-1" }),
      ).rejects.toMatchObject({ code: "SiteBlocked" });
      await expect(
        controller.open({ url: "https://app.example.test/" }, { threadId: "thread-1" }),
      ).resolves.toMatchObject({ tabId: expect.any(Number) });
    },
    TEST_TIMEOUT_MS,
  );
});

describe("file input and downloads", () => {
  function temporary(prefix: string): string {
    const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), prefix));
    runtime.directories.push(directory);
    return directory;
  }

  it(
    "refuses to attach a file from outside the thread's workspace",
    async () => {
      const { controller, browser } = await start();
      const workspace = temporary("synara-workspace-");
      const elsewhere = temporary("synara-elsewhere-");
      FS.writeFileSync(Path.join(elsewhere, "secret.txt"), "secret");
      const opened = await controller.open(
        { url: "https://example.test/" },
        { threadId: "thread-1" },
      );
      const before = browser.commands.length;
      await expect(
        controller.upload(
          { tabId: opened.tabId, selector: "#attach", paths: [Path.join(elsewhere, "secret.txt")] },
          { threadId: "thread-1", workspaceRoot: workspace },
        ),
      ).rejects.toMatchObject({ code: "BrowserActionFailed" });
      const cdp = browser.commands
        .slice(before)
        .filter((command) => command.method === "debugger.sendCommand");
      expect(cdp).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "reports tab-local download metadata without redirecting profile downloads",
    async () => {
      const { controller, browser } = await start();
      const workspace = temporary("synara-workspace-");
      const opened = await controller.open(
        { url: "https://example.test/" },
        { threadId: "thread-1" },
      );
      const file = Path.join(workspace, "downloads", "report.csv");
      FS.mkdirSync(Path.dirname(file), { recursive: true });
      FS.writeFileSync(file, "a,b");
      browser.autoDownload = { name: "report.csv", path: file, bytes: 3 };
      const clicked = await controller.click(
        { tabId: opened.tabId, selector: "#next" },
        { threadId: "thread-1", workspaceRoot: workspace },
      );
      expect(clicked.downloads).toEqual([{ name: "report.csv", state: "completed", bytes: 3 }]);
      // The download URL is never part of what the agent may see.
      expect(JSON.stringify(clicked)).not.toContain("private-token");
      expect(JSON.stringify(browser.commands)).not.toContain("setDownloadBehavior");
    },
    TEST_TIMEOUT_MS,
  );
});

describe("request visibility", () => {
  it("does not reveal newly blocked sites from the request history or status", async () => {
    const { controller, browser, relay } = await start();
    const context = { threadId: "thread-1" };
    const { tabId } = await controller.open({ url: "https://example.test/" }, context);
    browser.requests.push({
      method: "GET",
      url: "https://blocked.test/private",
      status: 401,
      durationMs: 1,
    });
    relay.updateSettings({ blockedHosts: ["blocked.test"] });
    expect((await controller.network({ tabId }, context)).requests).toEqual([]);
    relay.updateSettings({ blockedHosts: ["example.test"] });
    expect(controller.status(context).agentTabs).toHaveLength(0);
  });
  it(
    "reports the tab's requests and nothing while the person has the tab",
    async () => {
      const { controller, browser } = await start();
      const opened = await controller.open(
        { url: "https://example.test/" },
        { threadId: "thread-1" },
      );
      browser.requests.push({
        method: "GET",
        url: "https://example.test/api?token=redacted",
        status: 500,
        durationMs: 12,
      });
      await expect(
        controller.network({ tabId: opened.tabId, failedOnly: true }, { threadId: "thread-1" }),
      ).resolves.toMatchObject({
        tabId: opened.tabId,
        requests: [
          {
            method: "GET",
            url: "https://example.test/api?token=redacted",
            status: 500,
            durationMs: 12,
          },
        ],
      });
      await controller.handoff({ tabId: opened.tabId, wait: false }, { threadId: "thread-1" });
      await expect(
        controller.network({ tabId: opened.tabId }, { threadId: "thread-1" }),
      ).rejects.toMatchObject({ code: "HandoffRequired" });
    },
    TEST_TIMEOUT_MS,
  );
});
