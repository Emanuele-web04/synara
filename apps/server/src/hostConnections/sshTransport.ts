import { createHash } from "node:crypto";
import { open, readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { Duplex } from "node:stream";
import { spawnProcess } from "@synara/shared/processRuntime";
import { SshHostAlias, type SshHostEntry } from "@synara/contracts";
import { Effect, Schema } from "effect";
import { writeFileStringAtomically } from "../atomicWrite";
import { isServerBetaFeatureEnabled, SERVER_DESKTOP_FLAVOR } from "../betaFeatureGate";
import { SSH_HOSTS_BETA_FEATURE } from "@synara/shared/betaFeatures";
import type { ServerConfigShape } from "../config";
import type { RemoteAccountBinding } from "../persistence/Services/RemoteHostTrust";
import { isLoopbackHost } from "../startupAccess";

export function sshControllerEnabled(config: Pick<ServerConfigShape, "host" | "publicUrl">) {
  return (
    isServerBetaFeatureEnabled(SSH_HOSTS_BETA_FEATURE) &&
    SERVER_DESKTOP_FLAVOR !== "unknown" &&
    // Remote releases do not build the server tarball, so they publish no SSH runtime.
    SERVER_DESKTOP_FLAVOR !== "remote" &&
    isLoopbackHost(config.host) &&
    config.publicUrl === undefined
  );
}

const SSH_CONFIG_MAX_BYTES = 128 * 1024;
const SSH_CONFIG_MAX_FILES = 32;
const SSH_ALIAS_LIMIT = 64;

async function readConfigFile(file: string): Promise<string | undefined> {
  const handle = await open(file, "r").catch(() => undefined);
  if (!handle) return undefined;
  try {
    const bytes = Buffer.alloc(SSH_CONFIG_MAX_BYTES);
    const { bytesRead } = await handle.read(bytes);
    return bytes.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** OpenSSH resolves relative `Include` paths against ~/.ssh and expands `*`/`?` globs. */
async function expandInclude(token: string): Promise<readonly string[]> {
  const unquoted = token.replace(/^"(.*)"$/, "$1");
  const path = unquoted.startsWith("~/")
    ? join(homedir(), unquoted.slice(2))
    : isAbsolute(unquoted)
      ? unquoted
      : join(homedir(), ".ssh", unquoted);
  const name = basename(path);
  if (!/[*?]/.test(name)) return [path];
  if (/[*?]/.test(dirname(path))) return [];
  const pattern = new RegExp(
    `^${name
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
  );
  const entries = await readdir(dirname(path)).catch(() => [] as string[]);
  return entries
    .filter((entry) => pattern.test(entry))
    .toSorted()
    .map((entry) => join(dirname(path), entry));
}

/** Concrete `Host` aliases from ~/.ssh/config and the files it includes, in config order. */
export async function listSshAliases(): Promise<readonly string[]> {
  const aliases = new Set<string>();
  const seen = new Set<string>();
  const visit = async (file: string, depth: number): Promise<void> => {
    if (depth > 4 || seen.has(file) || seen.size >= SSH_CONFIG_MAX_FILES) return;
    seen.add(file);
    const text = await readConfigFile(file);
    if (text === undefined) return;
    for (const line of text.split(/\r?\n/)) {
      if (aliases.size >= SSH_ALIAS_LIMIT) return;
      const directive = /^\s*(host|include)(?:\s*=\s*|\s+)([^#]*)/i.exec(line);
      if (!directive?.[2]) continue;
      const tokens = directive[2].trim().split(/\s+/);
      if (directive[1]!.toLowerCase() === "include") {
        for (const token of tokens)
          for (const included of await expandInclude(token)) await visit(included, depth + 1);
        continue;
      }
      for (const token of tokens) {
        const alias = token.replace(/^"(.*)"$/, "$1");
        if (Schema.is(SshHostAlias)(alias)) aliases.add(alias);
        if (aliases.size >= SSH_ALIAS_LIMIT) return;
      }
    }
  };
  await visit(join(homedir(), ".ssh", "config"), 0);
  return [...aliases];
}

/** Run a local or remote OpenSSH command and collect bounded output. Never forwards stderr. */
export function collectSsh(
  alias: string,
  args: readonly string[],
  command: string | undefined,
  options: { readonly signal: AbortSignal; readonly timeoutMs: number; readonly stdin?: string },
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  const deadline = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
  return new Promise((resolve, reject) => {
    if (deadline.aborted) {
      reject(new Error("SSH command was cancelled or timed out."));
      return;
    }
    const child = spawnSsh(alias, args, command);
    let stdout = "";
    let stderr = "";
    const abort = () => child.kill();
    deadline.addEventListener("abort", abort, { once: true });
    child.stdin.on("error", () => {});
    child.once("error", () => {
      deadline.removeEventListener("abort", abort);
      reject(new Error("Could not start OpenSSH."));
    });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (stdout.length < 32_768) stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      if (stderr.length < 8_192) stderr += chunk;
    });
    child.once("close", (code) => {
      deadline.removeEventListener("abort", abort);
      if (deadline.aborted) reject(new Error("SSH command was cancelled or timed out."));
      else resolve({ code, stdout, stderr });
    });
    child.stdin.end(options.stdin ?? "");
  });
}

/** `ssh -G` evaluates the user's whole configuration without connecting. */
async function resolveSshHost(alias: string, signal: AbortSignal): Promise<SshHostEntry> {
  const result = await collectSsh(alias, ["-G"], undefined, { signal, timeoutMs: 3_000 }).catch(
    () => undefined,
  );
  if (result?.code !== 0) return { alias };
  const values = new Map<string, string>();
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /^(user|hostname|proxyjump) (.+)$/.exec(line.trim());
    if (match && !values.has(match[1]!)) values.set(match[1]!, match[2]!.slice(0, 256));
  }
  const proxyJump = values.get("proxyjump");
  return {
    alias,
    ...(values.get("user") ? { user: values.get("user")! } : {}),
    ...(values.get("hostname") ? { hostname: values.get("hostname")! } : {}),
    ...(proxyJump && proxyJump !== "none" ? { proxyJump } : {}),
  };
}

export async function listSshHosts(
  signal: AbortSignal,
  only?: readonly string[],
): Promise<readonly SshHostEntry[]> {
  // `ssh -G` evaluates `Match exec` blocks, so resolve only the aliases a caller shows.
  const aliases = only
    ? (await listSshAliases()).filter((alias) => only.includes(alias))
    : await listSshAliases();
  const hosts: SshHostEntry[] = [];
  for (let index = 0; index < aliases.length; index += 8)
    hosts.push(
      ...(await Promise.all(
        aliases.slice(index, index + 8).map((alias) => resolveSshHost(alias, signal)),
      )),
    );
  return hosts;
}

export const SshRoute = Schema.Struct({
  alias: SshHostAlias,
  port: Schema.Int.check(Schema.isBetween({ minimum: 49152, maximum: 65535 })),
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/)),
});
export type SshRoute = typeof SshRoute.Type;

export function newSshRoute(alias: string, scopeKey: string, version: string): SshRoute {
  return Schema.decodeUnknownSync(SshRoute)({
    alias,
    port: 49152 + (Number.parseInt(scopeKey.slice(0, 4), 16) % 16384),
    version,
  });
}

const sshOptions = [
  "-T",
  "-oBatchMode=yes",
  "-oStrictHostKeyChecking=yes",
  "-oForwardAgent=no",
  "-oForwardX11=no",
  "-oConnectTimeout=8",
  "-oServerAliveInterval=10",
  "-oServerAliveCountMax=2",
] as const;

export function spawnSsh(alias: string, args: readonly string[], command?: string) {
  const host = Schema.decodeUnknownSync(SshHostAlias)(alias);
  return spawnProcess("ssh", [...sshOptions, ...args, "--", host, ...(command ? [command] : [])], {
    requireExecutable: true,
  });
}

/** OpenSSH carries a single connection to the authenticated Remote v2 ingress. */
export function openSshStream(route: SshRoute): Duplex {
  const child = spawnSsh(route.alias, ["-W", `127.0.0.1:${route.port}`]);
  // OpenSSH diagnostics can contain local paths. Never forward them to the renderer or logs.
  child.stderr.resume();
  const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
  child.once("error", () => stream.destroy(new Error("Could not start OpenSSH.")));
  child.once("close", (code) => {
    if (code !== 0) stream.destroy(new Error("The SSH forward closed."));
  });
  stream.once("close", () => child.kill());
  return stream;
}

export function sshScopeKey(binding: RemoteAccountBinding, flavor: string): string {
  return createHash("sha256")
    .update(
      JSON.stringify([binding.accountAuthority, binding.userId, binding.organizationId, flavor]),
    )
    .digest("hex")
    .slice(0, 24);
}

export function sshRouteFile(
  baseDir: string,
  binding: RemoteAccountBinding,
  environmentId: string,
) {
  const key = createHash("sha256")
    .update(JSON.stringify([binding, environmentId]))
    .digest("hex");
  return join(baseDir, "ssh-hosts", `${key}.json`);
}

export async function readSshRoute(file: string): Promise<SshRoute | undefined> {
  try {
    return Schema.decodeUnknownSync(SshRoute)(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("The saved SSH route is invalid. Add the SSH host again.");
  }
}

export function writeSshRoute(file: string, route: SshRoute) {
  return Effect.runPromise(
    writeFileStringAtomically({ filePath: file, contents: JSON.stringify(route) }),
  );
}

export function forgetSshRoute(file: string) {
  return rm(file, { force: true });
}
