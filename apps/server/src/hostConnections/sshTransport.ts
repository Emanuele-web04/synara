import { createHash } from "node:crypto";
import { open, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { spawnProcess } from "@synara/shared/processRuntime";
import { SshHostAlias } from "@synara/contracts";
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
    isLoopbackHost(config.host) &&
    config.publicUrl === undefined
  );
}

export async function listSshAliases(): Promise<readonly string[]> {
  const config = await open(join(homedir(), ".ssh", "config"), "r").catch(() => undefined);
  if (!config) return [];
  try {
    const bytes = Buffer.alloc(128 * 1024);
    const { bytesRead } = await config.read(bytes);
    const aliases = new Set<string>();
    for (const line of bytes.toString("utf8", 0, bytesRead).split(/\r?\n/)) {
      const hosts = /^\s*host(?:\s*=\s*|\s+)([^#]*)/i.exec(line)?.[1];
      if (!hosts) continue;
      for (const token of hosts.trim().split(/\s+/)) {
        const alias = token.replace(/^"(.*)"$/, "$1");
        if (Schema.is(SshHostAlias)(alias)) aliases.add(alias);
        if (aliases.size >= 256) return [...aliases];
      }
    }
    return [...aliases];
  } finally {
    await config.close();
  }
}

export const SshRoute = Schema.Struct({
  alias: SshHostAlias,
  port: Schema.Int.check(Schema.isBetween({ minimum: 49152, maximum: 65535 })),
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/)),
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
