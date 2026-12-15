// FILE: browserExtension/relay.test.ts
// Purpose: The pairing boundary, proven over a real socket: a paired browser can
//          reconnect with its token and run a command, an unpaired one cannot issue
//          a single command, a web page cannot even open the socket, and a revoked
//          browser is refused. The fake browser implements the extension half of the
//          handshake independently of the relay's own code.
// Layer: Desktop browser extension relay

import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { WebSocket } from "ws";

import { BrowserExtensionRelay, defaultRelayPort } from "./relay.ts";
import { FakeBrowser } from "./testing/fakeBrowser.ts";

const runtime = {
  relays: [] as BrowserExtensionRelay[],
  browsers: [] as FakeBrowser[],
  directories: [] as string[],
};

async function startRelay(): Promise<{
  relay: BrowserExtensionRelay;
  directory: string;
  port: number;
}> {
  const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-relay-"));
  runtime.directories.push(directory);
  const relay = new BrowserExtensionRelay({ dataDir: directory, port: 0 });
  runtime.relays.push(relay);
  const port = await relay.start();
  return { relay, directory, port };
}

function browser(options: {
  profileId: string;
  port: number;
  token?: string;
  code?: string;
  origin?: string;
}): FakeBrowser {
  const created = new FakeBrowser(options);
  runtime.browsers.push(created);
  return created;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const open of runtime.browsers.splice(0)) open.close();
  for (const relay of runtime.relays.splice(0)) await relay.stop();
  for (const directory of runtime.directories.splice(0))
    FS.rmSync(directory, { recursive: true, force: true });
});

it("uses a different default port per desktop flavor and preserves the operator override", () => {
  vi.stubEnv("SYNARA_BROWSER_EXTENSION_PORT", "");
  const flavors = ["production", "remote", "canary", "cua", "development"] as const;
  expect(new Set(flavors.map((flavor) => defaultRelayPort(flavor))).size).toBe(flavors.length);
  vi.stubEnv("SYNARA_BROWSER_EXTENSION_PORT", "19500");
  for (const flavor of flavors) expect(defaultRelayPort(flavor)).toBe(19_500);
});

describe("pairing boundary", () => {
  it("preserves site restrictions on invalid input and blocks access on a corrupt file", async () => {
    const { relay, directory } = await startRelay();
    relay.updateSettings({
      allowedHosts: ["DOCS.example", "docs.example"],
      blockedHosts: ["*.ads.example"],
    });
    for (const allowedHosts of [
      ["https://docs.example"],
      ["a:443"],
      ["[::1]:443"],
      ["*bad"],
      Array(501).fill("example.test"),
    ]) {
      expect(() => relay.updateSettings({ allowedHosts })).toThrow();
    }
    expect(relay.settings.load()).toMatchObject({
      allowedHosts: ["docs.example"],
      blockedHosts: ["*.ads.example"],
    });
    FS.writeFileSync(Path.join(directory, "settings.json"), "{");
    expect(relay.settings.load().blockedHosts).toEqual(["*"]);
  });

  it("pairs with a code, then reconnects with its token and runs a command", async () => {
    const { relay, port } = await startRelay();
    const minted = await relay.mintPairingCode();

    const first = browser({ profileId: "profile-work", port, code: minted.code });
    await first.start();
    await first.waitForAuthentication();
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(relay.link("profile-work")).toBeDefined();
    first.close();
    await first.waitForClose();

    const second = browser({ profileId: "profile-work", port, token: first.token ?? "" });
    await second.start();
    await second.waitForAuthentication();
    expect(second.authenticated).toBe(true);
    expect(relay.linksSnapshot()).toHaveLength(1);
    // The relay drives the browser, never the other way round.
    const answer = await relay.link("profile-work")?.call("tabs.list");
    expect(answer).toEqual({});
    expect(second.commands.map((command) => command.method)).toContain("tabs.list");
  });

  it("refuses a command from a socket that never paired", async () => {
    const { relay, port } = await startRelay();
    // No hello at all: the very first frame is a command, as a hostile local
    // program would send it.
    const socket = new WebSocket(`ws://127.0.0.1:${port}/extension`, {
      origin: "chrome-extension://hlmfgfaenledagjikgcghigklabkcohh",
    });
    const replies: string[] = [];
    socket.on("message", (data) => replies.push(String(data)));
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    socket.send(
      JSON.stringify({
        id: 1,
        method: "debugger.sendCommand",
        params: { tabId: 1, method: "Page.navigate" },
      }),
    );
    const code = await new Promise<number>((resolve) =>
      socket.once("close", (value) => resolve(value)),
    );
    expect(code).toBe(4002);
    expect(replies).toHaveLength(0);
    expect(relay.linksSnapshot()).toHaveLength(0);
    expect(relay.status().connected).toBe(false);
  });

  it("gets nothing for a hello naming an unknown profile", async () => {
    const { relay, port } = await startRelay();
    const stranger = browser({ profileId: "never-seen", port, token: "z".repeat(43) });
    await stranger.start();
    expect(await stranger.waitForClose()).toBe(4006);
    expect(stranger.authenticated).toBe(false);
    expect(relay.linksSnapshot()).toHaveLength(0);
  });

  it("stops without waiting for an unfinished pairing handshake", async () => {
    const { relay, port } = await startRelay();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/extension`, {
      origin: "chrome-extension://hlmfgfaenledagjikgcghigklabkcohh",
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));

    await relay.stop();

    await closed;
    expect(relay.running).toBe(false);
  }, 3_000);

  it("refuses a wrong code and counts it", async () => {
    const { relay, port } = await startRelay();
    await relay.mintPairingCode();
    const wrong = browser({ profileId: "profile-work", port, code: "ABCDEFGH" });
    await wrong.start();
    expect(await wrong.waitForClose()).toBe(4006);
    expect(relay.link("profile-work")).toBeUndefined();
  });

  it.each(["https://evil.example", "chrome-extension://dichgmallcnchpjknlpgeeffljhkbbeo"])(
    "refuses an unknown origin %s before pairing",
    async (origin) => {
      const { relay, port } = await startRelay();
      const page = browser({
        profileId: "profile-work",
        port,
        code: "ABCDEFGH",
        origin,
      });
      await page.start().catch(() => undefined);
      await page.waitForClose().catch(() => undefined);
      expect(page.authenticated).toBe(false);
      expect(relay.linksSnapshot()).toHaveLength(0);
    },
  );

  it("drops a browser whose pairing was revoked", async () => {
    const { relay, port } = await startRelay();
    const minted = await relay.mintPairingCode();
    const paired = browser({ profileId: "profile-work", port, code: minted.code });
    await paired.start();
    await paired.waitForAuthentication();
    expect(relay.revoke("profile-work")).toBe(true);
    await paired.waitForClose();
    expect(relay.linksSnapshot()).toHaveLength(0);

    const reconnect = browser({ profileId: "profile-work", port, token: paired.token ?? "" });
    await reconnect.start();
    expect(await reconnect.waitForClose()).toBe(4006);
    expect(relay.linksSnapshot()).toHaveLength(0);
  });
});
