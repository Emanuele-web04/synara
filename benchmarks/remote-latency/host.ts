// Usage: bun benchmarks/remote-latency/host.ts <isolated directory> [--dist=<server dist/index.mjs>]
//
// Runs the built server with synthetic data, a fake account API and a network shaper, then
// writes `fixture.json` for the iOS client benchmark. SIGTERM stops everything.

import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { openSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { Database } from "bun:sqlite";
import {
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
  SignJWT,
} from "../../apps/server/node_modules/jose/dist/webapi/index.js";

import { workspaceRpc } from "../../apps/e2e/src/harness/rpc.ts";
import { writeAccountCredentials } from "../../apps/server/src/accountAuth.ts";
import { generateAndPersistHostIdentity } from "../../apps/server/src/hostIdentity/index.ts";
import {
  initializeRemoteTlsIdentity,
  remoteTlsAnchor,
  remoteTlsIdentityPath,
} from "../../apps/server/src/remoteTransport/certificates.ts";

const THREADS = Number(process.env.BENCH_THREADS ?? 400);
const PROJECTS = 8;
const TURNS = Number(process.env.BENCH_TURNS ?? 24);

const directory = path.resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("Pass an isolated directory");
const dist =
  process.argv.find((argument) => argument.startsWith("--dist="))?.slice("--dist=".length) ??
  path.resolve(import.meta.dirname, "../../apps/server/dist/index.mjs");
const node = process.env.SYNARA_BENCH_NODE ?? "/opt/homebrew/opt/node@24/bin/node";

const home = path.join(directory, "home");
const stateDir = path.join(home, "userdata");
const secretsDir = path.join(stateDir, "secrets");
const marker = path.join(directory, ".synara-remote-bench");
const existing = await fs.readdir(directory).catch(() => []);
if (existing.length > 0 && !existing.includes(path.basename(marker)))
  throw new Error(`${directory} holds something else; pass an empty or new directory`);
await fs.rm(directory, { recursive: true, force: true });
await fs.mkdir(secretsDir, { recursive: true, mode: 0o700 });
await fs.writeFile(marker, "");

const environmentId = randomUUID();
const hostId = randomUUID();
const userId = "bench-user";
const organizationId = "bench-org";
await fs.writeFile(path.join(stateDir, "environment-id"), `${environmentId}\n`);
const anchor = remoteTlsAnchor(
  await initializeRemoteTlsIdentity(remoteTlsIdentityPath(secretsDir), environmentId),
);
await generateAndPersistHostIdentity(path.join(secretsDir, "host-identity.json"));

const signing = await generateKeyPair("EdDSA", { extractable: true });
const jwks = {
  keys: [{ ...(await exportJWK(signing.publicKey)), kid: "bench", alg: "EdDSA", use: "sig" }],
};
let phoneRoute = "";
let accountDelayMs = 0;
let hostAccountDelayMs = 0;
const accessToken = () =>
  `eyJhbGciOiJub25lIn0.${Buffer.from(
    JSON.stringify({
      sub: userId,
      organizationId,
      exp: Math.floor(Date.now() / 1000) + 3600,
      nonce: randomUUID(),
    }),
  ).toString("base64url")}.synthetic`;
const session = () => ({
  accessToken: accessToken(),
  refreshToken: randomUUID(),
  user: { id: userId, email: "phone@example.test" },
  organizationId,
});
const endpoints = () => [{ transport: "direct", url: phoneRoute }];
const grant = async (deviceJkt: string) =>
  new SignJWT({ hostId, environmentId, cnf: { jkt: deviceJkt }, scope: ["host:connect"] })
    .setProtectedHeader({ alg: "EdDSA", typ: "synara-grant+jwt", kid: "bench" })
    .setIssuer(issuer)
    .setSubject(userId)
    .setAudience("synara-relay")
    .setIssuedAt()
    .setExpirationTime("60s")
    .setJti(randomUUID())
    .sign(signing.privateKey);

const control = new Map<string, (body: any) => Promise<unknown>>();
const account = http.createServer((request, response) => {
  void (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(request.url!, "http://account.invalid");
    const reply = (value: unknown, status = 200) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    const handler = control.get(url.pathname);
    if (handler) return reply((await handler(body)) ?? {});
    const route = url.pathname.replace("/api/v1", "").replace(hostId, ":id");
    const phone = !route.startsWith("/hosts/:id/") && !route.startsWith("/keys/");
    const delayMs = phone ? accountDelayMs : hostAccountDelayMs;
    if (delayMs) await Bun.sleep(delayMs);
    switch (route) {
      case "/auth/otp/send":
        return reply({});
      case "/auth/otp/authenticate":
      case "/auth/refresh":
        return reply(session());
      case "/me":
        return reply({
          id: userId,
          email: "phone@example.test",
          organization: { id: organizationId, name: "Benchmark" },
        });
      case "/devices":
        return reply({}, 201);
      case "/instance":
        return reply({ remoteBillingEnforced: false });
      case "/keys/jwks":
        return reply(jwks);
      case "/hosts":
        return reply({
          hosts: [
            { id: hostId, environmentId, name: "Bench", endpoints: endpoints(), linked: true },
          ],
        });
      case "/hosts/grants":
        return reply({
          results: {
            [hostId]: {
              ok: true,
              grant: await grant(body.deviceJkt),
              environmentId,
              endpoints: endpoints(),
            },
          },
        });
      case "/hosts/:id/grant":
        return reply({ grant: await grant(body.deviceJkt) });
      case "/hosts/:id/authorization":
        return reply({
          discoverable: true,
          ownerUserId: userId,
          orgId: organizationId,
          ownerInOrg: true,
          remoteBillingEnforced: false,
          revokedDeviceJkts: [],
        });
      default:
        return reply({ error: "not_found" }, 404);
    }
  })().catch((error) => {
    console.error(`[account] ${request.url} ${error}`);
    if (!response.headersSent) response.writeHead(500).end();
  });
});
await new Promise<void>((resolve) => account.listen(0, "127.0.0.1", resolve));
const accountOrigin = `http://127.0.0.1:${(account.address() as { port: number }).port}`;
const issuer = `${accountOrigin}/api/v1`;

await writeAccountCredentials(home, {
  accountUrl: accountOrigin,
  workosClientId: "client_bench",
  workosApiUrl: accountOrigin,
  organizationId,
  userId,
  accessToken: accessToken(),
  refreshToken: randomUUID(),
  hostId,
  hostOwnerUserId: userId,
  hostKeyGeneration: 1,
});
const provider = path.join(directory, "codex");
await fs.copyFile(path.join(import.meta.dirname, "provider.mjs"), provider);
await fs.chmod(provider, 0o755);
await fs.writeFile(
  path.join(stateDir, "settings.json"),
  JSON.stringify({
    providers: { codex: { binaryPath: provider, homePath: path.join(directory, "codex-home") } },
  }),
);

const reservation = http.createServer();
await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
const port = (reservation.address() as { port: number }).port;
await new Promise((resolve) => reservation.close(resolve));
const log = openSync(path.join(directory, "server.log"), "w", 0o600);
const spawnServer = () => {
  const child = spawn(
    node,
    [
      dist,
      "--home-dir",
      home,
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--no-browser",
      "--no-auto-bootstrap-project-from-cwd",
    ],
    {
      cwd: directory,
      env: {
        PATH: [path.dirname(node), "/usr/bin", "/bin"].join(":"),
        HOME: directory,
        TMPDIR: process.env.TMPDIR,
        SYNARA_REMOTE_CONNECTIONS: "1",
        SYNARA_ACCOUNT_URL: accountOrigin,
        SYNARA_DESKTOP_BUNDLE_ID: "",
        SYNARA_CLOUDFLARED_PATH: "/usr/bin/false",
      },
      stdio: ["ignore", log, log],
    },
  );
  child.once("exit", (code) => {
    if (restarting || stopping) return;
    console.error(`Server exited (${code}); see ${path.join(directory, "server.log")}`);
    stop();
  });
  return child;
};
let restarting = false;
let stopping = false;
let server = spawnServer();
const proxy = spawn(node, [path.join(import.meta.dirname, "proxy.mjs"), String(port)], {
  stdio: ["ignore", "pipe", "inherit"],
});
let exitCode = 0;
const stop = () => {
  if (stopping) return;
  stopping = true;
  server.kill("SIGTERM");
  proxy.kill("SIGTERM");
  account.closeAllConnections();
  account.close();
  setTimeout(() => process.exit(exitCode), 1500);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
const fail = (error: unknown) => {
  console.error(error);
  exitCode = 1;
  stop();
};
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
const [proxyLine] = await new Promise<string[]>((resolve) => {
  const reader = createInterface({ input: proxy.stdout! });
  reader.once("line", (line) => resolve([line]));
});
const shaper = JSON.parse(proxyLine!) as { port: number; control: number };
phoneRoute = `http://127.0.0.1:${shaper.port}`;

const origin = `http://127.0.0.1:${port}`;
const connect = async () => {
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      return await workspaceRpc(origin);
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(100);
    }
  }
};
let rpc = await connect();

const now = () => new Date().toISOString();
const dispatch = (command: Record<string, unknown>) =>
  rpc.request<{ sequence: number }>("orchestration.dispatchCommand", {
    commandId: randomUUID(),
    createdAt: now(),
    ...command,
  });
const modelSelection = { provider: "codex", model: "gpt-6-astra" };
const createThread = async (projectId: string, title: string) => {
  const threadId = randomUUID();
  await dispatch({
    type: "thread.create",
    threadId,
    projectId,
    title,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: "local",
    branch: null,
    worktreePath: null,
  });
  return threadId;
};
const startTurn = (threadId: string, text: string) =>
  dispatch({
    type: "thread.turn.start",
    threadId,
    message: { messageId: randomUUID(), role: "user", text, attachments: [] },
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
  });
const waitForTurn = async (threadId: string, count: number) => {
  const limit = Date.now() + 60_000;
  while (Date.now() < limit) {
    const { thread } = await rpc.request<any>("orchestration.getThreadDetailSnapshot", {
      threadId,
    });
    const settled = thread.messages.filter(
      (message: any) => message.role === "assistant" && !message.streaming,
    ).length;
    if (settled >= count && thread.session?.status !== "running") return;
    await Bun.sleep(25);
  }
  throw new Error("The synthetic turn did not settle");
};

console.log("seeding");
const projectIds: string[] = [];
for (let index = 0; index < PROJECTS; index += 1) {
  const projectId = randomUUID();
  const workspaceRoot = path.join(directory, "projects", `project-${index}`);
  await fs.mkdir(workspaceRoot, { recursive: true });
  await fs.writeFile(path.join(workspaceRoot, "README.md"), "Synthetic project\n");
  execFileSync("/usr/bin/git", ["init", "-q"], { cwd: workspaceRoot });
  execFileSync("/usr/bin/git", ["add", "."], { cwd: workspaceRoot });
  execFileSync(
    "/usr/bin/git",
    ["-c", "user.name=Bench", "-c", "user.email=bench@example.test", "commit", "-qm", "Initial"],
    { cwd: workspaceRoot },
  );
  await dispatch({
    type: "project.create",
    projectId,
    title: `Project ${index}`,
    workspaceRoot,
  });
  projectIds.push(projectId);
}
for (let index = 0; index < THREADS; index += 1)
  await createThread(
    projectIds[index % PROJECTS]!,
    `Investigate the reconnect path in module ${index}`,
  );
console.log(`seeded ${THREADS} threads`);
const threadId = await createThread(projectIds[0]!, "Benchmark conversation");
for (let turn = 1; turn <= TURNS; turn += 1) {
  await startTurn(threadId, 'BENCH {"deltas":120,"intervalMs":0,"tools":8}');
  await waitForTurn(threadId, turn);
}

// The server owns its database exclusively, so trust is written while it is stopped.
control.set("/bench/trust", async ({ publicJwk }) => {
  restarting = true;
  const exited = new Promise((resolve) => server.once("exit", resolve));
  server.kill("SIGTERM");
  await exited;
  const database = new Database(path.join(stateDir, "state.sqlite"));
  database.run("PRAGMA busy_timeout = 5000");
  database.run(
    `INSERT INTO remote_access_state (environment_id, root_fingerprint, enabled, allow_connections)
     VALUES (?, ?, 1, 1) ON CONFLICT DO UPDATE SET enabled = 1, allow_connections = 1`,
    [environmentId, anchor.rootFingerprint],
  );
  database.run(
    `INSERT INTO remote_device_trust (environment_id, root_fingerprint, device_jkt, device_public_key,
       account_authority, owner_user_id, organization_id, label, generation, approved_at, approved_invite_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'Benchmark', 1, ?, ?)`,
    [
      environmentId,
      anchor.rootFingerprint,
      await calculateJwkThumbprint(publicJwk),
      JSON.stringify(publicJwk),
      issuer,
      userId,
      organizationId,
      now(),
      randomUUID(),
    ],
  );
  database.close();
  server = spawnServer();
  restarting = false;
  rpc = await connect();
});
// Starts a scripted turn without involving the phone.
control.set("/bench/turn", async ({ threadId: target, deltas, intervalMs, tools = 0 }) =>
  startTurn(target, `BENCH ${JSON.stringify({ deltas, intervalMs, tools })}`),
);
control.set("/bench/touch", async ({ threadId: target, title }) =>
  dispatch({ type: "thread.meta.update", threadId: target, title }),
);
control.set("/bench/settled", async ({ threadId: target, count }) => waitForTurn(target, count));
control.set("/bench/messages", async ({ threadId: target }) => {
  const { thread } = await rpc.request<any>("orchestration.getThreadDetailSnapshot", {
    threadId: target,
  });
  return thread.messages.map(({ id, role, text }: any) => ({ id, role, text }));
});
control.set("/bench/account", async ({ phoneMs, hostMs }) => {
  accountDelayMs = phoneMs;
  hostAccountDelayMs = hostMs;
});

await fs.writeFile(
  path.join(directory, "fixture.json"),
  JSON.stringify({
    host: {
      scope: { environmentId, accountAuthority: issuer, userId, organizationId, channel: "stable" },
      rootCertificate: anchor.rootCertificate,
      rootFingerprint: anchor.rootFingerprint,
      hostId,
      label: "Bench",
      endpoints: endpoints(),
    },
    control: accountOrigin,
    shaper: `http://127.0.0.1:${shaper.control}`,
    threadId,
  }),
  { mode: 0o600 },
);
console.log(`ready ${directory}`);
