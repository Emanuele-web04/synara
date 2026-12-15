// FILE: browserExtension/connection.ts
// Purpose: The fail-closed pairing handshake for one extension socket. Until the
//          extension proves it holds this browser's token, or exchanges a live
//          single-use code, the socket is read for nothing but handshake messages:
//          no command, no reply and no event is ever dispatched from it.
// Layer: Desktop browser extension relay

import type { WebSocket } from "ws";

import { ecdhExchange, randomNonce, secretsEqual } from "./crypto.ts";
import { ExtensionLink, type LinkProfile } from "./link.ts";
import {
  type PairingAuthority,
  pairingProof,
  sessionProof,
  wrapToken,
  type HandshakeTranscript,
} from "./pairing.ts";
import {
  CLOSE_CODES,
  EXTENSION_PROTOCOL_VERSION,
  MAX_PRE_AUTH_BYTES,
  MIN_EXTENSION_PROTOCOL_VERSION,
  PRE_AUTH_TIMEOUT_MS,
  isJsonObject,
  validNonce,
  validProfileId,
} from "./wire.ts";

export type RelayLog = (event: string, fields?: Record<string, unknown>) => void;

export interface HandshakeHost {
  readonly port: number;
  readonly pairing: PairingAuthority;
  readonly log: RelayLog;
  readonly onAuthenticated: (link: ExtensionLink) => void;
  readonly onClosed: (link: ExtensionLink, why: string) => void;
}

interface HelloInfo {
  readonly profileId: string;
  readonly profileName?: string;
  readonly name?: string;
  readonly browser?: string;
  readonly version?: string;
  readonly protocolVersion: number;
  readonly capabilities: ReadonlySet<string>;
  readonly extensionNonce: string;
  readonly mode: "token" | "code";
  readonly extensionKey?: string;
}

type Phase =
  | { readonly kind: "hello" }
  | {
      readonly kind: "awaiting-response";
      readonly expected: string;
      readonly hello: HelloInfo;
      readonly token: string;
    }
  | {
      readonly kind: "awaiting-code";
      readonly hello: HelloInfo;
      readonly secret: Uint8Array;
      readonly transcript: HandshakeTranscript;
    }
  | { readonly kind: "authenticated"; readonly link: ExtensionLink }
  | { readonly kind: "closed" };

function readHello(params: Record<string, unknown>): HelloInfo | { readonly error: string } {
  const protocolVersion = params.protocolVersion;
  if (typeof protocolVersion !== "number" || !Number.isInteger(protocolVersion)) {
    return { error: "The extension did not name a protocol version." };
  }
  if (protocolVersion < MIN_EXTENSION_PROTOCOL_VERSION) {
    return { error: "protocol-incompatible:extension-older" };
  }
  if (protocolVersion > EXTENSION_PROTOCOL_VERSION) {
    return { error: "protocol-incompatible:extension-newer" };
  }
  if (!validProfileId(params.profileId)) return { error: "The extension did not name a profile." };
  const pairing = params.pairing;
  if (!isJsonObject(pairing)) return { error: "The extension sent no pairing." };
  const mode = pairing.mode;
  if (mode !== "token" && mode !== "code")
    return { error: "The extension sent an unknown pairing mode." };
  if (!validNonce(pairing.nonce)) return { error: "The extension sent an invalid nonce." };
  const capabilities = new Set<string>(
    Array.isArray(params.capabilities)
      ? params.capabilities.filter(
          (entry): entry is string => typeof entry === "string" && entry.length <= 64,
        )
      : [],
  );
  return {
    profileId: params.profileId,
    protocolVersion,
    capabilities,
    extensionNonce: pairing.nonce,
    mode,
    ...(typeof params.profileName === "string" && params.profileName.trim() !== ""
      ? { profileName: params.profileName.slice(0, 64) }
      : {}),
    ...(typeof params.name === "string" && params.name.trim() !== ""
      ? { name: params.name.slice(0, 64) }
      : {}),
    ...(typeof params.browser === "string" && params.browser.trim() !== ""
      ? { browser: params.browser.slice(0, 64) }
      : {}),
    ...(typeof params.version === "string" ? { version: params.version.slice(0, 40) } : {}),
    ...(typeof pairing.ecdh === "string" ? { extensionKey: pairing.ecdh } : {}),
  };
}

function linkProfile(hello: HelloInfo): LinkProfile {
  return {
    profileId: hello.profileId,
    protocolVersion: hello.protocolVersion,
    capabilities: hello.capabilities,
    ...(hello.profileName ? { profileName: hello.profileName } : {}),
    ...(hello.name ? { name: hello.name } : {}),
    ...(hello.browser ? { browser: hello.browser } : {}),
    ...(hello.version ? { version: hello.version } : {}),
  };
}

/**
 * Serves one extension socket. The only way past pairing is a proof this relay
 * computed itself; everything else closes the socket with 4006 and dispatches
 * nothing.
 */
export class ExtensionConnection {
  private phase: Phase = { kind: "hello" };
  private readonly socket: WebSocket;
  private readonly host: HandshakeHost;
  private readonly timer: NodeJS.Timeout;
  private bytes = 0;

  constructor(socket: WebSocket, host: HandshakeHost) {
    this.socket = socket;
    this.host = host;
    socket.on("message", (data: unknown) => {
      try {
        this.handle(data);
      } catch {
        // A failed pairing write must not take down the desktop or grant access.
        this.host.log("extension.connection.failed");
        this.close(CLOSE_CODES.pairingFailed, "Could not process extension message");
      }
    });
    socket.on("close", (code: number, reason: Buffer) => {
      this.host.log("extension.socket.closed", { code, reason: reason.toString().slice(0, 80) });
      this.closed();
    });
    socket.on("error", () => this.closed());
    this.timer = setTimeout(() => {
      if (this.phase.kind === "authenticated" || this.phase.kind === "closed") return;
      host.log("extension.pairing.timeout");
      this.close(CLOSE_CODES.pairingFailed, "Pairing timed out");
    }, PRE_AUTH_TIMEOUT_MS);
    this.timer.unref?.();
  }

  get authenticated(): boolean {
    return this.phase.kind === "authenticated";
  }

  private raw(data: unknown): string | undefined {
    if (typeof data === "string") return data;
    if (Buffer.isBuffer(data)) return data.toString("utf8");
    if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString("utf8");
    if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
    return undefined;
  }

  private send(value: Record<string, unknown>): void {
    if (this.socket.readyState !== this.socket.OPEN) return;
    try {
      this.socket.send(JSON.stringify(value));
    } catch {
      /* The close handler sees the socket go. */
    }
  }

  private close(code: number, reason: string): void {
    const phase = this.phase;
    if (phase.kind === "closed") return;
    this.phase = { kind: "closed" };
    clearTimeout(this.timer);
    if (phase.kind === "authenticated") this.host.onClosed(phase.link, reason);
    try {
      this.socket.close(code, reason);
    } catch {
      /* Already closed. */
    }
  }

  private closed(): void {
    clearTimeout(this.timer);
    const phase = this.phase;
    this.phase = { kind: "closed" };
    if (phase.kind === "authenticated") this.host.onClosed(phase.link, "socket closed");
  }

  private handle(data: unknown): void {
    if (this.phase.kind === "closed") return;
    const raw = this.raw(data);
    if (raw === undefined) return this.close(CLOSE_CODES.helloRequired, "Unreadable frame");
    if (this.phase.kind === "authenticated") {
      this.phase.link.handleMessage(raw);
      return;
    }
    this.bytes += Buffer.byteLength(raw, "utf8");
    if (this.bytes > MAX_PRE_AUTH_BYTES) {
      this.host.log("extension.rejected", { reason: "pre-auth oversized" });
      return this.close(CLOSE_CODES.pairingFailed, "Too much before pairing");
    }
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return this.close(CLOSE_CODES.helloRequired, "Extension hello required");
    }
    if (!isJsonObject(value) || typeof value.method !== "string") {
      return this.close(CLOSE_CODES.helloRequired, "Extension hello required");
    }
    const params = isJsonObject(value.params) ? value.params : {};
    const method = value.method;
    switch (this.phase.kind) {
      case "hello":
        return this.onHello(method, params);
      case "awaiting-response":
        return this.onResponse(method, params, this.phase);
      case "awaiting-code":
        return this.onCode(method, params, this.phase);
    }
  }

  /** Any message before `hello` other than `protocol` is a protocol violation. */
  private onHello(method: string, params: Record<string, unknown>): void {
    if (method === "protocol") {
      // An unpaired extension announcing itself waits for pairing; it gets nothing.
      return this.close(CLOSE_CODES.pairingFailed, "Not paired with this relay");
    }
    if (method !== "hello") {
      this.host.log("extension.rejected", { reason: "command before hello", method });
      return this.close(CLOSE_CODES.helloRequired, "Extension hello required");
    }
    const hello = readHello(params);
    if ("error" in hello) {
      if (hello.error.startsWith("protocol-incompatible")) {
        const side = hello.error.split(":")[1] ?? "unknown";
        this.host.log("extension.rejected", { reason: side });
        return this.close(
          CLOSE_CODES.protocolIncompatible,
          `Extension protocol incompatible: ${side}`,
        );
      }
      this.host.log("extension.rejected", { reason: hello.error });
      return this.close(CLOSE_CODES.helloRequired, hello.error);
    }
    if (hello.mode === "code") {
      const exchange = hello.extensionKey ? ecdhExchange(hello.extensionKey) : undefined;
      if (!exchange || !hello.extensionKey)
        return this.close(CLOSE_CODES.helloRequired, "Invalid pairing key");
      const relayNonce = randomNonce();
      const transcript: HandshakeTranscript = {
        port: this.host.port,
        extensionNonce: hello.extensionNonce,
        relayNonce,
        extensionKey: hello.extensionKey,
        relayKey: exchange.publicKey,
      };
      this.phase = { kind: "awaiting-code", hello, secret: exchange.secret, transcript };
      this.send({
        method: "auth.challenge",
        params: {
          nonce: relayNonce,
          ecdh: exchange.publicKey,
          protocol: { version: EXTENSION_PROTOCOL_VERSION, min: MIN_EXTENSION_PROTOCOL_VERSION },
        },
      });
      return;
    }
    const token = this.host.pairing.tokenFor(hello.profileId);
    if (!token) {
      this.host.log("extension.rejected", { reason: "not paired", profile: hello.profileName });
      return this.close(
        CLOSE_CODES.pairingFailed,
        "Not paired: pair this browser from Synara settings",
      );
    }
    const relayNonce = randomNonce();
    this.send({
      method: "auth.challenge",
      params: {
        nonce: relayNonce,
        proof: pairingProof(token, "relay", this.host.port, relayNonce, hello.extensionNonce),
        protocol: { version: EXTENSION_PROTOCOL_VERSION, min: MIN_EXTENSION_PROTOCOL_VERSION },
      },
    });
    this.phase = {
      kind: "awaiting-response",
      hello,
      token,
      expected: pairingProof(token, "extension", this.host.port, hello.extensionNonce, relayNonce),
    };
  }

  private onCode(
    method: string,
    params: Record<string, unknown>,
    phase: Extract<Phase, { kind: "awaiting-code" }>,
  ): void {
    if (method !== "auth.code") {
      this.host.log("extension.rejected", {
        reason: "unexpected message during code exchange",
        method,
      });
      return this.close(CLOSE_CODES.pairingFailed, "Pairing failed");
    }
    const matched = this.host.pairing.matchPendingCode(
      phase.secret,
      phase.transcript,
      params.proof,
    );
    if (!matched || matched.codeKey === undefined) {
      const result = this.host.pairing.recordFailure();
      this.host.log("extension.rejected", {
        reason: "wrong pairing code",
        exhausted: result.exhausted,
        profile: phase.hello.profileName,
      });
      return this.close(
        CLOSE_CODES.pairingFailed,
        result.exhausted
          ? "Too many wrong codes: make a new pairing code in Synara"
          : `Wrong pairing code: ${result.remaining} ${result.remaining === 1 ? "try" : "tries"} left`,
      );
    }
    const issued = this.host.pairing.exchange(matched.codeKey, phase.hello.profileId, {
      ...(phase.hello.name ? { name: phase.hello.name } : {}),
      ...(phase.hello.profileName ? { profileName: phase.hello.profileName } : {}),
    });
    if (!issued.ok) return this.close(CLOSE_CODES.pairingFailed, issued.reason);
    this.host.log("extension.paired", {
      profile: phase.hello.profileName ?? phase.hello.profileId,
    });
    this.send({
      method: "auth.token",
      params: {
        proof: sessionProof(matched.key, "relay"),
        wrapped: wrapToken(matched.key, issued.token),
      },
    });
    this.phase = {
      kind: "awaiting-response",
      hello: phase.hello,
      token: issued.token,
      expected: pairingProof(
        issued.token,
        "extension",
        this.host.port,
        phase.hello.extensionNonce,
        phase.transcript.relayNonce,
      ),
    };
  }

  private onResponse(
    method: string,
    params: Record<string, unknown>,
    phase: Extract<Phase, { kind: "awaiting-response" }>,
  ): void {
    if (method !== "auth.response") {
      this.host.log("extension.rejected", { reason: "unexpected message during pairing", method });
      return this.close(CLOSE_CODES.pairingFailed, "Pairing failed");
    }
    if (
      !secretsEqual(phase.expected, params.proof) ||
      !this.host.pairing.confirmToken(phase.hello.profileId, phase.token)
    ) {
      this.host.log("extension.rejected", {
        reason: "pairing no longer valid or proof mismatch",
        profile: phase.hello.profileName,
      });
      return this.close(
        CLOSE_CODES.pairingFailed,
        "Pairing failed: this browser isn't paired with this relay",
      );
    }
    clearTimeout(this.timer);
    const link = new ExtensionLink(this.socket, linkProfile(phase.hello));
    this.phase = { kind: "authenticated", link };
    this.host.log("extension.connected", {
      profile: link.displayName,
      protocol: phase.hello.protocolVersion,
    });
    this.host.onAuthenticated(link);
    // The relay, not the extension, decides that a pairing is accepted: this
    // confirmation is what lets the worker start acting on commands.
    this.send({
      method: "welcome",
      params: {
        port: this.host.port,
        protocol: { version: EXTENSION_PROTOCOL_VERSION, min: MIN_EXTENSION_PROTOCOL_VERSION },
      },
    });
  }
}
