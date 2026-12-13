// A paired browser may read the development listener for its chat. It never
// supplies a host, headers, request body or credentials to a general proxy.
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { ServerPreviewWebsiteInput, ServerPreviewWebsiteResult } from "@synara/contracts";
import { isWorkspaceRootWithin } from "@synara/shared/threadWorkspace";
import { scanLocalServers } from "./localServerMonitor";

const MAX_BYTES = 3 * 1024 * 1024;
let scanning: ReturnType<typeof scanLocalServers> | undefined;
function listeners() {
  // Coalesce overlapping asset requests but never retain a stale port grant.
  return (scanning ??= scanLocalServers({ requireListenerCwd: true }).finally(() => {
    scanning = undefined;
  }));
}

export async function previewWebsite(
  cwd: string,
  resource: ServerPreviewWebsiteInput["resource"],
  signal: AbortSignal,
): Promise<ServerPreviewWebsiteResult> {
  const root = await realpath(cwd);
  if (root === path.parse(root).root || root === homedir()) throw new Error("Missing project");
  const servers: Array<NonNullable<ServerPreviewWebsiteResult["servers"]>[number]> = [];
  for (const server of await listeners()) {
    if (!server.cwd || !server.isStoppable || (resource && server.pid !== resource.pid)) continue;
    const directory = await realpath(server.cwd).catch(() => undefined);
    if (!directory || !isWorkspaceRootWithin(directory, root)) continue;
    for (const { host, port, family } of server.addresses) {
      const ipv4 = family === "tcp4" && ["127.0.0.1", "0.0.0.0", "*"].includes(host);
      const ipv6 = family === "tcp6" && ["::1", "::", "*"].includes(host);
      if (port < 1024 || (!ipv4 && !ipv6)) continue;
      if (!resource) {
        if (!servers.some((s) => s.port === port && s.pid === server.pid))
          servers.push({ pid: server.pid, port, name: server.displayName });
        continue;
      }
      if (resource.port !== port) continue;
      const origin = `http://${ipv6 ? "[::1]" : "127.0.0.1"}:${port}`;
      const target = resource.path;
      if (
        !target.startsWith("/") ||
        target.startsWith("//") ||
        target.includes("\\") ||
        target.includes("#") ||
        /[\r\n]/.test(target)
      )
        throw new Error("Invalid path");
      const url = new URL(target, origin);
      if (url.origin !== origin || url.username || url.password) throw new Error("Invalid origin");
      const response = await fetch(url, {
        method: "GET",
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      });
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          size += chunk.byteLength;
          if (size > MAX_BYTES) throw new Error("Resource too large");
          chunks.push(chunk);
        }
      }
      return {
        response: {
          status: response.status,
          contentType: response.headers.get("content-type") ?? "application/octet-stream",
          base64: Buffer.concat(chunks).toString("base64"),
        },
      };
    }
  }
  if (resource) throw new Error("Development server not found");
  return { servers };
}
