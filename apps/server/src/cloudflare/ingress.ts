import http from "node:http";
import { WebSocketServer } from "ws";
import {
  confirmClientHello,
  REMOTE_OUTER_PATH,
  type RemoteTlsServer,
} from "../remoteTransport/tunnel";
import { reportReliabilityIssue } from "../reliability";

export async function startCloudflareIngress(
  tunnel: RemoteTlsServer,
  available: () => boolean,
  prepare: () => Promise<void> = async () => {},
  /** The tunnel's inner upgrade can wait for the check instead, so it overlaps the handshake. */
  deferrable: () => boolean = () => false,
) {
  let hostname: string | undefined;
  const addressed = (request: http.IncomingMessage) =>
    hostname !== undefined && request.headers.host === hostname;
  const allowed = async (request: http.IncomingMessage) => {
    if (!addressed(request)) return false;
    await prepare();
    return available();
  };
  const server = http.createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    void allowed(request)
      .catch(() => false)
      .then((admitted) =>
        response
          .writeHead(admitted && request.method === "GET" && request.url === "/health" ? 200 : 404)
          .end(),
      );
  });
  const websocket = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: false,
  });
  confirmClientHello(websocket);
  server.on("upgrade", (request, socket, head) => {
    const onError = () => {
      reportReliabilityIssue("remote.ingress_socket_error");
      socket.destroy();
    };
    socket.on("error", onError);
    const refuse = () => socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    if (request.url !== REMOTE_OUTER_PATH || request.method !== "GET") {
      refuse();
      return;
    }
    void Promise.resolve((addressed(request) && deferrable()) || allowed(request))
      .catch(() => false)
      .then((admitted) => {
        if (socket.destroyed) return;
        if (!admitted) {
          if (addressed(request)) reportReliabilityIssue("remote.admission_refused");
          refuse();
          return;
        }
        socket.off("error", onError);
        websocket.handleUpgrade(request, socket, head, (outer) =>
          tunnel.accept(outer, { via: "cloudflare" }, request.headers),
        );
      });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    port: (server.address() as import("node:net").AddressInfo).port,
    setHostname: (value: string) => {
      hostname = value;
    },
    close: async () => {
      for (const socket of websocket.clients) socket.terminate();
      websocket.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
