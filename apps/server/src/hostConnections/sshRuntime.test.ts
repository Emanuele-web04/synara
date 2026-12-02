import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sshRuntimeAssetName } from "@synara/shared/sshRuntime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { glibcSupported, installRuntimeScript } from "./sshBootstrap";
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
        : new Response(archive),
    );
    vi.stubGlobal("fetch", fetchMock);
    const options = { stateDir: root, version: "1.8.0", arch: "x64" as const };

    const file = await ensureLocalSshRuntime({ ...options, signal: AbortSignal.timeout(5_000) });
    expect(await readFile(file)).toEqual(archive);
    await ensureLocalSshRuntime({ ...options, signal: AbortSignal.timeout(5_000) });
    expect(fetchMock.mock.calls.filter(([url]) => !url.endsWith(".sha256"))).toHaveLength(1);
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

  it("installs the archive, marks it installed and keeps one older version", async () => {
    const archive = await packRuntime("#!/bin/sh\nexit 0\n");
    for (const version of ["1.0.0", "1.1.0", "1.2.0"]) {
      const result = await install(version, archive);
      expect(result.stdout.trim()).toBe("SYNARA_SSH_V1 true");
      await new Promise((resolve) => setTimeout(resolve, 1_100));
    }
    const runtime = join(root, "home", ".synara-ssh", "scope", "runtime");
    expect((await readdir(runtime)).toSorted()).toEqual(["1.1.0", "1.2.0"]);
    expect(await readdir(join(runtime, "1.2.0"))).toContain("installed");
  });

  it("refuses a runtime whose Node cannot run on the host and leaves no partial install", async () => {
    const result = await install("1.0.0", await packRuntime("#!/bin/sh\nexit 1\n"));
    expect(result.code).toBe(82);
    expect(await readdir(join(root, "home", ".synara-ssh", "scope", "runtime"))).toEqual([]);
  });
});
