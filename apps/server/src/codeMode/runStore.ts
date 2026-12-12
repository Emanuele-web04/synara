import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import type {
  CodeModeApprovalRequest,
  CodeModeLogEntry,
  CodeModePendingHostCall,
  CodeModeProgramError,
  CodeModeRunStatus,
  CodeModeValue,
} from "@synara/contracts";

import { Effect } from "effect";

import { createFileStringExclusively, writeFileStringAtomically } from "../atomicWrite.ts";

/**
 * The durable half of a code-mode run: what survives a reconnect or a server
 * restart. A run is one directory so the record, its log tail, and the
 * interpreter snapshot commit independently: a restart that lands between them
 * still reads a consistent record (a snapshot without a record is ignored, a
 * record that says `resumable` always has one).
 */
export interface PersistedCodeModeRun {
  readonly id: string;
  /** The thread that raised the run, when one did; approvals are bound to it. */
  readonly threadId: string | null;
  readonly title: string | null;
  readonly code: string;
  readonly status: CodeModeRunStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
  readonly workingDirectory: string | null;
  readonly value: CodeModeValue | null;
  readonly error: CodeModeProgramError | null;
  readonly logs: ReadonlyArray<CodeModeLogEntry>;
  readonly approvals: ReadonlyArray<CodeModeApprovalRequest>;
  readonly pendingHostCall: CodeModePendingHostCall | null;
  readonly interruptedHostCall: string | null;
  /** Recorded before publishing a continuation. Never repeat a write after resume. */
  readonly fileWrites?: ReadonlyArray<{
    readonly key: string;
    readonly result: { readonly relativePath: string; readonly bytes: number } | null;
  }>;
}

const RUN_FILE = "run.json";
const SNAPSHOT_FILE = "snapshot.bin";
const INDEXED_RUNS_DIRECTORY = ".by-id";

const isMissing = (cause: unknown) => (cause as NodeJS.ErrnoException).code === "ENOENT";
const lstat = (filePath: string) =>
  fs.lstat(filePath).catch((cause: unknown) => {
    if (isMissing(cause)) return null;
    throw cause;
  });

/**
 * File-backed run persistence under the server state directory. Deliberately not
 * the SQLite store: a run's snapshot is an opaque multi-megabyte blob tied to one
 * interpreter build, and the records are pruned per run rather than queried.
 */
export class CodeModeRunStore {
  readonly root: string;
  private readonly writesByRunId = new Map<string, Promise<void>>();

  constructor(stateDir: string) {
    this.root = path.join(stateDir, "code-mode", "runs");
  }

  private async dir(runId: string): Promise<string> {
    const index = path.join(this.root, INDEXED_RUNS_DIRECTORY);
    const indexInfo = await lstat(index);
    if (indexInfo && !indexInfo.isDirectory()) throw new Error("Run index is not a directory.");
    const digest = createHash("sha256").update(runId).digest("hex");
    const indexed = path.join(index, digest);
    const indexedInfo = await lstat(indexed);
    if (indexedInfo) {
      if (!indexedInfo.isDirectory()) throw new Error("Run directory is invalid.");
      return indexed;
    }
    // An older entry keeps its snapshot and record together in the old path.
    // Its stored id, never the lossy legacy filename, decides ownership.
    const safe = runId.replace(/[^A-Za-z0-9_-]/g, "_");
    if (safe.length === 0 || safe.length > 255) return indexed;
    const legacy = path.join(this.root, safe);
    return (await this.readRecord(legacy))?.id === runId ? legacy : indexed;
  }

  async createRun(run: PersistedCodeModeRun): Promise<boolean> {
    return Effect.runPromise(
      createFileStringExclusively({
        filePath: path.join(await this.dir(run.id), RUN_FILE),
        contents: JSON.stringify(run, null, 2),
      }),
    );
  }

  async writeRun(run: PersistedCodeModeRun): Promise<void> {
    const previous = this.writesByRunId.get(run.id);
    const next = (previous ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        await Effect.runPromise(
          writeFileStringAtomically({
            filePath: path.join(await this.dir(run.id), RUN_FILE),
            contents: JSON.stringify(run, null, 2),
          }),
        );
      });
    this.writesByRunId.set(run.id, next);
    try {
      await next;
    } finally {
      if (this.writesByRunId.get(run.id) === next) this.writesByRunId.delete(run.id);
    }
  }

  private async readRecord(directory: string): Promise<PersistedCodeModeRun | null> {
    try {
      if (!(await lstat(directory))?.isDirectory()) return null;
      const file = path.join(directory, RUN_FILE);
      if (!(await lstat(file))?.isFile()) return null;
      const raw = await fs.readFile(file, "utf8");
      return JSON.parse(raw) as PersistedCodeModeRun;
    } catch (cause) {
      if (isMissing(cause)) return null;
      throw cause;
    }
  }

  async readRun(runId: string): Promise<PersistedCodeModeRun | null> {
    const run = await this.readRecord(await this.dir(runId));
    return run?.id === runId ? run : null;
  }

  async listRuns(limit: number): Promise<ReadonlyArray<PersistedCodeModeRun>> {
    const runs: Array<PersistedCodeModeRun> = [];
    for (const root of [this.root, path.join(this.root, INDEXED_RUNS_DIRECTORY)]) {
      if (!(await lstat(root))?.isDirectory()) continue;
      for (const entry of await fs.readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === INDEXED_RUNS_DIRECTORY) continue;
        const directory = path.join(root, entry.name);
        const run = await this.readRecord(directory);
        if (run && typeof run.id === "string" && (await this.dir(run.id)) === directory) {
          runs.push(run);
        }
      }
    }
    return runs.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  }

  /**
   * Publishes a snapshot so a reader either sees the previous state or the new
   * one: written to a temp file first, then renamed. A torn snapshot would be
   * rejected by the interpreter's own build check but reads as a lost run here.
   */
  async writeSnapshot(runId: string, bytes: Uint8Array): Promise<void> {
    await Effect.runPromise(
      writeFileStringAtomically({
        filePath: path.join(await this.dir(runId), SNAPSHOT_FILE),
        contents: bytes,
      }),
    );
  }

  async readSnapshot(runId: string): Promise<Uint8Array<ArrayBuffer> | null> {
    try {
      const file = path.join(await this.dir(runId), SNAPSHOT_FILE);
      if (!(await lstat(file))?.isFile()) return null;
      const bytes = new Uint8Array(await fs.readFile(file));
      return bytes;
    } catch (cause) {
      if (isMissing(cause)) return null;
      throw cause;
    }
  }

  async hasSnapshot(runId: string): Promise<boolean> {
    try {
      const stat = await lstat(path.join(await this.dir(runId), SNAPSHOT_FILE));
      return stat?.isFile() === true && stat.size > 0;
    } catch (cause) {
      if (isMissing(cause)) return false;
      throw cause;
    }
  }

  async consumeSnapshot(runId: string): Promise<boolean> {
    const file = path.join(await this.dir(runId), SNAPSHOT_FILE);
    // On macOS concurrent unlink calls can both succeed. Only one rename can
    // move this continuation away from its published path.
    const claimed = file + ".claimed";
    try {
      await fs.rename(file, claimed);
    } catch (cause) {
      if (isMissing(cause)) return false;
      throw cause;
    }
    await fs.unlink(claimed);
    return true;
  }

  async deleteSnapshot(runId: string): Promise<void> {
    try {
      await fs.unlink(path.join(await this.dir(runId), SNAPSHOT_FILE));
    } catch (cause) {
      if (!isMissing(cause)) throw cause;
    }
  }
}
