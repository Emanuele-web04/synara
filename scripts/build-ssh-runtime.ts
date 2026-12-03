#!/usr/bin/env node
// FILE: build-ssh-runtime.ts
// Purpose: Builds the self-contained Linux runtime a desktop copies to an SSH host, so the
//          host needs no Node.js, npm, compiler, or registry access. The archive holds the
//          official Node binary (the runner's exact version, checked against nodejs.org's
//          SHASUMS256) and the packed CLI with production dependencies. Native modules
//          (node-pty) are compiled inside an older Debian image for glibc compatibility.
// Layer: Release/distribution script
// Usage: node scripts/build-ssh-runtime.ts --server-tarball <synara-server-X.tar.gz>
//          --version <X> --arch <x64|arm64> --out <dir>

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  SSH_RUNTIME_ARCHES,
  SSH_RUNTIME_PLATFORMS,
  type SshRuntimePlatform,
  SSH_RUNTIME_MAX_BYTES,
  type SshRuntimeArch,
  sshRuntimeAssetName,
} from "@synara/shared/sshRuntime";

// Debian 11 ships glibc 2.31, so node-pty compiled there loads on Ubuntu 20.04+, Debian 11+,
// RHEL 9 and current Fedora/Arch. The image only compiles: its own Node is never shipped,
// because the bullseye tags stopped receiving Node updates when Debian 11 reached end of life.
// Native addons need only the same Node major (ABI), which the image tag pins.
const BUILD_IMAGE_DISTRO = "bullseye";
const NODE_DIST = "https://nodejs.org/dist";

function run(command: string, args: readonly string[], cwd?: string, env = process.env): string {
  return execFileSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** The digest nodejs.org publishes for one release file, from its SHASUMS256.txt. */
export function nodeReleaseDigest(shasums: string, fileName: string): string | undefined {
  for (const line of shasums.split("\n")) {
    const [digest, name] = line.trim().split(/\s+/);
    if (name === fileName && digest && /^[0-9a-f]{64}$/.test(digest)) return digest;
  }
  return undefined;
}

/** Writes the official `bin/node` and its LICENSE into `<stage>/node`. */
function stageOfficialNode(
  stage: string,
  nodeVersion: string,
  arch: SshRuntimeArch,
  platform: SshRuntimePlatform,
) {
  const dist = `node-v${nodeVersion}-${platform}-${arch}`;
  const fileName = `${dist}.tar.${platform === "darwin" ? "gz" : "xz"}`;
  const release = `${NODE_DIST}/v${nodeVersion}`;
  const curl = ["--fail", "--silent", "--show-error", "--location", "--retry", "3"];
  const expected = nodeReleaseDigest(run("curl", [...curl, `${release}/SHASUMS256.txt`]), fileName);
  if (!expected) throw new Error(`SHASUMS256.txt for Node ${nodeVersion} lists no ${fileName}.`);
  const archivePath = join(stage, fileName);
  run("curl", [...curl, "--output", archivePath, `${release}/${fileName}`]);
  if (sha256(readFileSync(archivePath)) !== expected)
    throw new Error(`${fileName} does not match the SHA-256 nodejs.org publishes.`);
  run("tar", ["-xf", archivePath, "-C", stage, `${dist}/bin/node`, `${dist}/LICENSE`]);
  mkdirSync(join(stage, "node", "bin"), { recursive: true });
  run("mv", [join(stage, dist, "bin", "node"), join(stage, "node", "bin", "node")]);
  run("mv", [join(stage, dist, "LICENSE"), join(stage, "node", "LICENSE")]);
  rmSync(join(stage, dist), { recursive: true, force: true });
  rmSync(archivePath);
}

export async function buildSshRuntime(options: {
  readonly serverTarball: string;
  readonly version: string;
  readonly arch: SshRuntimeArch;
  readonly platform: SshRuntimePlatform;
  readonly nodeVersion: string;
  readonly outDir: string;
}): Promise<string> {
  const stage = mkdtempSync(join(tmpdir(), "synara-ssh-runtime-"));
  try {
    const cli = join(stage, "cli");
    mkdirSync(cli);
    run("tar", ["-xzf", resolve(options.serverTarball), "-C", cli]);
    stageOfficialNode(stage, options.nodeVersion, options.arch, options.platform);
    if (options.platform === "darwin") {
      if (process.platform !== "darwin" || process.arch !== options.arch)
        throw new Error("Build the macOS SSH runtime on a matching native Mac runner.");
      const bin = join(stage, "node", "bin");
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        SYNARA_NODE_PTY_SMOKE_REQUIRE_ROOT: cli,
      };
      run(
        "npm",
        ["install", "--omit=dev", "--no-audit", "--no-fund", "--no-package-lock"],
        cli,
        env,
      );
      // npm ships node-pty's prebuilt Mac spawn-helper without its executable bit.
      const helper = join(
        cli,
        "node_modules",
        "node-pty",
        "prebuilds",
        `darwin-${options.arch}`,
        "spawn-helper",
      );
      if (existsSync(helper)) chmodSync(helper, 0o755);
      run(
        join(bin, "node"),
        [fileURLToPath(new URL("./node-pty-smoke.mjs", import.meta.url))],
        cli,
        env,
      );
      run(join(bin, "node"), ["dist/index.mjs", "--version"], cli, env);
    } else {
      const image = `node:${options.nodeVersion.split(".")[0]}-${BUILD_IMAGE_DISTRO}`;
      const uid = process.getuid?.() ?? 0;
      const gid = process.getgid?.() ?? 0;
      // Install on the target CPU, then smoke-test with the Node binary that ships.
      run("docker", [
        "run",
        "--rm",
        "--platform",
        `linux/${options.arch === "x64" ? "amd64" : "arm64"}`,
        "-v",
        `${stage}:/runtime`,
        "-w",
        "/runtime/cli",
        image,
        "sh",
        "-euc",
        [
          "npm install --omit=dev --no-audit --no-fund --no-package-lock",
          "/runtime/node/bin/node -e \"require('node-pty')\"",
          "/runtime/node/bin/node dist/index.mjs --version",
          `chown -R ${uid}:${gid} /runtime`,
        ].join("\n"),
      ]);
    }
    writeFileSync(
      join(stage, "runtime.json"),
      `${JSON.stringify({ version: options.version, platform: options.platform, arch: options.arch, node: options.nodeVersion })}\n`,
    );

    mkdirSync(options.outDir, { recursive: true });
    const assetName = sshRuntimeAssetName(options.version, options.arch, options.platform);
    const asset = join(options.outDir, assetName);
    run("tar", ["-czf", asset, "-C", stage, "runtime.json", "node", "cli"]);
    const bytes = readFileSync(asset);
    if (bytes.byteLength > SSH_RUNTIME_MAX_BYTES)
      throw new Error(
        `SSH runtime is ${bytes.byteLength} bytes; the limit is ${SSH_RUNTIME_MAX_BYTES}.`,
      );
    writeFileSync(`${asset}.sha256`, `${sha256(bytes)}  ${assetName}\n`);
    return asset;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      "server-tarball": { type: "string" },
      version: { type: "string" },
      arch: { type: "string" },
      platform: { type: "string", default: "linux" },
      out: { type: "string", default: "release-ssh-runtime" },
    },
  });
  const arch = values.arch as SshRuntimeArch;
  const platform = values.platform as SshRuntimePlatform;
  if (
    !SSH_RUNTIME_PLATFORMS.includes(platform) ||
    !values["server-tarball"] ||
    !values.version ||
    !SSH_RUNTIME_ARCHES.includes(arch)
  ) {
    console.error(
      "Usage: build-ssh-runtime.ts --server-tarball <file> --version <X.Y.Z> --arch <x64|arm64> [--platform <linux|darwin>] [--out <dir>]",
    );
    process.exit(2);
  }
  const asset = await buildSshRuntime({
    serverTarball: values["server-tarball"],
    version: values.version,
    arch,
    platform,
    // The runner's Node comes from package.json via setup-node, so releases track its patches.
    nodeVersion: process.versions.node,
    outDir: values.out!,
  });
  console.log(`Wrote ${asset}`);
}
