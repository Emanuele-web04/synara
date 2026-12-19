import { randomUUID } from "node:crypto";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpConnectorTransport } from "@synara/contracts";
import { McpStdioTransport } from "../platform/mcpStdioTransport.ts";
import { jsonRpcErrorResult, type McpConnectorProxyResult } from "./proxy.ts";
import type { McpConnectorForwardRequest } from "./runtime.ts";
import { lazyModule } from "../lazyModule.ts";

// The MCP client and its schemas (about 200 modules) load on first use, not at every backend start.
const loadMcpSdk = lazyModule(async () => {
  const [client, types] = await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/types.js"),
  ]);
  return {
    Client: client.Client,
    ResultSchema: types.ResultSchema,
    JSONRPCMessageSchema: types.JSONRPCMessageSchema,
  };
});

type StdioConfig = Extract<McpConnectorTransport, { transport: "stdio" }>;
class StdioUnavailable extends Error {}
interface StdioConnection {
  readonly client: Client;
  readonly transport: McpStdioTransport;
  readonly connectorId: string | null;
}
interface StdioUpstream {
  readonly connectorId: string;
  readonly configKey: string;
  readonly sessions: Set<string>;
  connection?: StdioConnection | undefined;
  connectPromise?: Promise<StdioConnection | undefined> | undefined;
  waiters: number;
  announced: boolean;
  stopping: boolean;
  closed: boolean;
  closing?: Promise<void> | undefined;
}
interface StdioSession {
  readonly id: string;
  readonly connectorId: string;
  readonly owner: string;
  readonly upstream: StdioUpstream;
  touched: number;
  active: number;
  stopping: boolean;
  closing?: Promise<void> | undefined;
  readonly requests: Map<string, AbortController>;
}

type McpClientConstructor = typeof Client;

export function stdioConfigKey(config: StdioConfig): string {
  const env = Object.entries(config.env ?? {}).toSorted(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    command: config.command,
    args: config.args,
    cwd: config.cwd ?? "",
    env,
  });
}

// Nothing may be awaited between the caller's retirement checks and owned.add, or a disconnect could finish in between.
async function open(
  config: StdioConfig,
  owned: Set<StdioConnection>,
  connectorId: string | null,
  McpClient: McpClientConstructor,
): Promise<StdioConnection> {
  const client = new McpClient({ name: "Synara", version: "1.0.0" }, { capabilities: {} });
  const transport = new McpStdioTransport(config);
  const connection = { client, transport, connectorId };
  owned.add(connection);
  try {
    await client.connect(transport, { timeout: 5_000 });
    return connection;
  } catch {
    await transport.close();
    owned.delete(connection);
    throw new StdioUnavailable("The local MCP server is not running or did not initialize.");
  }
}

export class StdioConnectorSessions {
  private readonly upstreams = new Map<string, StdioUpstream>();
  private readonly closingUpstreams = new Map<StdioUpstream, Promise<void>>();
  private readonly sessions = new Map<string, StdioSession>();
  private readonly retired = new Set<string>();
  private readonly starting = new Map<string, Set<Promise<McpConnectorProxyResult>>>();
  private readonly owned = new Set<StdioConnection>();
  private readonly probes = new Set<Promise<boolean>>();
  private opening = 0;
  private disposed = false;

  constructor(
    private readonly ownerActive: (token: string) => boolean,
    private readonly statusChanged: (connectorId: string, available: boolean) => Promise<void>,
  ) {}

  async probe(config: StdioConfig, connectorId: string | null = null): Promise<boolean> {
    const { Client: McpClient } = await loadMcpSdk();
    if (this.disposed) throw new StdioUnavailable("The connector runtime is closed.");
    if (connectorId && this.retired.has(connectorId)) return false;
    const pending = this.probeConnection(config, connectorId, McpClient);
    this.probes.add(pending);
    try {
      return await pending;
    } finally {
      this.probes.delete(pending);
    }
  }

  private async probeConnection(
    config: StdioConfig,
    connectorId: string | null,
    McpClient: McpClientConstructor,
  ): Promise<boolean> {
    let connection: Awaited<ReturnType<typeof open>>;
    try {
      connection = await open(config, this.owned, connectorId, McpClient);
    } catch (error) {
      if (error instanceof StdioUnavailable) return false;
      throw error;
    }
    await connection.transport.close();
    await connection.client.close();
    this.owned.delete(connection);
    return true;
  }

  async forward(
    connectorId: string,
    config: StdioConfig,
    request: McpConnectorForwardRequest,
  ): Promise<McpConnectorProxyResult> {
    const { Client: McpClient, JSONRPCMessageSchema, ResultSchema } = await loadMcpSdk();
    const owner = request.ownerToken;
    if (!owner || !this.ownerActive(owner) || this.disposed || this.retired.has(connectorId))
      return jsonRpcErrorResult(request.body, "The MCP session is unavailable.", 403);
    if (request.method === "DELETE") {
      const session = request.sessionId ? this.sessions.get(request.sessionId) : undefined;
      if (!session || session.owner !== owner || session.connectorId !== connectorId)
        return { status: 404, sessionId: null, body: { kind: "empty" } };
      await this.close(request.sessionId!);
      return { status: 204, sessionId: null, body: { kind: "empty" } };
    }
    const body = request.body;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      !("method" in body) ||
      typeof body.method !== "string" ||
      !JSONRPCMessageSchema.safeParse(body).success
    ) {
      return jsonRpcErrorResult(body, "Expected one MCP request.", 400);
    }
    const message = body as {
      method: string;
      id?: string | number;
      params?: Record<string, unknown>;
    };
    if (message.method === "initialize") {
      const pending = this.initialize(connectorId, config, request, message, owner, McpClient);
      const starts = this.starting.get(connectorId) ?? new Set();
      this.starting.set(connectorId, starts);
      starts.add(pending);
      try {
        return await pending;
      } finally {
        starts.delete(pending);
        if (starts.size === 0) this.starting.delete(connectorId);
      }
    }
    const session = request.sessionId ? this.sessions.get(request.sessionId) : undefined;
    if (
      !session ||
      session.stopping ||
      session.upstream.stopping ||
      session.owner !== owner ||
      session.connectorId !== connectorId
    )
      return jsonRpcErrorResult(body, "The local MCP session expired. Start a new chat.", 404);
    if (session.upstream.configKey !== stdioConfigKey(config)) {
      await this.detachUpstream(session.upstream);
      return jsonRpcErrorResult(body, "The local MCP session expired. Start a new chat.", 404);
    }
    const connection = session.upstream.connection;
    if (!connection)
      return jsonRpcErrorResult(body, "The local MCP session expired. Start a new chat.", 404);
    session.touched = Date.now();
    if (message.id === undefined) {
      if (message.method === "notifications/cancelled") {
        session.requests.get(JSON.stringify(message.params?.requestId))?.abort();
        return { status: 202, sessionId: request.sessionId!, body: { kind: "empty" } };
      }
      if (message.method !== "notifications/initialized")
        await connection.client.notification({
          method: message.method,
          ...(message.params ? { params: message.params } : {}),
        });
      return { status: 202, sessionId: request.sessionId!, body: { kind: "empty" } };
    }
    const requestKey = JSON.stringify(message.id);
    if (session.requests.has(requestKey))
      return jsonRpcErrorResult(body, "MCP request ID is already in use.", 400);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    session.requests.set(requestKey, controller);
    if (request.signal?.aborted) cancel();
    else request.signal?.addEventListener("abort", cancel, { once: true });
    try {
      session.active += 1;
      const result = await connection.client.request(
        { method: message.method, ...(message.params ? { params: message.params } : {}) },
        ResultSchema,
        { timeout: 5 * 60_000, signal: controller.signal },
      );
      return {
        status: 200,
        sessionId: request.sessionId!,
        body: { kind: "json", value: { jsonrpc: "2.0", id: message.id, result } },
      };
    } catch {
      return jsonRpcErrorResult(body, "The local MCP request failed or was cancelled.");
    } finally {
      request.signal?.removeEventListener("abort", cancel);
      session.requests.delete(requestKey);
      session.active -= 1;
      session.touched = Date.now();
    }
  }

  private async initialize(
    connectorId: string,
    config: StdioConfig,
    request: McpConnectorForwardRequest,
    message: { id?: string | number },
    owner: string,
    McpClient: McpClientConstructor,
  ): Promise<McpConnectorProxyResult> {
    const body = request.body;
    if (this.sessions.size + this.opening >= 64)
      return jsonRpcErrorResult(body, "Too many local MCP sessions.");
    const configKey = stdioConfigKey(config);
    let upstream = this.upstreams.get(connectorId);
    if (!upstream || upstream.stopping || upstream.configKey !== configKey) {
      const previousClose = upstream ? this.detachUpstream(upstream) : undefined;
      upstream = {
        connectorId,
        configKey,
        sessions: new Set(),
        waiters: 0,
        announced: false,
        stopping: false,
        closed: false,
      };
      this.upstreams.set(connectorId, upstream);
      upstream.connectPromise = this.openUpstream(upstream, config, McpClient, previousClose);
    }
    this.opening += 1;
    upstream.waiters += 1;
    let connection: StdioConnection | undefined;
    try {
      connection = upstream.connection ?? (await upstream.connectPromise);
    } finally {
      this.opening -= 1;
    }
    if (
      !connection ||
      request.signal?.aborted ||
      !this.ownerActive(owner) ||
      this.retired.has(connectorId) ||
      this.disposed ||
      upstream.stopping ||
      this.upstreams.get(connectorId) !== upstream
    ) {
      upstream.waiters -= 1;
      if (upstream.sessions.size === 0 && upstream.waiters === 0) {
        await this.closeUpstream(upstream);
      }
      return jsonRpcErrorResult(body, "MCP request cancelled.");
    }
    const sessionId = randomUUID();
    const session: StdioSession = {
      id: sessionId,
      owner,
      connectorId,
      upstream,
      touched: Date.now(),
      active: 0,
      stopping: false,
      requests: new Map(),
    };
    this.sessions.set(sessionId, session);
    upstream.sessions.add(sessionId);
    upstream.waiters -= 1;
    if (!upstream.announced) {
      upstream.announced = true;
      await this.statusChanged(connectorId, true);
    }
    return {
      status: 200,
      sessionId,
      body: {
        kind: "json",
        value: {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: connection.client.getServerCapabilities() ?? {},
            serverInfo: connection.client.getServerVersion(),
          },
        },
      },
    };
  }

  private async openUpstream(
    upstream: StdioUpstream,
    config: StdioConfig,
    McpClient: McpClientConstructor,
    previousClose?: Promise<void>,
  ): Promise<StdioConnection | undefined> {
    if (previousClose) {
      try {
        await previousClose;
      } catch (error) {
        upstream.stopping = true;
        upstream.closed = true;
        if (this.upstreams.get(upstream.connectorId) === upstream) {
          this.upstreams.delete(upstream.connectorId);
        }
        throw error;
      }
    }
    if (
      upstream.stopping ||
      this.disposed ||
      this.retired.has(upstream.connectorId) ||
      this.upstreams.get(upstream.connectorId) !== upstream
    ) {
      upstream.stopping = true;
      upstream.closed = true;
      return undefined;
    }
    let connection: StdioConnection;
    try {
      connection = await open(config, this.owned, upstream.connectorId, McpClient);
    } catch (error) {
      upstream.stopping = true;
      upstream.closed = true;
      const isCurrent = this.upstreams.get(upstream.connectorId) === upstream;
      if (isCurrent) this.upstreams.delete(upstream.connectorId);
      if (
        error instanceof StdioUnavailable &&
        isCurrent &&
        !this.retired.has(upstream.connectorId) &&
        !this.disposed
      ) {
        await this.statusChanged(upstream.connectorId, false);
      }
      throw error;
    }
    upstream.connection = connection;
    connection.client.onclose = () => {
      if (upstream.stopping) return;
      upstream.stopping = true;
      upstream.closed = true;
      if (this.upstreams.get(upstream.connectorId) === upstream) {
        this.upstreams.delete(upstream.connectorId);
      }
      for (const sessionId of upstream.sessions) {
        const session = this.sessions.get(sessionId);
        if (session) {
          session.stopping = true;
          for (const controller of session.requests.values()) controller.abort();
          upstream.sessions.delete(sessionId);
          this.sessions.delete(sessionId);
        }
      }
      this.owned.delete(connection);
      void this.statusChanged(upstream.connectorId, false);
    };
    return connection;
  }

  private close(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return Promise.resolve();
    session.closing ??= this.closeSession(id, session).catch((error: unknown) => {
      session.closing = undefined;
      throw error;
    });
    return session.closing;
  }

  private async closeSession(id: string, session: StdioSession): Promise<void> {
    session.stopping = true;
    for (const controller of session.requests.values()) controller.abort();
    const upstream = session.upstream;
    upstream.sessions.delete(id);
    if (upstream.sessions.size === 0 && upstream.waiters === 0 && !upstream.closed) {
      await this.closeUpstream(upstream);
    }
    this.sessions.delete(id);
  }

  private closeUpstream(upstream: StdioUpstream): Promise<void> {
    if (upstream.closed) return Promise.resolve();
    upstream.stopping = true;
    if (this.upstreams.get(upstream.connectorId) === upstream) {
      this.upstreams.delete(upstream.connectorId);
    }
    if (!upstream.closing) {
      const pending = this.teardownUpstream(upstream)
        .catch((error: unknown) => {
          upstream.closing = undefined;
          throw error;
        })
        .finally(() => {
          this.closingUpstreams.delete(upstream);
        });
      upstream.closing = pending;
      this.closingUpstreams.set(upstream, pending);
    }
    return upstream.closing;
  }

  private async teardownUpstream(upstream: StdioUpstream): Promise<void> {
    const connection =
      upstream.connection ?? (await upstream.connectPromise?.catch(() => undefined));
    if (connection) {
      await connection.transport.close();
      await connection.client.close();
      this.owned.delete(connection);
    }
    upstream.closed = true;
  }

  private detachUpstream(upstream: StdioUpstream): Promise<void> {
    upstream.stopping = true;
    if (this.upstreams.get(upstream.connectorId) === upstream) {
      this.upstreams.delete(upstream.connectorId);
    }
    const closes = [...upstream.sessions].map((id) => this.close(id));
    closes.push(this.closeUpstream(upstream));
    return Promise.all(closes).then(() => undefined);
  }

  async invalidateIfConfigChanged(connectorId: string, config: StdioConfig): Promise<void> {
    const upstream = this.upstreams.get(connectorId);
    if (!upstream || upstream.configKey === stdioConfigKey(config)) return;
    await this.detachUpstream(upstream);
  }

  async disconnect(connectorId: string): Promise<void> {
    this.retired.add(connectorId);
    await Promise.allSettled([...(this.starting.get(connectorId) ?? [])]);
    const upstream = this.upstreams.get(connectorId);
    const sessionCloses = [...this.sessions]
      .filter(([, session]) => session.connectorId === connectorId)
      .map(([id]) => this.close(id));
    await Promise.all(sessionCloses);
    if (upstream) await this.closeUpstream(upstream);
    await Promise.allSettled(
      [...this.closingUpstreams]
        .filter(([item]) => item.connectorId === connectorId)
        .map(([, pending]) => pending),
    );
    await Promise.all(
      [...this.owned]
        .filter((connection) => connection.connectorId === connectorId)
        .map(async (connection) => {
          await connection.transport.close();
          await connection.client.close();
          this.owned.delete(connection);
        }),
    );
  }

  async sweep(ownerActive: (token: string) => boolean): Promise<void> {
    await Promise.all(
      [...this.sessions]
        .filter(
          ([, session]) =>
            !ownerActive(session.owner) ||
            (session.active === 0 && Date.now() - session.touched > 30 * 60_000),
        )
        .map(([id]) => this.close(id)),
    );
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.allSettled([...this.starting.values()].flatMap((starts) => [...starts]));
    await Promise.allSettled([...this.probes]);
    await Promise.all([...this.upstreams.values()].map((upstream) => this.closeUpstream(upstream)));
    await Promise.allSettled(this.closingUpstreams.values());
    await Promise.all(
      [...this.owned].map(async (connection) => {
        await connection.transport.close();
        await connection.client.close();
        this.owned.delete(connection);
      }),
    );
    this.sessions.clear();
  }
}
