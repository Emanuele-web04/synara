// FILE: product/stack.ts
// Purpose: One disposable local product stack for the product e2e suite — a
// throwaway Postgres, the real account API with the fake WorkOS identity
// provider, the real Synara host server, and the web client served by Vite —
// each on an ephemeral port, torn down with the spec.
// Layer: E2E test support (product suite).
import { execFile, execFileSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import type { OrchestrationGetSnapshotResult, OrchestrationThread } from "@synara/contracts";
import { spawnProcess } from "@synara/shared/processRuntime";
import { getRequestListener } from "@hono/node-server";
import pg from "pg";

import { createApp } from "../../../api/src/app";
import { runMigrations } from "../../../api/src/db/migrate";
import { startFakeWorkos, type FakeWorkos } from "../../../api/src/testing/fakeWorkos";
import { discoverServerRuntime, verifyServerRuntime } from "../../../server/src/externalMcp/bridge";
import { bindEphemeralHttpServer } from "../harness/network";
import { workspaceRpc } from "../harness/rpc";

const execFileAsync = promisify(execFile);
const bunBinary =
  process.env.BUN_BINARY ??
  (path.basename(process.execPath).startsWith("bun")
    ? process.execPath
    : execFileSync("sh", ["-c", "command -v bun"], { encoding: "utf8" }).trim() || "bun");

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

export type DisposableDatabase = {
  readonly url: string;
  readonly provider: "docker" | "external";
  stop(): Promise<void>;
};

async function reservePort(): Promise<number> {
  const reservation = await bindEphemeralHttpServer();
  const port = Number(new URL(reservation.origin).port);
  await reservation.close();
  return port;
}

async function waitForPostgres(url: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1_000 });
    try {
      await client.connect();
      await client.query("SELECT 1");
      await client.end();
      return;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(`Postgres did not become ready: ${String(lastError)}`);
}

/**
 * A fresh database for the run. Uses E2E_DATABASE_URL when supplied (CI with a
 * service container); otherwise starts a disposable postgres container.
 */
export async function startDisposableDatabase(): Promise<DisposableDatabase> {
  const external = process.env.E2E_DATABASE_URL?.trim();
  if (external) {
    await waitForPostgres(external);
    return { url: external, provider: "external", stop: async () => undefined };
  }

  const name = `synara-e2e-${process.pid}-${randomUUID().slice(0, 8)}`;
  await using resources = new AsyncDisposableStack();
  // Normal exit gets a last cleanup attempt if the suite was interrupted.
  const removeContainer = () => {
    try {
      execFileSync("docker", ["rm", "--force", name], { stdio: "ignore", timeout: 30_000 });
    } catch {
      // Already gone, or the daemon is unavailable during shutdown.
    }
  };
  process.once("exit", removeContainer);
  // Register before invoking Docker: the client might fail after creating it.
  resources.defer(async () => {
    try {
      await execFileAsync("docker", ["rm", "--force", name], { timeout: 30_000 });
    } catch (error) {
      if (
        !error ||
        typeof error !== "object" ||
        !("stderr" in error) ||
        typeof error.stderr !== "string" ||
        !error.stderr.includes(`No such container: ${name}`)
      ) {
        throw error;
      }
    }
    process.off("exit", removeContainer);
  });
  try {
    await execFileAsync(
      "docker",
      [
        "run",
        "--rm",
        "--detach",
        "--name",
        name,
        "-e",
        "POSTGRES_PASSWORD=postgres",
        "-e",
        "POSTGRES_DB=synara_e2e",
        "-p",
        "127.0.0.1::5432",
        "postgres:16-alpine",
      ],
      { timeout: 120_000 },
    );
  } catch (error) {
    throw new Error(
      `Could not start the disposable Postgres container (set E2E_DATABASE_URL to reuse one): ${String(error)}`,
      { cause: error },
    );
  }
  // Let Docker allocate and bind the loopback port atomically. An independent
  // socket reservation leaves a race between releasing it and starting Docker.
  const { stdout } = await execFileAsync("docker", ["port", name, "5432/tcp"], {
    timeout: 10_000,
  });
  const binding = /^127\.0\.0\.1:(\d{1,5})$/.exec(stdout.trim());
  if (!binding) throw new Error("Docker did not publish the test database on loopback");
  const url = `postgres://postgres:postgres@${binding[0]}/synara_e2e`;
  await waitForPostgres(url);
  const cleanup = resources.move();
  return { url, provider: "docker", stop: () => cleanup.disposeAsync() };
}

async function waitForHttp(
  url: string,
  timeoutMs: number,
  assertRunning: () => Promise<void>,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    await assertRunning();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.status < 500) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`${url} did not become ready: ${String(lastError)}`);
}

export type Workspace = {
  readonly origin: string;
  readonly baseDir: string;
  readonly providerLogPath: string;
  readonly finishTurnPath: string;
  stop(): Promise<void>;
};

type RunningApi = {
  readonly origin: string;
  readonly workos: FakeWorkos;
  close(): Promise<void>;
};

async function startApi(databaseUrl: string): Promise<RunningApi> {
  await using resources = new AsyncDisposableStack();
  const workos = await startFakeWorkos();
  resources.defer(() => workos.close());
  const appResources = new AsyncDisposableStack();
  resources.defer(() => appResources.disposeAsync());
  const http = await bindEphemeralHttpServer();
  resources.defer(() => http.close());
  const api = await createApp(
    workos.config({
      databaseUrl,
      baseUrl: http.origin,
      apiPublicUrl: `${http.origin}/api/v1`,
      port: 0,
      trustedProxyHops: 0,
    }),
  );
  appResources.defer(() => api.pool.end());
  appResources.defer(() => api.identity.close());
  http.setRequestListener(getRequestListener(api.app.fetch));
  const cleanup = resources.move();
  return {
    origin: http.origin,
    workos,
    close: () => cleanup.disposeAsync(),
  };
}

function observeProductProcess(child: ChildProcess, label: string, logPath: string) {
  let spawnError: Error | undefined;
  child.on("error", (error) => {
    spawnError = error;
  });
  // Observe close at spawn time so stopping an already-exited child does not
  // wait for an event that has already fired (including spawn failures).
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  return {
    async assertRunning() {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`${label} exited: ${await fs.readFile(logPath, "utf8")}`);
      }
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null || spawnError) {
        await closed;
        return;
      }
      child.kill("SIGTERM");
      const kill = setTimeout(() => child.kill("SIGKILL"), 5_000);
      try {
        await closed;
      } finally {
        clearTimeout(kill);
      }
    },
  };
}

async function writeProviderSettings(baseDir: string, binaryPath: string): Promise<void> {
  const settingsDir = path.join(baseDir, "dev");
  await fs.mkdir(settingsDir, { recursive: true });
  await fs.writeFile(
    path.join(settingsDir, "settings.json"),
    JSON.stringify(
      {
        // Skips the welcome tour and the first-run import prompt.
        onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
        providers: {
          codex: { binaryPath, homePath: path.join(baseDir, "codex-home") },
        },
      },
      null,
      2,
    ),
  );
}

async function startWorkspace(input: {
  baseDir: string;
  apiOrigin: string;
  devUrl: string;
}): Promise<Workspace> {
  const binDir = path.join(input.baseDir, "bin");
  await fs.mkdir(binDir, { recursive: true });
  const providerBinary = path.join(binDir, "codex");
  await fs.copyFile(path.join(import.meta.dirname, "fakeProvider.mjs"), providerBinary);
  await fs.chmod(providerBinary, 0o755);
  await writeProviderSettings(input.baseDir, providerBinary);

  const port = await reservePort();
  const origin = `http://127.0.0.1:${port}`;
  const providerLogPath = path.join(input.baseDir, "provider.jsonl");
  const finishTurnPath = path.join(input.baseDir, "finish-turn");
  const logPath = path.join(input.baseDir, "workspace.log");
  await using resources = new AsyncDisposableStack();
  const log = await fs.open(logPath, "a");
  resources.defer(() => log.close());

  const child = spawnProcess(
    bunBinary,
    [
      path.join(REPO_ROOT, "apps/server/src/index.ts"),
      "--home-dir",
      input.baseDir,
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--no-browser",
      "--no-auto-bootstrap-project-from-cwd",
      "--dev-url",
      input.devUrl,
    ],
    {
      cwd: input.baseDir,
      env: {
        PATH: [path.dirname(bunBinary), path.dirname(process.execPath), "/usr/bin", "/bin"].join(
          path.delimiter,
        ),
        HOME: input.baseDir,
        TMPDIR: process.env.TMPDIR,
        SYNARA_ACCOUNT_URL: input.apiOrigin,
        SYNARA_REMOTE_CONNECTIONS: "0",
        SYNARA_DESKTOP_BUNDLE_ID: "",
        SYNARA_E2E_PROVIDER_ROOT: input.baseDir,
        SYNARA_E2E_PROVIDER_LOG: providerLogPath,
        SYNARA_E2E_FINISH_FILE: finishTurnPath,
      },
      stdio: ["ignore", log.fd, log.fd],
    },
  );

  const run = observeProductProcess(child, "Workspace", logPath);
  resources.defer(run.stop);
  const deadline = Date.now() + 60_000;
  while (true) {
    await run.assertRunning();
    try {
      const runtime = discoverServerRuntime(input.baseDir);
      await verifyServerRuntime(runtime, globalThis.fetch);
      break;
    } catch {
      if (Date.now() > deadline) {
        throw new Error(`Workspace did not become ready: ${await fs.readFile(logPath, "utf8")}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  await run.assertRunning();

  const cleanup = resources.move();
  return {
    origin,
    baseDir: input.baseDir,
    providerLogPath,
    finishTurnPath,
    stop: () => cleanup.disposeAsync(),
  };
}

async function startWebServer(input: {
  hostOrigin: string;
  port: number;
  logPath: string;
}): Promise<{ origin: string; stop(): Promise<void> }> {
  await using resources = new AsyncDisposableStack();
  const log = await fs.open(input.logPath, "a");
  resources.defer(() => log.close());
  const child = spawnProcess(
    bunBinary,
    ["x", "vite", "dev", "--host", "127.0.0.1", "--port", String(input.port), "--strictPort"],
    {
      cwd: path.join(REPO_ROOT, "apps/web"),
      env: {
        PATH: [path.dirname(bunBinary), path.dirname(process.execPath), "/usr/bin", "/bin"].join(
          path.delimiter,
        ),
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        VITE_WS_URL: input.hostOrigin.replace(/^http/, "ws"),
        PORT: String(input.port),
      },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  const origin = `http://127.0.0.1:${input.port}`;
  const run = observeProductProcess(child, "Web server", input.logPath);
  resources.defer(run.stop);
  await waitForHttp(origin, 120_000, run.assertRunning);
  await run.assertRunning();
  const cleanup = resources.move();
  return { origin, stop: () => cleanup.disposeAsync() };
}

export type ProductStack = {
  readonly apiOrigin: string;
  readonly webOrigin: string;
  readonly workspace: Workspace;
  readonly projectId: string;
  readonly projectTitle: string;
  readonly worktreesDir: string;
  readonly workos: FakeWorkos;
  readonly databaseUrl: string;
  readProviderLog(): Promise<ProviderLogEntry[]>;
  /** Reads the host's durable thread journal over a fresh WS session. */
  readThreads(): Promise<readonly OrchestrationThread[]>;
  close(): Promise<void>;
};

export type ProviderLogEntry = Record<string, unknown> & { kind: string };

/**
 * Boots the whole product once per spec file: disposable database, account API
 * (fake WorkOS only), one host workspace with the fake provider binary, and the
 * web client. Test bodies only ever talk to the browser.
 */
export async function startProductStack(): Promise<ProductStack> {
  await using resources = new AsyncDisposableStack();
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "synara-product-e2e-"));
  resources.defer(() => fs.rm(baseDir, { recursive: true, force: true }));
  const database = await startDisposableDatabase();
  resources.defer(database.stop);
  await runMigrations(database.url);
  const api = await startApi(database.url);
  resources.defer(api.close);
  const webPort = await reservePort();
  const webOrigin = `http://127.0.0.1:${webPort}`;
  const workspace = await startWorkspace({
    baseDir,
    apiOrigin: api.origin,
    devUrl: webOrigin,
  });
  resources.defer(workspace.stop);
  const web = await startWebServer({
    hostOrigin: workspace.origin,
    port: webPort,
    logPath: path.join(baseDir, "web.log"),
  });
  resources.defer(web.stop);

  const projectId = randomUUID();
  const projectTitle = "E2E project";
  const projectRoot = path.join(baseDir, "project");
  await fs.mkdir(projectRoot, { recursive: true });
  await execFileAsync("git", ["init", "--initial-branch", "fixture", projectRoot]);
  await fs.writeFile(path.join(projectRoot, "README.md"), "product e2e fixture\n");
  await execFileAsync("git", ["-C", projectRoot, "add", "README.md"]);
  await execFileAsync("git", [
    "-C",
    projectRoot,
    "-c",
    "user.name=Synara fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-m",
    "Initial product e2e fixture",
  ]);
  await using rpc = await workspaceRpc(workspace.origin);
  await rpc.request("orchestration.dispatchCommand", {
    type: "project.create",
    commandId: randomUUID(),
    projectId,
    title: projectTitle,
    workspaceRoot: projectRoot,
    createdAt: new Date().toISOString(),
  });

  const cleanup = resources.move();
  return {
    apiOrigin: api.origin,
    webOrigin,
    workspace,
    projectId,
    projectTitle,
    worktreesDir: path.join(baseDir, "worktrees"),
    workos: api.workos,
    databaseUrl: database.url,
    async readProviderLog() {
      const text = await fs.readFile(workspace.providerLogPath, "utf8").catch(() => "");
      return text
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as ProviderLogEntry);
    },
    async readThreads() {
      await using rpc = await workspaceRpc(workspace.origin);
      return (await rpc.request<OrchestrationGetSnapshotResult>("orchestration.getSnapshot"))
        .threads;
    },
    close: () => cleanup.disposeAsync(),
  };
}
