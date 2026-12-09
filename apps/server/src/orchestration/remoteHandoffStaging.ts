// Disk-backed workspace transfer staging. Only server-derived operation keys
// select paths, and no RPC can allocate more than one bounded chunk at a time.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import {
  CommandId,
  REMOTE_THREAD_HANDOFF_GIT_CHUNK_BYTES,
  REMOTE_THREAD_HANDOFF_MAX_BYTES,
  REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE,
  RemoteThreadHandoffWorkspaceSnapshot,
  ThreadId,
  WsRpcError,
} from "@synara/contracts";
import { Effect, Schema, Semaphore } from "effect";

const STAGE_MAX_AGE_MS = 60 * 60_000;
const MAX_STAGES = 16;
const MAX_STAGE_RECORD_BYTES = REMOTE_THREAD_HANDOFF_MAX_BYTES + 32 * 1024;
const StageRecord = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("source"),
    snapshot: RemoteThreadHandoffWorkspaceSnapshot,
  }),
  Schema.Struct({
    kind: Schema.Literal("destination"),
    snapshot: RemoteThreadHandoffWorkspaceSnapshot,
    commandId: CommandId,
    threadId: ThreadId,
    workspaceRoot: Schema.String,
    ownership: Schema.optional(Schema.String),
  }),
]);
type StageRecord = typeof StageRecord.Type;
export type DestinationHandoffStage = Extract<StageRecord, { kind: "destination" }>;

const missing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";
const transferError = (message: string) => new WsRpcError({ message });
const onDisk = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) =>
      cause instanceof WsRpcError
        ? cause
        : transferError("Workspace handoff staging is unavailable."),
  });

export function makeRemoteHandoffStaging(root: string, worktreesDir: string) {
  const active = new Set<string>();
  const allocations = Semaphore.makeUnsafe(1);
  const paths = (kind: StageRecord["kind"], key: string) => {
    const name = `${kind}-${key}`;
    const directory = path.join(root, name);
    return {
      name,
      directory,
      recordPath: path.join(directory, "state.json"),
      artifactPath: path.join(directory, "workspace.pack"),
      worktreePath: path.join(worktreesDir, "handoff", key),
    };
  };
  type StagePaths = ReturnType<typeof paths>;

  // Reject overlapping mutation for one stage, so the recorded offset is
  // authoritative across duplicate delivery and intentional retry.
  const locked = <A, E, R>(stage: StagePaths, effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.suspend(() => {
        if (active.has(stage.name))
          return Effect.fail(transferError("This handoff operation is already in progress."));
        active.add(stage.name);
        return Effect.void;
      }),
      () => effect,
      () =>
        Effect.sync(() => {
          active.delete(stage.name);
        }),
    );

  const reserve = (stage: StagePaths) =>
    allocations.withPermit(
      onDisk(async () => {
        await fs.mkdir(root, { mode: 0o700, recursive: true });
        const entries = await fs.readdir(root);
        if (entries.includes(stage.name)) return;
        if (entries.length >= MAX_STAGES)
          throw transferError(
            "This computer has too many staged handoffs. Retry after an existing transfer completes.",
          );
        await fs.mkdir(stage.directory, { mode: 0o700 });
      }),
    );
  const discard = (stage: StagePaths) =>
    onDisk(() => fs.rm(stage.directory, { recursive: true, force: true }));
  const prepareWorktreePath = (stage: StagePaths) =>
    onDisk(async () => {
      await fs.mkdir(worktreesDir, { mode: 0o700, recursive: true });
      const root = await fs.realpath(worktreesDir);
      const managedParent = path.join(root, "handoff");
      try {
        await fs.mkdir(managedParent, { mode: 0o700 });
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      }
      if (
        !(await fs.lstat(managedParent)).isDirectory() ||
        (await fs.realpath(managedParent)) !== managedParent
      )
        throw transferError("The private handoff worktree directory is unavailable.");
      return path.join(managedParent, path.basename(stage.worktreePath));
    });
  const read = (stage: StagePaths) =>
    onDisk(async () => {
      try {
        if ((await fs.stat(stage.recordPath)).size > MAX_STAGE_RECORD_BYTES)
          throw transferError("The saved workspace handoff metadata exceeds its size limit.");
        const state = Schema.decodeUnknownSync(Schema.fromJsonString(StageRecord))(
          await fs.readFile(stage.recordPath, "utf8"),
        );
        const now = new Date();
        await fs.utimes(stage.directory, now, now);
        return state;
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    });
  const readDestination = (stage: StagePaths, threadId: ThreadId) =>
    read(stage).pipe(
      Effect.flatMap((record) =>
        record === null || (record.kind === "destination" && record.threadId === threadId)
          ? Effect.succeed(record)
          : Effect.fail(
              new WsRpcError({
                message: "This staged handoff operation ID is reserved for different arguments.",
                code: REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE,
                retryable: false,
              }),
            ),
      ),
    );
  const write = (stage: StagePaths, record: StageRecord) =>
    onDisk(async () => {
      const authorization = JSON.stringify(record);
      if (Buffer.byteLength(authorization) > MAX_STAGE_RECORD_BYTES)
        throw transferError("The workspace handoff metadata exceeds its size limit.");
      const temporary = `${stage.recordPath}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, authorization, { mode: 0o600, flag: "wx", flush: true });
        await fs.rename(temporary, stage.recordPath);
      } finally {
        await fs.rm(temporary, { force: true });
      }
    }).pipe(Effect.uninterruptible);

  const artifactSize = (stage: StagePaths) =>
    onDisk(async () => {
      try {
        return (await fs.stat(stage.artifactPath)).size;
      } catch (error) {
        if (missing(error)) return 0;
        throw error;
      }
    });
  const readChunk = (stage: StagePaths, offset: number, bytes: number) =>
    onDisk(async () => {
      const length = Math.min(REMOTE_THREAD_HANDOFF_GIT_CHUNK_BYTES, bytes - offset);
      if (length <= 0)
        throw transferError("The requested workspace chunk is outside the saved artifact.");
      const file = await fs.open(stage.artifactPath, "r");
      try {
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await file.read(buffer, 0, length, offset);
        if (bytesRead !== length)
          throw transferError("The source workspace snapshot is incomplete.");
        return buffer.toString("base64");
      } finally {
        await file.close();
      }
    });
  const appendChunk = (stage: StagePaths, offset: number, expectedBytes: number, data: string) =>
    onDisk(async () => {
      const bytes = Buffer.from(data, "base64");
      if (
        bytes.length === 0 ||
        bytes.length > REMOTE_THREAD_HANDOFF_GIT_CHUNK_BYTES ||
        offset + bytes.length > expectedBytes ||
        bytes.toString("base64") !== data
      )
        throw transferError("The workspace chunk does not match the admitted artifact.");
      const file = await fs.open(stage.artifactPath, "a+", 0o600);
      try {
        const currentOffset = (await file.stat()).size;
        if (offset !== currentOffset)
          throw transferError(
            "The staged workspace offset changed. Retry with the same operation ID.",
          );
        await file.writeFile(bytes);
        await file.sync();
        return currentOffset + bytes.length;
      } finally {
        await file.close();
      }
    }).pipe(Effect.uninterruptible);

  // Restart cleanup never removes a checkout until the coordinator verifies
  // its Git ownership and the absence of an accepted orchestration receipt.
  const reap = <E, R>(
    settleDestination: (
      stage: StagePaths,
      record: DestinationHandoffStage,
    ) => Effect.Effect<void, E, R>,
  ) =>
    onDisk(async () => {
      try {
        return await fs.readdir(root);
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
    }).pipe(
      Effect.flatMap((entries) =>
        Effect.forEach(
          entries,
          (entry) => {
            const match = /^(source|destination)-([a-f0-9]{64})$/u.exec(entry);
            if (!match) return Effect.void;
            const stage = paths(match[1] as StageRecord["kind"], match[2]!);
            return locked(
              stage,
              Effect.gen(function* () {
                const expired = yield* onDisk(
                  async () =>
                    Date.now() - (await fs.stat(stage.directory)).mtimeMs > STAGE_MAX_AGE_MS,
                );
                if (!expired) return;
                const record = yield* read(stage);
                if (record?.kind === "destination") yield* settleDestination(stage, record);
                yield* discard(stage);
              }),
            ).pipe(Effect.catch(() => Effect.void));
          },
          { discard: true },
        ),
      ),
    );

  return {
    paths,
    locked,
    reserve,
    read,
    readDestination,
    write,
    discard,
    prepareWorktreePath,
    artifactSize,
    readChunk,
    appendChunk,
    reap,
  };
}
