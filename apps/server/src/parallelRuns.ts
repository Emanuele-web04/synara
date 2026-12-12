import * as path from "node:path";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { canonicalizeJson } from "./orchestration/commandFingerprint";
import { autoRuntimeModeSelectionIssue } from "@synara/shared/runtimeMode";
import { createHash } from "node:crypto";
import type {
  ClientOrchestrationCommand,
  OrchestrationStartParallelRunInput,
  ThreadId,
} from "@synara/contracts";
import { resolveThreadWorkspaceCwd } from "@synara/shared/threadEnvironment";
import { isWorkspaceRootWithin, workspaceRootsEqual } from "@synara/shared/threadWorkspace";
import { Effect, Option } from "effect";
import type { GitCoreShape } from "./git/Services/GitCore";
import {
  parallelRunAttemptCommandId,
  parallelRunAttemptPromptId,
  parallelRunAttemptThreadId,
} from "./orchestration/parallelRunIdentity";
import type { ProjectionSnapshotQueryShape } from "./orchestration/Services/ProjectionSnapshotQuery";
import type { OrchestrationCommandReceiptRepositoryShape } from "./persistence/Services/OrchestrationCommandReceipts";

const portableRelativePath = (root: string, directory: string) =>
  path.relative(root, directory).split(path.sep).join("/") || ".";

const changedAttempt = () =>
  new Error("An unfinished attempt has changed. Preserve it and start a new run.");
const missingSourceWorkspace = () => new Error("The source has no repository workspace.");
const outsideSourceRepository = () => new Error("The source directory is outside its repository.");
const physicalPath = (directory: string, onError: () => Error) =>
  Effect.tryPromise({ try: () => realpath(directory), catch: onError });
const hostPathOptions = { platform: process.platform };
const samePath = (left: string, right: string) => workspaceRootsEqual(left, right, hostPathOptions);

/** Stage every isolated attempt before admitting any provider work. Stable ids make
 * retries settle the original commands rather than launching another batch. */
export function startParallelRun(
  input: OrchestrationStartParallelRunInput,
  deps: {
    git: GitCoreShape;
    query: ProjectionSnapshotQueryShape;
    getCommandReceipt: OrchestrationCommandReceiptRepositoryShape["getByCommandId"];
    dispatch: (
      command: Extract<
        ClientOrchestrationCommand,
        { type: "thread.create" | "thread.turn.start" | "thread.meta.update" }
      >,
    ) => Effect.Effect<unknown, unknown>;
  },
) {
  return Effect.gen(function* () {
    if (input.attempts.length < 2 || input.attempts.length > 3)
      return yield* Effect.fail(new Error("Choose two or three attempts."));
    const sourceOption = yield* deps.query.getThreadShellById(input.sourceThreadId);
    if (Option.isNone(sourceOption) || sourceOption.value.archivedAt)
      return yield* Effect.fail(new Error("The source thread must be active."));
    const source = sourceOption.value;
    const projectOption = yield* deps.query.getProjectShellById(source.projectId);
    if (Option.isNone(projectOption) || (projectOption.value.kind ?? "project") !== "project")
      return yield* Effect.fail(new Error("Parallel runs require a code project."));
    const sourceDirectory = resolveThreadWorkspaceCwd({
      ...source,
      projectCwd: projectOption.value.workspaceRoot,
    });
    if (!sourceDirectory) return yield* Effect.fail(missingSourceWorkspace());
    const cwd = yield* physicalPath(sourceDirectory, missingSourceWorkspace);
    const sourceWorkspace = source.worktreePath ?? projectOption.value.workspaceRoot;
    if (isWorkspaceRootWithin(sourceDirectory, sourceWorkspace, hostPathOptions)) {
      const physicalWorkspace = yield* physicalPath(sourceWorkspace, missingSourceWorkspace);
      if (!isWorkspaceRootWithin(cwd, physicalWorkspace, hostPathOptions))
        return yield* Effect.fail(outsideSourceRepository());
    }
    const requestHash = createHash("sha256")
      .update(JSON.stringify(canonicalizeJson(input)))
      .digest("hex");
    const threadIds = input.attempts.map((_, index) =>
      parallelRunAttemptThreadId(input.runId, index),
    );
    const runtimeModes = input.attempts.map((modelSelection) =>
      autoRuntimeModeSelectionIssue({ runtimeMode: input.runtimeMode, modelSelection })
        ? ("approval-required" as const)
        : input.runtimeMode,
    );
    const admitted = new Set<ThreadId>();
    const baseCommit = yield* deps.git.withMutation(
      cwd,
      Effect.gen(function* () {
        const branchForAttempt = (index: number) => `synara/parallel/${input.runId}/${index + 1}`;
        const existing = yield* deps.query.getThreadShellsByIds(threadIds);
        for (const thread of existing) {
          const group = thread.parallelRun;
          if (
            !group ||
            group.runId !== input.runId ||
            group.requestHash !== requestHash ||
            group.count !== input.attempts.length ||
            thread.id !== threadIds[group.index] ||
            thread.sourceThreadId !== input.sourceThreadId ||
            thread.projectId !== source.projectId ||
            thread.archivedAt
          )
            return yield* Effect.fail(
              new Error("This run id is already bound to another request or an archived attempt."),
            );
          const receipt = yield* deps.getCommandReceipt({
            commandId: parallelRunAttemptCommandId(input.runId, "start", group.index),
          });
          if (Option.isNone(receipt)) {
            if (thread.usageLimitRecoveryCancelledAt != null)
              return yield* Effect.fail(new Error("This attempt was stopped. Start a new run."));
            if (
              thread.latestTurn ||
              thread.envMode !== "worktree" ||
              thread.branch !== branchForAttempt(group.index)
            )
              return yield* Effect.fail(changedAttempt());
            continue;
          }
          if (receipt.value.aggregateKind !== "thread" || receipt.value.aggregateId !== thread.id)
            return yield* Effect.fail(new Error("The attempt's recorded launch does not match."));
          if (receipt.value.status === "rejected")
            return yield* Effect.fail(
              new Error(receipt.value.error ?? "The attempt's previous launch was rejected."),
            );
          admitted.add(thread.id);
        }
        const base =
          existing[0]?.parallelRun?.baseCommit ??
          (yield* deps.git.execute({
            cwd,
            operation: "ParallelRuns.base",
            args: ["rev-parse", "HEAD"],
            timeoutMs: 5_000,
          })).stdout.trim();
        if (!/^[a-f0-9]{40,64}$/u.test(base))
          return yield* Effect.fail(new Error("Cannot resolve the common base commit."));
        const gitRoot = yield* deps.git.execute({
          cwd,
          operation: "ParallelRuns.root",
          args: ["rev-parse", "--show-toplevel"],
          timeoutMs: 5_000,
        });
        const repositoryRoot = yield* physicalPath(gitRoot.stdout.trim(), missingSourceWorkspace);
        const savedDirectory = existing.find(
          (thread) => thread.parallelRun?.relativeWorkingDirectory !== undefined,
        )?.parallelRun?.relativeWorkingDirectory;
        // An older staged run can still recover its directory from an attached
        // attempt. Fresh launches freeze it before touching Git.
        const attached = existing.find((thread) => thread.worktreePath && thread.workingDirectory);
        const initialDirectory =
          savedDirectory ??
          (attached?.worktreePath && attached.workingDirectory
            ? portableRelativePath(attached.worktreePath, attached.workingDirectory)
            : portableRelativePath(repositoryRoot, cwd));
        const relativeCwd = path.relative(
          repositoryRoot,
          path.resolve(repositoryRoot, initialDirectory),
        );
        if (
          path.isAbsolute(initialDirectory) ||
          path.isAbsolute(relativeCwd) ||
          relativeCwd === ".." ||
          relativeCwd.startsWith(`..${path.sep}`)
        )
          return yield* Effect.fail(outsideSourceRepository());
        const relativeWorkingDirectory = relativeCwd.split(path.sep).join("/") || ".";
        if (relativeWorkingDirectory !== ".") {
          const entry = yield* deps.git.execute({
            cwd,
            operation: "ParallelRuns.baseDirectory",
            args: ["cat-file", "-t", `${base}:${relativeWorkingDirectory}`],
            allowNonZeroExit: true,
            timeoutMs: 5_000,
          });
          if (entry.code !== 0 || entry.stdout.trim() !== "tree")
            return yield* Effect.fail(missingSourceWorkspace());
        }
        const requireMaterializedWorkspace = Effect.fnUntraced(function* (
          worktreePath: string,
          index: number,
          created: boolean,
          attachment?: { readonly registeredPath: string; readonly workingDirectory: string },
        ) {
          const [worktreeRoot, workingDirectory] = yield* Effect.all([
            physicalPath(worktreePath, changedAttempt),
            physicalPath(path.resolve(worktreePath, relativeCwd), changedAttempt),
          ]);
          if (!isWorkspaceRootWithin(workingDirectory, worktreeRoot, hostPathOptions))
            return yield* Effect.fail(changedAttempt());
          if (attachment) {
            const [registeredRoot, recordedWorkingDirectory] = yield* Effect.all([
              physicalPath(attachment.registeredPath, changedAttempt),
              physicalPath(attachment.workingDirectory, changedAttempt),
            ]);
            if (
              !samePath(registeredRoot, worktreeRoot) ||
              !samePath(recordedWorkingDirectory, workingDirectory)
            )
              return yield* Effect.fail(changedAttempt());
          }
          const { stdout } = yield* deps.git
            .execute({
              cwd: workingDirectory,
              operation: "ParallelRuns.attemptWorkspace",
              args: ["rev-parse", "--show-toplevel", "--absolute-git-dir", "HEAD"],
              timeoutMs: 5_000,
            })
            .pipe(Effect.mapError(changedAttempt));
          const [root, gitDir, head] = stdout.trim().split(/\r?\n/u);
          if (!root || !gitDir || head !== base) return yield* Effect.fail(changedAttempt());
          const gitWorktreeRoot = yield* physicalPath(root, changedAttempt);
          if (!samePath(gitWorktreeRoot, worktreeRoot) || samePath(worktreeRoot, repositoryRoot))
            return yield* Effect.fail(changedAttempt());
          // The branch name alone cannot prove we created a checkout. Keep the
          // marker in Git's per-worktree directory, outside the working tree.
          const marker = path.join(gitDir, "synara-parallel-owner");
          const owner = `${requestHash}:${index}`;
          yield* Effect.tryPromise({
            try: async () => {
              if (created) await writeFile(marker, owner, { flag: "wx" });
              else if ((await readFile(marker, "utf8")) !== owner) throw changedAttempt();
            },
            catch: changedAttempt,
          });
          const status = yield* deps.git.execute({
            cwd: worktreeRoot,
            operation: "ParallelRuns.verifyAttempt",
            args: [
              "status",
              "--porcelain=v1",
              "--branch",
              "--untracked-files=normal",
              "--ignore-submodules=none",
            ],
            timeoutMs: 5_000,
          });
          if (status.stdout.trim() !== `## ${branchForAttempt(index)}`)
            return yield* Effect.fail(changedAttempt());
        });
        const branches = yield* deps.git.listBranches({ cwd });
        for (const thread of existing) {
          const worktreePath = thread.worktreePath;
          if (!worktreePath || admitted.has(thread.id)) continue;
          const index = threadIds.indexOf(thread.id);
          const branch = branchForAttempt(index);
          const registeredPath = branches.branches.find(
            (entry) => entry.name === branch,
          )?.worktreePath;
          if (!registeredPath) return yield* Effect.fail(changedAttempt());
          yield* requireMaterializedWorkspace(worktreePath, index, false, {
            registeredPath,
            workingDirectory: thread.workingDirectory ?? worktreePath,
          });
        }
        // Persist the canonical batch before any Git mutation. A reload can
        // recover marked worktrees even before their thread association.
        for (const [index, selection] of input.attempts.entries()) {
          if (existing.some((thread) => thread.id === threadIds[index])) continue;
          if (yield* deps.query.threadIdExistsIncludingDeleted(threadIds[index]!))
            return yield* Effect.fail(
              new Error("A previous attempt was deleted. Start a new run."),
            );
          const branch = branchForAttempt(index);
          const createdAt = input.createdAt;
          yield* deps.dispatch({
            type: "thread.create",
            commandId: parallelRunAttemptCommandId(input.runId, "create", index),
            threadId: threadIds[index]!,
            projectId: source.projectId,
            title: `${input.prompt.slice(0, 72)} · Attempt ${index + 1}`,
            modelSelection: selection,
            runtimeMode: runtimeModes[index]!,
            interactionMode: input.interactionMode,
            envMode: "worktree",
            branch,
            worktreePath: null,
            sourceThreadId: input.sourceThreadId,
            parallelRun: {
              request: input,
              runId: input.runId,
              index,
              count: input.attempts.length,
              baseCommit: base,
              relativeWorkingDirectory,
              requestHash,
            },
            createdAt,
          });
        }
        const stagedPlaceholders = yield* deps.query.getThreadShellsByIds(threadIds);
        for (const [index] of input.attempts.entries()) {
          if (
            stagedPlaceholders.some(
              (thread) => thread.id === threadIds[index] && thread.worktreePath,
            )
          )
            continue;
          const branch = branchForAttempt(index);
          const previous = branches.branches.find((entry) => entry.name === branch);
          let worktreePath: string;
          if (previous) {
            if (!previous.worktreePath)
              return yield* Effect.fail(
                new Error(
                  `The branch ${branch} exists without a worktree. Preserve it and start a new run.`,
                ),
              );
            worktreePath = previous.worktreePath;
          } else {
            worktreePath = (yield* deps.git.createWorktree({
              cwd,
              branch: base,
              newBranch: branch,
              path: null,
            })).worktree.path;
          }
          yield* requireMaterializedWorkspace(worktreePath, index, !previous);
          yield* deps.dispatch({
            type: "thread.meta.update",
            commandId: parallelRunAttemptCommandId(input.runId, "attach", index),
            threadId: threadIds[index]!,
            worktreePath,
            workingDirectory: path.resolve(worktreePath, relativeCwd),
          });
        }
        return base;
      }),
    );
    // Attempts run concurrently through the existing per-thread provider reactors.
    // Do not stop/delete earlier attempts if a later admission has an unknown outcome.
    const staged = yield* deps.query.getThreadShellsByIds(threadIds);
    if (
      staged.length !== threadIds.length ||
      staged.some(
        (thread) =>
          !admitted.has(thread.id) &&
          (thread.usageLimitRecoveryCancelledAt != null ||
            thread.archivedAt ||
            !thread.worktreePath ||
            thread.parallelRun?.baseCommit !== baseCommit),
      )
    )
      return yield* Effect.fail(changedAttempt());
    for (const [index, selection] of input.attempts.entries()) {
      const attempt = staged.find((thread) => thread.id === threadIds[index]);
      if (!attempt || attempt.archivedAt)
        return yield* Effect.fail(new Error("The attempt is no longer active."));
      if (admitted.has(attempt.id)) continue;
      yield* deps.dispatch({
        type: "thread.turn.start",
        commandId: parallelRunAttemptCommandId(input.runId, "start", index),
        threadId: threadIds[index]!,
        message: {
          messageId: parallelRunAttemptPromptId(input.runId, index),
          role: "user",
          text: input.prompt,
          attachments: [],
        },
        modelSelection: selection,
        runtimeMode: runtimeModes[index]!,
        interactionMode: input.interactionMode,
        createdAt: input.createdAt,
      });
    }
    return { threadIds, baseCommit };
  });
}
