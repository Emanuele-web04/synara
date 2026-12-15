// FILE: codexImportRollout.ts
// Purpose: Stage a verified local Codex rollout for the app-server import protocol.
// Layer: Provider storage boundary.

import { constants, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";

export interface CodexImportSource {
  readonly home: string;
  readonly rolloutPath: string;
}

// Only the selected account's managed rollout roots can supply import data.
export async function resolveCodexImportRollout(source: CodexImportSource, threadId: string) {
  const name = path.basename(source.rolloutPath);
  const match = /^rollout-(\d{4})-(\d{2})-(\d{2})T.*-([0-9a-f-]{36})\.jsonl$/i.exec(name);
  if (!path.isAbsolute(source.rolloutPath) || match?.[4] !== threadId) {
    throw new Error("The selected Codex conversation has an invalid rollout path.");
  }

  const sourcePath = await fs.realpath(source.rolloutPath);
  const roots = await Promise.all(
    ["sessions", "archived_sessions"].map((directory) =>
      fs.realpath(path.join(source.home, directory)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }),
    ),
  );
  if (
    !roots.some((root) => {
      if (!root) return false;
      const relative = path.relative(root, sourcePath);
      return (
        relative !== "" &&
        relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative)
      );
    })
  ) {
    throw new Error("The selected Codex rollout is outside the account's history directories.");
  }

  return { sourcePath, name, match };
}

export async function stageCodexImportRollout(
  source: CodexImportSource,
  threadId: string,
  signal?: AbortSignal,
) {
  const { sourcePath, name, match } = await resolveCodexImportRollout(source, threadId);
  const home = await fs.mkdtemp(path.join(tmpdir(), "synara-codex-import-"));
  try {
    const directory = path.join(home, "sessions", match[1]!, match[2]!, match[3]!);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const snapshotPath = path.join(directory, name);
    if (!(await fs.lstat(sourcePath)).isFile()) {
      throw new Error("The selected Codex rollout must be a regular file.");
    }
    const rollout = await fs.open(
      sourcePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const before = await rollout.stat();
      if (!before.isFile()) throw new Error("The selected Codex rollout must be a regular file.");
      await pipeline(
        rollout.createReadStream({ autoClose: false }),
        createWriteStream(snapshotPath, { flags: "wx", mode: 0o600 }),
        signal ? { signal } : {},
      );
      const after = await rollout.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
        throw new Error(
          "The Codex conversation changed during import. Wait for it to settle and retry.",
        );
      }
    } finally {
      await rollout.close();
    }
    return { home, snapshotPath };
  } catch (error) {
    await fs.rm(home, { recursive: true, force: true });
    throw error;
  }
}
