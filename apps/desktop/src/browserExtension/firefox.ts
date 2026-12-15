// A session-only Firefox adapter. Only the trusted Settings IPC may initiate a
// loopback connection. No tab enumeration, default-profile persistence or access
// to contexts that weren't created by this session.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { WebSocket } from "ws";
import { showHandoffCard } from "../../extension/src/handoff.js";
import { ExtensionLink, ExtensionRpcError } from "./link.ts";
import {
  EXTENSION_PROTOCOL_VERSION,
  isJsonObject,
  type ExtensionCommandMethod,
  type JsonObject,
} from "./wire.ts";

type Fields = Record<string, unknown>;
interface FirefoxTab {
  context: string;
  paused: boolean;
  realms: Map<number, string>;
  handoff?: string;
}
const keys: Record<string, string> = {
  Tab: "\uE004",
  Delete: "\uE017",
  Backspace: "\uE003",
  PageUp: "\uE00E",
  PageDown: "\uE00F",
  Enter: "\uE007",
  Escape: "\uE00C",
  Space: "\uE00D",
  End: "\uE010",
  Home: "\uE011",
  ArrowLeft: "\uE012",
  ArrowUp: "\uE013",
  ArrowRight: "\uE014",
  ArrowDown: "\uE015",
};

export async function connectFirefox(port: number, closed: (link: ExtensionLink) => void) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("Invalid Firefox port.");
  const socket = new WebSocket("ws://127.0.0.1:" + port + "/session", {
    handshakeTimeout: 5000,
    maxPayload: 32 * 1024 * 1024,
  });
  socket.on("error", () => socket.terminate());
  try {
    await once(socket, "open");
    const link = new FirefoxLink(socket, port);
    socket.once("close", () => {
      link.close();
      closed(link);
    });
    await link.startSession();
    return link;
  } catch (error) {
    socket.terminate();
    throw error;
  }
}

class FirefoxLink extends ExtensionLink {
  private readonly requests = new Map<number, (error?: string, reply?: Fields) => void>();
  private readonly tabs = new Map<number, FirefoxTab>();
  private counter = 0;
  constructor(
    private readonly transport: WebSocket,
    port: number,
  ) {
    super(transport, {
      profileId: "bidi-" + randomUUID(),
      name: "Firefox · " + port,
      browser: "Firefox",
      protocolVersion: EXTENSION_PROTOCOL_VERSION,
      capabilities: new Set(["bidi"]),
    });
    transport.on("message", (bytes) => {
      let event: unknown;
      try {
        event = JSON.parse(bytes.toString());
      } catch {
        return;
      }
      if (!isJsonObject(event)) return;
      if (typeof event.id === "number") {
        this.requests.get(event.id)?.(
          event.type === "success" ? undefined : String(event.error),
          isJsonObject(event.result) ? event.result : {},
        );
        return;
      }
      if (!isJsonObject(event.params)) return;
      for (const [tabId, tab] of this.tabs) {
        if (tab.context !== event.params.context) continue;
        if (event.method === "browsingContext.contextDestroyed") {
          this.tabs.delete(tabId);
          this.handleMessage(JSON.stringify({ method: "tabs.removed", params: { tabId } }));
        } else if (event.method === "browsingContext.load" && tab.handoff) {
          this.pageStatus(tabId, tab.handoff, "navigated");
        }
      }
    });
  }
  async startSession() {
    const result = await this.request(
      "session.new",
      { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: "ignore" } } } },
      6000,
    );
    if (!isJsonObject(result.capabilities) || result.capabilities.browserName !== "firefox")
      throw new Error("Expected a Firefox session.");
  }
  override close(code = 1000, reason = "Closed") {
    if (this.isOpen)
      this.transport.send(
        JSON.stringify({ id: ++this.counter, method: "session.end", params: {} }),
      );
    this.tabs.clear();
    for (const finish of this.requests.values()) finish("Disconnected");
    super.close(code, reason);
  }
  private request(method: string, params: Fields, timeout = 30000): Promise<Fields> {
    if (!this.isOpen) throw new Error("Firefox disconnected.");
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish("timeout"), timeout);
      const finish = (error?: string, result?: Fields) => {
        clearTimeout(timer);
        this.requests.delete(id);
        if (error)
          reject(
            new ExtensionRpcError(
              error === "timeout" ? "timeout" : "remote",
              method + " failed (" + error + ")",
            ),
          );
        else resolve(result ?? {});
      };
      this.requests.set(id, finish);
      this.transport.send(JSON.stringify({ id, method, params }), (error) => {
        if (error) finish("Send failed");
      });
    });
  }
  override async call<T = unknown>(
    method: ExtensionCommandMethod,
    params?: JsonObject,
  ): Promise<T> {
    return (await this.command(method, params ?? {})) as T;
  }
  private async command(method: ExtensionCommandMethod, args: Fields): Promise<unknown> {
    if (method === "ping") return await this.request("session.status", {}, 6000);
    if (method === "tabs.create") {
      const { context } = await this.request("browsingContext.create", {
        type: "tab",
        background: true,
      });
      if (typeof context !== "string") throw new Error("Firefox returned no tab.");
      const id = ++this.counter;
      const tabId = this.tabIds.fromBrowser(this.profileId, id);
      this.tabs.set(id, { context, paused: false, realms: new Map() });
      try {
        await this.request("session.subscribe", {
          events: ["browsingContext.contextDestroyed", "browsingContext.load"],
          contexts: [context],
        });
        if (args.url !== "about:blank")
          await this.request("browsingContext.navigate", {
            context,
            url: args.url,
            wait: "interactive",
          });
        return { tabId };
      } catch (error) {
        this.tabs.delete(id);
        await this.request("browsingContext.close", { context }).catch(() => undefined);
        throw error;
      }
    }
    const local = this.tabIds.toBrowser(this.profileId, Number(args.tabId));
    const tab = this.tabs.get(local);
    if (!tab) throw new Error("Firefox tab unavailable.");
    const { context } = tab;
    if (method === "tabs.inspect") {
      const { contexts } = await this.request("browsingContext.getTree", {
        root: context,
        maxDepth: 0,
      });
      if (!Array.isArray(contexts) || contexts[0]?.context !== context)
        throw new Error("Firefox tab unavailable.");
      return { url: contexts[0].url };
    }
    if (method === "tabs.remove") {
      await this.request("browsingContext.close", { context });
      this.tabs.delete(local);
      return {};
    }
    if (method === "tabs.keepOpen") return {};
    if (method === "debugger.attach") {
      tab.paused = false;
      delete tab.handoff;
      return {};
    }
    if (method === "debugger.detach") {
      tab.paused = true;
      return {};
    }
    if (method === "pageStatus.set" && tab.paused) {
      const handoff = String(args.handoffId);
      if (args.state === "waiting") tab.handoff = handoff;
      else delete tab.handoff;
      const values = JSON.stringify([args.message ?? "", handoff, args.state, args.url]);
      const target = { context, sandbox: "synara-handoff" };
      const expression = `globalThis.synaraContinue=null;(${showHandoffCard.toString()})(...${values}, id=>globalThis.synaraContinue=id)`;
      const reply = await this.request("script.evaluate", {
        target,
        expression,
        awaitPromise: false,
      });
      if (reply.type === "exception") throw new Error("Could not show handoff.");
      if (tab.handoff === handoff && typeof reply.realm === "string")
        void this.waitForContinue(local, tab, handoff, reply.realm);
      return {};
    }
    if (method === "debugger.sendCommand" && !tab.paused && isJsonObject(args.params))
      return await this.cdp(tab, String(args.method), args.params);
    throw new Error("This action requires the Chromium extension.");
  }
  private pageStatus(tabId: number, handoffId: string, state: string) {
    this.handleMessage(
      JSON.stringify({ method: "pageStatus", params: { tabId, handoffId, state } }),
    );
  }
  private async waitForContinue(local: number, tab: FirefoxTab, handoff: string, realm: string) {
    while (this.tabs.get(local) === tab && tab.handoff === handoff) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (tab.handoff !== handoff || this.tabs.get(local) !== tab) return;
      const answer = await this.request("script.evaluate", {
        target: { context: tab.context, sandbox: "synara-handoff" },
        expression: "globalThis.synaraContinue",
        awaitPromise: false,
      }).catch(() => null);
      if (!answer || answer.realm !== realm) return;
      if (isJsonObject(answer.result) && answer.result.value === handoff) {
        delete tab.handoff;
        this.pageStatus(local, handoff, "attached");
      }
    }
  }
  private async cdp(tab: FirefoxTab, method: string, p: Fields): Promise<unknown> {
    const { context } = tab;
    const sandbox = "synara-browser";
    switch (method) {
      case "Page.getFrameTree": {
        const result = await this.request("script.evaluate", {
          target: { context, sandbox },
          expression: "true",
          awaitPromise: false,
        });
        return { frameTree: { frame: { id: context, loaderId: result.realm } } };
      }
      case "Page.createIsolatedWorld": {
        const { result } = await this.request("script.evaluate", {
          target: { context, sandbox },
          expression: "globalThis.synaraDocument??=" + JSON.stringify(randomUUID()),
          awaitPromise: false,
        });
        const realm = isJsonObject(result) ? result.value : undefined;
        if (typeof realm !== "string") throw new Error("No Firefox realm.");
        for (const [executionContextId, existing] of tab.realms)
          if (existing === realm) return { executionContextId };
        const executionContextId = ++this.counter;
        tab.realms.clear();
        tab.realms.set(executionContextId, realm);
        return { executionContextId };
      }
      case "Runtime.evaluate": {
        if (p.returnByValue !== true) throw new Error("Firefox object handles are unavailable.");
        const realm = tab.realms.get(Number(p.contextId));
        if (p.contextId !== undefined && !realm) throw new Error("Document replaced.");
        const guard = realm ? "globalThis.synaraDocument===" + JSON.stringify(realm) + " && " : "";
        const result = await this.request("script.evaluate", {
          target: { context, sandbox },
          expression: guard + "JSON.stringify((" + p.expression + "))",
          awaitPromise: false,
        });
        if (
          result.type === "exception" ||
          !isJsonObject(result.result) ||
          typeof result.result.value !== "string"
        )
          throw new Error("Could not evaluate the Firefox document.");
        return { result: { value: JSON.parse(result.result.value) } };
      }
      case "Page.navigate":
        await this.request("browsingContext.navigate", {
          context,
          url: p.url,
          wait: "interactive",
        });
        return {};
      case "Page.reload":
        await this.request("browsingContext.reload", { context, wait: "interactive" });
        return {};
      case "Page.handleJavaScriptDialog":
        return await this.request("browsingContext.handleUserPrompt", {
          context,
          accept: p.accept,
          userText: p.promptText,
        });
      case "Page.getLayoutMetrics":
        return { cssVisualViewport: { zoom: 1 } };
      case "Page.captureScreenshot":
        return await this.request("browsingContext.captureScreenshot", {
          context,
          origin: p.captureBeyondViewport ? "document" : "viewport",
          ...(isJsonObject(p.clip)
            ? {
                clip: {
                  type: "box",
                  x: p.clip.x,
                  y: p.clip.y,
                  width: p.clip.width,
                  height: p.clip.height,
                },
              }
            : {}),
        });
      case "Input.dispatchMouseEvent": {
        const move = {
          type: "pointerMove",
          x: Math.round(Number(p.x)),
          y: Math.round(Number(p.y)),
          duration: 0,
        };
        const actions =
          p.type === "mouseMoved"
            ? [move]
            : [move, { type: p.type === "mousePressed" ? "pointerDown" : "pointerUp", button: 0 }];
        return await this.request("input.performActions", {
          context,
          actions: [
            { type: "pointer", id: "pointer", parameters: { pointerType: "mouse" }, actions },
          ],
        });
      }
      case "Input.dispatchKeyEvent":
      case "Input.insertText": {
        if (p.modifiers) throw new Error("Key combinations require Chromium.");
        const actions =
          method === "Input.insertText"
            ? Array.from(String(p.text)).flatMap((value) => [
                { type: "keyDown", value },
                { type: "keyUp", value },
              ])
            : [{ type: p.type === "keyUp" ? "keyUp" : "keyDown", value: keys[String(p.code)] }];
        return await this.request("input.performActions", {
          context,
          actions: [{ type: "key", id: "keyboard", actions }],
        });
      }
      default:
        throw new Error("This action requires the Chromium extension.");
    }
  }
}
