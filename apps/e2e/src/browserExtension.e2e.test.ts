// FILE: browserExtension.e2e.test.ts
// Purpose: The whole Synara Browser loop in a real Chrome profile, driven through the
//          entry point the model uses (the host's `synara_browser_*` dispatch): pair the
//          unpacked extension, open a tab, read it, click, type, screenshot, hand a
//          login to the person, and pick the page back up after Continue with no
//          resume verb and no controller call.
// Layer: E2E harness

import { createHash, X509Certificate, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { isBrowserExtensionToolName } from "@synara/shared/browserExtensionTools";
import { chromium, type BrowserContext, type Page } from "playwright";
import { expect, it } from "vitest";

import { Effect } from "effect";
import {
  initializeRemoteTlsIdentity,
  remoteTlsIdentityPath,
  remoteTlsServerName,
} from "../../server/src/remoteTransport/certificates.ts";
import {
  BrowserHostPipeServer,
  resolveDefaultBrowserHostPipePath,
} from "../../desktop/src/browserUsePipeServer.ts";
import { makeBrowserAutomationHost } from "../../server/src/browserAutomation/Layers/BrowserAutomationHost.ts";
import { makeBrowseTool } from "../../server/src/agentGateway/browseTool.ts";
import { makeBrowserExtensionTools } from "../../server/src/agentGateway/browserExtensionTools.ts";
import { makeAgentGatewayBrowserTools } from "../../server/src/agentGateway/browserTools.ts";
import type { ToolContext } from "../../server/src/agentGateway/toolRuntime.ts";
import { BrowserExtensionHost } from "../../desktop/src/browserExtension/host.ts";

const EXTENSION_DIR = path.resolve(
  import.meta.dirname,
  "../../desktop/dist-electron/browser-extension",
);
const DESKTOP_DIR = path.resolve(import.meta.dirname, "../../desktop");
const THREAD = "thread-1";

const FIXTURE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Synara fixture</title></head>
<body>
  <main>
    <h1>Synara fixture home</h1>
    <a id="next" href="/account">Open account</a>
    <button id="popup" onclick="window.open('/popup', 'fixture-popup')">Open popup</button>
    <p id="home-note">Nothing else here.</p>
  </main>
</body></html>`;

const ACCOUNT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Account</title></head>
<body>
  <main>
    <h1>Account</h1>
    <label>Email <input id="email" name="email" autocomplete="off" /></label>
    <button id="signin" type="button">Sign in</button>
    <p id="status">Not signed in</p>
    <script>
      document.getElementById("signin").addEventListener("click", () => {
        const email = document.getElementById("email").value;
        document.getElementById("status").textContent = "Signed in as " + email;
      });
    </script>
  </main>
</body></html>`;

const LOGIN = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sign in</title></head>
<body>
  <main>
    <h1>Sign in to continue</h1>
    <label>Email <input id="person-email" autocomplete="off" /></label>
    <label>Password <input id="person-password" type="password" /></label>
    <button id="person-go" type="button">Enter</button>
    <p id="person-status">Waiting for you</p>
    <script>
      document.getElementById("person-go").addEventListener("click", () => {
        document.getElementById("person-status").textContent =
          "Welcome, " + document.getElementById("person-email").value;
      });
    </script>
  </main>
</body></html>`;

const CONTROL_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Controls</title></head>
<body>
  <select aria-label="Color" id="color">
    <option value="red">Red</option>
    <option value="blue">Blue</option>
    <option value="gray" disabled>Gray</option>
  </select>
  <input aria-label="Search" id="query">
  <input aria-label="Password" type="password">
  <button id="handle">Move</button>
  <button id="drop">Destination</button>
  <span style="position:relative"><button>Covered</button><span style="position:absolute;inset:0"></span></span>
  <p id="result">Waiting</p>
  <output id="events"></output>
  <button id="hover" onmouseenter="this.textContent='Revealed'">Hover here</button>
  <input type="file" id="file" aria-label="Attachment">
  <a download="receipt.txt" href="data:text/plain,fixture">Receipt</a>
  <div style="height:2000px"></div>
  <script>
    const events = document.getElementById("events");
    const color = document.getElementById("color");
    color.oninput = () => events.textContent += "input ";
    color.onchange = () => events.textContent += "change-" + color.value + " ";
    document.onkeydown = (event) => {
      events.textContent += event.target.id + "-" + event.key + " ";
      if (event.isTrusted && event.key === "Enter")
        setTimeout(() => document.getElementById("result").textContent = "Ready", 250);
    };
    document.onkeyup = () => events.textContent += "up ";
    document.getElementById("handle").onpointerdown = (event) => {
      event.preventDefault();
      events.textContent += "start ";
    };
    let moved = false;
    document.onpointermove = (event) => { if (event.buttons === 1) moved = true; };
    document.getElementById("drop").onpointerup = (event) => {
      if (event.isTrusted && moved) events.textContent += "drop ";
    };
  </script>
</body></html>`;

function serve(): Promise<{ origin: string; close: () => Promise<void> }> {
  const pages = new Map([
    ["/account", ACCOUNT],
    ["/login", LOGIN],
    ["/controls", CONTROL_PAGE],
  ]);
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const page = pages.get(url.pathname) ?? FIXTURE;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(page);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${address.port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function buildExtension(): void {
  execFileSync("bun", ["run", "build:extension"], { cwd: DESKTOP_DIR, stdio: "inherit" });
}

interface ToolCall {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

it.skipIf(process.env.SYNARA_BROWSER_EXTENSION_E2E !== "1")(
  "an agent drives a real Chrome tab and hands a login back to the person",
  async () => {
    buildExtension();
    const site = await serve();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-browser-e2e-"));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-chrome-profile-"));
    let connections = 0;
    const prompts: string[] = [];
    const host = new BrowserExtensionHost({
      dataDir,
      prompt: async (request) => {
        prompts.push(request.action);
        return "site";
      },
      port: 0,
      log: (event) => {
        if (event === "extension.connected") connections++;
      },
    });
    let restarted: BrowserExtensionHost | undefined;
    const call = (input: ToolCall): Promise<Record<string, unknown>> => {
      expect(isBrowserExtensionToolName(input.name), input.name).toBe(true);
      return host.execute({ ...input, threadId: THREAD, timeoutMs: 60_000 }) as Promise<
        Record<string, unknown>
      >;
    };
    const identity = await initializeRemoteTlsIdentity(remoteTlsIdentityPath(dataDir), "browse");
    const hostname = remoteTlsServerName(identity.environmentId);
    const keyHash = createHash("sha256")
      .update(
        new X509Certificate(identity.leafCertificate).publicKey.export({
          type: "spki",
          format: "der",
        }),
      )
      .digest("base64");
    const launchProfile = (directory: string): Promise<BrowserContext> =>
      chromium.launchPersistentContext(directory, {
        // The headless shell cannot load extensions; `chromium` runs the full
        // browser in new headless mode, which can.
        channel: "chromium",
        headless: true,
        downloadsPath: path.join(dataDir, "downloads"),
        args: [
          `--disable-extensions-except=${EXTENSION_DIR}`,
          `--load-extension=${EXTENSION_DIR}`,
          `--host-resolver-rules=MAP ${hostname} 127.0.0.1`,
          `--ignore-certificate-errors-spki-list=${keyHash}`,
          "--no-proxy-server",
          "--no-first-run",
          "--no-default-browser-check",
        ],
      });

    const context = await launchProfile(profileDir);
    try {
      expect(host.getPairingStatus()).toEqual({
        pairingPending: false,
        browsers: [],
        settings: { idleMinutes: 30, blockedHosts: [], allowedHosts: [] },
      });
      const minted = await host.pair();
      expect(minted.port).toBeGreaterThan(0);
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
      const extensionId = new URL(worker.url()).host;
      expect(extensionId).toMatch(/^[a-p]{32}$/);

      const options = await context.newPage();
      await options.goto(`chrome-extension://${extensionId}/options.html`);
      await options.fill("#relayPort", String(minted.port));
      const wrongCode = `${minted.formatted.startsWith("A") ? "B" : "A"}${minted.formatted.slice(1)}`;
      // Type across a two-second status refresh. It must not overwrite the custom port.
      await options.locator("#code").pressSequentially(wrongCode, { delay: 300 });
      expect(await options.inputValue("#relayPort")).toBe(String(minted.port));
      await options.click("#pair");
      await expect
        .poll(async () => options.locator("#error").textContent(), { timeout: 10_000 })
        .toContain("Wrong pairing code");
      await options.fill("#code", minted.formatted);
      await options.click("#pair");
      await expect
        .poll(
          async () => (await call({ name: "synara_browser_status", arguments: {} })).connected,
          { timeout: 20_000 },
        )
        .toBe(true);
      await expect
        .poll(async () => options.locator("#error").textContent(), { timeout: 10_000 })
        .toBe("");

      // Route a synthetic HTTPS service through the gateway, authenticated desktop
      // pipe and real extension. Only the isolated Chromium profile has the cookie.
      const pipePath = resolveDefaultBrowserHostPipePath();
      const capability = randomUUID();
      const pipe = new BrowserHostPipeServer({} as never, {
        pipePath,
        capability,
        extensionHost: host,
      });
      const runtime = makeBrowserAutomationHost({
        SYNARA_BROWSER_HOST_PIPE_PATH: pipePath,
        SYNARA_BROWSER_HOST_CAPABILITY: capability,
      });
      const paired = makeBrowserExtensionTools(runtime);
      const browse = makeBrowseTool(makeAgentGatewayBrowserTools(runtime), paired);
      const read = paired.find((tool) => tool.definition.name === "synara_browser_read")!;
      const sessionKey = randomUUID();
      const caller: ToolContext = {
        principal: {
          kind: "provider-session",
          sessionKey,
          threadId: THREAD,
          provider: "codex",
          turnId: "fixture",
        },
        callerThreadId: THREAD,
        callerThreadLabel: null,
        callerCapabilities: new Set(["browser:control"]),
        assertCallerTurnActive: () => Effect.void,
        callerSessionKey: sessionKey,
        callerProvider: "codex",
        callerTurnId: "fixture",
        jsonRpcRequestId: 1,
      };
      const accountServer = https.createServer(
        { key: identity.leafPrivateKey, cert: identity.leafCertificate },
        (request, response) => {
          response.setHeader("Content-Type", "text/html");
          response.end(request.headers.cookie === "fixture=synthetic-only" ? FIXTURE : "Sign in");
        },
      );
      accountServer.listen(0, "127.0.0.1");
      await once(accountServer, "listening");
      const url = `https://${hostname}:${(accountServer.address() as AddressInfo).port}/`;
      try {
        await context.addCookies([
          { url, name: "fixture", value: "synthetic-only", httpOnly: true, secure: true },
        ]);
        await pipe.start();
        const result = await Effect.runPromise(browse.handler({ url }, caller));
        if (result.isError) throw new Error(JSON.stringify(result.content));
        expect(result.structuredContent).toMatchObject({
          browser: "paired",
          text: expect.stringContaining("Synara fixture home"),
        });
        expect(JSON.stringify(result)).not.toContain("synthetic-only");
        const tabId = result.structuredContent?.tabId;
        if (process.env.SYNARA_BROWSE_BENCH === "1") {
          const timings = [];
          for (let index = 0; index < 51; index++) {
            const start = performance.now();
            const snapshot = await Effect.runPromise(read.handler({ tabId }, caller));
            timings.push(performance.now() - start);
            expect(snapshot.structuredContent?.text).toContain("Open account");
          }
          timings.shift();
          timings.sort((a, b) => a - b);
          process.stdout.write(`Gateway read p50 / p95 (ms): ${timings[24]} / ${timings[47]}\n`);
        }
        const fixture = context.pages().find((page) => page.url() === url)!;
        if (process.env.SYNARA_BROWSE_BENCH === "1") {
          await fixture.evaluate(`{
            const counter=document.createElement("button");
            counter.id="counter";
            counter.innerText="0";
            counter.onclick=()=>{counter.innerText=String(Number(counter.innerText)+1)};
            document.body.prepend(counter);
          }`);
          const click = paired.find((tool) => tool.definition.name === "synara_browser_click")!;
          const timings = [];
          for (let index = 0; index < 16; index++) {
            const start = performance.now();
            const result = await Effect.runPromise(
              click.handler({ tabId, selector: "#counter" }, caller),
            );
            timings.push(performance.now() - start);
            expect(result.isError).not.toBe(true);
            expect(await fixture.locator("#counter").innerText()).toBe(String(index + 1));
          }
          process.stdout.write(
            `Gateway click p50 (ms), all 16 verified: ${timings.slice(1).toSorted((a, b) => a - b)[7]}\n`,
          );
          await fixture.locator("#counter").evaluate((node) => node.remove());
        }
        const advanced = (name: string, args: Record<string, unknown> = {}) =>
          host.execute({
            threadId: THREAD,
            workspaceRoot: dataDir,
            timeoutMs: 15000,
            name: "synara_browser_" + name,
            arguments: { tabId, ...args },
          }) as Promise<Record<string, unknown>>;
        expect(await advanced("eval", { expression: "document.title" })).toEqual({
          result: "Synara fixture",
        });
        expect(await advanced("eval", { expression: "1+1" })).toEqual({ result: 2 });
        expect(prompts).toHaveLength(1);
        expect(await advanced("webmcp")).toMatchObject({ result: { tools: [] } });
        await fixture.evaluate(`Object.defineProperty(document,"modelContext",{value:{
           getTools:()=>[{name:"echo",window}],executeTool:(tool,input)=>tool.name+" "+input.message
        }})`);
        expect(await advanced("webmcp", { name: "echo", input: { message: "ok" } })).toEqual({
          result: "echo ok",
        });
        expect(prompts).toHaveLength(2);
        host.clearPermissions();
        expect(await advanced("eval", { expression: "3" })).toEqual({ result: 3 });
        expect(prompts).toHaveLength(3);
        expect(await advanced("screenshot", { labels: true })).toMatchObject({
          labels: expect.arrayContaining([
            expect.objectContaining({ ref: expect.any(String), index: 1 }),
          ]),
        });
        expect(await advanced("screenshot_diff")).toMatchObject({ baseline: true });
        await fixture.evaluate('document.body.style.backgroundColor="cyan"');
        expect((await advanced("screenshot_diff")).changedPixels).toBeGreaterThan(10);
        const pdf = await advanced("pdf");
        expect(fs.readFileSync(path.join(dataDir, String(pdf.path))).toString("ascii", 0, 4)).toBe(
          "%PDF",
        );
        const video = await advanced("recording", { seconds: 1 });
        expect(fs.readFileSync(path.join(dataDir, String(video.path))).toString("hex", 0, 4)).toBe(
          "1a45dfa3",
        );
        expect(video.frames).toBeGreaterThan(0);
        await advanced("emulate", { width: 480, height: 640, theme: "dark" });
        expect(await fixture.evaluate("innerWidth")).toBe(480);
        await advanced("emulate", { reset: true });
        const logs = advanced("console", { seconds: 1 });
        await fixture.waitForTimeout(350);
        await fixture.evaluate(() => {
          console.log("fixture event");
          console.log("token=private");
        });
        expect(await logs).toMatchObject({ messages: ["fixture event", "[redacted]"] });
        const demo = advanced("demonstrate", { seconds: 1 });
        await fixture.waitForTimeout(350);
        await fixture.evaluate(
          'document.querySelector("#next").addEventListener("click",event=>event.preventDefault(),{once:true})',
        );
        await fixture.locator("#next").click();
        expect(await demo).toMatchObject({ clicks: [expect.stringContaining("a:nth-child")] });
        await fixture.evaluate(`{
          const frame=document.createElement("iframe");
          frame.srcdoc='<button onclick="this.innerText=123">embedded</button>';
          const host=document.createElement("div");
          host.attachShadow({mode:"open"}).innerHTML='<button onclick="this.innerText=456">shadow</button>';
          document.body.prepend(host,frame);
        }`);
        await fixture.frameLocator("iframe").getByRole("button").waitFor();
        await expect(advanced("eval", { expression: "document.title" })).rejects.toThrow(
          "Protected field",
        );
        const nested = await call({ name: "synara_browser_read", arguments: { tabId } });
        for (const name of ["embedded", "shadow"]) {
          const ref = (nested.elements as { name: string; ref: string }[]).find(
            (item) => item.name === name,
          )?.ref;
          expect(ref).toBeTruthy();
          await call({ name: "synara_browser_click", arguments: { tabId, ref } });
        }
        const delta = await call({ name: "synara_browser_read", arguments: { tabId, diff: true } });
        expect(delta.elements).toMatchObject([{ name: "456" }, { name: "123" }]);
        await fixture.evaluate(`{
          document.querySelector("iframe").remove();
          const button=document.createElement("button");
          button.id="later";
          button.innerText="fetch later";
          button.onclick=()=>setTimeout(()=>{void fetch("/info").then(()=>{button.innerText="completed"})},140);
          document.body.prepend(button);
        }`);
        const box = await fixture.locator("#later").boundingBox();
        await call({
          name: "synara_browser_click",
          arguments: { tabId, x: Math.floor(box!.x + 5), y: Math.floor(box!.y + 5) },
        });
        expect(
          await call({ name: "synara_browser_read", arguments: { tabId, find: "COMPLETE" } }),
        ).toMatchObject({ elements: [{ name: "completed" }] });
        await call({ name: "synara_browser_close", arguments: { tabId } });
        const second = await launchProfile(path.join(dataDir, "second"));
        try {
          const pairing = await host.pair();
          const secondWorker =
            second.serviceWorkers()[0] ?? (await second.waitForEvent("serviceworker"));
          const secondOptions = await second.newPage();
          await secondOptions.goto(new URL("options.html", secondWorker.url()).href);
          await secondOptions.fill("#relayPort", String(pairing.port));
          await secondOptions.fill("#code", pairing.formatted);
          await secondOptions.click("#pair");
          await expect
            .poll(() => host.getPairingStatus().browsers.filter((b) => b.connected).length, {
              timeout: 15_000,
            })
            .toBe(2);
          const profiles = host.getPairingStatus().browsers;
          const secondId = profiles.find(
            (b) => b.profileId !== result.structuredContent?.profileId,
          )!.profileId;
          expect(new Set(profiles.map((b) => b.name)).size).toBe(2);
          const pinned = await Effect.runPromise(browse.handler({ url }, caller));
          expect(pinned.structuredContent?.text).toContain("Synara fixture home");
          const other = await Effect.runPromise(
            browse.handler({ url, profileId: secondId }, caller),
          );
          expect(other.structuredContent?.text).toContain("Sign in");
          for (const opened of [pinned, other])
            await call({
              name: "synara_browser_close",
              arguments: { tabId: opened.structuredContent?.tabId },
            });
          await second.close();
          await expect
            .poll(() => host.getPairingStatus().browsers.filter((b) => b.connected).length)
            .toBe(1);
          expect((await Effect.runPromise(browse.handler({ url }, caller))).isError).toBe(true);
          host.revoke(secondId);
          const back = await Effect.runPromise(
            browse.handler({ url, profileId: result.structuredContent?.profileId }, caller),
          );
          expect(back.structuredContent?.text).toContain("Synara fixture home");
          await call({
            name: "synara_browser_close",
            arguments: { tabId: back.structuredContent?.tabId },
          });
        } finally {
          await second.close();
        }
      } finally {
        await pipe.dispose();
        accountServer.closeAllConnections();
        await new Promise<void>((resolve) => accountServer.close(() => resolve()));
      }

      // Open and read a real tab.
      const opened = await call({
        name: "synara_browser_open",
        arguments: { id: "work-mail", url: `${site.origin}/`, read: true },
      });
      const tabId = opened.tabId as number;
      expect(tabId).toBeGreaterThan(0);
      expect(opened).toMatchObject({ id: "work-mail", existed: false });
      expect(opened.text).toContain("Synara fixture home");
      const home = await call({ name: "synara_browser_read", arguments: { tabId } });
      expect(home.title).toBe("Synara fixture");
      expect(String(home.text)).toContain("Synara fixture home");
      const link = (home.elements as Array<{ ref: string; tag: string }>).find(
        (element) => element.tag === "a",
      );
      expect(link?.ref).toBeDefined();

      // 2. Clicking navigates the real page.
      const account = await call({
        name: "synara_browser_click",
        arguments: { tabId, ref: link?.ref },
      });
      expect(account.url).toBe(`${site.origin}/account`);

      // 3. Typing reaches the page's own listeners.
      await call({
        name: "synara_browser_type",
        arguments: { tabId, selector: "#email", text: "agent@example.com" },
      });
      await call({ name: "synara_browser_click", arguments: { tabId, selector: "#signin" } });
      const signedIn = await call({ name: "synara_browser_read", arguments: { tabId } });
      expect(String(signedIn.text)).toContain("Signed in as agent@example.com");

      // A page update must not redirect an earlier ref to another control.
      type Controls = Array<{ ref: string; name: string }>;
      const controls = signedIn.elements as Controls;
      const email = controls.find((item) => item.name === "Email")!.ref;
      const signIn = controls.find((item) => item.name === "Sign in")!.ref;
      const accountPage = context.pages().find((item) => item.url() === account.url)!;
      await accountPage.evaluate(`
        document.body.insertAdjacentHTML("afterbegin", "<button>Sign in</button>");
        document.elementFromPoint = () => document.querySelector("button");
      `);
      const updated = await call({ name: "synara_browser_read", arguments: { tabId } });
      expect((updated.elements as Controls).map((item) => item.ref)).toEqual([
        expect.any(String),
        email,
        signIn,
      ]);
      await expect(
        call({ name: "synara_browser_click", arguments: { tabId, ref: link?.ref } }),
      ).rejects.toThrow(/stale.*synara_browser_read/);
      await expect(
        call({ name: "synara_browser_click", arguments: { tabId, text: "Sign in" } }),
      ).rejects.toThrow(/multiple matches/);
      await call({
        name: "synara_browser_type",
        arguments: { tabId, ref: email, text: "updated@example.test", clear: true },
      });
      await call({ name: "synara_browser_click", arguments: { tabId, ref: signIn } });
      expect(await accountPage.locator("#status").textContent()).toBe(
        "Signed in as updated@example.test",
      );

      await accountPage.evaluate(`
        const input = document.querySelector("#email");
        input.replaceWith(input.cloneNode());
        document.body.insertAdjacentHTML("beforeend", '<div id="overlay" style="position:fixed;inset:0;z-index:1"></div>');
      `);
      await expect(
        call({ name: "synara_browser_type", arguments: { tabId, ref: email, text: "wrong" } }),
      ).rejects.toThrow(/stale.*synara_browser_read/);
      await expect(
        call({ name: "synara_browser_click", arguments: { tabId, ref: signIn } }),
      ).rejects.toThrow(/covered/);
      await accountPage.evaluate(`
        delete document.elementFromPoint;
        document.getElementById("overlay").remove();
        document.getElementById("signin").textContent = "Sign out";
      `);
      await expect(
        call({ name: "synara_browser_click", arguments: { tabId, ref: signIn } }),
      ).rejects.toThrow(/stale.*synara_browser_read/);
      const refreshed = await call({ name: "synara_browser_read", arguments: { tabId } });
      const replacementEmail = (refreshed.elements as Controls).find(
        (item) => item.name === "Email",
      )!.ref;
      expect(replacementEmail).not.toBe(email);
      await call({
        name: "synara_browser_type",
        arguments: { tabId, ref: replacementEmail, text: "recovered", clear: true },
      });
      expect(await accountPage.locator("#email").inputValue()).toBe("recovered");

      // 4. Screenshots are real PNG bytes from the person's tab.
      const shot = await call({ name: "synara_browser_screenshot", arguments: { tabId } });
      const bytes = Buffer.from(String(shot.data), "base64");
      expect(bytes.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      expect(bytes.byteLength).toBeGreaterThan(1_000);

      const capture = async (target: Record<string, unknown>) => {
        const result = await call({
          name: "synara_browser_screenshot",
          arguments: { tabId, ...target },
        });
        const png = Buffer.from(String(result.data), "base64");
        return [png.readUInt32BE(16), png.readUInt32BE(20)];
      };
      // The shot must contain only the requested rectangle, even at a nonzero scroll offset.
      await accountPage.evaluate("document.body.style.minHeight='1800px'");
      const [, fullHeight] = await capture({ fullPage: true });
      expect(fullHeight).toBeGreaterThanOrEqual(1800);
      await accountPage.evaluate("document.body.style.minHeight=''");
      const clip = { x: 4, y: 8, width: 64, height: 32 };
      await expect(capture({ clip })).resolves.toEqual([64, 32]);
      await accountPage.evaluate(`
        const field = document.querySelector("#email");
        field.style.cssText = "position:absolute;left:20px;top:1300px;width:160px;height:30px;box-sizing:border-box;background:rgb(20,100,180)";
      `);
      const elementShot = await call({
        name: "synara_browser_screenshot",
        arguments: { tabId, ref: replacementEmail },
      });
      const pixel = await accountPage.evaluate(`(async () => {
        const image = new Image();
        image.src = "data:image/png;base64," + ${JSON.stringify(elementShot.data)};
        await image.decode();
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.drawImage(image, 0, 0);
        return Array.from(ctx.getImageData(145, 15, 1, 1).data);
      })()`);
      expect(pixel).toEqual([20, 100, 180, 255]);
      await expect(capture({ selector: "#email" })).resolves.toEqual([160, 30]);
      await expect(capture({ ref: email })).rejects.toThrow(/stale/);
      await expect(capture({ selector: "button" })).rejects.toThrow(/multiple matches/);
      await expect(capture({ clip, fullPage: true })).rejects.toThrow(/only one/);
      await expect(capture({ clip: { ...clip, width: 0 } })).rejects.toThrow(/viewport/);
      await expect(capture({ clip: null })).rejects.toThrow(/clip/);
      await expect(capture({ clip: { ...clip, y: 1_000_000 } })).rejects.toThrow(/viewport/);
      await expect(capture({ ref: replacementEmail, selector: "#email" })).rejects.toThrow(
        /only one/,
      );
      await expect(capture({ selector: "" })).rejects.toThrow(/Invalid screenshot target/);
      await expect(capture({ tabId: "invalid" })).rejects.toThrow(/Invalid tabId/);
      await accountPage.evaluate(`
        const widget = document.body.appendChild(document.createElement("div"));
        const otp = widget.attachShadow({ mode: "open" }).appendChild(document.createElement("input"));
        otp.autocomplete = "one-time-code";
        otp.style.cssText = "position:fixed;left:4px;top:8px;width:64px;height:32px";
      `);
      await expect(capture({ clip })).rejects.toThrow(/protected field/);

      // Navigation stays on the named tab. Another thread cannot see or use it.
      expect(account.urlChanged).toBe(true);
      const otherThread = (input: ToolCall) =>
        host.execute({ ...input, threadId: "thread-2", timeoutMs: 30_000 });
      await expect(
        otherThread({ name: "synara_browser_status", arguments: {} }),
      ).resolves.toMatchObject({ agentTabs: [] });
      await expect(
        otherThread({ name: "synara_browser_screenshot", arguments: { tabId, clip } }),
      ).rejects.toMatchObject({ code: "TabNotOwned" });
      await expect(
        otherThread({ name: "synara_browser_reload", arguments: { tabId } }),
      ).rejects.toMatchObject({ code: "TabNotOwned" });
      await expect(call({ name: "synara_browser_back", arguments: {} })).rejects.toMatchObject({
        code: "TabNotFound",
      });
      await expect(
        call({ name: "synara_browser_reload", arguments: { tabId } }),
      ).resolves.toMatchObject({
        tabId,
        title: "Account",
        urlChanged: false,
        loading: false,
      });
      const reloaded = await call({ name: "synara_browser_read", arguments: { tabId } });
      expect(String(reloaded.text)).toContain("Not signed in");

      // Use two names for the loopback fixture to test both direct and history policy.
      const local = new URL(site.origin);
      local.hostname = "localhost";
      const visit = (url: string) =>
        call({ name: "synara_browser_navigate", arguments: { tabId, url } });
      await expect(visit("file:///")).rejects.toMatchObject({ code: "SiteBlocked" });
      await expect(visit(local.href)).resolves.toMatchObject({
        tabId,
        title: "Synara fixture",
        url: local.href,
        urlChanged: true,
        loading: false,
      });
      host.updateSettings({ blockedHosts: [new URL(site.origin).hostname] });
      await expect(visit(site.origin)).rejects.toMatchObject({ code: "SiteBlocked" });
      await expect(
        call({ name: "synara_browser_back", arguments: { tabId } }),
      ).rejects.toMatchObject({
        code: "SiteBlocked",
      });
      await expect(
        call({ name: "synara_browser_read", arguments: { tabId } }),
      ).resolves.toMatchObject({ url: local.href });
      host.updateSettings({ blockedHosts: [] });
      await expect(
        call({ name: "synara_browser_back", arguments: { tabId } }),
      ).resolves.toMatchObject({
        tabId,
        url: `${site.origin}/account`,
        title: "Account",
        urlChanged: true,
      });
      await expect(
        call({ name: "synara_browser_forward", arguments: { tabId } }),
      ).resolves.toMatchObject({
        tabId,
        url: local.href,
        title: "Synara fixture",
        urlChanged: true,
      });
      await expect(call({ name: "synara_browser_forward", arguments: { tabId } })).rejects.toThrow(
        /No page to go forward/,
      );
      await expect(call({ name: "synara_browser_status", arguments: {} })).resolves.toMatchObject({
        agentTabs: [{ tabId, id: "work-mail", url: local.href, title: "Synara fixture" }],
      });

      const named = {
        name: "synara_browser_open",
        arguments: { id: "work-mail", url: site.origin },
      };
      await expect(call(named)).resolves.toMatchObject({ tabId, url: local.href, existed: true });
      // Two calls racing to create the same name cannot create two tabs.
      const [separate] = await Promise.all([
        otherThread(named) as Promise<{ tabId: number }>,
        expect(otherThread(named)).rejects.toThrow(/already being opened/),
      ]);
      expect(separate.tabId).not.toBe(tabId);
      expect(host.list("thread-2")).toHaveLength(1);
      await otherThread({ name: "synara_browser_close", arguments: { tabId: separate.tabId } });

      // The page records actual events, including any unintended repeats or blocked actions.
      const controlTab = await call({
        name: "synara_browser_open",
        arguments: { url: `${site.origin}/controls` },
      });
      const act = (name: string, args: Record<string, unknown> = {}) =>
        call({ name, arguments: { tabId: controlTab.tabId, ...args } });
      const initial = await act("synara_browser_wait", { url: `${site.origin}/controls` });
      const rest = await act("synara_browser_read", { textOffset: 3, elementOffset: 1 });
      expect(rest.elements).toEqual((initial.elements as Controls).slice(1));
      expect(rest.text).toBe(String(initial.text).slice(3));
      await expect(
        act("synara_browser_wait", { url: site.origin, selector: "#color" }),
      ).rejects.toThrow(/one of/);
      const refFor = (name: string) =>
        (initial.elements as Controls).find((item) => item.name === name)!.ref;
      const color = refFor("Color");
      expect(initial.elements).toContainEqual(
        expect.objectContaining({
          ref: color,
          options: [
            { label: "Red", value: "red", selected: true, disabled: false },
            { label: "Blue", value: "blue", selected: false, disabled: false },
            { label: "Gray", value: "gray", selected: false, disabled: true },
          ],
        }),
      );
      await expect(act("synara_browser_select", { ref: color, value: "gray" })).rejects.toThrow(
        /disabled/i,
      );
      await act("synara_browser_select", { ref: color, value: "blue" });
      const selected = await act("synara_browser_wait", {
        selector: "#color:has(option:checked[value=blue])",
      });
      expect(selected.elements).toContainEqual(expect.objectContaining({ ref: color }));
      const controlsPage = context.pages().find((item) => item.url() === controlTab.url)!;
      await controlsPage.evaluate(
        `const switcher=document.createElement('input'); switcher.id="switcher"; switcher.onfocus=()=>{switcher.type="password"};document.body.prepend(switcher)`,
      );
      await expect(
        act("synara_browser_type", { selector: "#switcher", text: "never insert" }),
      ).rejects.toThrow(/handoff/);
      expect(await controlsPage.locator("#switcher").inputValue()).toBe("");
      await controlsPage.locator("#switcher").evaluate((field) => field.remove());
      const search = refFor("Search");
      expect(await act("synara_browser_fill", { fields: { [search]: "batch" } })).toMatchObject({
        completed: 1,
      });
      expect(
        await act("synara_browser_execute", {
          steps: [
            { action: "press", arguments: { ref: search, key: "Shift+Home" } },
            { action: "type", arguments: { ref: search, text: "new", clear: true } },
          ],
        }),
      ).toMatchObject({ completed: 2 });
      await controlsPage.evaluate('document.querySelector("#color").multiple=true');
      const multi = (await act("synara_browser_read")).elements as Controls;
      await act("synara_browser_select", {
        ref: multi.find((item) => item.name === "Color")!.ref,
        values: ["blue", "red"],
      });
      expect(await controlsPage.locator("#color option:checked").count()).toBe(2);
      await controlsPage.evaluate('document.querySelector("#color").multiple=false');
      await expect(act("synara_browser_press", { ref: search, key: "Control+L" })).rejects.toThrow(
        /key|shortcut/i,
      );
      await expect(
        act("synara_browser_press", { ref: refFor("Password"), key: "Enter" }),
      ).rejects.toThrow(/synara_browser_handoff/);
      await act("synara_browser_press", { ref: search, key: "Enter" });
      const ready = await act("synara_browser_wait", { text: "Ready", timeoutMs: 2_500 });
      expect(String(ready.text)).toContain("Ready");
      expect(ready.elements).toContainEqual(expect.objectContaining({ ref: search }));

      const handle = refFor("Move");
      await expect(
        act("synara_browser_drag", { ref: handle, toRef: refFor("Covered") }),
      ).rejects.toThrow(/covered/i);
      await act("synara_browser_drag", { ref: handle, toRef: refFor("Destination") });
      await act("synara_browser_hover", { ref: refFor("Hover here") });
      expect(await controlsPage.locator("#hover").textContent()).toBe("Revealed");
      await act("synara_browser_scroll", { deltaY: 400 });
      expect(await controlsPage.evaluate("window.scrollY")).toBeGreaterThan(0);
      await act("synara_browser_scroll", { deltaY: -10000 });
      fs.writeFileSync(path.join(dataDir, "brief.txt"), "synthetic");
      const uploaded = await host.execute({
        name: "synara_browser_upload_file",
        arguments: { tabId: controlTab.tabId, ref: refFor("Attachment"), paths: ["brief.txt"] },
        threadId: THREAD,
        workspaceRoot: dataDir,
        timeoutMs: 30000,
      });
      expect(uploaded).toMatchObject({ files: ["brief.txt"] });
      await controlsPage.evaluate(`{
        const input=document.getElementById("file");
        input.value="";
        const button=document.createElement("button");
        button.id="attach-button";
        button.onclick=()=>input.click();
        button.innerText="Pick file";
        input.after(button);
      }`);
      expect(
        await host.execute({
          name: "synara_browser_upload_file",
          arguments: {
            tabId: controlTab.tabId,
            selector: "#attach-button",
            chooser: true,
            paths: ["brief.txt"],
          },
          threadId: THREAD,
          workspaceRoot: dataDir,
          timeoutMs: 10000,
        }),
      ).toMatchObject({ files: ["brief.txt"] });
      const [file, downloadResult] = await Promise.all([
        controlsPage.waitForEvent("download"),
        act("synara_browser_click", { ref: refFor("Receipt") }),
      ]);
      expect(file.suggestedFilename()).toBe("receipt.txt");
      expect(downloadResult.downloads).toEqual([
        { name: "receipt.txt", state: "completed", bytes: 7 },
      ]);
      expect(await controlsPage.locator("#events").textContent()).toBe(
        "input change-blue query-Home up input change-red query-Enter up start drop ",
      );
      await expect(act("synara_browser_wait", { text: "Missing", timeoutMs: 500 })).rejects.toThrow(
        /timed out|timeout/i,
      );

      const cancel = new AbortController();
      const waiting = host.execute({
        name: "synara_browser_wait",
        arguments: { tabId: controlTab.tabId, text: "Missing", timeoutMs: 5_000 },
        signal: cancel.signal,
        threadId: THREAD,
        timeoutMs: 10_000,
      });
      const timer = setTimeout(() => cancel.abort(), 100);
      try {
        await expect(waiting).rejects.toThrow(/abort|cancel/i);
      } finally {
        clearTimeout(timer);
      }
      // The person can navigate independently between two reads of the same tab.
      // A cached frame must never carry permission to the new site.
      await act("synara_browser_read");
      host.updateSettings({ blockedHosts: [local.hostname] });
      await controlsPage.goto(local.href);
      await expect(act("synara_browser_read")).rejects.toMatchObject({ code: "SiteBlocked" });
      host.updateSettings({ blockedHosts: [] });
      await act("synara_browser_close");

      const [popup, click] = await Promise.all([
        context.waitForEvent("page", { timeout: 10_000 }),
        call({ name: "synara_browser_click", arguments: { tabId, selector: "#popup" } }),
      ]);
      await popup.waitForURL(`${local.origin}/popup`);
      expect(click.popup).toEqual({ owned: false, note: expect.stringContaining("toolbar") });
      expect(host.list(THREAD).map((tab) => tab.tabId)).toEqual([tabId]);

      const adopted = await call({ name: "synara_browser_popup", arguments: { tabId } });
      expect(adopted.url).toBe(popup.url());
      await call({ name: "synara_browser_close", arguments: { tabId: adopted.tabId } });
      // 5. A login wall is handed to the person, who signs in and presses Continue.
      const loginOpened = await call({
        name: "synara_browser_open",
        arguments: { url: `${site.origin}/login` },
      });
      const loginTabId = loginOpened.tabId as number;
      const loginPage = await call({
        name: "synara_browser_read",
        arguments: { tabId: loginTabId },
      });
      expect(String(loginPage.text)).toContain("Sign in to continue");
      const page = context
        .pages()
        .find((candidate: Page) => candidate.url().startsWith(`${site.origin}/login`));
      expect(page).toBeDefined();
      await expect(capture({ tabId: loginTabId, selector: "#person-password" })).rejects.toThrow(
        /protected field/,
      );
      await expect(capture({ tabId: loginTabId })).rejects.toThrow(/protected field/);
      await expect(capture({ tabId: loginTabId, fullPage: true })).rejects.toThrow(
        /protected field/,
      );
      const passwordBox = await page!.locator("#person-password").boundingBox();
      expect(passwordBox).not.toBeNull();
      await expect(capture({ tabId: loginTabId, clip: passwordBox })).rejects.toThrow(
        /protected field/,
      );
      const pendingHandoff = call({
        name: "synara_browser_handoff",
        arguments: { tabId: loginTabId, message: "Sign in here, then press Continue." },
      });
      const continueButton = page!.getByRole("button", { name: "Continue" });
      await continueButton.waitFor({ timeout: 15_000 });
      await expect(capture({ tabId: loginTabId, clip })).rejects.toMatchObject({
        code: "HandoffRequired",
      });
      // A person must click into the page to sign in. During a handoff that click
      // must not return the tab before Continue.
      await page!.bringToFront();
      host.updateSettings({ blockedHosts: [local.hostname] });
      await page!.goto(local.href);
      expect(await continueButton.count()).toBe(0);
      await page!.goto(`${site.origin}/login?accessToken=test-sensitive#sensitive-session`);
      await continueButton.waitFor();
      await expect(
        call({ name: "synara_browser_read", arguments: { tabId: loginTabId } }),
      ).rejects.toMatchObject({ code: "HandoffRequired" });
      host.updateSettings({ blockedHosts: [] });
      await page!.fill("#person-email", "person@example.com");
      await page!.fill("#person-password", "not-a-real-password");
      await page!.click("#person-go");
      await continueButton.click();
      const handoff = await pendingHandoff;
      expect(handoff.resumed).toBe(true);
      expect(String(handoff.note)).toContain("synara_browser_read");

      // 6. The next action alone picks the tab back up: no resume verb, no controller.
      const after = await call({ name: "synara_browser_read", arguments: { tabId: loginTabId } });
      expect(String(after.text)).toContain("Welcome, person@example.com");
      expect(JSON.stringify(after.elements)).not.toContain("not-a-real-password");
      expect(JSON.stringify(after)).not.toMatch(/test-sensitive|sensitive-session/);
      expect(
        JSON.stringify(await call({ name: "synara_browser_status", arguments: {} })),
      ).not.toMatch(/test-sensitive|sensitive-session/);
      await expect(
        call({
          name: "synara_browser_type",
          arguments: { tabId: loginTabId, selector: "#person-password", text: "blocked" },
        }),
      ).rejects.toThrow(/synara_browser_handoff/);
      const clicked = await call({
        name: "synara_browser_click",
        arguments: { tabId: loginTabId, selector: "#person-go" },
      });
      expect(clicked.tabId).toBe(loginTabId);

      // 7. A handoff nobody answers expires: the card stops offering Continue, and the
      //    next action is refused rather than silently driving a page nobody lent.
      const expired = await call({
        name: "synara_browser_handoff",
        arguments: { tabId: loginTabId, timeoutMs: 1_500, message: "Confirm the payment." },
      });
      expect(expired).toMatchObject({ resumed: false, timedOut: true, stopped: "timeout" });
      await expect(page!.getByRole("button", { name: "Continue" }).count()).resolves.toBe(0);
      await expect(
        call({ name: "synara_browser_read", arguments: { tabId: loginTabId } }),
      ).rejects.toThrow(/synara_browser_handoff/);

      // 8. Outside a handoff, clicking into an agent-opened tab returns it to the person.
      const clickedOpen = await call({
        name: "synara_browser_open",
        arguments: { url: `${site.origin}/` },
      });
      const clickedTabId = clickedOpen.tabId as number;
      const clickedPage = context
        .pages()
        .find((candidate: Page) => candidate.url() === `${site.origin}/`);
      expect(clickedPage).toBeDefined();
      await clickedPage!.bringToFront();
      await expect
        .poll(
          async () =>
            (
              (await call({ name: "synara_browser_status", arguments: {} })).agentTabs as Array<{
                tabId: number;
              }>
            ).some((tab) => tab.tabId === clickedTabId),
          { timeout: 10_000 },
        )
        .toBe(false);
      await expect(
        call({ name: "synara_browser_read", arguments: { tabId: clickedTabId } }),
      ).rejects.toThrow(/not an agent tab/);

      // 9. A reconnect must not reclaim a returned tab or repeat an open.
      const pageCount = context.pages().length;
      const beforeReconnect = connections;
      await options.click("#reconnect");
      await expect
        .poll(
          () => connections > beforeReconnect && host.getPairingStatus().browsers[0]?.connected,
          {
            timeout: 10_000,
          },
        )
        .toBe(true);
      expect(host.list(THREAD).some((tab) => tab.tabId === clickedTabId)).toBe(false);
      expect(host.list(THREAD).some((tab) => tab.tabId === tabId)).toBe(true);

      // Terminate just this profile's extension worker. The options poll wakes a new one.
      const session = await context.newCDPSession(options);
      const targets = await session.send("Target.getTargets");
      const target = targets.targetInfos.find(
        (candidate) => candidate.type === "service_worker" && candidate.url === worker.url(),
      );
      expect(target).toBeDefined();
      const beforeRestart = connections;
      await session.send("Target.closeTarget", { targetId: target!.targetId });
      await session.detach();
      await expect
        .poll(() => connections > beforeRestart && host.getPairingStatus().browsers[0]?.connected, {
          timeout: 15_000,
        })
        .toBe(true);
      expect(context.pages()).toHaveLength(pageCount);
      expect(host.list(THREAD).some((tab) => tab.tabId === clickedTabId)).toBe(false);
      expect(await call({ name: "synara_browser_read", arguments: { tabId } })).toMatchObject({
        tabId,
      });

      await expect(call(named)).resolves.toMatchObject({ tabId, url: local.href, existed: true });
      host.updateSettings({ blockedHosts: [local.hostname] });
      await expect(call(named)).rejects.toMatchObject({ code: "SiteBlocked" });
      await expect(call({ name: "synara_browser_read", arguments: { tabId } })).rejects.toThrow(
        /blocked in Synara Browser settings/,
      );

      const saved = await call({
        name: "synara_browser_open",
        arguments: { id: "recovery", keepOpen: true },
      });
      const [browser] = host.getPairingStatus().browsers;
      expect(browser?.connected).toBe(true);
      await host.stop();
      restarted = new BrowserExtensionHost({ dataDir, port: minted.port });
      expect(restarted.getPairingStatus().browsers).toEqual([{ ...browser, connected: false }]);
      expect(restarted.port).toBeNull();
      // The first call starts the relay. Do not wait for authentication in the test.
      const reopened = await restarted.execute({
        name: "synara_browser_open",
        arguments: {},
        timeoutMs: 30_000,
        threadId: THREAD,
      });
      expect(reopened).toMatchObject({ profileId: browser!.profileId, existed: false });
      expect(restarted.port).toBe(minted.port);
      expect(restarted.list(THREAD)).toHaveLength(2);
      expect(restarted.list("another")).toHaveLength(0);
      expect(
        await restarted.execute({
          threadId: THREAD,
          name: "synara_browser_open",
          arguments: { id: "recovery" },
          timeoutMs: 5000,
        }),
      ).toMatchObject({ tabId: saved.tabId, existed: true });
      await options.click("#unpair");
      await expect.poll(() => restarted?.getPairingStatus().browsers).toEqual([]);
      await expect.poll(() => options.locator("#state").textContent()).toBe("Not paired");

      const replacement = await restarted.pair();
      await options.fill("#code", replacement.formatted);
      await options.click("#pair");
      await expect
        .poll(() => restarted?.getPairingStatus().browsers[0]?.connected, { timeout: 10_000 })
        .toBe(true);
      expect(restarted.revoke(browser!.profileId)).toBe(true);
      expect(restarted.getPairingStatus().browsers).toEqual([]);
      await expect
        .poll(async () => options.locator("#state").textContent(), { timeout: 10_000 })
        .toBe("Not paired");
      await expect
        .poll(async () => options.locator("#error").textContent(), { timeout: 10_000 })
        .toContain("Pairing revoked in Synara");
      await restarted.stop();
    } finally {
      await host.stop();
      await restarted?.stop();
      await context.close();
      await site.close();
      fs.rmSync(profileDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  },
  180_000,
);

const firefoxPort = Number(process.env.SYNARA_FIREFOX_E2E_PORT);
it.skipIf(!firefoxPort)(
  "drives only a newly opened Firefox BiDi tab",
  async () => {
    const site = await serve();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-bidi-"));
    const host = new BrowserExtensionHost({ dataDir, port: 0 });
    const call = (action: string, args: Record<string, unknown>) =>
      host.execute({
        threadId: THREAD,
        name: "synara_browser_" + action,
        arguments: args,
        timeoutMs: 10000,
      }) as Promise<Record<string, unknown>>;
    try {
      const profileId = await host.connectFirefox(firefoxPort);
      expect(host.list(THREAD)).toHaveLength(0);
      const { tabId } = await call("open", {
        profileId,
        url: site.origin + "/account",
        read: true,
      });
      expect(tabId).toBeTypeOf("number");
      expect(await call("read", { tabId })).toMatchObject({
        text: expect.stringContaining("Not signed in"),
      });
      await expect(
        host.execute({
          threadId: "other",
          name: "synara_browser_read",
          arguments: { tabId },
          timeoutMs: 3000,
        }),
      ).rejects.toThrow("not an agent tab");
      await call("type", { tabId, selector: "#email", text: "fixture" });
      await call("click", { tabId, selector: "#signin" });
      expect(await call("read", { tabId })).toMatchObject({
        text: expect.stringContaining("Signed in as fixture"),
      });
      expect((await call("screenshot", { tabId })).data).toMatch(/^iVBOR/);
      await call("reload", { tabId });
      expect(await call("read", { tabId })).toMatchObject({
        text: expect.stringContaining("Not signed in"),
      });
      await call("navigate", { tabId, url: site.origin + "/login" });
      expect(await call("handoff", { tabId, wait: false })).toMatchObject({ stopped: "pending" });
      await expect(call("read", { tabId })).rejects.toThrow("with the person");
      await call("close", { tabId });
      expect(host.revoke(profileId)).toBe(true);
      expect(host.getPairingStatus().browsers).toHaveLength(0);
    } finally {
      await host.stop();
      await site.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  },
  60000,
);
