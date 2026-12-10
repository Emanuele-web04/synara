// A host built before SynMate, made from the current one (`start-app.ts --old-host` only).
//
//   bun old-host-proxy.ts <port> <serverPort>
//
// It sits between the web app and the server and passes everything through, except that every
// `mates.*` request reaches the server under a method name the server has never heard of. The
// server then answers exactly as a host without those methods does; nothing here makes up a
// reply. Like such a host, it does not advertise the SynMate capability (`mates.synmate`) in the
// connection handshake, over HTTP or WebSocket. `GET /__scenario/state` counts the WebSocket connections the web app opened and the
// `mates.*` requests it sent, so a scenario can tell a reconnect loop from a quiet socket.
// `POST /__scenario/mode {"renameMates": false}` passes `mates.*` through untouched (the control).
//
// Run with Bun: it is the one runtime here with a WebSocket server and client built in.

interface ClientSocket {
  readonly data: {
    readonly path: string;
    upstream?: WebSocket;
    queue: Array<string | Uint8Array>;
  };
  send(message: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

const [port, serverPort] = process.argv.slice(2).map(Number);
const UPSTREAM = `127.0.0.1:${serverPort}`;
const UNKNOWN_SUFFIX = ".unknownOnThisHost";

let connections = 0;
let mateRequests = 0;
const mateTags: string[] = [];
/** Off: a plain pass-through, the control that shows the proxy itself changes nothing. */
let renameMates = true;

/** Renames `mates.*` requests in one client frame (a message or a batch of them). */
const rewrite = (frame: string): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame);
  } catch {
    return frame;
  }
  let changed = false;
  const visit = (message: unknown) => {
    if (!message || typeof message !== "object") return message;
    const request = message as { _tag?: unknown; tag?: unknown };
    if (
      request._tag === "Request" &&
      typeof request.tag === "string" &&
      request.tag.startsWith("mates.")
    ) {
      mateRequests += 1;
      mateTags.push(request.tag);
      if (!renameMates) return message;
      changed = true;
      return { ...request, tag: `${request.tag}${UNKNOWN_SUFFIX}` };
    }
    return message;
  };
  const next = Array.isArray(parsed) ? parsed.map(visit) : visit(parsed);
  return changed ? JSON.stringify(next) : frame;
};

const MATES_CAPABILITY = "mates.synmate";

/** Drops the SynMate capability from every string list in a server answer, as an old host omits it. */
const hideMatesCapability = (text: string): string => {
  if (!renameMates || !text.includes(MATES_CAPABILITY)) return text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.filter((item) => item !== MATES_CAPABILITY).map(visit);
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
    }
    return value;
  };
  return JSON.stringify(visit(parsed));
};

Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(request: Request, server: { upgrade(request: Request, options: unknown): boolean }) {
    const url = new URL(request.url);
    if (url.pathname === "/__scenario/state") {
      return Response.json({
        connections,
        mateRequests,
        mateTags: mateTags.slice(-50),
        renameMates,
      });
    }
    if (url.pathname === "/__scenario/mode" && request.method === "POST") {
      renameMates = ((await request.json()) as { renameMates?: unknown }).renameMates !== false;
      return Response.json({ renameMates });
    }
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const upgraded = server.upgrade(request, {
        data: { path: `${url.pathname}${url.search}`, queue: [] },
      });
      return upgraded ? undefined : new Response("upgrade failed", { status: 400 });
    }
    const headers = new Headers(request.headers);
    headers.delete("host");
    const answer = await fetch(`http://${UPSTREAM}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual",
    });
    if (!answer.headers.get("content-type")?.includes("json")) {
      return new Response(answer.body, { status: answer.status, headers: answer.headers });
    }
    const answerHeaders = new Headers(answer.headers);
    answerHeaders.delete("content-length");
    answerHeaders.delete("content-encoding");
    return new Response(hideMatesCapability(await answer.text()), {
      status: answer.status,
      headers: answerHeaders,
    });
  },
  websocket: {
    open(ws: ClientSocket) {
      connections += 1;
      const upstream = new WebSocket(`ws://${UPSTREAM}${ws.data.path}`);
      upstream.binaryType = "arraybuffer";
      ws.data.upstream = upstream;
      upstream.addEventListener("open", () => {
        for (const frame of ws.data.queue.splice(0)) upstream.send(frame);
      });
      upstream.addEventListener("message", (event: MessageEvent) => {
        const data = event.data as string | ArrayBuffer;
        ws.send(typeof data === "string" ? hideMatesCapability(data) : data);
      });
      upstream.addEventListener("close", (event: CloseEvent) => {
        ws.close(event.code === 1005 || event.code === 1006 ? 1000 : event.code, event.reason);
      });
      upstream.addEventListener("error", () => ws.close(1011, "upstream error"));
    },
    message(ws: ClientSocket, message: string | Uint8Array) {
      const frame = typeof message === "string" ? rewrite(message) : message;
      const upstream = ws.data.upstream;
      if (upstream?.readyState === WebSocket.OPEN) upstream.send(frame);
      else ws.data.queue.push(frame);
    },
    close(ws: ClientSocket) {
      ws.data.upstream?.close();
    },
  },
});

console.error(`[old-host-proxy] listening on ${port}, server ${serverPort}`);
