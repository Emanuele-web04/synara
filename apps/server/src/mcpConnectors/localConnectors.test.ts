import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as Path from "node:path";
import * as Http from "node:http";
import { describe, expect, it } from "vitest";
import { McpConnectorRuntime } from "./runtime.ts";
import { normalizeConnectorInput } from "./config.ts";

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
};

function harness(activeOwners: Set<string> = new Set(["owner", "other"])) {
  let saved: string | null = null;
  let registrations: ReadonlyArray<{ name: string; connectorId: string }> = [];
  let now = Date.now();
  const runtime = new McpConnectorRuntime({
    load: async () => saved,
    save: async (document) => {
      saved = document;
    },
    publish: (next) => {
      registrations = next;
    },
    redirectUrl: () => "http://127.0.0.1/oauth/mcp/callback",
    clientVersion: "1",
    logWarning: () => {},
    ownerActive: (token) => activeOwners.has(token),
    now: () => now,
  });
  return {
    runtime,
    activeOwners,
    saved: () => saved,
    registrations: () => registrations,
    advance: () => {
      now += 20_000;
    },
  };
}

describe("local connector approval and execution", () => {
  it("keeps a stdio proposal inert, hides env values, binds sessions, cancels calls and confirms removal", async () => {
    const dir = await mkdtemp(Path.join(tmpdir(), "synara-mcp-stdio-"));
    const fixture = Path.join(dir, "server.mjs");
    const marker = Path.join(dir, "started");
    await writeFile(
      fixture,
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      appendFileSync("started", "start\\n");
      const send = (id, result) => process.stdout.write(JSON.stringify({jsonrpc:"2.0", id, result}) + "\\n");
      createInterface({input:process.stdin}).on("line", (line) => {
        const m = JSON.parse(line);
        if(m.method === "initialize") send(m.id, {protocolVersion:"2025-06-18", capabilities:{tools:{}}, serverInfo:{name:"fixture", version:"1"}});
        else if(m.method === "tools/list") send(m.id, {tools:[{name:"ping", inputSchema:{type:"object"}}]});
        else if(m.method === "tools/call" && m.params.name === "wait") appendFileSync("started", "waiting\\n");
        else if(m.method === "notifications/cancelled") appendFileSync("started", "cancelled\\n");
        else if(m.method === "tools/call") send(m.id, {content:[{type:"text",text:process.env.MCP_TEST_SECRET === "test-secret" ? "configured" : "missing"}]});
      });
      process.stdin.on("end", () => process.exit(0));
    `,
    );
    const h = harness();
    try {
      await h.runtime.init();
      const proposal = await h.runtime.proposeAdd(
        {
          name: "Fixture",
          command: process.execPath,
          args: [fixture],
          cwd: dir,
          env: { MCP_TEST_SECRET: "test-secret" },
        },
        "thread",
      );
      expect(proposal.connector).toMatchObject({
        transport: "stdio",
        command: process.execPath,
        args: [fixture],
        cwd: dir,
        envKeys: ["MCP_TEST_SECRET"],
      });
      expect(JSON.stringify(h.runtime.listProposals())).not.toContain("test-secret");
      await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
      expect(h.registrations()).toEqual([]);
      await h.runtime.resolveProposal({ proposalId: proposal.proposalId, resolution: "accepted" });
      const connector = h.runtime.list()[0]!;
      expect(connector).toMatchObject({ status: "connected", transport: "stdio" });
      expect(JSON.stringify(h.runtime.list())).not.toContain("test-secret");
      expect(h.saved()).toContain("test-secret");
      expect(h.registrations()).toEqual([
        { name: connector.serverName, connectorId: connector.connectorId },
      ]);
      const start = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        body: initialize,
      });
      expect(start.sessionId).toBeTruthy();
      const sessionId = start.sessionId!;
      const call = (id: string, name: string) => ({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: {} },
      });
      const result = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        sessionId,
        body: call("ping", "ping"),
      });
      expect(result.body).toMatchObject({
        kind: "json",
        value: { result: { content: [{ text: "configured" }] } },
      });
      const stolen = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "other",
        sessionId,
        body: call("stolen", "ping"),
      });
      expect(stolen.body).toMatchObject({ kind: "json", value: { error: expect.any(Object) } });
      const waiting = h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        sessionId,
        body: call("caller-77", "wait"),
      });
      await expect.poll(async () => readFile(marker, "utf8")).toContain("waiting");
      await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        sessionId,
        body: {
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: "caller-77" },
        },
      });
      expect((await waiting).body).toMatchObject({
        kind: "json",
        value: { error: expect.any(Object) },
      });
      await expect.poll(async () => readFile(marker, "utf8")).toContain("cancelled");
      const removal = await h.runtime.proposeRemove(connector.connectorId, "thread");
      expect(h.runtime.list()).toHaveLength(1);
      await h.runtime.resolveProposal({ proposalId: removal.proposalId, resolution: "dismissed" });
      expect(h.runtime.list()).toHaveLength(1);
      const approvedRemoval = await h.runtime.proposeRemove(connector.connectorId, "thread");
      await h.runtime.resolveProposal({
        proposalId: approvedRemoval.proposalId,
        resolution: "accepted",
      });
      expect(h.runtime.list()).toEqual([]);
      expect(h.registrations()).toEqual([]);
      expect(h.saved()).not.toContain("test-secret");
    } finally {
      await h.runtime.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("multiplexes multiple bearers over one stdio subprocess with isolated sessions, cancellation and teardown", async () => {
    const dir = await mkdtemp(Path.join(tmpdir(), "synara-mcp-shared-"));
    const fixture = Path.join(dir, "server.mjs");
    const marker = Path.join(dir, "events.jsonl");
    await writeFile(
      fixture,
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const record = (entry) => appendFileSync("events.jsonl", JSON.stringify(entry) + "\\n");
      record({ event: "start", pid: process.pid, secret: process.env.MCP_TEST_SECRET ?? null });
      const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      const timers = new Map();
      createInterface({ input: process.stdin }).on("line", (line) => {
        const m = JSON.parse(line);
        if (m.method === "initialize") {
          send(m.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "shared-fixture", version: "1" } });
        } else if (m.method === "tools/call" && m.params.name === "info") {
          send(m.id, { content: [{ type: "text", text: JSON.stringify({ pid: process.pid, tag: m.params.arguments.tag, secret: process.env.MCP_TEST_SECRET ?? null }) }] });
        } else if (m.method === "tools/call" && m.params.name === "slow") {
          const tag = m.params.arguments.tag;
          record({ event: "slow-start", tag, requestId: m.id });
          const timer = setTimeout(() => {
            timers.delete(m.id);
            send(m.id, { content: [{ type: "text", text: JSON.stringify({ pid: process.pid, tag }) }] });
          }, m.params.arguments.delayMs);
          timers.set(m.id, timer);
        } else if (m.method === "notifications/cancelled") {
          const timer = timers.get(m.params.requestId);
          if (timer) {
            clearTimeout(timer);
            timers.delete(m.params.requestId);
          }
          record({ event: "cancelled", requestId: m.params.requestId });
        }
      });
      process.stdin.on("end", () => process.exit(0));
    `,
    );
    const readEvents = async () => {
      const text = await readFile(marker, "utf8").catch(() => "");
      return text
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    };
    const isAlive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code !== "ESRCH";
      }
    };
    const parsePayload = (result: { body: unknown }) => {
      const value = (result.body as { value: { result: { content: Array<{ text: string }> } } })
        .value;
      return JSON.parse(value.result.content[0]!.text) as {
        pid: number;
        tag: string;
        secret?: string | null;
      };
    };
    const h = harness(new Set(["owner", "other"]));
    try {
      await h.runtime.init();
      const proposal = await h.runtime.proposeAdd(
        {
          name: "SharedFixture",
          command: process.execPath,
          args: [fixture],
          cwd: dir,
          env: { MCP_TEST_SECRET: "v1" },
        },
        "thread",
      );
      await h.runtime.resolveProposal({ proposalId: proposal.proposalId, resolution: "accepted" });
      const connector = h.runtime.list()[0]!;
      // Probe spawned once and exited; reset marker so we strictly count active session launches.
      await writeFile(marker, "");

      const [startA, startB] = await Promise.all([
        h.runtime.forward(connector.connectorId, {
          method: "POST",
          ownerToken: "owner",
          body: initialize,
        }),
        h.runtime.forward(connector.connectorId, {
          method: "POST",
          ownerToken: "other",
          body: initialize,
        }),
      ]);
      expect(startA.status).toBe(200);
      expect(startB.status).toBe(200);
      const sessionA = startA.sessionId!;
      const sessionB = startB.sessionId!;
      expect(sessionA).not.toBe(sessionB);

      const saved = await h.runtime.connect({
        name: "SharedFixture",
        command: process.execPath,
        args: [fixture],
        cwd: dir,
        env: { MCP_TEST_SECRET: "v1" },
      });
      expect(saved.connector?.status).toBe("connected");
      const launches1 = (await readEvents()).filter((entry) => entry.event === "start");
      expect(launches1).toHaveLength(1);
      const pid1 = launches1[0]!.pid as number;

      // Same JSON-RPC request ID from two bearers must not collide.
      const [infoA, infoB] = await Promise.all([
        h.runtime.forward(connector.connectorId, {
          method: "POST",
          ownerToken: "owner",
          sessionId: sessionA,
          body: {
            jsonrpc: "2.0",
            id: 42,
            method: "tools/call",
            params: { name: "info", arguments: { tag: "A" } },
          },
        }),
        h.runtime.forward(connector.connectorId, {
          method: "POST",
          ownerToken: "other",
          sessionId: sessionB,
          body: {
            jsonrpc: "2.0",
            id: 42,
            method: "tools/call",
            params: { name: "info", arguments: { tag: "B" } },
          },
        }),
      ]);
      expect(parsePayload(infoA)).toEqual({ pid: pid1, tag: "A", secret: "v1" });
      expect(parsePayload(infoB)).toEqual({ pid: pid1, tag: "B", secret: "v1" });

      // Cancelling Owner A's slow call must not disrupt Owner B's concurrent slow call with the same logical ID.
      const slowA = h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        sessionId: sessionA,
        body: {
          jsonrpc: "2.0",
          id: "shared-id",
          method: "tools/call",
          params: { name: "slow", arguments: { tag: "slow-A", delayMs: 30_000 } },
        },
      });
      const slowB = h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "other",
        sessionId: sessionB,
        body: {
          jsonrpc: "2.0",
          id: "shared-id",
          method: "tools/call",
          params: { name: "slow", arguments: { tag: "slow-B", delayMs: 120 } },
        },
      });
      await expect
        .poll(
          async () => (await readEvents()).filter((entry) => entry.event === "slow-start").length,
        )
        .toBe(2);
      const cancelA = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        sessionId: sessionA,
        body: {
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: "shared-id" },
        },
      });
      expect(cancelA.status).toBe(202);
      const [resSlowA, resSlowB] = await Promise.all([slowA, slowB]);
      expect(resSlowA.body).toMatchObject({ kind: "json", value: { error: expect.any(Object) } });
      expect(parsePayload(resSlowB)).toEqual({ pid: pid1, tag: "slow-B" });
      await expect
        .poll(async () => (await readEvents()).some((entry) => entry.event === "cancelled"))
        .toBe(true);

      // Cross-owner DELETE must fail with 404 and leave Owner B intact.
      const stolenDelete = await h.runtime.forward(connector.connectorId, {
        method: "DELETE",
        ownerToken: "owner",
        sessionId: sessionB,
      });
      expect(stolenDelete.status).toBe(404);

      // Closing Owner A leaves Owner B working on the exact same subprocess PID.
      const deleteA = await h.runtime.forward(connector.connectorId, {
        method: "DELETE",
        ownerToken: "owner",
        sessionId: sessionA,
      });
      expect(deleteA.status).toBe(204);
      expect(isAlive(pid1)).toBe(true);

      const stillB = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "other",
        sessionId: sessionB,
        body: {
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: { name: "info", arguments: { tag: "B-after-A" } },
        },
      });
      expect(parsePayload(stillB)).toEqual({ pid: pid1, tag: "B-after-A", secret: "v1" });
      expect((await readEvents()).filter((entry) => entry.event === "start")).toHaveLength(1);

      // Closing Owner B (last logical session) tears down the shared subprocess.
      const deleteB = await h.runtime.forward(connector.connectorId, {
        method: "DELETE",
        ownerToken: "other",
        sessionId: sessionB,
      });
      expect(deleteB.status).toBe(204);
      await expect.poll(() => isAlive(pid1)).toBe(false);

      // Revoking Owner A via sweep leaves Owner B on PID2; revoking Owner B tears down PID2.
      await writeFile(marker, "");
      const s2A = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        body: initialize,
      });
      const s2B = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "other",
        body: initialize,
      });
      const pid2 = (await readEvents()).find((entry) => entry.event === "start")!.pid as number;
      h.activeOwners.delete("owner");
      await h.runtime.sweepStdio((token) => h.activeOwners.has(token));
      expect(isAlive(pid2)).toBe(true);
      const afterSweepB = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "other",
        sessionId: s2B.sessionId!,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "info", arguments: { tag: "B-swept" } },
        },
      });
      expect(parsePayload(afterSweepB)).toEqual({ pid: pid2, tag: "B-swept", secret: "v1" });
      const deadA = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        sessionId: s2A.sessionId!,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "info", arguments: { tag: "A-swept" } },
        },
      });
      expect(deadA.body).toMatchObject({
        kind: "json",
        value: { id: 1, error: { message: expect.stringContaining("unavailable") } },
      });
      h.activeOwners.delete("other");
      await h.runtime.sweepStdio((token) => h.activeOwners.has(token));
      await expect.poll(() => isAlive(pid2)).toBe(false);

      // Updating connector env while a session is live restarts immediately on a new PID with the new secret; removal tears it down.
      h.activeOwners.add("owner");
      const liveBeforeUpdate = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        body: initialize,
      });
      const pidBeforeUpdate = parsePayload(
        await h.runtime.forward(connector.connectorId, {
          method: "POST",
          ownerToken: "owner",
          sessionId: liveBeforeUpdate.sessionId!,
          body: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "info", arguments: { tag: "v1-live" } },
          },
        }),
      ).pid;
      const updateProposal = await h.runtime.proposeAdd(
        {
          name: "SharedFixture",
          command: process.execPath,
          args: [fixture],
          cwd: dir,
          env: { MCP_TEST_SECRET: "v2" },
        },
        "thread",
      );
      await h.runtime.resolveProposal({
        proposalId: updateProposal.proposalId,
        resolution: "accepted",
      });
      await expect.poll(() => isAlive(pidBeforeUpdate)).toBe(false);
      const staleAfterUpdate = await h.runtime.forward(connector.connectorId, {
        method: "POST",
        ownerToken: "owner",
        sessionId: liveBeforeUpdate.sessionId!,
        body: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "info", arguments: { tag: "stale" } },
        },
      });
      expect(staleAfterUpdate.body).toMatchObject({
        kind: "json",
        value: { id: 2, error: { message: expect.stringContaining("session expired") } },
      });
      const updated = h.runtime.list()[0]!;
      expect(updated.connectorId).toBe(connector.connectorId);
      const s3 = await h.runtime.forward(updated.connectorId, {
        method: "POST",
        ownerToken: "owner",
        body: initialize,
      });
      const info3 = await h.runtime.forward(updated.connectorId, {
        method: "POST",
        ownerToken: "owner",
        sessionId: s3.sessionId!,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "info", arguments: { tag: "v2" } },
        },
      });
      const payload3 = parsePayload(info3);
      expect(payload3.secret).toBe("v2");
      expect(payload3.pid).not.toBe(pidBeforeUpdate);

      const removal = await h.runtime.proposeRemove(updated.connectorId, "thread");
      await h.runtime.resolveProposal({ proposalId: removal.proposalId, resolution: "accepted" });
      await expect.poll(() => isAlive(payload3.pid)).toBe(false);
    } finally {
      await h.runtime.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("keeps an offline loopback connector and publishes it only when the server answers", async () => {
    let probes = 0;
    const server = Http.createServer((_req, res) => {
      probes += 1;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            serverInfo: { name: "local", version: "1" },
          },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as import("node:net").AddressInfo;
    const h = harness();
    try {
      const proposal = await h.runtime.proposeAdd(
        { name: "Local", url: `http://127.0.0.1:${address.port}/mcp` },
        "thread",
      );
      expect(probes).toBe(0);
      await h.runtime.resolveProposal({ proposalId: proposal.proposalId, resolution: "accepted" });
      expect(h.runtime.list()[0]).toMatchObject({ transport: "local-http", status: "connected" });
      expect(probes).toBe(1);
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      h.advance();
      await h.runtime.refreshLocalStatus();
      expect(h.runtime.list()[0]?.status).toBe("unreachable");
      expect(h.registrations()).toEqual([]);
      await new Promise<void>((resolve) => server.listen(address.port, "127.0.0.1", resolve));
      h.advance();
      await h.runtime.refreshLocalStatus();
      expect(h.runtime.list()[0]?.status).toBe("connected");
      expect(h.registrations()).toHaveLength(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await h.runtime.dispose();
    }
  });

  it.each([
    { name: "Bad", command: "node", args: "--help" },
    { name: "Bad", command: "node", args: ["a\0b"] },
    { name: "Bad", command: "node", args: [], env: { "BAD=KEY": "secret" } },
    { name: "Bad", command: "node", args: [], url: "https://example.com" },
  ])("rejects invalid stdio settings before execution: %j", (input) => {
    expect(() => normalizeConnectorInput(input)).toThrow();
  });
});
