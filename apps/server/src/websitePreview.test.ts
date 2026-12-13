import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { scanLocalServers } from "./localServerMonitor";
import { previewWebsite } from "./websitePreview";

vi.mock("./localServerMonitor", () => ({ scanLocalServers: vi.fn() }));

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "paired-preview-"));
});
afterEach(async () => {
  vi.mocked(scanLocalServers).mockReset();
  await rm(cwd, { force: true, recursive: true });
});

it("limits paired reads to a live development process in the selected workspace", async () => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.method + " " + request.url);
    if (request.url === "/redirect") {
      response.writeHead(302, { location: "/other" });
      response.end();
      return;
    }
    if (request.url === "/oversize") {
      response.end(Buffer.alloc(3 * 1024 * 1024 + 1));
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end("<h1>Preview</h1>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing ephemeral listener");
    const { port } = address;
    const pid = 123;
    const listener = {
      pid,
      id: "server",
      displayName: "Vite",
      command: "node",
      args: "",
      ports: [port],
      isStoppable: true,
      cwd,
      addresses: [{ host: "127.0.0.1", port, family: "tcp4" as const, url: null }],
    };
    const scan = vi.mocked(scanLocalServers);
    scan.mockResolvedValue([listener]);
    const read = (file: string) =>
      previewWebsite(cwd, { pid, port, path: file }, AbortSignal.timeout(5000));
    await expect(previewWebsite(cwd, undefined, AbortSignal.timeout(5000))).resolves.toEqual({
      servers: [{ pid, port, name: "Vite" }],
    });
    await expect(read("/report?q=2")).resolves.toEqual({
      response: {
        status: 200,
        contentType: "text/html",
        base64: Buffer.from("<h1>Preview</h1>").toString("base64"),
      },
    });
    for (const bad of [
      "//example.test/",
      "https://example.test/",
      "/\\example.test",
      "/redirect",
      "/oversize",
    ])
      await expect(read(bad)).rejects.toThrow();
    for (const overrides of [
      { pid: 456 },
      { cwd: tmpdir() },
      { isStoppable: false },
      { addresses: [] },
      { addresses: [{ host: "*", port, family: "tcp" as const, url: null }] },
    ]) {
      scan.mockResolvedValueOnce([{ ...listener, ...overrides }]);
      await expect(read("/other")).rejects.toThrow();
    }
    expect(requests).toEqual(["GET /report?q=2", "GET /redirect", "GET /oversize"]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
