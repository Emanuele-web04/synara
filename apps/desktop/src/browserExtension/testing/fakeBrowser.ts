// FILE: browserExtension/testing/fakeBrowser.ts
// Purpose: TEST-ONLY. A scripted stand-in for the extension's half of the wire, used
//          by the relay, controller and pipe tests. It implements pairing
//          independently of the relay's own code and emulates the debugger surface,
//          including refusing CDP on a tab it is not attached to.
// Layer: Desktop browser extension relay (test support)

import * as Crypto from "node:crypto";

import { WebSocket } from "ws";

import { PAIRING_CONTEXT } from "../wire.ts";

export const EXTENSION_ORIGIN = "chrome-extension://dichgmallcnchpjknlpgeeffljhkbbeo";

export interface FakeBrowserOptions {
  readonly profileId: string;
  readonly port: number;
  readonly token?: string;
  readonly code?: string;
  readonly origin?: string;
}

export interface RecordedCommand {
  readonly id: number;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

const PAGE = {
  url: "https://example.test/",
  title: "Example",
  readyState: "complete",
  text: "hello from the fixture",
  textTruncated: false,
  elements: [],
  elementsTruncated: false,
};

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function hmac(value: string | Uint8Array, message: string | Uint8Array): string {
  return Crypto.createHmac("sha256", value).update(message).digest("base64url");
}

function relatedRequests(
  requests: Array<Record<string, unknown>>,
  params: Record<string, unknown>,
): Array<Record<string, unknown>> {
  const limit = typeof params.limit === "number" ? params.limit : 50;
  const failedOnly = params.failedOnly === true;
  return requests
    .filter(
      (request) =>
        !failedOnly ||
        request.failure !== undefined ||
        (typeof request.status === "number" && request.status >= 400),
    )
    .slice(-limit);
}

function endpoint(port: number): string {
  return `127.0.0.1:${port}/extension`;
}

function codeMaterial(code: string): string {
  return Crypto.pbkdf2Sync(code, `${PAIRING_CONTEXT}|code`, 100_000, 32, "sha256").toString("hex");
}

function tokenProof(
  token: string,
  role: "relay" | "extension",
  port: number,
  ownNonce: string,
  peerNonce: string,
): string {
  return hmac(token, `${PAIRING_CONTEXT}|${role}|${endpoint(port)}|${peerNonce}|${ownNonce}`);
}

function sessionKey(
  material: string,
  secret: Uint8Array,
  transcript: {
    extensionNonce: string;
    relayNonce: string;
    extensionKey: string;
    relayKey: string;
  },
  port: number,
): Uint8Array {
  const text = `${PAIRING_CONTEXT}|session|${endpoint(port)}|${transcript.extensionNonce}|${transcript.relayNonce}|${transcript.extensionKey}|${transcript.relayKey}|`;
  const message = Buffer.concat([Buffer.from(text, "utf8"), Buffer.from(secret)]);
  return new Uint8Array(Crypto.createHmac("sha256", material).update(message).digest());
}

export class FakeBrowser {
  readonly commands: RecordedCommand[] = [];
  /** Resolves with the close code, so a test can await the refusal it expects. */
  readonly closed: Promise<number | undefined>;
  readonly attached = new Set<number>();
  /** Tabs a handoff released: the worker still refuses CDP on them. */
  readonly handedOff = new Set<number>();
  readonly downloadsArmed = new Set<number>();
  /** What the page's file input holds after an attach. */
  attachedFiles: string[] = [];
  /** Requests the tab made, as the worker would summarise them. */
  readonly requests: Array<Record<string, unknown>> = [];
  /** When set, the next trusted click produces this download, as a real page would. */
  autoDownload: { name: string; path: string; bytes?: number } | undefined;
  readonly overlayShown = new Set<number>();
  token: string | undefined;
  authenticated = false;
  closeCode: number | undefined;
  nextTabId = 100;
  readonly tabUrls = new Map<number, string>();
  readonly pendingTabUrls = new Map<number, string>();
  readonly redirects = new Map<string, string>();
  /** Awaited before a CDP command is answered, so a test can start a handoff mid-flight. */
  beforeCdp: ((method: string) => Promise<void>) | undefined;

  private readonly socket: WebSocket;
  private readonly nonce = b64url(Crypto.randomBytes(32));
  private readonly replies = new Map<number, (value: unknown) => void>();
  private nextId = 1;
  private readonly options: FakeBrowserOptions;
  private settle: (() => void) | undefined;
  private fail: ((error: Error) => void) | undefined;
  private ecdh: Crypto.ECDH | undefined;
  private session: { key: Uint8Array; relayNonce: string } | undefined;

  constructor(options: FakeBrowserOptions) {
    this.options = options;
    this.socket = new WebSocket(`ws://127.0.0.1:${options.port}/extension`, {
      origin: options.origin ?? EXTENSION_ORIGIN,
    });
    this.socket.on("message", (data) => {
      void this.onMessage(String(data)).catch((error: unknown) => {
        console.error("fake browser failed:", error);
      });
    });
    this.closed = new Promise((resolve) => {
      this.socket.on("close", (code) => {
        this.closeCode = code;
        this.fail?.(new Error(`closed ${code}`));
        resolve(code);
      });
    });
    this.socket.on("error", (error) => this.fail?.(error));
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", reject);
    });
    const ecdh = this.options.code ? Crypto.createECDH("prime256v1") : undefined;
    ecdh?.generateKeys();
    this.ecdh = ecdh;
    this.send({
      method: "hello",
      params: {
        protocolVersion: 3,
        version: "0.1.0",
        profileId: this.options.profileId,
        profileName: "Test",
        pairing: {
          nonce: this.nonce,
          mode: this.options.token ? "token" : "code",
          ...(ecdh ? { ecdh: b64url(ecdh.getPublicKey()) } : {}),
        },
      },
    });
  }

  async waitForAuthentication(): Promise<void> {
    if (this.authenticated) return;
    await new Promise<void>((resolve, reject) => {
      this.settle = resolve;
      this.fail = reject;
      if (this.authenticated) resolve();
    });
  }

  /** Sends an event to the relay, as the real worker does after a UI action. */
  emit(method: string, params: Record<string, unknown>): void {
    this.send({ method, params });
  }

  close(code = 1000, reason = "closed"): void {
    this.socket.close(code, reason);
  }

  /** Rejects if the connection drops, resolves with the close code when it does. */
  async waitForClose(): Promise<number | undefined> {
    return await this.closed;
  }

  private send(value: Record<string, unknown>): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(value));
  }

  private async onMessage(raw: string): Promise<void> {
    const message = JSON.parse(raw) as {
      method?: string;
      params?: Record<string, unknown>;
      id?: number;
      result?: unknown;
    };
    if (message.method === "auth.challenge") {
      const relayNonce = String(message.params?.nonce ?? "");
      if (this.options.token) {
        const expected = tokenProof(
          this.options.token,
          "relay",
          this.options.port,
          relayNonce,
          this.nonce,
        );
        if (expected !== message.params?.proof) throw new Error("relay proof mismatch");
        this.send({
          method: "auth.response",
          params: {
            proof: tokenProof(
              this.options.token,
              "extension",
              this.options.port,
              this.nonce,
              relayNonce,
            ),
          },
        });
        return;
      }
      if (!this.ecdh || !this.options.code) throw new Error("no code exchange state");
      const relayKey = String(message.params?.ecdh ?? "");
      const secret = new Uint8Array(this.ecdh.computeSecret(Buffer.from(relayKey, "base64url")));
      const key = sessionKey(
        codeMaterial(this.options.code),
        secret,
        {
          extensionNonce: this.nonce,
          relayNonce,
          extensionKey: b64url(this.ecdh.getPublicKey()),
          relayKey,
        },
        this.options.port,
      );
      this.session = { key, relayNonce };
      this.send({
        method: "auth.code",
        params: { proof: hmac(key, `${PAIRING_CONTEXT}|proof|extension`) },
      });
      return;
    }
    if (message.method === "auth.token" && this.session) {
      if (hmac(this.session.key, `${PAIRING_CONTEXT}|proof|relay`) !== message.params?.proof) {
        throw new Error("token proof mismatch");
      }
      const mask = Crypto.createHmac("sha256", this.session.key)
        .update(`${PAIRING_CONTEXT}|wrap`)
        .digest();
      const bytes = Buffer.from(String(message.params?.wrapped ?? ""), "base64url");
      this.token = b64url(new Uint8Array(bytes.map((byte, index) => byte ^ (mask[index] ?? 0))));
      this.send({
        method: "auth.response",
        params: {
          proof: tokenProof(
            this.token,
            "extension",
            this.options.port,
            this.nonce,
            this.session.relayNonce,
          ),
        },
      });
      return;
    }
    if (message.method === "welcome") {
      this.authenticated = true;
      this.settle?.();
      return;
    }
    if (typeof message.id === "number" && typeof message.method === "string") {
      const params = message.params ?? {};
      this.commands.push({ id: message.id, method: message.method, params });
      const outcome = await this.run(message.method, params);
      // The real worker answers `{id, error}` when a Chrome call throws, and only
      // `{id, result}` otherwise; the relay depends on that distinction.
      if (typeof outcome === "object" && outcome !== null && "__error" in outcome) {
        this.send({ id: message.id, error: String((outcome as { __error: unknown }).__error) });
      } else {
        this.send({ id: message.id, result: outcome });
      }
    }
  }

  /** Emulates the worker, including the debugger's refusal to run CDP on a detached tab. */
  private async run(method: string, params: Record<string, unknown>): Promise<unknown> {
    const tabId = typeof params.tabId === "number" ? params.tabId : undefined;
    switch (method) {
      case "ping":
        return {};
      case "debugger.attach":
        if (tabId !== undefined) {
          this.attached.add(tabId);
          this.handedOff.delete(tabId);
        }
        return {};
      case "debugger.detach":
        if (tabId !== undefined) this.attached.delete(tabId);
        if (tabId !== undefined && params.keep === true) this.handedOff.add(tabId);
        if (params.keep !== true && tabId !== undefined) {
          this.emit("debugger.detached", { tabId, reason: "detached" });
        } else if (tabId !== undefined) {
          this.emit("debugger.detached", { tabId, reason: "detached", keep: true });
        }
        return {};
      case "debugger.sendCommand": {
        if (tabId === undefined || !this.attached.has(tabId)) {
          return { __error: "Debugger is not attached to the tab." };
        }
        const cdp = String(params.method ?? "");
        const cdpParams = (params.params ?? {}) as Record<string, unknown>;
        await this.beforeCdp?.(cdp);
        // Mirrors the worker: a handed-off tab answers no CDP at all, including a
        // command the relay issued before the handoff began.
        if (this.handedOff.has(tabId)) {
          return { __error: "The tab is with the person." };
        }
        if (cdp === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
        if (cdp === "Page.createIsolatedWorld") return { executionContextId: 1 };
        if (cdp === "Runtime.evaluate") {
          const expression = String(
            (params.params as { expression?: unknown } | undefined)?.expression ?? "",
          );
          // The controller polls `document.readyState` while waiting for a load.
          if (expression.trim() === "document.readyState") return { result: { value: "complete" } };
          // A file input is resolved to an object id, then read back.
          if (expression.includes("return element;")) return { result: { objectId: "element-1" } };
          if (expression.includes("Array.from(element.files"))
            return { result: { value: { names: this.attachedFiles } } };
          return { result: { value: PAGE } };
        }
        if (cdp === "Page.setFileInputFiles") {
          const files = (params.params as { files?: unknown } | undefined)?.files;
          this.attachedFiles = Array.isArray(files)
            ? files.map((file) => String(file).split("/").pop() ?? "")
            : [];
          return {};
        }
        if (cdp === "Runtime.releaseObject") return {};
        if (
          cdp === "Input.dispatchMouseEvent" &&
          cdpParams.type === "mouseReleased" &&
          this.autoDownload
        ) {
          const file = this.autoDownload;
          this.autoDownload = undefined;
          this.startDownload(tabId, file);
        }
        if (cdp === "Page.captureScreenshot") {
          return { data: Buffer.from("fake-png", "utf8").toString("base64") };
        }
        if (cdp === "Page.navigate") {
          const url = String((params.params as { url?: unknown } | undefined)?.url ?? "");
          this.tabUrls.set(tabId, this.redirects.get(url) ?? url);
          return { frameId: "frame-1" };
        }
        return {};
      }
      case "tabs.create": {
        const id = this.nextTabId;
        this.nextTabId += 1;
        this.tabUrls.set(id, typeof params.url === "string" ? params.url : "about:blank");
        return { tabId: id };
      }
      case "tabs.inspect":
        return tabId === undefined
          ? {}
          : { url: this.tabUrls.get(tabId), pendingUrl: this.pendingTabUrls.get(tabId) };
      case "tabs.remove":
        if (tabId !== undefined) {
          this.attached.delete(tabId);
          this.tabUrls.delete(tabId);
          this.pendingTabUrls.delete(tabId);
          this.emit("tabs.removed", { tabId });
        }
        return {};
      case "network.list":
        return {
          requests: relatedRequests(this.requests, params),
        };
      case "downloads.arm":
        if (tabId !== undefined) this.downloadsArmed.add(tabId);
        return {};
      case "downloads.disarm":
        if (tabId !== undefined) this.downloadsArmed.delete(tabId);
        return {};
      case "pageStatus.set":
        // A terminal card is a notice, not a live request: only `waiting` holds an overlay.
        if (tabId !== undefined) {
          if (params.state === undefined || params.state === "waiting")
            this.overlayShown.add(tabId);
          else this.overlayShown.delete(tabId);
        }
        return {};
      case "pageStatus.clear":
        if (tabId !== undefined) this.overlayShown.delete(tabId);
        return {};
      default:
        return {};
    }
  }

  /** Emits the two download events Chrome sends for one finished file. */
  startDownload(tabId: number, file: { name: string; path: string; bytes?: number }): void {
    if (!this.downloadsArmed.has(tabId)) return;
    const guid = `guid-${this.nextTabId}-${file.name}`;
    this.emit("debugger.event", {
      tabId,
      method: "Browser.downloadWillBegin",
      params: { guid, url: "https://example.test/private-token", suggestedFilename: file.name },
    });
    this.emit("debugger.event", {
      tabId,
      method: "Browser.downloadProgress",
      params: {
        guid,
        state: "completed",
        receivedBytes: file.bytes ?? 12,
        totalBytes: file.bytes ?? 12,
        filePath: file.path,
      },
    });
  }

  call(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve) => {
      this.replies.set(id, resolve);
      this.send(params === undefined ? { id, method } : { id, method, params });
    });
  }
}
