// FILE: browserExtension/relay.ts
// Purpose: The loopback relay an agent reaches the user's own Chrome through: one
//          HTTP listener for the extension's WebSocket, the open /version probe,
//          the pairing authority and the registry of authenticated browsers.
// Layer: Desktop browser extension relay

import * as FS from "node:fs";
import * as HTTP from "node:http";
import * as Net from "node:net";
import * as Path from "node:path";

import { WebSocketServer, type WebSocket } from "ws";

import type { SynaraDesktopFlavor } from "@synara/shared/desktopIdentity";

import { ExtensionConnection, type HandshakeHost, type RelayLog } from "./connection.ts";
import { ProfileTabIds, ExtensionLink, type LinkEventListener } from "./link.ts";
import { PairingAuthority } from "./pairing.ts";
import { PairingStore } from "./store.ts";
import { DEFAULT_SETTINGS, SettingsStore, type BrowserExtensionSettings } from "./settings.ts";
import {
  DEFAULT_RELAY_PORT,
  EXTENSION_PATH,
  EXTENSION_PROTOCOL_VERSION,
  PING_TIMEOUT_MS,
  VERSION_PATH,
} from "./wire.ts";

const CHROME_EXTENSION_ORIGIN = "chrome-extension://hlmfgfaenledagjikgcghigklabkcohh";
const MAX_SOCKET_PAYLOAD_BYTES = 32 * 1024 * 1024;
const AUDIT_LIMIT = 200;

/** The name this relay answers a /version probe with. */
export const RELAY_NAME = "synara-browser";

export interface BrowserExtensionRelayOptions {
  readonly port?: number;
  /** Data directory for pairings and settings; defaults to the app's browser-extension home. */
  readonly dataDir: string;
  /** Extra origins to accept besides `chrome-extension://…` (tests, dev tooling). */
  readonly allowedOrigins?: readonly string[];
  readonly log?: RelayLog;
  readonly now?: () => number;
}

export interface RelayBrowserStatus {
  readonly profileId: string;
  readonly name: string;
  readonly profileName?: string;
  readonly version?: string;
  readonly protocolVersion?: number;
  readonly connected: boolean;
  readonly connectedAt?: string;
}

export interface RelayStatus {
  readonly relay: "running" | "stopped";
  readonly port: number | null;
  readonly protocolVersion?: number;
  readonly connected: boolean;
  readonly browsers: readonly RelayBrowserStatus[];
  readonly pairingPending: boolean;
  readonly settings: BrowserExtensionSettings;
  readonly audit: readonly RelayAuditEntry[];
}

export interface RelayAuditEntry {
  readonly at: string;
  readonly event: string;
  readonly fields?: Record<string, unknown>;
}

export interface RelayPaths {
  readonly pairings: string;
  readonly settings: string;
}

export function relayPaths(dataDir: string): RelayPaths {
  return {
    pairings: Path.join(dataDir, "pairing.json"),
    settings: Path.join(dataDir, "settings.json"),
  };
}

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

/**
 * Runs the whole extension-facing surface. It owns no page state: the controller
 * above it decides what an agent may do with a linked browser.
 */
export class BrowserExtensionRelay {
  readonly pairing: PairingAuthority;
  readonly settings: SettingsStore;
  private readonly options: BrowserExtensionRelayOptions;
  private readonly log: RelayLog;
  private readonly tabIds = new ProfileTabIds();
  private readonly links = new Map<string, ExtensionLink>();
  // A reconnecting worker sends its tab inventory before it can take new work.
  private readonly syncing = new WeakSet<ExtensionLink>();
  private readonly audit: RelayAuditEntry[] = [];
  private readonly listeners = new Set<(link: ExtensionLink | null) => void>();
  private readonly eventListeners = new Set<LinkEventListener>();
  private server: HTTP.Server | null = null;
  private sockets: WebSocketServer | null = null;
  private boundPort = 0;
  private keepalive: NodeJS.Timeout | null = null;

  constructor(options: BrowserExtensionRelayOptions) {
    this.options = options;
    const paths = relayPaths(options.dataDir);
    this.pairing = new PairingAuthority(new PairingStore(paths.pairings, options.now));
    this.settings = new SettingsStore(paths.settings, DEFAULT_SETTINGS);
    // The site policy is person-owned state read before the relay starts, so a
    // settings surface and the guard always answer from the same file.
    this.settings.load();
    this.log = (event, fields) => {
      this.record(event, fields);
      this.options.log?.(event, fields);
    };
  }

  get port(): number {
    return this.boundPort;
  }

  get running(): boolean {
    return this.server !== null;
  }

  get paths(): RelayPaths {
    return relayPaths(this.options.dataDir);
  }

  async start(): Promise<number> {
    if (this.server) return this.boundPort;
    FS.mkdirSync(this.options.dataDir, { recursive: true, mode: 0o700 });
    this.settings.load();
    this.pairing.hasPendingCodes();

    const server = HTTP.createServer((request, response) => this.onHttp(request, response));
    const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_SOCKET_PAYLOAD_BYTES });
    sockets.on("connection", (socket: WebSocket, request: HTTP.IncomingMessage) => {
      this.onSocket(socket, request);
    });
    server.on("upgrade", (request, socket, head) => {
      if (this.rejectUpgrade(request, socket as Net.Socket)) return;
      sockets.handleUpgrade(request, socket as Net.Socket, head, (ws) => {
        sockets.emit("connection", ws, request);
      });
    });

    const desired = this.options.port ?? defaultRelayPort();
    // Each flavor has its own disjoint fallback ports. Operator and ephemeral
    // ports stay pinned. A remembered fallback wins on a later restart.
    const choices =
      Object.values(FLAVOR_RELAY_PORTS).includes(desired) &&
      !process.env.SYNARA_BROWSER_EXTENSION_PORT
        ? [desired, desired + 10, desired + 20, desired + 30]
        : [desired];
    const hint = Path.join(this.options.dataDir, "relay-port");
    if (choices.length > 1 && FS.existsSync(hint)) {
      const previous = Number(FS.readFileSync(hint, "utf8"));
      if (choices.includes(previous))
        choices.unshift(...choices.splice(choices.indexOf(previous), 1));
    }
    let port = 0;
    for (const candidate of choices) {
      try {
        port = await new Promise<number>((resolve, reject) => {
          function stop(error: Error) {
            server.off("listening", ready);
            reject(error);
          }
          function ready() {
            server.off("error", stop);
            const address = server.address();
            resolve(typeof address === "object" && address !== null ? address.port : candidate);
          }
          server.once("error", stop);
          server.once("listening", ready);
          server.listen(candidate, "127.0.0.1");
        });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || candidate === choices.at(-1))
          throw error;
      }
    }
    if (choices.length > 1 && port !== choices[0]) {
      try {
        FS.writeFileSync(hint, String(port), { mode: 0o600 });
      } catch {
        this.log("relay.portHintFailed");
      }
    }
    this.server = server;
    this.sockets = sockets;
    this.boundPort = port;
    // Chrome idles an MV3 worker after ~30 s; a ping keeps it awake and finds a
    // socket whose browser went away without closing it.
    this.keepalive = setInterval(() => {
      for (const link of [...this.links.values()]) {
        if (this.syncing.has(link)) {
          if (Date.now() - link.connectedAt >= PING_TIMEOUT_MS)
            link.close(4003, "Tab inventory timed out");
          continue;
        }
        void link.ping().catch(() => {
          if (this.links.get(link.profileId) === link) {
            this.links.delete(link.profileId);
            link.close(4003, "Stopped answering");
            this.emit(null);
          }
        });
      }
    }, 20_000);
    this.keepalive.unref?.();
    this.log("relay.started", { port });
    return port;
  }

  async stop(): Promise<void> {
    if (this.keepalive) clearInterval(this.keepalive);
    this.keepalive = null;
    for (const link of [...this.links.values()]) link.close(1001, "Relay stopped");
    this.links.clear();
    const sockets = this.sockets;
    const server = this.server;
    this.sockets = null;
    this.server = null;
    this.boundPort = 0;
    const closedServer = server
      ? new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        })
      : Promise.resolve();
    if (sockets) {
      // The server waits for every upgraded socket, including clients that
      // never finished pairing. Shutdown cannot depend on their close handshake.
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
    }
    await closedServer;
    this.log("relay.stopped");
  }

  linksSnapshot(): readonly ExtensionLink[] {
    return [...this.links.values()].filter((link) => link.isOpen && !this.syncing.has(link));
  }

  link(profileId?: string): ExtensionLink | undefined {
    if (profileId === undefined) return this.linksSnapshot()[0];
    const link = this.links.get(profileId);
    return link?.isOpen && !this.syncing.has(link) ? link : undefined;
  }

  subscribe(listener: (link: ExtensionLink | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Every event an authenticated extension pushes, for the controller above this relay. */
  onLinkEvent(listener: LinkEventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Mints a pairing code and answers with the formatted code a person types. */
  async mintPairingCode(): Promise<{ code: string; formatted: string; expiresAt: string }> {
    if (!this.running) await this.start();
    const minted = this.pairing.mint();
    this.log("pairing.code.minted");
    return minted;
  }

  revoke(profileId: string): boolean {
    const link = this.links.get(profileId);
    if (link) {
      this.links.delete(profileId);
      link.close(4001, "Pairing revoked");
      this.emit(null);
    }
    const revoked =
      this.pairing.revoke(profileId) || link?.profile.capabilities.has("bidi") === true;
    if (revoked) {
      const current = this.settings.get();
      this.settings.update({
        ...(current.preferredProfileId === profileId ? { preferredProfileId: null } : {}),
        profileNames: { [profileId]: "" },
      });
    }
    if (revoked) this.log("pairing.revoked", { profileId });
    return revoked;
  }

  updateSettings(patch: unknown): BrowserExtensionSettings {
    if (
      patch &&
      typeof patch === "object" &&
      "preferredProfileId" in patch &&
      patch.preferredProfileId != null &&
      !this.pairing.list().some((b) => b.profileId === patch.preferredProfileId)
    )
      throw new Error("Pair the browser before selecting it.");
    const next = this.settings.update(patch);
    this.log("settings.updated");
    return next;
  }

  status(): RelayStatus {
    const browsers: RelayBrowserStatus[] = [];
    for (const link of this.linksSnapshot()) {
      browsers.push({
        profileId: link.profileId,
        name: link.displayName,
        protocolVersion: link.profile.protocolVersion,
        connected: true,
        connectedAt: new Date(link.connectedAt).toISOString(),
        ...(link.profile.profileName ? { profileName: link.profile.profileName } : {}),
        ...(link.profile.version ? { version: link.profile.version } : {}),
      });
    }
    for (const entry of this.pairing.list()) {
      if (this.link(entry.profileId)) continue;
      browsers.push({
        profileId: entry.profileId,
        name: entry.name ?? entry.profileName ?? "Chrome",
        connected: false,
        ...(entry.profileName ? { profileName: entry.profileName } : {}),
      });
    }
    return {
      relay: this.running ? "running" : "stopped",
      port: this.running ? this.boundPort : null,
      protocolVersion: EXTENSION_PROTOCOL_VERSION,
      connected: browsers.some((browser) => browser.connected),
      browsers: browsers.map((browser) => {
        const names = this.settings.get().profileNames;
        const label =
          names && Object.hasOwn(names, browser.profileId) ? names[browser.profileId] : undefined;
        const name = label || browser.profileName || browser.name;
        return {
          ...browser,
          name: name === "Chrome" ? name + " · " + browser.profileId.slice(-6) : name,
        };
      }),
      pairingPending: this.pairing.hasPendingCodes(),
      settings: this.settings.get(),
      audit: this.audit.slice(-50),
    };
  }

  private emit(link: ExtensionLink | null): void {
    for (const listener of this.listeners) listener(link);
  }

  private record(event: string, fields?: Record<string, unknown>): void {
    this.audit.push({
      at: new Date().toISOString(),
      event,
      ...(fields === undefined ? {} : { fields }),
    });
    if (this.audit.length > AUDIT_LIMIT) this.audit.splice(0, this.audit.length - AUDIT_LIMIT);
  }

  private onHttp(request: HTTP.IncomingMessage, response: HTTP.ServerResponse): void {
    const url = URL.parse(request.url ?? "/", "http://127.0.0.1");
    if (!url) {
      response.writeHead(400).end();
      return;
    }
    if (!isLoopback(request.socket.remoteAddress)) {
      response.writeHead(403).end();
      return;
    }
    if (request.method === "GET" && (url.pathname === VERSION_PATH || url.pathname === "/")) {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(
        JSON.stringify({
          name: RELAY_NAME,
          product: "Synara Browser",
          protocolVersion: EXTENSION_PROTOCOL_VERSION,
          path: EXTENSION_PATH,
        }),
      );
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not found" }));
  }

  /**
   * Only a browser extension may hold the socket. A web page's origin is http(s),
   * so it is refused here even before pairing — the pairing proof is the boundary,
   * this keeps arbitrary sites from even attempting it.
   */
  private rejectUpgrade(request: HTTP.IncomingMessage, socket: Net.Socket): boolean {
    const refuse = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nconnection: close\r\n\r\n`);
      socket.destroy();
      return true;
    };
    if (!isLoopback(request.socket.remoteAddress)) {
      this.log("extension.rejected", { reason: "non-loopback peer" });
      return refuse("403 Forbidden");
    }
    const path = URL.parse(request.url ?? "/", "http://127.0.0.1")?.pathname;
    if (path !== EXTENSION_PATH) return refuse("404 Not Found");
    const origin = request.headers.origin;
    const allowed =
      origin !== undefined &&
      (origin === CHROME_EXTENSION_ORIGIN || (this.options.allowedOrigins ?? []).includes(origin));
    if (!allowed) {
      this.log("extension.rejected", { reason: "origin", origin: origin ?? null });
      return refuse("403 Forbidden");
    }
    return false;
  }

  async connectFirefox(port: number) {
    const { connectFirefox } = await import("./firefox.ts");
    const link = await connectFirefox(port, (closed) => this.removeLink(closed));
    if (!this.running || !link.isOpen) {
      link.close();
      throw new Error("Browser disconnected.");
    }
    this.addLink(link);
    return link.profileId;
  }

  private addLink(link: ExtensionLink) {
    link.tabIds = this.tabIds;
    const previous = this.links.get(link.profileId);
    if (previous) {
      this.links.delete(link.profileId);
      previous.close(4001, "Extension replaced");
      this.emit(null);
    }
    this.links.set(link.profileId, link);
    if (link.profile.capabilities.has("tab-inventory")) this.syncing.add(link);
    link.subscribe((source, event) => {
      this.record("extension.event", { method: event.method });
      if (this.links.get(source.profileId) !== source) return;
      for (const listener of this.eventListeners) listener(source, event);
      if (event.method === "ready" && this.syncing.delete(source)) this.emit(source);
    });
    if (!this.syncing.has(link)) this.emit(link);
  }
  private removeLink(link: ExtensionLink) {
    link.close();
    this.log("extension.link.closed", { profile: link.profileId });
    if (this.links.get(link.profileId) === link) {
      this.links.delete(link.profileId);
      this.emit(null);
    }
  }
  private onSocket(socket: WebSocket, request: HTTP.IncomingMessage): void {
    const host: HandshakeHost = {
      port: this.boundPort,
      pairing: this.pairing,
      log: this.log,
      onAuthenticated: (link) => this.addLink(link),
      onClosed: (link) => this.removeLink(link),
    };
    void request;
    new ExtensionConnection(socket, host);
  }
}

const FLAVOR_RELAY_PORTS: Readonly<Record<SynaraDesktopFlavor, number>> = {
  production: DEFAULT_RELAY_PORT,
  remote: 19_998,
  canary: 19_997,
  cua: 19_996,
  development: 19_995,
};

export function defaultRelayPort(flavor: SynaraDesktopFlavor = "production"): number {
  const raw = process.env.SYNARA_BROWSER_EXTENSION_PORT?.trim();
  const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  if (Number.isInteger(parsed) && parsed > 0 && parsed < 65_536) return parsed;
  return FLAVOR_RELAY_PORTS[flavor];
}
