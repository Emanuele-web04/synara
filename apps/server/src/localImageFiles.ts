// FILE: localImageFiles.ts
// Purpose: Resolves local preview-file (image/video/PDF) requests without exposing arbitrary files.
// Layer: Server HTTP utility
// Exports: local image route constants and allowlisted path resolver
// Depends on: fs realpath/stat, Codex generated image roots, safe preview extensions

import crypto from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  LOCAL_IMAGE_ROUTE_PATH,
  isSupportedLocalImagePath,
  isSupportedLocalPreviewFilePath,
  isSupportedLocalVideoPath,
} from "@synara/shared/localPreviewFiles";
import { SCRATCH_WORKSPACES_DIRNAME } from "@synara/shared/threadWorkspace";

import {
  type CodexGeneratedImageHomeCandidate,
  resolveCodexGeneratedImageHomes,
} from "./codexGeneratedImages.ts";
import { resolveOutOfRootFileReference } from "./workspace/outOfRootFileReference.ts";

export { LOCAL_IMAGE_ROUTE_PATH };

export interface ResolvedLocalPreviewFile {
  readonly path: string;
  readonly fileName: string;
  /** From the allowlist stat, so responses can set Content-Length without re-statting. */
  readonly sizeBytes: number;
  readonly videoEtag?: string;
}

function videoFileEtag(stat: BigIntStats): string {
  const fingerprint = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  return `"${crypto.createHash("sha256").update(fingerprint).digest("hex")}"`;
}

export async function* readVersionedLocalVideo(
  filePath: string,
  etag: string,
  offset: number,
  length: number,
): AsyncGenerator<Uint8Array> {
  if (length === 0) return;
  const file = await fs.open(
    filePath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const checkVersion = async () => {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || videoFileEtag(stat) !== etag) {
      throw new Error("The video changed during streaming.");
    }
  };
  try {
    // Verify the actual descriptor in case the path was replaced after resolution.
    await checkVersion();
    let remaining = length;
    for await (const chunk of file.createReadStream({
      start: offset,
      end: offset + length - 1,
      autoClose: false,
    })) {
      const bytes = chunk as Buffer;
      remaining -= bytes.byteLength;
      // Check before the last bytes so a changed representation cannot look complete.
      if (remaining === 0) await checkVersion();
      yield bytes;
    }
    if (remaining !== 0) throw new Error("The video ended before the requested range.");
  } finally {
    await file.close();
  }
}

export interface LocalPreviewGrantResult {
  readonly grant: string;
  readonly expiresAt: string;
  readonly canonicalPath: string;
}

/** The preview grant was requested for an existing directory, not a file. */
export class LocalPreviewPathIsDirectoryError extends Error {
  constructor(readonly requestedPath: string) {
    super("This path is a folder, not a file.");
    this.name = "LocalPreviewPathIsDirectoryError";
  }
}

const LOCAL_PREVIEW_GRANT_TTL_MS = 2 * 60 * 1000;
const localPreviewGrantByToken = new Map<string, { realFilePath: string; expiresAtMs: number }>();

function pruneExpiredPreviewGrants(nowMs = Date.now()): void {
  for (const [token, grant] of localPreviewGrantByToken) {
    if (grant.expiresAtMs <= nowMs) {
      localPreviewGrantByToken.delete(token);
    }
  }
}

function hasValidPreviewGrant(input: {
  readonly token: string | null | undefined;
  readonly realFilePath: string;
}): boolean {
  return resolveLocalPreviewGrantRealPath({ token: input.token }) === input.realFilePath;
}

export function resolveLocalPreviewGrantRealPath(input: {
  readonly token: string | null | undefined;
}): string | null {
  const token = input.token?.trim();
  if (!token) {
    return null;
  }
  const nowMs = Date.now();
  pruneExpiredPreviewGrants(nowMs);
  const grant = localPreviewGrantByToken.get(token);
  return grant !== undefined && grant.expiresAtMs > nowMs ? grant.realFilePath : null;
}

function isPathInside(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

async function realpathOrNull(candidate: string | undefined): Promise<string | null> {
  if (!candidate) {
    return null;
  }
  try {
    return await fs.realpath(candidate);
  } catch {
    return null;
  }
}

async function findGitRoot(startPath: string): Promise<string | null> {
  let current = path.resolve(startPath);
  while (true) {
    try {
      const stat = await fs.stat(path.join(current, ".git"));
      if (stat.isDirectory() || stat.isFile()) {
        return current;
      }
    } catch {
      // Keep walking until we hit the filesystem root.
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

async function temporaryDirectoryRoots(): Promise<string[]> {
  const candidates = [
    os.tmpdir(),
    process.env.TMPDIR,
    process.platform === "darwin" ? "/tmp" : undefined,
  ];
  const roots = await Promise.all(Array.from(new Set(candidates)).map(realpathOrNull));
  return Array.from(new Set(roots.filter((root): root is string => root !== null)));
}

async function resolveWorkspaceRoot(cwd: string | null): Promise<string | null> {
  if (!cwd) {
    return null;
  }
  const realCwd = await realpathOrNull(cwd);
  if (!realCwd) {
    return null;
  }
  const gitRoot = await findGitRoot(realCwd);
  return (gitRoot ? await realpathOrNull(gitRoot) : realCwd) ?? null;
}

export async function resolveAllowedLocalPreviewFile(input: {
  readonly requestedPath: string | null;
  readonly cwd: string | null;
  readonly codexHomePath?: CodexGeneratedImageHomeCandidate;
  /** Additional configured Codex homes (per-instance dedicated homes). */
  readonly codexHomePaths?: readonly CodexGeneratedImageHomeCandidate[];
  readonly scratchWorkspacesRoot?: string;
  readonly allowAbsoluteLocalPreviewFile?: boolean;
  readonly previewGrant?: string | null;
}): Promise<ResolvedLocalPreviewFile | null> {
  const requestedPath = input.requestedPath?.trim();
  if (
    !requestedPath ||
    requestedPath.includes("\0") ||
    !isSupportedLocalPreviewFilePath(requestedPath)
  ) {
    return null;
  }

  const resolvedRequestedPath = path.isAbsolute(requestedPath)
    ? path.resolve(requestedPath)
    : path.resolve(input.cwd ?? process.cwd(), requestedPath);
  const realFilePath = await realpathOrNull(resolvedRequestedPath);
  if (!realFilePath || !isSupportedLocalPreviewFilePath(realFilePath)) {
    return null;
  }

  const stat = await fs.stat(realFilePath, { bigint: true }).catch(() => null);
  if (!stat?.isFile()) {
    return null;
  }
  const isVideo = isSupportedLocalVideoPath(realFilePath);
  const resolved: ResolvedLocalPreviewFile = {
    path: realFilePath,
    fileName: path.basename(realFilePath),
    sizeBytes: Number(stat.size),
    ...(isVideo ? { videoEtag: videoFileEtag(stat) } : {}),
  };

  // The workspace check covers the common case (file previews), so resolve it
  // first and skip the broader root lookups entirely when it passes.
  const workspaceRoot = await resolveWorkspaceRoot(input.cwd);
  if (workspaceRoot !== null && isPathInside(realFilePath, workspaceRoot)) {
    return resolved;
  }

  // Sessions that start before a project workspace exists run in per-thread
  // scratch directories. Files agents create there are workspace-equivalent,
  // so every preview type is servable from the configured private root. Keep
  // the former temp roots readable for threads created before this migration.
  const tempRoots = await temporaryDirectoryRoots();
  const configuredScratchRoot = await realpathOrNull(input.scratchWorkspacesRoot);
  const scratchWorkspaceRoots = [
    ...(configuredScratchRoot ? [configuredScratchRoot] : []),
    ...tempRoots.map((root) => path.join(root, SCRATCH_WORKSPACES_DIRNAME)),
  ];
  if (scratchWorkspaceRoots.some((root) => isPathInside(realFilePath, root))) {
    return resolved;
  }

  // The in-app file panel may intentionally preview an absolute local path
  // supplied by the agent (for example a file in Downloads). Keep this opt-in
  // so other callers retain the narrower workspace/generated-image allowlist.
  if (
    input.allowAbsoluteLocalPreviewFile === true &&
    path.isAbsolute(requestedPath) &&
    hasValidPreviewGrant({ token: input.previewGrant, realFilePath })
  ) {
    return resolved;
  }

  // The generated-image and temp-dir roots exist for agent-produced media in
  // chat markdown; they never serve documents. Temp-dir roots also serve
  // videos (agent tools write recordings such as `simulator-*.mp4` to
  // os.tmpdir()); Codex `generated_images` roots stay image-only.
  const isImage = isSupportedLocalImagePath(realFilePath);
  if (!isImage && !isVideo) {
    return null;
  }
  if (tempRoots.some((root) => isPathInside(realFilePath, root))) {
    return resolved;
  }
  if (!isImage) {
    return null;
  }
  // A provided empty array means settings/live sessions intentionally allow no Codex homes.
  // Only fall back to the ambient CODEX_HOME when callers do not provide an allowlist at all.
  const codexHomeCandidates =
    input.codexHomePaths === undefined
      ? [input.codexHomePath]
      : input.codexHomePath === undefined
        ? input.codexHomePaths
        : [input.codexHomePath, ...input.codexHomePaths];
  const generatedImagesRoots = await Promise.all(
    [...new Set(codexHomeCandidates.flatMap((home) => resolveCodexGeneratedImageHomes(home)))].map(
      async (home) => {
        const [realHome, realRoot] = await Promise.all([
          realpathOrNull(home),
          realpathOrNull(path.join(home, "generated_images")),
        ]);
        // A generated_images symlink must not turn a configured Codex home into
        // an allowlist for an unrelated directory.
        return realHome !== null && realRoot !== null && isPathInside(realRoot, realHome)
          ? realRoot
          : null;
      },
    ),
  ).then((roots) => roots.filter((root): root is string => root !== null));
  return generatedImagesRoots.some((root) => isPathInside(realFilePath, root)) ? resolved : null;
}

// A relative reference may recover inside its workspace or registered Git
// worktrees, but cannot silently turn a parent directory into an allowlist.
export async function createLocalPreviewGrant(input: {
  readonly requestedPath: string;
  readonly cwd?: string;
  readonly homeDir?: string;
  /** Host-owned GitCore worktree-list output, never accepted from RPC clients. */
  readonly worktreeRoots?: readonly string[];
}): Promise<LocalPreviewGrantResult> {
  const requestedPath = input.requestedPath.trim();
  if (!requestedPath || requestedPath.includes("\0")) {
    throw new Error("Invalid local preview path.");
  }

  let realFilePath: string | null;
  if (path.isAbsolute(requestedPath)) {
    // Preserve explicit absolute grants used by existing clients and file panels.
    realFilePath = await realpathOrNull(path.resolve(requestedPath));
  } else {
    const realCwd =
      input.cwd && path.isAbsolute(input.cwd) ? await realpathOrNull(input.cwd) : null;
    if (!realCwd) {
      throw new Error("Relative local files need an available workspace.");
    }
    const candidate = path.resolve(realCwd, requestedPath);
    realFilePath = await realpathOrNull(candidate);
    if (realFilePath !== null) {
      let allowed = isPathInside(candidate, realCwd) && isPathInside(realFilePath, realCwd);
      if (!allowed) {
        const worktreeRoots = (
          await Promise.all(
            (input.worktreeRoots ?? []).filter((root) => path.isAbsolute(root)).map(realpathOrNull),
          )
        ).filter((root): root is string => root !== null);
        // A forged .git pointer outside the registered checkout must not borrow
        // another repository's roots. Both lexical and real targets stay confined.
        allowed =
          worktreeRoots.some((root) => isPathInside(realCwd, root)) &&
          worktreeRoots.some(
            (root) => isPathInside(candidate, root) && isPathInside(realFilePath!, root),
          );
      }
      if (!allowed) {
        throw new Error("Preview file is outside the workspace and registered worktrees.");
      }
    } else if (input.homeDir) {
      // Reuse the existing bounded relocation policy only for genuinely missing
      // safe references. That helper deliberately refuses all ../ traversal.
      realFilePath = await resolveOutOfRootFileReference({
        workspaceRoot: realCwd,
        relativePath: requestedPath,
        homeDir: input.homeDir,
      });
    }
  }
  if (!realFilePath) {
    throw new Error("Preview file not found.");
  }
  const stat = await fs.stat(realFilePath).catch(() => null);
  if (stat?.isDirectory()) {
    throw new LocalPreviewPathIsDirectoryError(realFilePath);
  }
  if (!stat?.isFile()) {
    throw new Error("Preview file not found.");
  }

  const expiresAtMs = Date.now() + LOCAL_PREVIEW_GRANT_TTL_MS;
  const grant = crypto.randomUUID();
  localPreviewGrantByToken.set(grant, { realFilePath, expiresAtMs });
  pruneExpiredPreviewGrants();
  return { grant, expiresAt: new Date(expiresAtMs).toISOString(), canonicalPath: realFilePath };
}
