import * as fs from "node:fs/promises";
import * as path from "node:path";

import { LIBRARY_REMOTE_URL_PATTERN, type LibraryCommit } from "@synara/contracts";
import { Effect, Semaphore } from "effect";

import { GitCommandError } from "../git/Errors.ts";
import type { GitCoreShape } from "../git/Services/GitCore.ts";

const LIBRARY_AUTHOR_ENV = {
  GIT_AUTHOR_NAME: "Synara Library",
  GIT_AUTHOR_EMAIL: "library@synara.local",
  GIT_COMMITTER_NAME: "Synara Library",
  GIT_COMMITTER_EMAIL: "library@synara.local",
} satisfies NodeJS.ProcessEnv;

// Literal pathspecs stop names like `*.md` being globbed; disabled prompts keep a credential-seeking remote from stalling writes.
const LIBRARY_GIT_ENV = {
  ...LIBRARY_AUTHOR_ENV,
  GIT_LITERAL_PATHSPECS: "1",
  GIT_TERMINAL_PROMPT: "0",
} satisfies NodeJS.ProcessEnv;

const LIBRARY_PUSH_ENV = {
  ...LIBRARY_GIT_ENV,
  GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=10",
} satisfies NodeJS.ProcessEnv;

const LIBRARY_PUSH_TIMEOUT_MS = 20_000;
const LIBRARY_PUSH_BACKOFF_BASE_MS = 30_000;
const LIBRARY_PUSH_BACKOFF_MAX_MS = 10 * 60_000;

const runGit = (
  git: GitCoreShape,
  operation: string,
  cwd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = LIBRARY_GIT_ENV,
) =>
  git.execute({
    operation,
    cwd,
    args: [...args],
    env,
  });

const runGitStdout = (
  git: GitCoreShape,
  operation: string,
  cwd: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
) => Effect.map(runGit(git, operation, cwd, args, env), (result) => result.stdout.trim());

export function redactLibraryRemoteUrl(url: string): string {
  return url.replace(/(https?|ssh):\/\/[^/\s@]+@/g, "$1://");
}

const redactRemoteUrlsInText = (text: string) =>
  text.replace(/(https?|ssh):\/\/[^/\s@]+@/g, "$1://");

const canonicalizeLibraryKey = (target: string) =>
  fs.realpath(target).catch(() => path.resolve(target));

const lockIndex = Effect.runSync(Semaphore.make(1));
const locks = new Map<string, { readonly lock: Semaphore.Semaphore; users: number }>();

const acquireKeyedLock = (map: typeof locks, key: string) =>
  lockIndex.withPermits(1)(
    Effect.gen(function* () {
      const existing = map.get(key);
      if (existing) {
        existing.users += 1;
        return existing;
      }
      const entry = { lock: yield* Semaphore.make(1), users: 1 };
      map.set(key, entry);
      return entry;
    }),
  );

const releaseKeyedLock = (
  map: typeof locks,
  key: string,
  entry: { readonly lock: Semaphore.Semaphore; users: number },
) =>
  lockIndex.withPermits(1)(
    Effect.sync(() => {
      entry.users -= 1;
      if (entry.users === 0 && map.get(key) === entry) map.delete(key);
    }),
  );

const withKeyedLock = <A, E, R>(
  map: typeof locks,
  key: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    acquireKeyedLock(map, key),
    (entry) => entry.lock.withPermits(1)(effect),
    (entry) => releaseKeyedLock(map, key, entry),
  );

export function withLibraryQueue<A, E, R>(
  root: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.flatMap(
    Effect.promise(() => canonicalizeLibraryKey(root)),
    (key) => withKeyedLock(locks, key, effect),
  );
}

// One canonical root takes a single acquisition (keyed semaphores are not re-entrant); sorted order prevents deadlock between opposite moves.
export function withLibraryQueues<A, E, R>(
  roots: readonly string[],
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.flatMap(
    Effect.promise(() => Promise.all(roots.map((root) => canonicalizeLibraryKey(root)))),
    (keys) => {
      const uniqueKeys = [...new Set(keys)].toSorted();
      let queued = effect;
      for (const key of uniqueKeys) {
        queued = withKeyedLock(locks, key, queued);
      }
      return queued;
    },
  );
}

// Serialize root resolution and relocation so an upload cannot resolve and write into the pre-move root.
const rootLockIndex = new Map<string, { readonly lock: Semaphore.Semaphore; users: number }>();

export function withLibraryRootLock<A, E, R>(
  projectId: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return withKeyedLock(rootLockIndex, projectId, effect);
}

export function initLibraryRepo(git: GitCoreShape, root: string) {
  // `git symbolic-ref` selects main without `git init -b`, which needs git >= 2.28.
  return runGit(git, "library.init", root, ["init"]).pipe(
    Effect.andThen(
      runGit(git, "library.defaultBranch", root, ["symbolic-ref", "HEAD", "refs/heads/main"]),
    ),
    Effect.asVoid,
  );
}

export function commitLibraryChange(
  git: GitCoreShape,
  root: string,
  message: string,
): Effect.Effect<{ readonly commitSha: string }, GitCommandError> {
  return Effect.gen(function* () {
    yield* runGit(git, "library.stage", root, ["add", "-A"]);
    const stagedNames = yield* runGitStdout(git, "library.stagedNames", root, [
      "diff",
      "--cached",
      "--name-only",
    ]);
    if (stagedNames.length === 0) {
      return {
        commitSha: yield* runGitStdout(git, "library.head", root, ["rev-parse", "HEAD"]),
      };
    }
    yield* runGit(git, "library.commit", root, ["commit", "-m", message]);
    return {
      commitSha: yield* runGitStdout(git, "library.head", root, ["rev-parse", "HEAD"]),
    };
  });
}

const LOG_FIELD_SEPARATOR = "\x1f";

export function libraryHistory(
  git: GitCoreShape,
  root: string,
  relativePath?: string | undefined,
): Effect.Effect<readonly LibraryCommit[], GitCommandError> {
  const args = [
    "log",
    `--format=%H${LOG_FIELD_SEPARATOR}%an${LOG_FIELD_SEPARATOR}%aI${LOG_FIELD_SEPARATOR}%s`,
    ...(relativePath ? ["--follow", "--", relativePath] : []),
  ];
  return Effect.map(runGit(git, "library.history", root, args), (result) => {
    const commits: LibraryCommit[] = [];
    for (const line of result.stdout.split("\n")) {
      if (!line.trim()) continue;
      const [sha, author, at, ...messageParts] = line.split(LOG_FIELD_SEPARATOR);
      if (!sha || !author || !at) continue;
      commits.push({
        sha,
        author,
        at,
        message: messageParts.join(LOG_FIELD_SEPARATOR) || "(no message)",
      });
    }
    return commits;
  });
}

const libraryPathExistsAtCommit = (
  git: GitCoreShape,
  root: string,
  name: string,
  sha: string,
): Effect.Effect<boolean, GitCommandError> =>
  Effect.map(
    git.execute({
      operation: "library.pathExists",
      cwd: root,
      args: ["ls-tree", "-z", "--name-only", sha, "--", name],
      env: LIBRARY_GIT_ENV,
      allowNonZeroExit: true,
    }),
    (result) => result.code === 0 && result.stdout.split("\0").includes(name),
  );

// --follow with -z NUL output crosses renames and survives odd paths; a sha that never touched the path resolves to null.
// The sha may be any ancestor of a path commit, so undo later renames and let ls-tree confirm the resolved name.
function resolveLibraryPathAtCommit(
  git: GitCoreShape,
  root: string,
  relativePath: string,
  sha: string,
): Effect.Effect<string | null, GitCommandError> {
  return Effect.gen(function* () {
    if (yield* libraryPathExistsAtCommit(git, root, relativePath, sha)) {
      return relativePath;
    }
    const log = yield* runGitStdout(git, "library.pathHistory", root, [
      "log",
      "--no-show-signature",
      "--format=%H",
      "--follow",
      "-M",
      "--name-status",
      "-z",
      "--",
      relativePath,
    ]);
    let current = relativePath;
    const tokens = log.split("\0").filter((token) => token.length > 0);
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]!;
      if (/^[0-9a-f]{40}$/.test(token)) {
        const ancestry = yield* git.execute({
          operation: "library.pathAncestry",
          cwd: root,
          args: ["merge-base", "--is-ancestor", token, sha],
          env: LIBRARY_GIT_ENV,
          allowNonZeroExit: true,
        });
        if (ancestry.code !== 0) continue;
        const exists = yield* libraryPathExistsAtCommit(git, root, current, sha);
        return exists ? current : null;
      }
      if (/^R\d*$/.test(token.startsWith("\n") ? token.slice(1) : token)) {
        const from = tokens[index + 1];
        const to = tokens[index + 2];
        if (to === current && from !== undefined) {
          current = from;
        }
        index += 2;
      }
    }
    return null;
  });
}

export function restoreLibraryEntry(
  git: GitCoreShape,
  root: string,
  relativePath: string,
  sha: string,
): Effect.Effect<{ readonly commitSha: string }, GitCommandError> {
  const invalidSha = () =>
    new GitCommandError({
      operation: "library.restore",
      command: `git checkout ${sha}`,
      cwd: root,
      detail: `Commit "${sha}" is not a valid 40-character library commit sha.`,
    });
  return Effect.gen(function* () {
    // The contract already enforces the pattern; re-check so the sha can never reach argv as an option or ref expression.
    if (!/^[0-9a-f]{40}$/.test(sha)) return yield* invalidSha();
    yield* runGit(git, "library.verifySha", root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${sha}^{commit}`,
    ]).pipe(
      Effect.mapError(
        () =>
          new GitCommandError({
            operation: "library.restore",
            command: `git rev-parse ${sha}`,
            cwd: root,
            detail: `Commit "${sha}" does not exist in this library's history.`,
          }),
      ),
    );
    const pathAtSha = yield* resolveLibraryPathAtCommit(git, root, relativePath, sha);
    if (pathAtSha === null) {
      return yield* new GitCommandError({
        operation: "library.restore",
        command: `git checkout ${sha}`,
        cwd: root,
        detail: `Commit "${sha}" did not change "${relativePath}".`,
      });
    }
    yield* runGit(git, "library.restoreCheckout", root, ["checkout", sha, "--", pathAtSha]);
    if (pathAtSha !== relativePath) {
      yield* runGit(git, "library.restoreMove", root, ["mv", "-f", "--", pathAtSha, relativePath]);
    }
    return yield* commitLibraryChange(git, root, `Restore ${relativePath} from ${sha.slice(0, 7)}`);
  });
}

interface LibraryPushRecord {
  readonly at: string;
  readonly error: string | null;
  readonly failCount: number;
}

const pushStatusPath = (root: string) => path.join(root, ".git", "synara-push-status.json");

const readPushRecord = (root: string) =>
  Effect.promise(async (): Promise<LibraryPushRecord | null> => {
    try {
      const parsed = JSON.parse(await fs.readFile(pushStatusPath(root), "utf8")) as Partial<{
        at: unknown;
        error: unknown;
        failCount: unknown;
      }>;
      if (typeof parsed.at !== "string") return null;
      return {
        at: parsed.at,
        error: typeof parsed.error === "string" ? parsed.error : null,
        failCount: typeof parsed.failCount === "number" ? parsed.failCount : 0,
      };
    } catch {
      return null;
    }
  });

const writePushRecord = (root: string, record: LibraryPushRecord) =>
  Effect.promise(async () => {
    try {
      await fs.writeFile(pushStatusPath(root), JSON.stringify(record), "utf8");
    } catch {}
  });

export function readLibraryPushStatus(root: string): Effect.Effect<
  {
    readonly lastPushAt: string | null;
    readonly lastPushError: string | null;
  },
  never
> {
  return Effect.map(readPushRecord(root), (record) => ({
    lastPushAt: record?.at ?? null,
    lastPushError: record?.error ?? null,
  }));
}

const REMOTE_NAME = "synara-library";

export function pushLibraryIfConfigured(input: {
  readonly git: GitCoreShape;
  readonly root: string;
  readonly libraryRemoteUrl?: string | undefined;
  readonly libraryPushOnChange?: boolean | undefined;
}): Effect.Effect<void, never> {
  const { git, root, libraryRemoteUrl, libraryPushOnChange } = input;
  return Effect.gen(function* () {
    if (!libraryRemoteUrl || libraryPushOnChange !== true) return;
    const record = (error: string | null, failCount: number) =>
      writePushRecord(root, { at: new Date().toISOString(), error, failCount });
    // Stored configs and direct service calls bypass contract validation; a bad URL must never reach `git remote add`.
    if (!LIBRARY_REMOTE_URL_PATTERN.test(libraryRemoteUrl)) {
      yield* record(
        "The library remote URL must start with https:// or ssh:// or use git@host:path form.",
        1,
      );
      return;
    }
    const previous = yield* readPushRecord(root);
    if (previous?.error && previous.failCount > 0) {
      const backoffMs = Math.min(
        LIBRARY_PUSH_BACKOFF_BASE_MS * previous.failCount,
        LIBRARY_PUSH_BACKOFF_MAX_MS,
      );
      if (Date.now() - Date.parse(previous.at) < backoffMs) return;
    }
    yield* Effect.gen(function* () {
      const remotes = yield* runGitStdout(
        git,
        "library.remoteList",
        root,
        ["remote"],
        LIBRARY_PUSH_ENV,
      );
      if (remotes.split("\n").includes(REMOTE_NAME)) {
        yield* runGit(git, "library.remoteSetUrl", root, [
          "remote",
          "set-url",
          REMOTE_NAME,
          libraryRemoteUrl,
        ]);
      } else {
        yield* runGit(git, "library.remoteAdd", root, [
          "remote",
          "add",
          REMOTE_NAME,
          libraryRemoteUrl,
        ]);
      }
      yield* git.execute({
        operation: "library.push",
        cwd: root,
        args: ["push", "--set-upstream", REMOTE_NAME, "main"],
        env: LIBRARY_PUSH_ENV,
        timeoutMs: LIBRARY_PUSH_TIMEOUT_MS,
      });
    }).pipe(
      Effect.tap(() => record(null, 0)),
      Effect.catch((error) =>
        Effect.gen(function* () {
          const detail = error instanceof Error ? error.message : String(error);
          const redacted = redactRemoteUrlsInText(detail);
          const latest = yield* readPushRecord(root);
          const failCount = (latest?.error ? latest.failCount : 0) + 1;
          yield* record(redacted, failCount);
        }),
      ),
    );
  }).pipe(Effect.asVoid);
}
