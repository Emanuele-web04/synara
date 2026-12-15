// FILE: browserExtension/link.ts
// Purpose: One authenticated extension connection: correlated command/response RPC
//          over its socket and the events it pushes. A timed-out command fails only
//          itself; a socket that stops answering is closed by the relay, not here.
// Layer: Desktop browser extension relay

import type { WebSocket } from "ws";

import {
  CDP_TIMEOUT_MS,
  COMMAND_TIMEOUT_MS,
  EXTENSION_PROTOCOL_VERSION,
  MIN_EXTENSION_PROTOCOL_VERSION,
  PING_TIMEOUT_MS,
  parseReply,
  isJsonObject,
  type ExtensionCommandMethod,
  type ExtensionEventMethod,
  type JsonObject,
} from "./wire.ts";

export interface LinkProfile {
  readonly profileId: string;
  readonly profileName?: string;
  readonly name?: string;
  readonly browser?: string;
  readonly version?: string;
  readonly protocolVersion: number;
  readonly capabilities: ReadonlySet<string>;
}

export interface LinkEvent {
  readonly method: ExtensionEventMethod;
  readonly params: Record<string, unknown>;
}

export type LinkEventListener = (link: ExtensionLink, event: LinkEvent) => void;

export class ExtensionRpcError extends Error {
  readonly kind: "remote" | "timeout" | "closed" | "incompatible";
  readonly tabId?: number;

  constructor(
    kind: "remote" | "timeout" | "closed" | "incompatible",
    message: string,
    tabId?: number,
  ) {
    super(message);
    this.name = "ExtensionRpcError";
    this.kind = kind;
    if (tabId !== undefined) this.tabId = tabId;
  }
}

interface PendingReply {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly tabId?: number;
}

// Chrome tab IDs are local to a browser process. Reserve an alias only on
// collision and keep it stable across socket reconnects in this desktop run.
export class ProfileTabIds {
  private readonly owners = new Map<number, string>();
  private readonly aliases = new Map<string, number>();
  private readonly locals = new Map<number, number>();
  private next = 2 ** 31;
  fromBrowser(profile: string, local: number) {
    if (!Number.isSafeInteger(local) || local < 1 || local >= 2 ** 31)
      throw new Error("Invalid browser tab ID.");
    const owner = this.owners.get(local);
    if (!owner || owner === profile) {
      this.owners.set(local, profile);
      return local;
    }
    const key = profile + ":" + local;
    let alias = this.aliases.get(key);
    if (alias === undefined) {
      alias = this.next++;
      this.aliases.set(key, alias);
      this.owners.set(alias, profile);
      this.locals.set(alias, local);
    }
    return alias;
  }
  toBrowser(profile: string, id: number) {
    const owner = this.owners.get(id);
    if ((owner && owner !== profile) || (!owner && id >= 2 ** 31))
      throw new Error("Tab belongs to another profile.");
    return this.locals.get(id) ?? id;
  }
}

export class ExtensionLink {
  tabIds = new ProfileTabIds();

  readonly profile: LinkProfile;
  readonly connectedAt = Date.now();
  private readonly socket: WebSocket;
  private readonly pending = new Map<number, PendingReply>();
  private readonly listeners = new Set<LinkEventListener>();
  private nextId = 1;
  private closed = false;
  lastReplyAt = Date.now();

  constructor(socket: WebSocket, profile: LinkProfile) {
    this.socket = socket;
    this.profile = profile;
  }

  get profileId(): string {
    return this.profile.profileId;
  }

  /** What agents call this browser: its own name, else its profile, else its browser. */
  get displayName(): string {
    if (this.profile.name) return this.profile.name;
    const browser = this.profile.browser ?? "Chrome";
    return this.profile.profileName ? `${browser} – ${this.profile.profileName}` : browser;
  }

  get compatible(): boolean {
    return (
      this.profile.protocolVersion <= EXTENSION_PROTOCOL_VERSION &&
      this.profile.protocolVersion >= MIN_EXTENSION_PROTOCOL_VERSION
    );
  }

  get isOpen(): boolean {
    return !this.closed && this.socket.readyState === this.socket.OPEN;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  subscribe(listener: LinkEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async call<T = unknown>(
    method: ExtensionCommandMethod,
    params?: JsonObject,
    timeoutMs = COMMAND_TIMEOUT_MS,
  ): Promise<T> {
    if (!this.isOpen) throw new ExtensionRpcError("closed", "The browser is not connected.");
    if (!this.compatible) {
      throw new ExtensionRpcError("incompatible", "The Synara Browser extension needs an update.");
    }
    if (typeof params?.tabId === "number")
      params = { ...params, tabId: this.tabIds.toBrowser(this.profileId, params.tabId) };
    const id = this.nextId;
    this.nextId += 1;
    const message = params === undefined ? { id, method } : { id, method, params };
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(id);
          reject(new ExtensionRpcError("timeout", `The browser did not answer ${method} in time.`));
        },
        Math.max(1_000, timeoutMs),
      );
      this.pending.set(id, {
        resolve: (value) => {
          if (
            (method === "tabs.create" || method === "tabs.adopt") &&
            isJsonObject(value) &&
            typeof value.tabId === "number"
          ) {
            try {
              value.tabId = this.tabIds.fromBrowser(this.profileId, value.tabId);
            } catch {
              reject(new Error("Invalid tab ID from browser."));
              return;
            }
          }
          resolve(value as T);
        },
        reject,
        timer,
      });
      try {
        this.socket.send(JSON.stringify(message));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          new ExtensionRpcError("closed", error instanceof Error ? error.message : String(error)),
        );
      }
    });
  }

  /** One CDP command on one tab, through the extension's debugger attachment. */
  sendCdp<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = CDP_TIMEOUT_MS,
  ): Promise<T> {
    return this.call<T>(
      "debugger.sendCommand",
      { tabId, method, params: params as JsonObject },
      timeoutMs,
    );
  }

  /** Delivers a reply or an event; a reply this link never asked for is dropped. */
  handleMessage(raw: string): void {
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return;
    }
    const reply = parseReply(value);
    if (reply) {
      const pending = this.pending.get(reply.id);
      if (!pending) return;
      this.pending.delete(reply.id);
      clearTimeout(pending.timer);
      this.lastReplyAt = Date.now();
      if ("error" in reply && typeof reply.error === "string") {
        pending.reject(new ExtensionRpcError("remote", reply.error, pending.tabId));
        return;
      }
      pending.resolve("result" in reply ? reply.result : {});
      return;
    }
    if (typeof value !== "object" || value === null) return;
    const candidate = value as { method?: unknown; params?: unknown };
    if (typeof candidate.method !== "string") return;
    const params =
      typeof candidate.params === "object" &&
      candidate.params !== null &&
      !Array.isArray(candidate.params)
        ? (candidate.params as Record<string, unknown>)
        : {};
    if (typeof params.tabId === "number") {
      try {
        params.tabId = this.tabIds.fromBrowser(this.profileId, params.tabId);
      } catch {
        return;
      }
    }
    for (const listener of this.listeners)
      listener(this, { method: candidate.method as ExtensionEventMethod, params });
  }

  ping(): Promise<unknown> {
    return this.call("ping", undefined, PING_TIMEOUT_MS);
  }

  close(code = 1000, reason = "Closed"): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(
        new ExtensionRpcError("closed", "The browser connection closed.", pending.tabId),
      );
    }
    this.pending.clear();
    this.listeners.clear();
    try {
      this.socket.close(code, reason);
    } catch {
      /* Already gone. */
    }
  }
}
