import * as fs from "node:fs/promises";
import * as path from "node:path";

import type { OrchestrationThreadShell } from "@synara/contracts";
import { Effect } from "effect";

import type { GitCoreShape } from "../git/Services/GitCore.ts";
import { resolveRealPathWithinRoot } from "../workspace/realPathContainment.ts";
import type { WorkspaceFileSystemShape } from "../workspace/Services/WorkspaceFileSystem.ts";
import { CodeModeHostCallError } from "./errors.ts";
import type { CodeModeHostDeps } from "./hostFunctions.ts";

export interface CodeModeHostDepsOptions {
  readonly files: WorkspaceFileSystemShape;
  readonly git: Pick<GitCoreShape, "execute">;
  /** The current thread shells, used for `threads.*`. */
  readonly readModel: () => Promise<{
    readonly threads: ReadonlyArray<OrchestrationThreadShell>;
  }>;
  readonly threadMessageCount?: (threadId: string) => Promise<number | null>;
  readonly dispatchThreadCreate: (input: {
    readonly threadId: string;
    readonly title: string;
    readonly template: OrchestrationThreadShell;
  }) => Promise<void>;
}

const MAX_READ_BYTES = 1_000_000;

/**
 * Adapts Synara's existing services to the program-facing host functions.
 *
 * File reads and writes go through `WorkspaceFileSystem`, so a code-mode path is
 * confined exactly like an editor path (symlinks resolved, `..` refused, version
 * checked on write). Git uses `GitCore.execute`, the same invocation the Git
 * panel runs. Threads read the orchestration projector and create through the
 * same `thread.create` command the app dispatches.
 */
export function makeCodeModeHostDeps(
  options: CodeModeHostDepsOptions,
): Omit<CodeModeHostDeps, "terminal"> {
  const readFile: CodeModeHostDeps["files"]["read"] = async ({ cwd, relativePath }) => {
    const result = await Effect.runPromise(
      options.files
        .readFile({ cwd, relativePath, maxBytes: MAX_READ_BYTES })
        .pipe(
          Effect.catch((cause: unknown) =>
            Effect.fail(translateWorkspaceError(cause, relativePath)),
          ),
        ),
    );
    return {
      contents: result.contents,
      bytes: Buffer.byteLength(result.contents, "utf8"),
      truncated: result.truncated,
      version: result.version,
    };
  };

  const writeFile: CodeModeHostDeps["files"]["write"] = async ({
    cwd,
    relativePath,
    contents,
    expectedVersion,
  }) => {
    const result = await Effect.runPromise(
      options.files
        .writeFile({
          cwd,
          relativePath,
          contents,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        })
        .pipe(
          Effect.catch((cause: unknown) =>
            Effect.fail(translateWorkspaceError(cause, relativePath)),
          ),
        ),
    );
    return { relativePath: result.relativePath, bytes: Buffer.byteLength(contents, "utf8") };
  };

  const listFiles: CodeModeHostDeps["files"]["list"] = async ({ cwd, relativePath }) => {
    const target = path.resolve(cwd, relativePath || ".");
    const real = await resolveRealPathWithinRoot(cwd, target).catch(() => null);
    if (!real) {
      throw new CodeModeHostCallError(
        "OutsideWorkspace",
        `${relativePath} is outside the workspace.`,
      );
    }
    let entries;
    try {
      entries = await fs.readdir(real, { withFileTypes: true });
    } catch (cause) {
      throw new CodeModeHostCallError("NotFound", `Cannot list ${relativePath}: ${String(cause)}`);
    }
    const described = await Promise.all(
      entries
        .filter((entry) => entry.name !== ".git")
        .map(async (entry) => {
          const kind = entry.isDirectory() ? ("directory" as const) : ("file" as const);
          const bytes =
            kind === "file"
              ? await fs
                  .lstat(path.join(real, entry.name))
                  .then((stat) => stat.size)
                  .catch(() => null)
              : null;
          return { name: entry.name, kind, bytes };
        }),
    );
    return described.toSorted((left, right) =>
      left.kind === right.kind
        ? left.name.localeCompare(right.name)
        : left.kind === "directory"
          ? -1
          : 1,
    );
  };

  const gitRun: CodeModeHostDeps["git"]["run"] = async ({ cwd, args }) => {
    const result = await Effect.runPromise(
      options.git.execute({ operation: "code-mode git", cwd, args, allowNonZeroExit: true }),
    );
    return { code: result.code, stdout: result.stdout, stderr: result.stderr };
  };

  const threadsList: CodeModeHostDeps["threads"]["list"] = async () => {
    const model = await options.readModel();
    return model.threads
      .filter((thread) => thread.archivedAt === null)
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, 50)
      .map((thread) => ({
        id: thread.id,
        title: thread.title,
        status: threadStatus(thread),
        updatedAt: thread.updatedAt,
      }));
  };

  const threadsGet: CodeModeHostDeps["threads"]["get"] = async (threadId) => {
    const model = await options.readModel();
    const thread = model.threads.find((candidate) => candidate.id === threadId);
    if (!thread) return null;
    const messageCount = options.threadMessageCount
      ? await options.threadMessageCount(threadId).catch(() => null)
      : null;
    return {
      id: thread.id,
      title: thread.title,
      status: threadStatus(thread),
      updatedAt: thread.updatedAt,
      messageCount: messageCount ?? 0,
    };
  };

  const threadsCreate: CodeModeHostDeps["threads"]["create"] = async ({ threadId, title }) => {
    const model = await options.readModel();
    // Suspension can replay a call after its create command was dispatched.
    if (model.threads.some((thread) => thread.id === threadId)) return { id: threadId, title };
    const template = model.threads
      .filter((thread) => thread.archivedAt === null)
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    if (!template) {
      throw new CodeModeHostCallError(
        "NoTemplateThread",
        "Create a thread in the app first: a new thread takes its project and model from the newest one.",
      );
    }
    await options.dispatchThreadCreate({ threadId, title, template });
    return { id: threadId, title };
  };

  return {
    files: { read: readFile, write: writeFile, list: listFiles },
    git: { run: gitRun },
    threads: { list: threadsList, get: threadsGet, create: threadsCreate },
  };
}

function threadStatus(thread: OrchestrationThreadShell): string {
  const turn = thread.latestTurn;
  if (!turn) return "idle";
  return typeof turn.state === "string" ? turn.state : "idle";
}

/**
 * Workspace errors are precise (`WorkspacePathOutsideRootError`,
 * `WorkspaceFileConflictError`, …) but their text is written for the editor UI.
 * The program gets a stable `kind` it can branch on and the same explanation.
 */
function translateWorkspaceError(cause: unknown, relativePath: string): CodeModeHostCallError {
  const tag = (cause as { _tag?: string })?._tag;
  const message = cause instanceof Error ? cause.message : String(cause);
  switch (tag) {
    case "WorkspacePathOutsideRoot":
      return new CodeModeHostCallError(
        "OutsideWorkspace",
        `${relativePath} is outside the workspace.`,
      );
    case "WorkspacePathIsDirectory":
      return new CodeModeHostCallError("IsDirectory", `${relativePath} is a folder.`);
    case "WorkspaceFileConflict":
      return new CodeModeHostCallError(
        "Conflict",
        `${relativePath} changed on disk while the program was running. Read it again.`,
      );
    case "WorkspaceFileDeleted":
      return new CodeModeHostCallError("Deleted", `${relativePath} no longer exists.`);
    default:
      if (message.includes("ENOENT")) {
        return new CodeModeHostCallError("NotFound", `No file ${relativePath}.`);
      }
      return new CodeModeHostCallError("FileSystem", message);
  }
}
