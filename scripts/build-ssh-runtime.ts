#!/usr/bin/env node
// FILE: build-ssh-runtime.ts
// Purpose: Builds the self-contained Linux runtime a desktop copies to an SSH host, so the
//          host needs no Node.js, npm, compiler, or registry access. The archive holds the
//          official Node binary and the packed CLI with production dependencies (node-pty
//          compiled for Linux) installed inside an older Debian image for glibc compatibility.
// Layer: Release/distribution script
// Usage: node scripts/build-ssh-runtime.ts --server-tarball <synara-server-X.tar.gz>
//          --version <X> --arch <x64|arm64> --out <dir>

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  SSH_RUNTIME_ARCHES,
  SSH_RUNTIME_MAX_BYTES,
  type SshRuntimeArch,
  sshRuntimeAssetName,
} from "@synara/shared/sshRuntime";

// Debian 11 ships glibc 2.31; anything that links against it runs on Ubuntu 20.04+,
// Debian 11+, RHEL 9 and current Fedora/Arch. Official Node 24 needs glibc 2.28.
const BUILD_IMAGE_DISTRO = "bullseye";

function run(command: string, args: readonly string[], cwd?: string): string {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

export function buildSshRuntime(options: {
  readonly serverTarball: string;
  readonly version: string;
  readonly arch: SshRuntimeArch;
  readonly nodeMajor: string;
  readonly outDir: string;
}): string {
  const stage = mkdtempSync(join(tmpdir(), "synara-ssh-runtime-"));
  try {
    const cli = join(stage, "cli");
    mkdirSync(join(stage, "node", "bin"), { recursive: true });
    mkdirSync(cli);
    run("tar", ["-xzf", resolve(options.serverTarball), "-C", cli]);
    const image = `node:${options.nodeMajor}-${BUILD_IMAGE_DISTRO}`;
    const uid = process.getuid?.() ?? 0;
    const gid = process.getgid?.() ?? 0;
    // Install and smoke-test with the very Node binary that ships, on the target CPU.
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
        'cp "$(command -v node)" /runtime/node/bin/node',
        "/runtime/node/bin/node -e \"require('node-pty')\"",
        "/runtime/node/bin/node dist/index.mjs --version",
        `chown -R ${uid}:${gid} /runtime`,
      ].join("\n"),
    ]);
    const nodeVersion = run(join(stage, "node", "bin", "node"), ["--version"]).trim();
    writeFileSync(
      join(stage, "runtime.json"),
      `${JSON.stringify({ version: options.version, arch: options.arch, node: nodeVersion })}\n`,
    );

    mkdirSync(options.outDir, { recursive: true });
    const asset = join(options.outDir, sshRuntimeAssetName(options.version, options.arch));
    run("tar", ["-czf", asset, "-C", stage, "runtime.json", "node", "cli"]);
    const bytes = readFileSync(asset);
    if (bytes.byteLength > SSH_RUNTIME_MAX_BYTES)
      throw new Error(
        `SSH runtime is ${bytes.byteLength} bytes; the limit is ${SSH_RUNTIME_MAX_BYTES}.`,
      );
    const digest = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(
      `${asset}.sha256`,
      `${digest}  ${sshRuntimeAssetName(options.version, options.arch)}\n`,
    );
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
      out: { type: "string", default: "release-ssh-runtime" },
    },
  });
  const arch = values.arch as SshRuntimeArch;
  if (!values["server-tarball"] || !values.version || !SSH_RUNTIME_ARCHES.includes(arch)) {
    console.error(
      "Usage: build-ssh-runtime.ts --server-tarball <file> --version <X.Y.Z> --arch <x64|arm64> [--out <dir>]",
    );
    process.exit(2);
  }
  const asset = buildSshRuntime({
    serverTarball: values["server-tarball"],
    version: values.version,
    arch,
    nodeMajor: process.versions.node.split(".")[0]!,
    outDir: values.out!,
  });
  console.log(`Wrote ${asset}`);
}
