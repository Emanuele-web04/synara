import { bindArtifactDevice } from "../artifactSessions";
import { bindRemoteAttachmentSession } from "../managedAttachmentPrincipal";
import { authorizeRemoteDesktopUpdateSession } from "../desktopUpdateRpc";
import {
  type AuthSessionId,
  WS_FEATURE_PATH,
  WS_COMPATIBILITY_QUERY,
  type WsBootstrapNegotiateInput,
  type WsBootstrapNegotiateResult,
} from "@synara/contracts";
import { Duration, Effect } from "effect";
import WebSocket, { type RawData } from "ws";

import type { SessionCredentialServiceShape } from "../auth/Services/SessionCredentialService";
import { connectInProcess } from "../nodeHttpServer";
import {
  forwardBoundedRelayResponses,
  MAX_RELAY_RESPONSE_BYTES,
  normalizeRelayFrame,
  sendBoundedRelayFrame,
  type RelaySocket,
} from "../relaySocket";
import { makeCurrentWsFeatureCompatibilitySearchParams } from "../wsCompatibility";
import serverPackageJson from "../../package.json" with { type: "json" };

export interface LocalRpcBridgeOptions {
  readonly listeningPort: number;
  readonly sessions: SessionCredentialServiceShape;
  readonly attachmentScope?: Parameters<typeof bindRemoteAttachmentSession>[1];
}

export { normalizeRelayFrame } from "../relaySocket";

/** Codes 1005/1006/1015 are reported locally but make ws.close() throw in a close listener; map them to 1001. */
function forwardableCloseCode(code: number): number {
  if (code === 1005 || code === 1006 || code === 1015) return 1001;
  return code >= 1000 && code <= 4999 ? code : 1001;
}

export async function bridgeRemoteSocketToLocalRpc(
  external: RelaySocket,
  peer: {
    readonly userId: string;
    readonly expiresAtSeconds: number;
    readonly client?: WsBootstrapNegotiateInput;
    readonly compatibility?: WsBootstrapNegotiateResult;
  },
  options: LocalRpcBridgeOptions,
  earlyRpc: ReadonlyArray<RawData> = [],
): Promise<void> {
  const ttlMs = Math.max(1_000, peer.expiresAtSeconds * 1_000 - Date.now());
  let issuedSessionId: AuthSessionId | undefined;
  let internal: WebSocket | undefined;
  let externalClosed: Error | undefined;
  let rejectSetup: ((error: Error) => void) | undefined;
  let revoked = false;
  let unbindArtifactDevice: (() => void) | undefined;
  let unbindAttachments: (() => void) | undefined;
  let revokeDesktopUpdateAuthority: (() => void) | undefined;
  let stopResponses: (() => void) | undefined;
  const revokeIssuedSession = async () => {
    if (!issuedSessionId || revoked) return;
    revoked = true;
    unbindAttachments?.();
    unbindArtifactDevice?.();
    revokeDesktopUpdateAuthority?.();
    await Effect.runPromise(options.sessions.revoke(issuedSessionId));
  };
  const remoteClosed = (code: number, reason: Buffer) => {
    externalClosed ??= new Error("remote peer closed during local RPC setup");
    if (internal?.readyState === WebSocket.OPEN) {
      internal.close(forwardableCloseCode(code), reason.toString());
    } else if (internal?.readyState === WebSocket.CONNECTING) {
      internal.terminate();
    }
    rejectSetup?.(externalClosed);
    void revokeIssuedSession().catch(() => {});
  };
  // A close is not replayed to later listeners; attach before session/token issuance so a leaving peer cannot strand the session.
  external.on("close", remoteClosed);
  if (external.readyState === WebSocket.CLOSING || external.readyState === WebSocket.CLOSED) {
    externalClosed = new Error("remote peer closed during local RPC setup");
  }

  let opened = false;
  let pendingBytes = 0;
  const pending: Array<{ data: RawData; binary: boolean }> = [];
  const forwardExternal = (data: RawData, binary: boolean) => {
    if (!opened) {
      pendingBytes += normalizeRelayFrame(data, binary).length;
      if (pendingBytes > 8 * 1024 * 1024) {
        external.close(1009, "setup queue exceeded");
        return;
      }
      pending.push({ data, binary });
    } else if (internal?.readyState === WebSocket.OPEN) {
      sendBoundedRelayFrame(internal, normalizeRelayFrame(data, binary));
    }
  };

  for (const data of earlyRpc) forwardExternal(data, false);
  external.on("message", forwardExternal);
  const cleanupForwarder = () => {
    stopResponses?.();
    external.off("message", forwardExternal);
    pending.length = 0;
    pendingBytes = 0;
  };
  external.on("close", cleanupForwarder);
  try {
    const issued = await Effect.runPromise(
      options.sessions.issue({
        ttl: Duration.millis(ttlMs),
        subject: peer.userId,
        method: "bearer-session-token",
        role: "client",
        accessOrigin: "remote",
        client: { label: "Synara remote device", deviceType: "unknown" },
      }),
    );
    issuedSessionId = issued.sessionId;
    if (options.attachmentScope) {
      if (peer.userId === options.attachmentScope.userId)
        unbindArtifactDevice = bindArtifactDevice(issued.sessionId, peer.userId);
      unbindAttachments = bindRemoteAttachmentSession(issued.sessionId, options.attachmentScope);
      revokeDesktopUpdateAuthority = authorizeRemoteDesktopUpdateSession(issued.sessionId);
    }
    if (externalClosed) throw externalClosed;
    const websocketToken = await Effect.runPromise(
      options.sessions.issueWebSocketToken(issued.sessionId, { ttl: Duration.millis(ttlMs) }),
    );
    if (externalClosed) throw externalClosed;
    const search = makeCurrentWsFeatureCompatibilitySearchParams(serverPackageJson.version);
    if (peer.client && peer.compatibility) {
      search.set(WS_COMPATIBILITY_QUERY.clientBuild, peer.client.clientBuild);
      search.set(WS_COMPATIBILITY_QUERY.protocolEpoch, String(peer.compatibility.protocolEpoch));
      search.set(
        WS_COMPATIBILITY_QUERY.protocolRevision,
        String(peer.compatibility.negotiatedRevision),
      );
      search.set(WS_COMPATIBILITY_QUERY.serverInstanceId, peer.compatibility.serverInstanceId);
    }
    search.set("wsToken", websocketToken.token);
    const inProcess = connectInProcess(options.listeningPort);
    // Loopback stays uncompressed: the remote WebSocket already negotiates permessage-deflate, so compressing doubles the work.
    internal = new WebSocket(
      `ws://127.0.0.1:${options.listeningPort}${WS_FEATURE_PATH}?${search.toString()}`,
      {
        perMessageDeflate: false,
        handshakeTimeout: 15_000,
        maxPayload: MAX_RELAY_RESPONSE_BYTES,
        ...(inProcess ? { createConnection: () => inProcess } : {}),
      },
    );
    internal.on("close", (code, reason) => {
      cleanupForwarder();
      external.close(forwardableCloseCode(code), reason.toString());
      rejectSetup?.(new Error("local RPC socket closed during setup"));
      void revokeIssuedSession().catch(() => {});
    });

    await new Promise<void>((resolve, reject) => {
      rejectSetup = reject;
      internal?.once("open", () => resolve());
      // Terminating a CONNECTING socket emits `error`; without a listener, routine cancellation becomes an uncaught exception.
      internal?.on("error", (error: Error & { code?: string }) => {
        // A receiver size limit can finish locally as 1006 if its close handshake races teardown; preserve the size refusal remotely.
        if (
          error.code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH" &&
          external.readyState === WebSocket.OPEN
        )
          external.close(1009, "Remote response exceeds the message limit");
        reject(error);
      });
      if (externalClosed) reject(externalClosed);
    });
    rejectSetup = undefined;
    stopResponses = forwardBoundedRelayResponses(internal, external);
    // The in-process link has no transit time: a frame sent in this turn could reach the route before it listens.
    await new Promise((resolve) => setImmediate(resolve));
    if (externalClosed) throw externalClosed;
    opened = true;
    for (const frame of pending.splice(0))
      sendBoundedRelayFrame(internal, normalizeRelayFrame(frame.data, frame.binary));
  } catch (error) {
    cleanupForwarder();
    rejectSetup = undefined;
    if (internal?.readyState === WebSocket.OPEN || internal?.readyState === WebSocket.CONNECTING) {
      internal.terminate();
    }
    await revokeIssuedSession().catch(() => {});
    throw error;
  }
}
