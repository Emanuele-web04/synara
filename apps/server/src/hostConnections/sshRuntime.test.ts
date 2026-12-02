import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sshRuntimeAssetName } from "@synara/shared/sshRuntime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { glibcSupported, installRuntimeScript, startHostScript } from "./sshBootstrap";
import { ensureLocalSshRuntime, readPublishedSha256 } from "./sshRuntime";

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "synara-ssh-runtime-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

describe("ensureLocalSshRuntime", () => {
  const archive = Buffer.from("runtime archive bytes");
  const asset = sshRuntimeAssetName("1.8.0", "x64");

  it("downloads once, checks the published SHA-256 and reuses the verified cache", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith(".sha256")
        ? new Response(`${sha256(archive)}  ${asset}\n`)
        : new Response(archive, { headers: { "content-length": String(archive.byteLength) } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const options = { stateDir: root, version: "1.8.0", arch: "x64" as const };

    const progress = vi.fn();
    const file = await ensureLocalSshRuntime({
      ...options,
      signal: AbortSignal.timeout(5_000),
      onProgress: progress,
    });
    expect(await readFile(file)).toEqual(archive);
    expect(progress).toHaveBeenLastCalledWith(archive.byteLength, archive.byteLength);
    // A verified cache needs no network at all, so offline desktops can still set up hosts.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("offline"))),
    );
    await expect(
      ensureLocalSshRuntime({ ...options, signal: AbortSignal.timeout(5_000) }),
    ).resolves.toBe(file);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps a shared download running for the callers that did not cancel", async () => {
    const release = Promise.withResolvers<void>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith(".sha256")) return new Response(`${sha256(archive)}  ${asset}\n`);
        await release.promise;
        init?.signal?.throwIfAborted();
        return new Response(archive);
      }),
    );
    const options = { stateDir: root, version: "1.8.0", arch: "x64" as const };
    const first = new AbortController();
    const cancelled = ensureLocalSshRuntime({ ...options, signal: first.signal });
    const kept = ensureLocalSshRuntime({ ...options, signal: AbortSignal.timeout(5_000) });
    first.abort();
    await expect(cancelled).rejects.toBeDefined();
    release.resolve();
    expect(await readFile(await kept)).toEqual(archive);
  });

  it("rejects an archive that does not match its checksum and keeps nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith(".sha256") ? new Response(`${"0".repeat(64)}\n`) : new Response(archive),
      ),
    );
    await expect(
      ensureLocalSshRuntime({
        stateDir: root,
        version: "1.8.0",
        arch: "x64",
        signal: AbortSignal.timeout(5_000),
      }),
    ).rejects.toThrow("SHA-256");
    expect(await readdir(join(root, "ssh-runtime", "1.8.0"))).toEqual([]);
  });

  it("explains a version with no published runtime", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    await expect(
      ensureLocalSshRuntime({
        stateDir: root,
        version: "1.8.0",
        arch: "arm64",
        signal: AbortSignal.timeout(5_000),
      }),
    ).rejects.toThrow("no published runtime");
  });

  it("uses a checksum-verified local archive for development builds", async () => {
    await writeFile(join(root, asset), archive);
    await writeFile(join(root, `${asset}.sha256`), `${sha256(archive)}  ${asset}\n`);
    vi.stubEnv("SYNARA_SSH_RUNTIME_DIR", root);
    const options = { stateDir: root, version: "1.8.0", arch: "x64" as const };
    await expect(
      ensureLocalSshRuntime({ ...options, signal: AbortSignal.timeout(5_000) }),
    ).resolves.toBe(join(root, asset));
    await writeFile(join(root, asset), "tampered");
    await expect(
      ensureLocalSshRuntime({ ...options, signal: AbortSignal.timeout(5_000) }),
    ).rejects.toThrow("SHA-256");
  });
});

describe("runtime host checks", () => {
  it.each([
    ["glibc 2.31", true],
    ["glibc 2.39", true],
    ["glibc 3.0", true],
    ["glibc 2.28", false],
    ["", false],
    [undefined, false],
  ])("glibc report %j supported: %s", (report, supported) => {
    expect(glibcSupported(report)).toBe(supported);
  });

  it.each([
    ["abc  file", undefined],
    [`${"A".repeat(64)}  file`, "a".repeat(64)],
  ])("reads the digest from %j", (text, digest) => {
    expect(readPublishedSha256(text)).toBe(digest);
  });
});

describe("installRuntimeScript", () => {
  async function packRuntime(nodeScript: string): Promise<string> {
    const stage = join(root, "stage");
    await mkdir(join(stage, "node", "bin"), { recursive: true });
    await mkdir(join(stage, "cli", "dist"), { recursive: true });
    await writeFile(join(stage, "node", "bin", "node"), nodeScript);
    await chmod(join(stage, "node", "bin", "node"), 0o755);
    await writeFile(join(stage, "cli", "dist", "index.mjs"), "");
    const file = join(root, "runtime.tar.gz");
    execFileSync("tar", ["-czf", file, "-C", stage, "node", "cli"]);
    return file;
  }

  async function install(version: string, archive: string) {
    const home = join(root, "home");
    const bin = join(root, "bin");
    await mkdir(home, { recursive: true });
    await mkdir(bin, { recursive: true });
    // macOS has no flock(1); the lock itself is not what this test covers.
    await writeFile(join(bin, "flock"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "flock"), 0o755);
    try {
      const stdout = execFileSync(
        "sh",
        ["-c", installRuntimeScript, "synara-ssh", "scope", version],
        {
          input: await readFile(archive),
          env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
          encoding: "utf8",
        },
      );
      return { code: 0, stdout, runtime: join(home, ".synara-ssh", "scope", "runtime") };
    } catch (error) {
      return { code: (error as { status: number }).status, stdout: "", runtime: "" };
    }
  }

  it("installs the archive and prunes only versions unused for 14 days", async () => {
    const archive = await packRuntime("#!/bin/sh\nexit 0\n");
    const runtime = join(root, "home", ".synara-ssh", "scope", "runtime");
    for (const version of ["1.0.0", "1.1.0", "1.2.0"])
      expect((await install(version, archive)).stdout.trim()).toBe("SYNARA_SSH_V1 true");
    // 1.0.0 went unused for 20 days; 1.1.0 is just as old but its server is still running.
    const stale = new Date(Date.now() - 20 * 86_400_000);
    for (const version of ["1.0.0", "1.1.0"])
      await utimes(join(runtime, version, "last-used"), stale, stale);
    await writeFile(join(root, "home", ".synara-ssh", "scope", "server.version"), "1.1.0\n");

    expect((await install("1.3.0", archive)).stdout.trim()).toBe("SYNARA_SSH_V1 true");
    expect((await readdir(runtime)).toSorted()).toEqual(["1.1.0", "1.2.0", "1.3.0"]);
    expect(await readdir(join(runtime, "1.3.0"))).toEqual(
      expect.arrayContaining(["installed", "last-used"]),
    );
  });

  it("prunes nothing while the running version is unknown", async () => {
    const archive = await packRuntime("#!/bin/sh\nexit 0\n");
    const runtime = join(root, "home", ".synara-ssh", "scope", "runtime");
    await install("1.0.0", archive);
    const stale = new Date(Date.now() - 20 * 86_400_000);
    await utimes(join(runtime, "1.0.0", "last-used"), stale, stale);
    await install("1.1.0", archive);
    expect((await readdir(runtime)).toSorted()).toEqual(["1.0.0", "1.1.0"]);
  });

  it("refuses a runtime whose Node cannot run on the host and leaves no partial install", async () => {
    const result = await install("1.0.0", await packRuntime("#!/bin/sh\nexit 1\n"));
    expect(result.code).toBe(82);
    expect(await readdir(join(root, "home", ".synara-ssh", "scope", "runtime"))).toEqual([]);
  });
});

describe("startHostScript ensure", () => {
  // A stand-in runtime whose node answers every call successfully: status reports ready.
  async function fakeRuntime(home: string, version: string) {
    const runtime = join(home, ".synara-ssh", "scope", "runtime", version);
    await mkdir(join(runtime, "node", "bin"), { recursive: true });
    await mkdir(join(runtime, "cli", "dist"), { recursive: true });
    await writeFile(join(runtime, "node", "bin", "node"), "#!/bin/sh\nexit 0\n");
    await chmod(join(runtime, "node", "bin", "node"), 0o755);
    await writeFile(join(runtime, "cli", "dist", "index.mjs"), "");
    await writeFile(join(runtime, "installed"), "");
  }

  async function ensure(preferred: string, fallback: string) {
    const home = join(root, "home");
    const bin = join(root, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "flock"), "#!/bin/sh\nexit 0\n");
    await writeFile(join(bin, "uname"), "#!/bin/sh\necho Linux\n");
    await chmod(join(bin, "flock"), 0o755);
    await chmod(join(bin, "uname"), 0o755);
    const stdout = execFileSync(
      "sh",
      ["-c", startHostScript, "synara-ssh", "scope", preferred, "50000", "ensure", fallback],
      { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" },
    );
    return JSON.parse(stdout.trim().replace(/^SYNARA_SSH_V1 /, "")) as unknown;
  }

  it("falls back to the route's version and reports the desktop's version as missing", async () => {
    const home = join(root, "home");
    await fakeRuntime(home, "1.0.0");
    await mkdir(join(home, ".synara-ssh", "scope"), { recursive: true });
    await writeFile(join(home, ".synara-ssh", "scope", "server.version"), "1.0.0\n");

    expect(await ensure("1.1.0", "1.0.0")).toEqual({
      running: "1.0.0",
      preferredInstalled: false,
    });
    await fakeRuntime(home, "1.1.0");
    expect(await ensure("1.1.0", "1.0.0")).toEqual({
      running: "1.0.0",
      preferredInstalled: true,
    });
  });
});

describe("startHostScript restart", () => {
  it("never signals a recorded pid that is not this host's server", async () => {
    const home = join(root, "home");
    const runtime = join(home, ".synara-ssh", "scope", "runtime", "1.1.0");
    await mkdir(join(runtime, "node", "bin"), { recursive: true });
    await mkdir(join(runtime, "cli", "dist"), { recursive: true });
    await writeFile(join(runtime, "node", "bin", "node"), "#!/bin/sh\nexit 0\n");
    await chmod(join(runtime, "node", "bin", "node"), 0o755);
    await writeFile(join(runtime, "cli", "dist", "index.mjs"), "");
    await writeFile(join(runtime, "installed"), "");
    const bin = join(root, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "flock"), "#!/bin/sh\nexit 0\n");
    await writeFile(join(bin, "uname"), "#!/bin/sh\necho Linux\n");
    await chmod(join(bin, "flock"), 0o755);
    await chmod(join(bin, "uname"), 0o755);
    // An unrelated process that happens to hold the recorded pid.
    const bystander = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      await writeFile(join(home, ".synara-ssh", "scope", "server.pid"), `${bystander.pid}\n`);
      const stdout = execFileSync(
        "sh",
        ["-c", startHostScript, "synara-ssh", "scope", "1.1.0", "50000", "restart", "1.0.0"],
        { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" },
      );
      expect(stdout).toContain('"preferredInstalled":true');
      expect(bystander.exitCode).toBeNull();
      expect(() => process.kill(bystander.pid!, 0)).not.toThrow();
    } finally {
      bystander.kill();
    }
  });
});
