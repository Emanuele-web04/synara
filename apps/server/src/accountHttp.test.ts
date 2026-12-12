import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { accountFetch, createServerAccountClient } from "./accountHttp.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function startServer(path: string) {
  // Count only requests to this route. Local port probes may open unrelated sockets.
  const requests: Socket[] = [];
  // Like the account API edge, leave the idle lifetime entirely up to the client.
  const server = createServer({ keepAliveTimeout: 0 }, (req, res) => {
    if (req.url === path) requests.push(req.socket);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ method: req.method, auth: req.headers.authorization }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, requests };
}

describe("accountFetch", () => {
  // Node's fetch drops an idle connection after 4 s; account polls are 10-60 s apart.
  it("reuses one connection across a gap longer than Node's 4 s default", async () => {
    const { origin, requests } = await startServer("/poll");
    const first = await accountFetch(origin + "/poll");
    expect(first.headers.get("keep-alive")).toBeNull();
    expect(await first.json()).toEqual({ method: "GET" });
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    const second = await accountFetch(origin + "/poll", {
      method: "POST",
      headers: { authorization: "Bearer test" },
      body: "{}",
      signal: AbortSignal.timeout(5_000),
    });
    expect(await second.json()).toEqual({ method: "POST", auth: "Bearer test" });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toBe(requests[0]);
  }, 15_000);
});

describe("createServerAccountClient", () => {
  it("sends a stored identity's requests to its configured address", async () => {
    const { origin, requests } = await startServer("/api/v1/instance");
    vi.stubEnv("SYNARA_ACCOUNT_URL", origin);
    vi.stubEnv("SYNARA_ACCOUNT_ISSUER", "http://identity.invalid/api/v1");

    // `.invalid` never resolves, so a request proves the request used the address;
    // the stub's body is not instance metadata, so decoding it may fail afterwards.
    const client = createServerAccountClient("http://identity.invalid");
    await client.instance().catch(() => undefined);
    expect(requests).toHaveLength(1);
  });
});
