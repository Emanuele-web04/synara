// FILE: sshRuntime.ts
// Purpose: Gets the Linux runtime archive that matches this desktop's version, checked against
//          the SHA-256 published with the same GitHub release, and caches it so each version
//          downloads once. The archive is then copied to SSH hosts, which never download it.
// Layer: Desktop-managed SSH hosts
// Exports: ensureLocalSshRuntime, readPublishedSha256

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  SSH_RUNTIME_MAX_BYTES,
  type SshRuntimeArch,
  sshRuntimeAssetName,
  sshRuntimeReleaseUrl,
} from "@synara/shared/sshRuntime";

const inflight = new Map<string, Promise<string>>();

/** `sha256sum` format: the first token is the hex digest. */
export function readPublishedSha256(text: string): string | undefined {
  const digest = text.trim().split(/\s+/)[0]?.toLowerCase();
  return digest && /^[0-9a-f]{64}$/.test(digest) ? digest : undefined;
}

async function fileSha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function fetchOk(url: string, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { signal, redirect: "follow" }).catch(() => {
    signal.throwIfAborted();
    throw new Error("Could not download the Synara runtime for the SSH host. Check your network.");
  });
  if (response.status === 404)
    throw new Error("This Synara version has no published runtime for SSH hosts yet.");
  if (!response.ok)
    throw new Error(`Downloading the Synara runtime failed (HTTP ${response.status}).`);
  return response;
}

async function download(
  file: string,
  version: string,
  arch: SshRuntimeArch,
  signal: AbortSignal,
): Promise<string> {
  const asset = sshRuntimeAssetName(version, arch);
  const url = sshRuntimeReleaseUrl(version, asset);
  const expected = readPublishedSha256(await (await fetchOk(`${url}.sha256`, signal)).text());
  if (!expected) throw new Error("The published runtime checksum is malformed.");
  try {
    const verified = (await readFile(`${file}.sha256`, "utf8")).trim();
    if (verified === expected && (await fileSha256(file)) === expected) return file;
  } catch {
    // Not cached yet, or the cache is incomplete: download it again.
  }
  const response = await fetchOk(url, signal);
  if (!response.body) throw new Error("The runtime download returned no data.");
  const partial = `${file}.partial`;
  const hash = createHash("sha256");
  let bytes = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.byteLength;
      if (bytes > SSH_RUNTIME_MAX_BYTES) {
        callback(new Error("The runtime download is larger than expected."));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
      meter,
      createWriteStream(partial, { mode: 0o600 }),
      { signal },
    );
    if (hash.digest("hex") !== expected)
      throw new Error("The downloaded runtime failed its SHA-256 check.");
    await rename(partial, file);
    await writeFile(`${file}.sha256`, `${expected}\n`, { mode: 0o600 });
    return file;
  } finally {
    await rm(partial, { force: true });
  }
}

/**
 * Path to a verified runtime archive for this desktop version and the host's architecture.
 * `SYNARA_SSH_RUNTIME_DIR` points at a folder of locally built archives for development
 * builds, which have no published release.
 */
export async function ensureLocalSshRuntime(options: {
  readonly stateDir: string;
  readonly version: string;
  readonly arch: SshRuntimeArch;
  readonly signal: AbortSignal;
}): Promise<string> {
  const asset = sshRuntimeAssetName(options.version, options.arch);
  const localDir = process.env.SYNARA_SSH_RUNTIME_DIR?.trim();
  if (localDir) {
    const file = join(localDir, asset);
    const expected = readPublishedSha256(await readFile(`${file}.sha256`, "utf8").catch(() => ""));
    if (!expected || (await fileSha256(file).catch(() => "")) !== expected)
      throw new Error(`The local SSH runtime ${asset} is missing or fails its SHA-256 check.`);
    return file;
  }
  const directory = join(options.stateDir, "ssh-runtime", options.version);
  const file = join(directory, asset);
  const pending = inflight.get(file);
  if (pending) return pending;
  const task = mkdir(directory, { recursive: true, mode: 0o700 })
    .then(() => download(file, options.version, options.arch, options.signal))
    .finally(() => inflight.delete(file));
  inflight.set(file, task);
  return task;
}
