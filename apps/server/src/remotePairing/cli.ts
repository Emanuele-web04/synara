import fs from "node:fs/promises";
import WebSocket from "ws";
import {
  RemoteAccessResult,
  REMOTE_THREAD_HANDOFF_CAPABILITY,
  RemoteThreadHandoffResult,
  WsBootstrapNegotiateResult,
  WS_METHODS,
  WS_NEGOTIATE_HTTP_PATH,
  WS_NEGOTIATE_QUERY,
  WS_COMPATIBILITY_QUERY,
  type RemoteAccessRequest,
  type RemoteThreadHandoffInput,
} from "@synara/contracts";
import {
  fingerprintGroups,
  pendingApprovals,
  remotePairingLink,
  type PendingApproval,
} from "@synara/shared/remotePairing";
import { renderUnicodeCompact } from "uqr";
import { controllerProtocol } from "../hostConnections/dialer";
import { Schema } from "effect";
import { discoverServerRuntime, verifyServerRuntime } from "../externalMcp/bridge";
import { isLoopbackHost } from "../startupAccess";

/** Same owner RPC as Settings, reached only through a verified local runtime.
 * No database side door, mutation replay, or cloud-mediated approval. */
async function requestLocalOwnerRpc<A>(
  baseDir: string,
  input: {
    readonly method: string;
    readonly payload: unknown;
    readonly decode: (value: unknown) => A;
    readonly timeoutMs: number;
    readonly refusal: string;
    readonly capability?: string;
  },
): Promise<A> {
  const runtime = discoverServerRuntime(baseDir);
  const url = new URL(runtime.state.origin);
  if (!isLoopbackHost(url.hostname))
    throw new Error("Run remote management on the host's loopback server.");
  await verifyServerRuntime(runtime, globalThis.fetch);
  // This CLI is a separate process. A locally generated compatibility stamp
  // belongs to the CLI, not to the running server: negotiate with the verified peer.
  url.pathname = WS_NEGOTIATE_HTTP_PATH;
  const query = new URLSearchParams({
    [WS_NEGOTIATE_QUERY.clientBuild]: controllerProtocol.clientBuild,
    [WS_NEGOTIATE_QUERY.protocolEpoch]: String(controllerProtocol.protocolEpoch),
    [WS_NEGOTIATE_QUERY.minRevision]: String(controllerProtocol.minRevision),
    [WS_NEGOTIATE_QUERY.maxRevision]: String(controllerProtocol.maxRevision),
  });
  for (const capability of controllerProtocol.requiredCapabilities)
    query.append(WS_NEGOTIATE_QUERY.requiredCapability, capability);
  if (input.capability) query.append(WS_NEGOTIATE_QUERY.requiredCapability, input.capability);
  url.search = query.toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
  if (!response.ok) throw new Error("The running server is incompatible with this CLI.");
  const compatibility = Schema.decodeUnknownSync(WsBootstrapNegotiateResult)(await response.json());
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  const search = new URLSearchParams({
    [WS_COMPATIBILITY_QUERY.clientBuild]: controllerProtocol.clientBuild,
    [WS_COMPATIBILITY_QUERY.protocolEpoch]: String(compatibility.protocolEpoch),
    [WS_COMPATIBILITY_QUERY.protocolRevision]: String(compatibility.negotiatedRevision),
    [WS_COMPATIBILITY_QUERY.serverInstanceId]: compatibility.serverInstanceId,
  });
  const token = process.env.SYNARA_AUTH_TOKEN;
  if (token) search.set("token", token);
  url.search = search.toString();
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, {
      perMessageDeflate: false,
      maxPayload: 256 * 1024,
      handshakeTimeout: 10_000,
    });
    let settled = false;
    const finish = (error?: Error, value?: A) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.terminate();
      if (error) reject(error);
      else resolve(value!);
    };
    const timer = setTimeout(
      () =>
        finish(new Error("The local owner interface timed out before confirming the operation.")),
      input.timeoutMs,
    );
    socket.on("error", () => finish(new Error("Could not connect to the local owner interface.")));
    socket.on("close", () =>
      finish(new Error("The local owner connection closed before confirming the operation.")),
    );
    socket.once("open", () =>
      socket.send(
        JSON.stringify({
          _tag: "Request",
          id: "1",
          tag: input.method,
          payload: input.payload,
          headers: [],
        }),
      ),
    );
    socket.on("message", (data) => {
      try {
        const frame = JSON.parse(data.toString());
        if (frame._tag !== "Exit" || String(frame.requestId) !== "1") return;
        if (frame.exit?._tag !== "Success") {
          // Handoff handlers return user-facing messages. Trust management keeps
          // its opaque refusal because its causes can contain invitation material.
          const failure =
            input.method === WS_METHODS.remoteThreadHandoff && Array.isArray(frame.exit?.cause)
              ? frame.exit.cause.find((entry: { _tag?: unknown }) => entry._tag === "Fail")?.error
              : undefined;
          finish(new Error(typeof failure?.message === "string" ? failure.message : input.refusal));
          return;
        }
        finish(undefined, input.decode(frame.exit.value));
      } catch {
        finish(new Error("The local server returned an invalid remote management response."));
      }
    });
  });
}

export function requestLocalRemoteAccess(baseDir: string, request: RemoteAccessRequest) {
  return requestLocalOwnerRpc(baseDir, {
    method: WS_METHODS.hostsRemoteAccess,
    payload: { request },
    decode: Schema.decodeUnknownSync(RemoteAccessResult),
    timeoutMs: 30_000,
    refusal:
      "Remote management was refused. Check owner access, the runtime capability and the pending invitation in Settings.",
  });
}

export function requestLocalThreadHandoff(baseDir: string, request: RemoteThreadHandoffInput) {
  return requestLocalOwnerRpc(baseDir, {
    method: WS_METHODS.remoteThreadHandoff,
    payload: request,
    decode: Schema.decodeUnknownSync(RemoteThreadHandoffResult),
    timeoutMs: 310_000,
    refusal: "Conversation handoff was refused. Check owner access and server compatibility.",
    capability: REMOTE_THREAD_HANDOFF_CAPABILITY,
  });
}

export async function saveRemoteInvitation(
  file: string,
  result: RemoteAccessResult,
): Promise<void> {
  if (result.kind !== "invitation") throw new Error("The server did not issue an invitation.");
  // Exclusive creation prevents overwriting existing secrets or following symlinks.
  const handle = await fs.open(file, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(result.bundle, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

type RemoteHostState = Extract<RemoteAccessResult, { kind: "host-state" }>;

/** How often `remote code` rereads the host's pairing state while it waits. */
const PAIRING_POLL_MS = 2_000;
/** Consecutive failed reads before waiting gives up; the code itself stays valid. */
const PAIRING_POLL_FAILURE_LIMIT = 3;

function expectHostState(result: RemoteAccessResult): RemoteHostState {
  if (result.kind !== "host-state")
    throw new Error("The server returned an unexpected remote access state.");
  return result;
}

function approvalCommands(commandPrefix: string, entry: PendingApproval): string {
  return [
    `  ${commandPrefix} remote approve --invite-id ${entry.inviteId} --device-jkt ${entry.pendingDevice.deviceJkt}`,
    `  ${commandPrefix} remote reject --invite-id ${entry.inviteId}`,
  ].join("\n");
}

/** Light modules are drawn as full blocks; pin white on black so any terminal theme scans. */
function terminalQr(link: string): string {
  return renderUnicodeCompact(link, { ecc: "M", border: 2 })
    .split("\n")
    .map((line) => `  \u001b[97;40m${line}\u001b[0m`)
    .join("\n");
}

/**
 * The device picks its own label when it redeems the code, so strip control
 * characters before it reaches the owner's terminal: escape sequences could
 * fake output, erase the approval prompt, or set the clipboard.
 */
export function terminalSafeLabel(label: string): string {
  // oxlint-disable-next-line no-control-regex
  const visible = label.replace(/[\u0000-\u001f\u007f-\u009f]/gu, "").trim();
  return visible.length > 0 ? visible : "A device";
}

/**
 * `synara remote code`: the Settings "Connect a device" flow for a host without a screen.
 * Creates a single-use code through the owner RPC, prints it with its link,
 * fingerprint and (on a terminal) a QR code, then waits until a device joins.
 */
export async function runRemotePairingCode(input: {
  readonly request: (request: RemoteAccessRequest) => Promise<RemoteAccessResult>;
  readonly write: (text: string) => void;
  /** How the user invoked `synara`, including `--home-dir`, for follow-up commands. */
  readonly commandPrefix: string;
  readonly qr: boolean;
  readonly wait: boolean;
}): Promise<void> {
  const { request, write, commandPrefix } = input;
  // A new code withdraws requests still waiting for approval, as in Settings:
  // make the owner decide on those first.
  const waiting = pendingApprovals(
    expectHostState(await request({ operation: "list" })),
    Date.now(),
  );
  if (waiting.length > 0) {
    throw new Error(
      [
        "A device already used a pairing code and is waiting for your approval. A new code would withdraw that request.",
        "Approve each request only if you recognize the device, or reject it:",
        ...waiting.map(
          (entry) =>
            `${terminalSafeLabel(entry.pendingDevice.label)}\n${approvalCommands(commandPrefix, entry)}`,
        ),
      ].join("\n"),
    );
  }

  const code = await request({ operation: "create-code" });
  if (code.kind !== "pairing-code") throw new Error("The server did not issue a pairing code.");
  const link = remotePairingLink(code.accountAuthority, code);
  const minutes = Math.max(1, Math.round((Date.parse(code.expiresAt) - Date.now()) / 60_000));
  const groups = fingerprintGroups(code.rootFingerprint).map((group) => group.text);
  const fingerprintLines = [];
  for (let index = 0; index < groups.length; index += 4)
    fingerprintLines.push(groups.slice(index, index + 4).join(" "));
  write(
    [
      "",
      ...(input.qr && link ? [terminalQr(link), ""] : []),
      `Pairing code   ${code.code}`,
      ...fingerprintLines.map(
        (line, index) => (index === 0 ? "Fingerprint" : "").padEnd(15) + line,
      ),
      `Expires        in ${minutes} minute${minutes === 1 ? "" : "s"}, single use`,
      ...(link ? [`Link           ${link}`] : []),
      "",
      link
        ? `In the Synara app, scan this QR code, or choose Pair with Code and enter ${code.code}.`
        : `In the Synara app, choose Pair with Code and enter ${code.code}.`,
      "Sign in with the same account as this host, and check that the app shows the fingerprint above.",
      "",
    ].join("\n"),
  );
  if (!input.wait) return;

  write(
    "Waiting for a device. Press Ctrl-C to stop waiting; the code stays valid until it expires.\n",
  );
  const again = `Run \`${commandPrefix} remote code\` again.`;
  let announcedApproval = false;
  let failures = 0;
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, PAIRING_POLL_MS));
    let state: RemoteHostState;
    try {
      state = expectHostState(await request({ operation: "list" }));
      failures = 0;
    } catch (error) {
      if (++failures >= PAIRING_POLL_FAILURE_LIMIT) throw error;
      continue;
    }
    const entry = state.invitations.find((candidate) => candidate.inviteId === code.inviteId);
    if (!entry || entry.revoked) throw new Error(`The pairing code was withdrawn. ${again}`);
    if (entry.approved) {
      write(
        `\n${entry.pendingDevice ? terminalSafeLabel(entry.pendingDevice.label) : "A device"} is now connected to this host.\n`,
      );
      return;
    }
    if (Date.parse(entry.expiresAt) <= Date.now())
      throw new Error(
        entry.pendingDevice
          ? `The request expired before it was approved. ${again}`
          : `The pairing code expired before a device used it. ${again}`,
      );
    // A device signed in to the owner's account is approved in the same step;
    // keep waiting so that brief state, or an approval from another shell, ends here.
    const approval = pendingApprovals(state, Date.now()).find(
      (candidate) => candidate.inviteId === code.inviteId,
    );
    if (approval && !announcedApproval) {
      announcedApproval = true;
      write(
        [
          "",
          `${terminalSafeLabel(approval.pendingDevice.label)} used the code and needs your approval.`,
          `Its key: ${approval.pendingDevice.deviceJkt}`,
          "Approve it only if you recognize it. From another shell on this host:",
          approvalCommands(commandPrefix, approval),
          "Still waiting.",
          "",
        ].join("\n"),
      );
    }
  }
}
